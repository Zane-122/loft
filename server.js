// Loft server: zero-dependency (Node >= 22.13, uses built-in node:sqlite).
// Serves the web app, a JSON API, a live event stream (SSE), and the downloadable MCP server.
import { AsyncLocalStorage } from 'node:async_hooks';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createMcp, MAP_PROMPT, organizePrompt, dmPrompt } from './mcp/core.js';
import { markdownToPdf } from './pdf.js';
import { createApns } from './push.js';
import { applyOp, framePage, liveProblem, LIVE_CSP, LIVE_MAX } from './live.js';
import { isDate, isTime, nextRun, validTz } from './schedule.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4321);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = process.env.LOFT_DATA_DIR || path.join(ROOT, 'data');
const INVITE_CODE = process.env.LOFT_INVITE_CODE || '';
const WORKSPACE = process.env.LOFT_WORKSPACE_NAME || 'Loft';
const DOWNLOAD_URL = process.env.LOFT_DOWNLOAD_URL || '';            // e.g. https://github.com/you/loft/releases/latest
const TRUST_PROXY = process.env.LOFT_TRUST_PROXY === '1';           // set when running behind Render/Fly/nginx/Cloudflare
if (process.env.LOFT_REQUIRE_INVITE === '1' && !INVITE_CODE) {
  console.error('LOFT_REQUIRE_INVITE=1 but LOFT_INVITE_CODE is not set. Refusing to start an open workspace on the internet.');
  process.exit(1);
}
const IDEA_STATUSES = ['new', 'exploring', 'doing', 'done', 'parked'];
const COLORS = ['#e5484d', '#f76b15', '#ffb224', '#46a758', '#12a594', '#0090ff', '#3e63dd', '#8e4ec6', '#d6409f', '#8d8d86'];

// ---------------------------------------------------------------- database
fs.mkdirSync(DATA_DIR, { recursive: true });
const FILES_DIR = path.join(DATA_DIR, 'files');
fs.mkdirSync(FILES_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'loft.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  color TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS topics (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  parent_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  via_ai INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  edited_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_messages_topic ON messages(topic_id, parent_id, id);
CREATE INDEX IF NOT EXISTS idx_messages_parent ON messages(parent_id, id);
CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(created_at);
CREATE TABLE IF NOT EXISTS reactions (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id, emoji)
);
CREATE TABLE IF NOT EXISTS reads (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  last_read_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, topic_id)
);
CREATE TABLE IF NOT EXISTS thread_reads (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  root_id INTEGER NOT NULL,
  last_read_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, root_id)
);
CREATE TABLE IF NOT EXISTS push_tokens (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  env TEXT NOT NULL DEFAULT 'production',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS new_state (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  cleared_id INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY,
  topic_id INTEGER REFERENCES topics(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  via_ai INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS note_talks (
  id INTEGER PRIMARY KEY,
  note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL DEFAULT '',
  seconds INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'talking',
  error TEXT,
  ai_user INTEGER REFERENCES users(id) ON DELETE SET NULL,
  claimed_at INTEGER,
  claim_key TEXT,
  tries INTEGER NOT NULL DEFAULT 0,
  before_title TEXT,
  before_body TEXT,
  before_ai INTEGER,
  after_version INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_talks_note ON note_talks(note_id);
CREATE INDEX IF NOT EXISTS idx_talks_state ON note_talks(state);
CREATE TABLE IF NOT EXISTS ideas (
  id INTEGER PRIMARY KEY,
  topic_id INTEGER REFERENCES topics(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new',
  source_message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  via_ai INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS idea_votes (
  idea_id INTEGER NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (idea_id, user_id)
);
CREATE TABLE IF NOT EXISTS cal_events (
  id INTEGER PRIMARY KEY,
  topic_id INTEGER REFERENCES topics(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  all_day INTEGER NOT NULL DEFAULT 0,
  attendees TEXT NOT NULL DEFAULT '[]',
  via_ai INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cal_events_time ON cal_events(start_at, end_at);
`);
// Columns added after v1.0: guarded so existing databases upgrade in place.
const hasColumn = (table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
if (!hasColumn('ideas', 'assignees')) db.exec("ALTER TABLE ideas ADD COLUMN assignees TEXT NOT NULL DEFAULT '[]'");
if (!hasColumn('messages', 'agent')) db.exec('ALTER TABLE messages ADD COLUMN agent TEXT');
if (!hasColumn('reactions', 'agent')) db.exec('ALTER TABLE reactions ADD COLUMN agent TEXT');
if (!hasColumn('messages', 'urgent')) db.exec('ALTER TABLE messages ADD COLUMN urgent INTEGER NOT NULL DEFAULT 0');
db.exec(`CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  filename TEXT NOT NULL,
  size INTEGER NOT NULL,
  pages INTEGER,
  created_by INTEGER NOT NULL REFERENCES users(id),
  via_ai INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_files_message ON files(message_id);`);
db.exec(`CREATE TABLE IF NOT EXISTS ai_clients (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '',
  via_bridge INTEGER NOT NULL DEFAULT 0,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  UNIQUE (user_id, name, via_bridge)
);`);
for (const [col, type] of [['status_emoji', "TEXT NOT NULL DEFAULT ''"], ['status_text', "TEXT NOT NULL DEFAULT ''"], ['status_until', 'INTEGER'], ['status_quiet', 'INTEGER NOT NULL DEFAULT 0']]) if (!hasColumn('users', col)) db.exec(`ALTER TABLE users ADD COLUMN ${col} ${type}`);
if (!hasColumn('users', 'photo')) db.exec('ALTER TABLE users ADD COLUMN photo TEXT'); // key of the picture in user_photos
db.exec(`CREATE TABLE IF NOT EXISTS user_photos (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL UNIQUE,
  mime TEXT NOT NULL,
  data BLOB NOT NULL
);`);
for (const col of ['w', 'h']) if (!hasColumn('files', col)) db.exec(`ALTER TABLE files ADD COLUMN ${col} INTEGER`); // picture size, so the chat can leave room for it
if (!hasColumn('files', 'mime')) db.exec('ALTER TABLE files ADD COLUMN mime TEXT'); // null = an old PDF upload
if (!hasColumn('files', 'text')) db.exec('ALTER TABLE files ADD COLUMN text TEXT'); // cached page texts (JSON array)

// Personal "Later" (reminders + messages waiting to be sent) and polls.
db.exec(`CREATE TABLE IF NOT EXISTS reminders (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  remind_at INTEGER NOT NULL,
  fired INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, message_id)
);
CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders(fired, remind_at);
CREATE TABLE IF NOT EXISTS scheduled (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  parent_id INTEGER,
  parent_at INTEGER,
  body TEXT NOT NULL,
  urgent INTEGER NOT NULL DEFAULT 0,
  attachment_ids TEXT NOT NULL DEFAULT '[]',
  via_ai INTEGER NOT NULL DEFAULT 0,
  agent TEXT,
  send_at INTEGER NOT NULL,
  error TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS schedules (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  topic_id INTEGER REFERENCES topics(id) ON DELETE CASCADE,
  agent TEXT,
  made_by TEXT,
  repeat TEXT NOT NULL,
  date TEXT,
  days TEXT,
  dom INTEGER,
  time TEXT NOT NULL,
  tz TEXT NOT NULL,
  next_at INTEGER,
  paused INTEGER NOT NULL DEFAULT 0,
  waiting_at INTEGER,
  claimed_at INTEGER,
  claim_key TEXT,
  tries INTEGER NOT NULL DEFAULT 0,
  ready_at INTEGER,
  result TEXT,
  last_at INTEGER,
  error TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_schedules_next ON schedules(next_at);
CREATE TABLE IF NOT EXISTS polls (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  options TEXT NOT NULL,
  multi INTEGER NOT NULL DEFAULT 0,
  closed INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS live_messages (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  html TEXT NOT NULL,
  height INTEGER,
  state TEXT NOT NULL DEFAULT '{}',
  v INTEGER NOT NULL DEFAULT 1,
  seq INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS live_people (
  message_id INTEGER NOT NULL REFERENCES live_messages(message_id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mine TEXT NOT NULL,
  PRIMARY KEY (message_id, user_id)
);
CREATE TABLE IF NOT EXISTS poll_votes (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  option INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id, option)
);`);

// Subtopics (a topic inside a topic, one level deep, named "product/bugs") and direct messages. A DM is a row in topics too, so
// everything a chat can do works there, but with kind 'dm' and a list of the people in it. "agent" = it is a chat with your own AI.
for (const [col, type] of [['parent_id', 'INTEGER REFERENCES topics(id)'], ['kind', "TEXT NOT NULL DEFAULT 'topic'"], ['agent', 'TEXT']]) if (!hasColumn('topics', col)) db.exec(`ALTER TABLE topics ADD COLUMN ${col} ${type}`);
if (!hasColumn('messages', 'shared')) db.exec('ALTER TABLE messages ADD COLUMN shared TEXT'); // a direct message someone added to a topic, as it was (JSON)
db.exec(`CREATE TABLE IF NOT EXISTS topic_members (
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (topic_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_members_user ON topic_members(user_id);
CREATE TABLE IF NOT EXISTS agent_asks (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  parent_id INTEGER,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state TEXT NOT NULL DEFAULT 'waiting',
  origin TEXT,
  claimed_at INTEGER,
  claim_key TEXT,
  tries INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_takes (message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE);`);

const now = () => Date.now();
const q = (sql) => db.prepare(sql);

// Seed a fresh workspace with a couple of topics and a welcome note.
if (q('SELECT COUNT(*) c FROM topics').get().c === 0) {
  const t = now();
  const general = q('INSERT INTO topics (name, description, created_at) VALUES (?, ?, ?)')
    .run('general', 'Company-wide chatter and announcements', t).lastInsertRowid;
  q('INSERT INTO topics (name, description, created_at) VALUES (?, ?, ?)')
    .run('product', 'What we are building and why', t);
  q('INSERT INTO topics (name, description, created_at) VALUES (?, ?, ?)')
    .run('random', 'Water cooler', t);
  q('INSERT INTO notes (topic_id, title, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(
    general, 'Welcome to Loft',
    `# Welcome to Loft 👋

Loft is chat + notes + an ideas board in one place.

## How it fits together
- **Topics** are like channels. Each topic has its own *Chat*, *Notes* and *Ideas*.
- **Threads**: hover a message and hit 💬 to reply in a thread, so the main chat stays tidy.
- **Notes** are shared docs everyone can edit live. Markdown works.
- **Ideas** live on a board: New → Exploring → Doing → Done (or Parked). Turn any message into an idea with 💡.
- **Search** everything with ⌘K / Ctrl+K.

## Bring your AI
Click **Connect AI** (bottom left) to download the Loft MCP server. Then Claude (or any MCP client) can
summarize conversations, turn chat into notes, and organize ideas for you.

- [ ] Invite the team
- [ ] Create a topic per project
- [ ] Connect Claude`, t, t);
}

// ---------------------------------------------------------------- helpers
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (status, message) => { throw new HttpError(status, message); };

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function readRaw(req, max) {
  // Refuse by the declared size first: stopping halfway through cuts the connection before the answer gets out.
  if (Number(req.headers['content-length']) > max) fail(413, `Too large (max ${max < 1048576 ? `${Math.round(max / 1000)} KB` : `${Math.round(max / 1048576)} MB`})`);
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > max) fail(413, `Too large (max ${Math.round(max / 1048576)} MB)`); chunks.push(c); }
  return Buffer.concat(chunks);
}
async function readBody(req, max = 2_000_000) {
  const chunks = [await readRaw(req, max)].filter((b) => b.length);
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { fail(400, 'Invalid JSON body'); }
}

const str = (v, max, field, { required = false } = {}) => {
  if (v == null) { if (required) fail(400, `${field} is required`); return v; }
  const s = String(v).trim();
  if (required && !s) fail(400, `${field} is required`);
  if (s.length > max) fail(400, `${field} is too long (max ${max} chars)`);
  return s;
};

function slugTopic(name) {
  const s = String(name || '').trim().replace(/^#/, '').toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9_-]/g, '').slice(0, 40);
  if (!s) fail(400, 'Topic name must contain letters or numbers');
  return s;
}

// ---- Who can see what. Topics are for everyone. A direct message is only for the people in it, and their AIs don't see it either,
// except one that was asked something in that very DM (it gets a key for just that one, see tempKey).
const viewer = new AsyncLocalStorage(); // who is asking right now: { id, ai, dm }. Empty = the server itself (timers).
const dmMembers = new Map(); // DM id -> the people in it. They never change.
function membersOf(topicId) { // null = a topic, open to everyone
  if (dmMembers.has(topicId)) return dmMembers.get(topicId);
  const t = q('SELECT kind FROM topics WHERE id = ?').get(topicId);
  if (t && t.kind === 'topic') return null;
  const ids = t ? q('SELECT user_id FROM topic_members WHERE topic_id = ?').all(topicId).map((r) => r.user_id) : [];
  if (ids.length) dmMembers.set(topicId, ids);
  return ids;
}
function canSee(topicId) {
  const people = membersOf(topicId), v = viewer.getStore();
  return !people || !v || (people.includes(v.id) && (!v.ai || v.dm === topicId));
}
// For lists: topics, plus the DMs of whoever is asking. Needs the topics table as "t".
function seenSql() {
  const v = viewer.getStore(), ids = v ? q('SELECT topic_id FROM topic_members WHERE user_id = ?').all(v.id).map((r) => r.topic_id).filter(canSee) : [];
  return `(t.kind = 'topic'${ids.length ? ` OR t.id IN (${ids.join(',')})` : ''})`;
}

// Only finds topics, unless the caller says a DM is fine there too ("dm"). Notes, ideas and events never go in a DM.
function resolveTopic(ref, { optional = false, dm = false } = {}) {
  if (ref == null || ref === '') { if (optional) return null; fail(400, 'topic is required'); }
  const s = String(ref).trim().replace(/^#/, '');
  let t = /^\d+$/.test(s) ? q('SELECT * FROM topics WHERE id = ?').get(Number(s)) : null;
  if (!t) t = q('SELECT * FROM topics WHERE name = ? COLLATE NOCASE').get(s);
  if (!t && !s.includes('/')) { // "bugs" is enough for #product/bugs when there is only one
    const subs = q("SELECT * FROM topics WHERE parent_id IS NOT NULL AND substr(name, instr(name, '/') + 1) = ? COLLATE NOCASE").all(s);
    if (subs.length === 1) t = subs[0];
  }
  if (!t || (t.kind !== 'topic' && !(dm && canSee(t.id)))) fail(404, `Topic not found: ${ref}`);
  return t;
}
const withSubtopics = (t) => [t.id, ...q('SELECT id FROM topics WHERE parent_id = ?').all(t.id).map((r) => r.id)].join(',');
// The name a topic gets: its own part, and "parent/" in front when it goes inside another one.
function topicPlace(body, cur = null) {
  let parent = body.parent !== undefined ? resolveTopic(body.parent, { optional: true }) : cur && cur.parent_id ? topicOut(cur.parent_id) : null;
  let own = body.name != null ? String(body.name).trim().replace(/^#/, '') : cur.name.split('/').pop();
  if (!parent && own.includes('/')) {
    const [a, ...rest] = own.split('/');
    parent = q("SELECT * FROM topics WHERE name = ? COLLATE NOCASE AND kind = 'topic'").get(slugTopic(a)) || fail(404, `There is no #${slugTopic(a)} to put this in`);
    own = rest.join('');
  }
  const kids = cur && parent && q('SELECT 1 FROM topics WHERE parent_id = ?').get(cur.id);
  if (parent && cur && parent.id === cur.id) fail(400, 'A topic can’t go inside itself');
  if (parent && parent.parent_id) fail(400, `#${parent.name} is already a subtopic, so nothing can go inside it`);
  if (kids) fail(400, `#${cur.name} has subtopics of its own, so it can’t go inside another topic`);
  const name = `${parent ? `${parent.name}/` : ''}${slugTopic(own)}`, clash = q('SELECT id FROM topics WHERE name = ? COLLATE NOCASE').get(name);
  if (clash && clash.id !== (cur && cur.id)) fail(409, `#${name} already exists`);
  return { name, parentId: parent ? parent.id : null };
}

function parseSince(v) {
  if (v == null || v === '') return null;
  if (/^\d+$/.test(String(v))) return Number(v);
  const t = Date.parse(v); if (Number.isNaN(t)) fail(400, 'Invalid since timestamp'); return t;
}

// "Focusing until 3:00". It ends by itself: once the time has passed it is simply no longer there.
const statusOf = (u) => ((u.status_text || u.status_emoji) && (!u.status_until || u.status_until > now()) ? { emoji: u.status_emoji, text: u.status_text, until: u.status_until, quiet: !!u.status_quiet } : null);
const publicUser = (u) => u && { id: u.id, name: u.name, color: u.color, photo: u.photo ? `/photos/${u.photo}` : null, status: statusOf(u) };

// ---------------------------------------------------------------- serializers
const MSG_SELECT = `SELECT m.*, u.name AS user_name, u.color AS user_color, t.name AS topic_name
  FROM messages m JOIN users u ON u.id = m.user_id JOIN topics t ON t.id = m.topic_id`;

// Everything anyone reads of a message goes through here, so this is also the last stop for one that isn't theirs to see.
function hydrateMessages(rows) {
  rows = rows.filter((r) => canSee(r.topic_id));
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const ph = ids.map(() => '?').join(',');
  const reacts = q(`SELECT r.message_id, r.emoji, r.user_id, r.agent, u.name FROM reactions r JOIN users u ON u.id = r.user_id
    WHERE r.message_id IN (${ph}) ORDER BY r.created_at`).all(...ids);
  const replies = q(`SELECT parent_id, COUNT(*) AS c, MAX(created_at) AS last FROM messages
    WHERE parent_id IN (${ph}) GROUP BY parent_id`).all(...ids);
  const rmap = new Map(replies.map((r) => [r.parent_id, r]));
  const files = q(`SELECT * FROM files WHERE message_id IN (${ph}) ORDER BY id`).all(...ids);
  const polls = new Map(q(`SELECT * FROM polls WHERE message_id IN (${ph})`).all(...ids).map((p) => [p.message_id, p]));
  const votes = polls.size ? q(`SELECT v.message_id, v.option, v.user_id, u.name, u.color FROM poll_votes v JOIN users u ON u.id = v.user_id
    WHERE v.message_id IN (${ph}) ORDER BY v.created_at, v.user_id`).all(...ids) : [];
  const pollOut = (p) => p && {
    multi: !!p.multi, closed: !!p.closed, voters: new Set(votes.filter((v) => v.message_id === p.message_id).map((v) => v.user_id)).size,
    options: JSON.parse(p.options).map((text, i) => ({ text, votes: votes.filter((v) => v.message_id === p.message_id && v.option === i).map((v) => ({ id: v.user_id, name: v.name, color: v.color })) })),
  };
  const lives = new Map(q(`SELECT message_id, key, title, height, v, seq FROM live_messages WHERE message_id IN (${ph})`).all(...ids)
    .map((l) => [l.message_id, { title: l.title, url: `/live/${l.key}`, height: l.height, v: l.v, seq: l.seq }]));
  // Who replied in each thread (most recent first), for the avatars on the thread link.
  const repliers = new Map();
  for (const x of q(`SELECT m.parent_id, u.id, u.name, u.color, MAX(m.id) AS last FROM messages m JOIN users u ON u.id = m.user_id
    WHERE m.parent_id IN (${ph}) GROUP BY m.parent_id, u.id ORDER BY last DESC`).all(...ids)) {
    if (!repliers.has(x.parent_id)) repliers.set(x.parent_id, []);
    repliers.get(x.parent_id).push({ id: x.id, name: x.name, color: x.color });
  }
  const sharedOut = (json) => {
    if (!json) return null;
    const { user_id: id, ...x } = JSON.parse(json), u = q('SELECT id, name, color FROM users WHERE id = ?').get(id);
    return { ...x, user: u || { id, name: 'Someone', color: '#999' } };
  };
  return rows.map((r) => {
    const reactions = [];
    for (const x of reacts.filter((x) => x.message_id === r.id)) {
      let g = reactions.find((g) => g.emoji === x.emoji);
      if (!g) reactions.push(g = { emoji: x.emoji, users: [], user_ids: [] });
      g.users.push(x.agent ? `${x.name}'s ${x.agent}` : x.name); g.user_ids.push(x.user_id);
    }
    const rep = rmap.get(r.id);
    return {
      id: r.id, topic_id: r.topic_id, topic_name: r.topic_name, parent_id: r.parent_id,
      user: { id: r.user_id, name: r.user_name, color: r.user_color },
      body: r.body, via_ai: !!r.via_ai, agent: r.agent || null, pinned: !!r.pinned, urgent: !!r.urgent,
      created_at: r.created_at, edited_at: r.edited_at,
      reply_count: rep ? rep.c : 0, last_reply_at: rep ? rep.last : null, reply_users: (repliers.get(r.id) || []).slice(0, 5), reactions,
      attachments: files.filter((f) => f.message_id === r.id).map(fileOut),
      poll: pollOut(polls.get(r.id)) || null, live: lives.get(r.id) || null, shared: sharedOut(r.shared),
    };
  });
}
const getMessage = (id) => {
  const row = q(`${MSG_SELECT} WHERE m.id = ?`).get(Number(id));
  return (row && hydrateMessages([row])[0]) || fail(404, `Message not found: ${id}`);
};
const messageText = (m) => [m.body, m.shared && m.shared.body].filter(Boolean).join('\n\n');

const NOTE_SELECT = `SELECT n.*, t.name AS topic_name, cu.name AS created_by_name, uu.name AS updated_by_name
  FROM notes n LEFT JOIN topics t ON t.id = n.topic_id LEFT JOIN users cu ON cu.id = n.created_by LEFT JOIN users uu ON uu.id = n.updated_by`;
const noteOut = (n, full = true) => ({
  id: n.id, topic_id: n.topic_id, topic_name: n.topic_name, title: n.title,
  ...(full ? { body: n.body } : { excerpt: n.body.replace(/\s+/g, ' ').slice(0, 160) }),
  version: n.version, via_ai: !!n.via_ai, created_by: n.created_by_name, updated_by: n.updated_by_name,
  created_at: n.created_at, updated_at: n.updated_at,
});
const getNote = (id) => {
  const n = q(`${NOTE_SELECT} WHERE n.id = ?`).get(Number(id));
  if (!n) fail(404, `Note not found: ${id}`);
  return noteOut(n);
};

const IDEA_SELECT = `SELECT i.*, t.name AS topic_name, u.name AS created_by_name,
  (SELECT group_concat(v.user_id, ',') FROM idea_votes v WHERE v.idea_id = i.id) AS voter_ids,
  (SELECT group_concat(vu.name, ', ') FROM idea_votes v JOIN users vu ON vu.id = v.user_id WHERE v.idea_id = i.id) AS voter_names,
  sm.body AS source_body, sm.topic_id AS source_topic_id
  FROM ideas i LEFT JOIN topics t ON t.id = i.topic_id LEFT JOIN users u ON u.id = i.created_by
  LEFT JOIN messages sm ON sm.id = i.source_message_id`;
const ideaOut = (i) => ({
  id: i.id, topic_id: i.topic_id, topic_name: i.topic_name, title: i.title, body: i.body, status: i.status,
  source_message_id: i.source_message_id, source_excerpt: i.source_body ? i.source_body.slice(0, 200) : null,
  via_ai: !!i.via_ai, created_by: i.created_by_name, created_at: i.created_at, updated_at: i.updated_at,
  voter_ids: i.voter_ids ? String(i.voter_ids).split(',').map(Number) : [],
  voters: i.voter_names ? String(i.voter_names).split(', ') : [],
  assignees: (() => { const ids = JSON.parse(i.assignees || '[]'); if (!ids.length) return [];
    const people = q(`SELECT id, name, color FROM users WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
    return ids.map((id) => people.find((p) => p.id === id)).filter(Boolean); })(),
});
const getIdea = (id) => {
  const i = q(`${IDEA_SELECT} WHERE i.id = ?`).get(Number(id));
  if (!i) fail(404, `Idea not found: ${id}`);
  return ideaOut(i);
};

function topicRows(userId) {
  const rows = q(`SELECT t.*,
    (SELECT COUNT(*) FROM messages m WHERE m.topic_id = t.id AND m.parent_id IS NULL) AS message_count,
    (SELECT MAX(created_at) FROM messages m WHERE m.topic_id = t.id) AS last_activity,
    (SELECT COUNT(*) FROM messages m WHERE m.topic_id = t.id AND m.parent_id IS NULL AND m.user_id != ?
       AND m.id > COALESCE((SELECT last_read_id FROM reads r WHERE r.user_id = ? AND r.topic_id = t.id), 0)) AS unread,
    (SELECT COUNT(*) FROM notes n WHERE n.topic_id = t.id) AS note_count,
    (SELECT COUNT(*) FROM ideas i WHERE i.topic_id = t.id AND i.status NOT IN ('done','parked')) AS open_ideas,
    (SELECT COUNT(*) FROM cal_events e WHERE e.topic_id = t.id AND e.end_at >= ? AND e.start_at < ?) AS upcoming_events
    FROM topics t WHERE t.kind = 'topic' ORDER BY t.archived, t.name`).all(userId, userId, now(), now() + 7 * 86_400_000)
    .map((t) => ({ ...t, archived: !!t.archived }));
  return rows.filter((t) => !t.parent_id).flatMap((t) => [t, ...rows.filter((x) => x.parent_id === t.id)]); // subtopics right under their topic
}
// This person's DMs. "user_id" is the other person; with your own AI there is none, and there its answers are what you can miss.
function dmRows(userId) {
  return q(`SELECT t.id, t.name, t.kind, t.agent, (SELECT o.user_id FROM topic_members o WHERE o.topic_id = t.id AND o.user_id != me.user_id) AS user_id,
    (SELECT MAX(created_at) FROM messages m WHERE m.topic_id = t.id) AS last_activity,
    (SELECT COALESCE(MAX(last_read_id), 0) FROM reads r WHERE r.user_id = me.user_id AND r.topic_id = t.id) AS last_read_id,
    (SELECT COUNT(*) FROM messages m WHERE m.topic_id = t.id AND m.parent_id IS NULL AND (m.user_id != me.user_id OR (t.agent IS NOT NULL AND m.agent IS NOT NULL))
       AND m.id > COALESCE((SELECT last_read_id FROM reads r WHERE r.user_id = me.user_id AND r.topic_id = t.id), 0)) AS unread
    FROM topics t JOIN topic_members me ON me.topic_id = t.id AND me.user_id = ? WHERE t.kind = 'dm' ORDER BY t.id`).all(userId);
}
// "in #product", or for a DM what it is to this person.
function placeFor(m, userId) {
  if (!membersOf(m.topic_id)) return `in #${m.topic_name}`;
  const d = dmRows(userId).find((x) => x.id === m.topic_id), other = d && d.user_id && q('SELECT name FROM users WHERE id = ?').get(d.user_id);
  return other ? `in your messages with ${other.name}` : `in your chat with ${PLAN_AGENTS[d && d.agent] || 'your AI'}`;
}
const topicOut = (id) => {
  const t = q('SELECT * FROM topics WHERE id = ?').get(id);
  return { ...t, archived: !!t.archived };
};

// ---------------------------------------------------------------- live events (SSE)
const clients = new Set();
// Goes to everyone, except what belongs to a DM: that only goes to the people in it.
function broadcast(type, data) {
  const topicId = data.message?.topic_id ?? data.topic?.id ?? data.topic_id ?? null;
  if (topicId == null && /^(message|live|typing)/.test(type) && type !== 'messages.cleared') throw new Error(`${type} was sent without its topic`);
  const people = topicId == null ? null : membersOf(topicId);
  const payload = `data: ${JSON.stringify({ type, ...data })}\n\n`;
  for (const c of clients) if (!people || people.includes(c.userId)) c.res.write(payload);
}
// Only this person's own windows and devices (reminders and scheduled messages are private).
function sendToUser(userId, type, data = {}) {
  const payload = `data: ${JSON.stringify({ type, ...data })}\n\n`;
  for (const c of clients) if (c.userId === userId) c.res.write(payload);
}
const onlineIds = () => [...new Set([...clients].map((c) => c.userId))];
setInterval(() => broadcast('ping', {}), 25_000).unref();

// ---------------------------------------------------------------- routes
const routes = [];
const route = (method, pattern, handler, { auth = true, raw = false, maxBody = 2_000_000 } = {}) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler, auth, raw, maxBody });
};

route('GET', '/api/config', () => ({ app: 'loft', workspace: WORKSPACE, invite_required: !!INVITE_CODE, idea_statuses: IDEA_STATUSES, download_url: DOWNLOAD_URL }), { auth: false });

// Signed-in members can see the invite code so they can bring teammates in.
route('GET', '/api/invite', () => ({ code: INVITE_CODE || null, download_url: DOWNLOAD_URL }));

// Basic brute-force protection for the join endpoint (per client IP).
const joinAttempts = new Map();
function clientIp(req) {
  const fwd = TRUST_PROXY && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket.remoteAddress || '?';
}
// Only failed invite codes count, so a whole office behind one IP can still join.
function rateLimitJoin(req) {
  const t = now();
  const list = (joinAttempts.get(clientIp(req)) || []).filter((x) => t - x < 10 * 60_000);
  if (list.length >= 10) fail(429, 'Too many wrong invite codes. Try again in a few minutes.');
}
function noteFailedJoin(req) {
  const ip = clientIp(req);
  joinAttempts.set(ip, [...(joinAttempts.get(ip) || []), now()]);
}
setInterval(() => { const t = now(); for (const [k, v] of joinAttempts) if (v.every((x) => t - x > 10 * 60_000)) joinAttempts.delete(k); }, 60_000).unref();
const sameSecret = (a, b) => {
  const ha = crypto.createHash('sha256').update(String(a ?? '')).digest();
  const hb = crypto.createHash('sha256').update(String(b ?? '')).digest();
  return crypto.timingSafeEqual(ha, hb);
};

route('POST', '/api/join', ({ req, body }) => {
  rateLimitJoin(req);
  const name = str(body.name, 32, 'name', { required: true });
  if (!/^[\p{L}\p{N} ._-]+$/u.test(name)) fail(400, 'Name can contain letters, numbers, spaces, dots, dashes and underscores');
  if (INVITE_CODE && !sameSecret(String(body.invite || '').trim(), INVITE_CODE)) { noteFailedJoin(req); fail(403, 'Wrong invite code'); }
  const existing = q('SELECT * FROM users WHERE name = ? COLLATE NOCASE').get(name);
  if (existing) {
    // Small-team trust model: rejoining with the same name needs that user's recovery token.
    if (body.token && body.token === existing.token) return { user: publicUser(existing), token: existing.token };
    fail(409, 'That name is taken. Pick another, or sign in on the device you used before.');
  }
  const token = crypto.randomBytes(24).toString('hex');
  const color = COLORS[q('SELECT COUNT(*) c FROM users').get().c % COLORS.length];
  const id = q('INSERT INTO users (name, color, token, created_at) VALUES (?, ?, ?, ?)').run(name, color, token, now()).lastInsertRowid;
  const user = publicUser(q('SELECT * FROM users WHERE id = ?').get(id));
  broadcast('user.joined', { user });
  return { user, token };
}, { auth: false });

route('GET', '/api/me', ({ user }) => ({ user: publicUser(user) }));

// Everyone sees a changed profile straight away.
function profileChanged(id) {
  const me = publicUser(q('SELECT * FROM users WHERE id = ?').get(id));
  broadcast('user.updated', { user: me });
  return { user: me };
}
const onlyYou = (viaAi, what) => { if (viaAi) fail(403, `Only you can change your ${what}`); };
route('PATCH', '/api/me', ({ user, body, viaAi }) => {
  onlyYou(viaAi, 'profile');
  if (body.name === undefined && body.color === undefined) fail(400, 'Nothing to change');
  let { name, color } = user;
  if (body.name !== undefined) {
    name = str(body.name, 32, 'name', { required: true });
    if (!/^[\p{L}\p{N} ._-]+$/u.test(name)) fail(400, 'Name can contain letters, numbers, spaces, dots, dashes and underscores');
    const clash = q('SELECT id FROM users WHERE name = ? COLLATE NOCASE').get(name);
    if (clash && clash.id !== user.id) fail(409, 'That name is taken');
  }
  if (body.color !== undefined) { if (!COLORS.includes(body.color)) fail(400, 'Pick one of the colours'); color = body.color; }
  q('UPDATE users SET name = ?, color = ? WHERE id = ?').run(name, color, user.id);
  return profileChanged(user.id);
});
route('GET', '/api/me/account', ({ user }) => ({
  user: publicUser(user), colors: COLORS, joined_at: user.created_at, owner: user.id === q('SELECT MIN(id) AS id FROM users').get().id,
  iphones: q('SELECT COUNT(*) c FROM push_tokens WHERE user_id = ?').get(user.id).c,
}));
// Profile picture: the app sends a small square; the type is read from the bytes, not from what the sender claims.
const pictureType = (b) => (b.length > 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'image/jpeg'
  : b.length > 12 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'image/png'
  : b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : null);
route('PUT', '/api/me/photo', async ({ req, user, viaAi }) => {
  onlyYou(viaAi, 'photo');
  const buf = await readRaw(req, 500_000), mime = pictureType(buf);
  if (!mime) fail(400, 'That is not a picture Loft can use (JPEG, PNG or WebP)');
  const key = crypto.randomBytes(18).toString('base64url');
  q('INSERT INTO user_photos (user_id, key, mime, data) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET key = excluded.key, mime = excluded.mime, data = excluded.data').run(user.id, key, mime, buf);
  q('UPDATE users SET photo = ? WHERE id = ?').run(key, user.id);
  return profileChanged(user.id);
}, { raw: true });
route('DELETE', '/api/me/photo', ({ user, viaAi }) => {
  onlyYou(viaAi, 'photo');
  q('UPDATE users SET photo = NULL WHERE id = ?').run(user.id);
  q('DELETE FROM user_photos WHERE user_id = ?').run(user.id);
  return profileChanged(user.id);
});
// A new sign-in key: the old one stops working everywhere (other devices, iPhones, connected AIs).
// The app makes the key and saves it before asking, so a lost reply can never lock someone out.
// ---- "Catch me up" (the summary itself is written by the person's own AI, in the desktop app) ----
// Remembers when each person was last around, so a catch-up knows where to start. Never shown to anyone else.
db.exec(`CREATE TABLE IF NOT EXISTS visits (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_at INTEGER NOT NULL,
  away_from INTEGER
);`);
const AWAY_MS = 2 * 3600_000; // a shorter gap is a coffee break, not time away
function wasHere(user) {
  const t = now(), v = q('SELECT last_at, away_from FROM visits WHERE user_id = ?').get(user.id);
  const from = !v ? null : t - v.last_at >= AWAY_MS ? v.last_at : v.away_from;
  q('INSERT INTO visits (user_id, last_at, away_from) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET last_at = excluded.last_at, away_from = excluded.away_from').run(user.id, t, from);
  return from;
}
route('POST', '/api/me/here', ({ user, viaAi }) => { if (!viaAi) wasHere(user); return { ok: true }; });
// Keys for one job of the person's own AI. They stop working after ten minutes.
// A catch-up can only read. A scheduled task ("run") can do what the AI normally can, except set up or change schedules.
// Organizing a note ("note") can read, and change only that one note. An answer in a DM ("dm") can do what the AI normally can, and see that one DM.
const tempKeys = new Map(); // key -> { token, until, run, note, dm, version }
function tempKey(user, { run = false, note = null, dm = null } = {}) {
  for (const [k, r] of tempKeys) if (r.until < now()) tempKeys.delete(k);
  const key = `${run ? 'run' : note ? 'note' : dm ? 'dm' : 'read'}_${crypto.randomBytes(24).toString('base64url')}`;
  tempKeys.set(key, { token: user.token, until: now() + 10 * 60_000, run, note, dm, version: null }); // tied to the sign-in key, so replacing that ends this too
  return key;
}
route('POST', '/api/catchup', ({ user, viaAi }) => {
  if (viaAi) fail(403, 'Only you can start a catch-up, not an AI');
  return { away_from: wasHere(user), key: tempKey(user) };
});
route('POST', '/api/me/key', ({ user, body, viaAi }) => {
  onlyYou(viaAi, 'sign-in key');
  const key = String(body.key || '');
  if (!/^[0-9a-f]{48}$/.test(key) || new Set(key).size < 6) fail(400, 'Not a valid key');
  if (q('SELECT 1 FROM users WHERE token = ?').get(key)) fail(409, 'Try again with another key');
  q('UPDATE users SET token = ? WHERE id = ?').run(key, user.id);
  q('DELETE FROM push_tokens WHERE user_id = ?').run(user.id);
  q('DELETE FROM ai_clients WHERE user_id = ?').run(user.id);
  for (const [t, link] of uploadLinks) if (link.userId === user.id) uploadLinks.delete(t);
  sendToUser(user.id, 'signed.out');
  for (const c of [...clients]) if (c.userId === user.id) c.res.end();
  return { ok: true };
});
route('PUT', '/api/me/status', ({ user, body, viaAi }) => {
  if (viaAi) fail(403, 'Only you can change your status');
  const emoji = str(body.emoji, 16, 'emoji') || '', text = str(body.text, 60, 'text') || '';
  const until = (text || emoji) && body.until != null ? futureTime(body.until, 'until') : null;
  q('UPDATE users SET status_emoji = ?, status_text = ?, status_until = ?, status_quiet = ? WHERE id = ?').run(emoji, text, until, (text || emoji) && body.quiet === true ? 1 : 0, user.id);
  const me = publicUser(q('SELECT * FROM users WHERE id = ?').get(user.id));
  broadcast('user.updated', { user: me });
  return { user: me };
});
route('GET', '/api/users', () => ({ users: q('SELECT * FROM users ORDER BY name').all().map(publicUser), online: onlineIds() }));

// Topics
route('GET', '/api/topics', ({ user, viaAi }) => ({ topics: topicRows(user.id), ...(viaAi ? {} : { dms: dmRows(user.id), asks: asksFor(user.id) }) }));
route('POST', '/api/topics', ({ user, body }) => {
  const { name, parentId } = topicPlace({ ...body, name: str(body.name, 90, 'name', { required: true }) });
  const description = str(body.description, 300, 'description') || '';
  const id = q('INSERT INTO topics (name, description, parent_id, created_by, created_at) VALUES (?, ?, ?, ?, ?)').run(name, description, parentId, user.id, now()).lastInsertRowid;
  const topic = topicOut(id);
  broadcast('topic.changed', { topic });
  return { topic };
});
route('PATCH', '/api/topics/:topic', ({ params, body }) => {
  const t = resolveTopic(params.topic);
  const place = body.name != null || body.parent !== undefined ? topicPlace(body, t) : null;
  const description = body.description != null ? str(body.description, 300, 'description') : t.description;
  if (place) {
    q('UPDATE topics SET name = ?, parent_id = ? WHERE id = ?').run(place.name, place.parentId, t.id);
    q('UPDATE topics SET name = ? || substr(name, ?) WHERE parent_id = ?').run(place.name, t.name.length + 1, t.id); // its subtopics carry its name
  }
  q('UPDATE topics SET description = ? WHERE id = ?').run(description, t.id);
  if (body.archived != null && !!body.archived !== !!t.archived) {
    q('UPDATE topics SET archived = ? WHERE id = ? OR parent_id = ?').run(body.archived ? 1 : 0, t.id, t.id); // subtopics go along with it
    if (!body.archived) q('UPDATE topics SET archived = 0 WHERE id = (SELECT parent_id FROM topics WHERE id = ?)').run(t.id); // and one can't show without its topic
  }
  const topic = topicOut(t.id);
  broadcast('topic.changed', { topic });
  return { topic };
});

// Messages
route('GET', '/api/topics/:topic/messages', ({ params, query }) => {
  const t = resolveTopic(params.topic, { dm: true });
  const limit = Math.min(Math.max(Number(query.get('limit')) || 100, 1), 500);
  const before = Number(query.get('before')) || null;
  const since = parseSince(query.get('since'));
  const args = [t.id]; let where = 'm.topic_id = ? AND m.parent_id IS NULL';
  if (before) { where += ' AND m.id < ?'; args.push(before); }
  if (since) { where += ' AND (m.created_at >= ? OR EXISTS (SELECT 1 FROM messages r WHERE r.parent_id = m.id AND r.created_at >= ?))'; args.push(since, since); }
  const rows = q(`${MSG_SELECT} WHERE ${where} ORDER BY m.id DESC LIMIT ?`).all(...args, limit).reverse();
  const messages = hydrateMessages(rows);
  if (query.get('include_replies') === '1' && messages.length) {
    const ph = messages.map(() => '?').join(',');
    const reps = hydrateMessages(q(`${MSG_SELECT} WHERE m.parent_id IN (${ph}) ORDER BY m.id`).all(...messages.map((m) => m.id)));
    for (const m of messages) m.replies = reps.filter((r) => r.parent_id === m.id);
  }
  return { topic: topicOut(t.id), messages, has_more: rows.length === limit };
});

// Checks a message before it is stored, now or later. Returns the thread it belongs to and its files.
function checkMessage({ user, topic, parentRef, attachmentIds }) {
  const attach = attachmentIds.map((fid) => {
    const f = q('SELECT * FROM files WHERE id = ?').get(fid);
    if (!f || f.created_by !== user.id) fail(404, `File not found: ${fid}`);
    if (f.message_id) fail(400, `File ${fid} is already attached to a message`);
    return f;
  });
  let parentId = null;
  if (parentRef != null) {
    const p = q('SELECT id, topic_id, parent_id FROM messages WHERE id = ?').get(Number(parentRef));
    if (!p) fail(404, `Thread not found: ${parentRef}`);
    parentId = p.parent_id || p.id; // replying to a reply goes into the same thread
    if (p.topic_id !== topic.id) fail(400, 'That thread belongs to another topic');
  }
  return { attach, parentId };
}
function createMessage({ user, topic, parentId, text, urgent, attach, viaAi, agent, poll, live, shared, origin }) {
  const id = q('INSERT INTO messages (topic_id, parent_id, user_id, body, via_ai, agent, urgent, shared, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(topic.id, parentId, user.id, text, viaAi ? 1 : 0, agent, urgent ? 1 : 0, shared ? JSON.stringify(shared) : null, now()).lastInsertRowid;
  for (const f of attach) q('UPDATE files SET message_id = ? WHERE id = ?').run(id, f.id);
  if (poll) q('INSERT INTO polls (message_id, options, multi) VALUES (?, ?, ?)').run(id, JSON.stringify(poll.options), poll.multi ? 1 : 0);
  if (live) q('INSERT INTO live_messages (message_id, key, title, html, height, state) VALUES (?, ?, ?, ?, ?, ?)').run(id, crypto.randomBytes(24).toString('base64url'), live.title, live.html, live.height, JSON.stringify(live.state));
  const message = getMessage(id);
  broadcast('message.created', { message });
  if (parentId) broadcast('message.updated', { message: getMessage(parentId) });
  pushForMessage(message).catch((e) => console.error('[push]', e.message));
  if (topic.agent && !viaAi) askAgentIn(message, origin);
  return message;
}
const attachmentIdsOf = (body) => Array.isArray(body.attachment_ids) ? [...new Set(body.attachment_ids.map(Number))].slice(0, 10) : [];
// Which AI wrote it ("Claude", "Chat"), shown as "<name>'s Claude". Only AI posts can carry one.
const agentOf = (req, viaAi) => { const h = String(req.headers['x-loft-agent'] || '').trim(); return viaAi && /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,23}$/.test(h) ? h : null; };
function pollFrom(p) {
  if (p == null) return null;
  if (!Array.isArray(p.options)) fail(400, 'A poll needs a list of options');
  const options = p.options.map((o) => str(o, 120, 'option')).filter(Boolean);
  if (options.length < 2 || options.length > 10) fail(400, 'A poll needs 2 to 10 options');
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) fail(400, 'Two poll options are the same');
  return { options, multi: p.multi === true };
}
route('POST', '/api/topics/:topic/messages', ({ req, params, user, body, viaAi, origin }) => {
  const topic = resolveTopic(params.topic, { dm: true });
  const { attach, parentId } = checkMessage({ user, topic, parentRef: body.parent_id, attachmentIds: attachmentIdsOf(body) });
  const poll = pollFrom(body.poll);
  const live = liveFrom(body.live, viaAi);
  if (live && poll) fail(400, 'A living message cannot also be a poll');
  const text = str(body.body, 10000, 'body', { required: !live && (!attach.length || !!poll) }) || (live ? live.title : '');
  return { message: createMessage({ user, topic, parentId, text, urgent: body.urgent === true, attach, viaAi, agent: agentOf(req, viaAi), poll, live, origin }) };
});
route('POST', '/api/messages/:id/vote', ({ params, user, body, viaAi }) => {
  if (viaAi) fail(403, 'Only people can vote in a poll');
  const m = getMessage(params.id);
  if (!m.poll) fail(400, 'That message is not a poll');
  if (m.poll.closed) fail(400, 'This poll has ended');
  const i = body.option;
  if (!Number.isInteger(i) || !m.poll.options[i]) fail(400, 'No such option');
  const had = m.poll.options[i].votes.some((v) => v.id === user.id);
  if (had) q('DELETE FROM poll_votes WHERE message_id = ? AND user_id = ? AND option = ?').run(m.id, user.id, i);
  else {
    if (!m.poll.multi) q('DELETE FROM poll_votes WHERE message_id = ? AND user_id = ?').run(m.id, user.id);
    q('INSERT INTO poll_votes (message_id, user_id, option, created_at) VALUES (?, ?, ?, ?)').run(m.id, user.id, i, now());
  }
  const message = getMessage(m.id);
  broadcast('message.updated', { message });
  return { message };
});
route('POST', '/api/messages/:id/poll/close', ({ params, user, body }) => {
  const m = getMessage(params.id);
  if (!m.poll) fail(400, 'That message is not a poll');
  if (m.user.id !== user.id) fail(403, 'Only the person who started the poll can end it');
  q('UPDATE polls SET closed = ? WHERE message_id = ?').run(body.closed === false ? 0 : 1, m.id);
  const message = getMessage(m.id);
  broadcast('message.updated', { message });
  return { message };
});

// ---- Living messages: small live cards only an AI can make (see live.js). People use them; the server keeps what they enter. ----
const LIVE_STATE_MAX = 64_000, LIVE_MINE_MAX = 8_000;
const liveCode = (v) => { const html = str(v, LIVE_MAX, 'html', { required: true }), bad = liveProblem(html); if (bad) fail(400, bad); return html; };
const liveHeight = (v) => (v == null || v === 0 ? null : Number.isFinite(v) ? Math.round(Math.min(640, Math.max(60, v))) : fail(400, 'height must be a number of pixels'));
const liveKey = (k) => (typeof k === 'string' && k && k.length <= 64 && k !== '__proto__' ? k : fail(400, 'A key must be 1 to 64 characters'));
function liveValues(v) {
  if (v == null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) fail(400, 'state must be an object');
  Object.keys(v).forEach(liveKey); if (JSON.stringify(v).length > LIVE_STATE_MAX) fail(400, 'state is too big');
  return v;
}
function liveFrom(l, viaAi) {
  if (l == null) return null;
  if (!viaAi) fail(403, 'Only an AI can make a living message');
  return { title: str(l.title, 120, 'title', { required: true }), html: liveCode(l.html), height: liveHeight(l.height), state: liveValues(l.state) };
}
const liveRow = (id) => q('SELECT * FROM live_messages WHERE message_id = ?').get(getMessage(id).id) || fail(404, 'That message is not a living message');
const liveState = (l) => ({ seq: l.seq, state: JSON.parse(l.state), everyone: q(`SELECT p.mine, u.id, u.name, u.color FROM live_people p JOIN users u ON u.id = p.user_id WHERE p.message_id = ? ORDER BY u.name`)
  .all(l.message_id).map((p) => ({ id: p.id, name: p.name, color: p.color, mine: JSON.parse(p.mine) })) });
function liveChanged(id) { const l = liveRow(id), out = { id: l.message_id, topic_id: getMessage(id).topic_id, ...liveState(l) }; broadcast('live.changed', out); return out; }
route('GET', '/api/messages/:id/live', ({ params, query }) => {
  const l = liveRow(params.id);
  return { id: l.message_id, title: l.title, height: l.height, v: l.v, ...liveState(l), ...(query.get('html') ? { html: l.html } : {}) };
});
route('POST', '/api/messages/:id/live', ({ params, user, body, viaAi }) => {
  if (viaAi) fail(403, 'Only people can press things in a living message');
  const l = liveRow(params.id), op = { do: body.do, key: liveKey(body.key), value: body.value ?? null };
  if (!['set', 'add', 'push', 'mine'].includes(op.do)) fail(400, 'Unknown change');
  if (op.do === 'add' && !Number.isFinite(op.value)) fail(400, 'add needs a number');
  const had = q('SELECT mine FROM live_people WHERE message_id = ? AND user_id = ?').get(l.message_id, user.id);
  const state = JSON.parse(l.state), mine = had ? JSON.parse(had.mine) : {};
  applyOp(state, mine, op);
  const s = JSON.stringify(state), p = JSON.stringify(mine);
  if (s === l.state && p === (had ? had.mine : '{}')) return { id: l.message_id, ...liveState(l) }; // nothing new: nobody needs telling
  if (s.length > LIVE_STATE_MAX || p.length > LIVE_MINE_MAX) fail(400, 'This card is full');
  q('UPDATE live_messages SET state = ?, seq = seq + 1 WHERE message_id = ?').run(s, l.message_id);
  if (op.do === 'mine') q('INSERT INTO live_people (message_id, user_id, mine) VALUES (?, ?, ?) ON CONFLICT(message_id, user_id) DO UPDATE SET mine = excluded.mine').run(l.message_id, user.id, p);
  return liveChanged(l.message_id);
});
route('PATCH', '/api/messages/:id/live', ({ params, user, body, viaAi }) => {
  if (!viaAi) fail(403, 'Only an AI can change a living message');
  const m = getMessage(params.id), l = liveRow(params.id);
  if (m.user.id !== user.id) fail(403, 'You can only change living messages your own AI made');
  const title = body.title == null ? l.title : str(body.title, 120, 'title', { required: true }), html = body.html == null ? l.html : liveCode(body.html);
  const height = body.height === undefined ? l.height : liveHeight(body.height);
  const state = body.reset === true ? {} : JSON.parse(l.state);
  for (const [k, v] of Object.entries(liveValues(body.state))) applyOp(state, {}, { do: 'set', key: k, value: v });
  if (JSON.stringify(state).length > LIVE_STATE_MAX) fail(400, 'state is too big');
  const text = body.text == null ? (m.body === l.title ? title : m.body) : str(body.text, 10000, 'text') || title;
  if (body.reset === true) q('DELETE FROM live_people WHERE message_id = ?').run(m.id);
  q('UPDATE live_messages SET title = ?, html = ?, height = ?, state = ?, v = ?, seq = seq + 1 WHERE message_id = ?').run(title, html, height, JSON.stringify(state), l.v + (html !== l.html || height !== l.height ? 1 : 0), m.id);
  if (text !== m.body) q('UPDATE messages SET body = ? WHERE id = ?').run(text, m.id);
  liveChanged(m.id);
  const message = getMessage(m.id); broadcast('message.updated', { message, by_ai: true });
  return { message };
});
// The cards this person's own AI made lately, so it can change one instead of making it twice.
route('GET', '/api/me/live', ({ user }) => ({
  cards: q(`SELECT m.id, l.title, t.name topic_name, m.created_at FROM live_messages l JOIN messages m ON m.id = l.message_id JOIN topics t ON t.id = m.topic_id
    WHERE m.user_id = ? AND m.created_at > ? AND ${seenSql()} ORDER BY m.id DESC LIMIT 12`).all(user.id, now() - 30 * 86_400_000),
}));

// ---- Later: private reminders, and messages waiting to be sent ----
function futureTime(v, field) {
  const t = typeof v === 'number' ? v : Date.parse(v);
  if (!Number.isFinite(t)) fail(400, `${field} must be a date and time`);
  if (t <= now()) fail(400, 'That time has already passed');
  if (t > now() + 366 * 86_400_000) fail(400, 'Pick a time within the next year');
  return Math.round(t);
}
// A deleted message's id can be used again by a newer one, so a waiting reply also remembers when its thread began.
const threadStart = (id) => (q('SELECT created_at FROM messages WHERE id = ?').get(id) || {}).created_at ?? null;
const schedOut = (r) => {
  return { id: r.id, topic_id: r.topic_id, topic_name: q('SELECT name FROM topics WHERE id = ?').get(r.topic_id).name, parent_id: r.parent_id,
    body: r.body, urgent: !!r.urgent, attachments: JSON.parse(r.attachment_ids).length, via_ai: !!r.via_ai, send_at: r.send_at, error: r.error };
};
function laterFor(user) {
  const rows = q('SELECT * FROM reminders WHERE user_id = ? ORDER BY remind_at, id').all(user.id);
  const msgs = new Map(rows.length ? hydrateMessages(q(`${MSG_SELECT} WHERE m.id IN (${rows.map(() => '?').join(',')})`).all(...rows.map((r) => r.message_id))).map((m) => [m.id, m]) : []);
  const reminders = rows.filter((r) => msgs.has(r.message_id)).map((r) => ({ id: r.id, remind_at: r.remind_at, due: !!r.fired, message: msgs.get(r.message_id) }));
  return { reminders, scheduled: q('SELECT * FROM scheduled WHERE user_id = ? ORDER BY send_at, id').all(user.id).filter((r) => canSee(r.topic_id)).map(schedOut), due: reminders.filter((r) => r.due).length,
    schedules: q('SELECT * FROM schedules WHERE user_id = ? ORDER BY next_at IS NULL, next_at, id').all(user.id).map(planOut),
    talks: q("SELECT id, note_id FROM note_talks WHERE COALESCE(ai_user, user_id) = ? AND state = 'waiting' ORDER BY id").all(user.id) };
}
route('GET', '/api/later', ({ user }) => laterFor(user));
route('POST', '/api/reminders', ({ user, body }) => {
  const m = getMessage(body.message_id);
  const at = futureTime(body.at, 'at');
  q(`INSERT INTO reminders (user_id, message_id, remind_at, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, message_id) DO UPDATE SET remind_at = excluded.remind_at, fired = 0`).run(user.id, m.id, at, now());
  sendToUser(user.id, 'later.changed');
  return { reminder: { message_id: m.id, remind_at: at } };
});
route('DELETE', '/api/reminders/:id', ({ params, user }) => {
  if (!q('DELETE FROM reminders WHERE id = ? AND user_id = ?').run(Number(params.id), user.id).changes) fail(404, 'Reminder not found');
  sendToUser(user.id, 'later.changed');
  return { ok: true };
});
const mySched = (id, user) => {
  const r = q('SELECT * FROM scheduled WHERE id = ? AND user_id = ?').get(Number(id), user.id);
  return r && canSee(r.topic_id) ? r : fail(404, 'Scheduled message not found');
};
route('POST', '/api/topics/:topic/schedule', ({ req, params, user, body, viaAi }) => {
  const topic = resolveTopic(params.topic, { dm: true });
  const ids = attachmentIdsOf(body);
  const { parentId } = checkMessage({ user, topic, parentRef: body.parent_id, attachmentIds: ids });
  const text = str(body.body, 10000, 'body', { required: !ids.length }) || '';
  const at = futureTime(body.at, 'at');
  if (q('SELECT COUNT(*) c FROM scheduled WHERE user_id = ?').get(user.id).c >= 100) fail(400, 'You already have 100 messages waiting to be sent');
  const id = q('INSERT INTO scheduled (user_id, topic_id, parent_id, parent_at, body, urgent, attachment_ids, via_ai, agent, send_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(user.id, topic.id, parentId, parentId ? threadStart(parentId) : null, text, body.urgent === true ? 1 : 0, JSON.stringify(ids), viaAi ? 1 : 0, agentOf(req, viaAi), at, now()).lastInsertRowid;
  sendToUser(user.id, 'later.changed');
  return { scheduled: schedOut(mySched(id, user)) };
});
route('PATCH', '/api/scheduled/:id', ({ params, user, body }) => {
  const r = mySched(params.id, user);
  const text = body.body != null ? str(body.body, 10000, 'body', { required: r.attachment_ids === '[]' }) : r.body;
  const at = body.at != null ? futureTime(body.at, 'at') : r.send_at;
  q('UPDATE scheduled SET body = ?, send_at = ?, error = CASE WHEN ? THEN NULL ELSE error END WHERE id = ?').run(text, at, body.at != null ? 1 : 0, r.id);
  sendToUser(user.id, 'later.changed');
  return { scheduled: schedOut(mySched(r.id, user)) };
});
route('DELETE', '/api/scheduled/:id', ({ params, user }) => {
  const r = mySched(params.id, user);
  q('DELETE FROM scheduled WHERE id = ?').run(r.id);
  sendToUser(user.id, 'later.changed');
  return { ok: true };
});
// Posts a waiting message. It leaves the queue in the same transaction, so it can never go out twice.
function sendScheduled(r) {
  const user = q('SELECT * FROM users WHERE id = ?').get(r.user_id);
  const topic = q('SELECT * FROM topics WHERE id = ?').get(r.topic_id);
  if (r.parent_id && threadStart(r.parent_id) !== r.parent_at) fail(404, 'the thread was deleted');
  const { attach, parentId } = checkMessage({ user, topic, parentRef: r.parent_id, attachmentIds: JSON.parse(r.attachment_ids) });
  db.exec('BEGIN');
  let message;
  try {
    q('DELETE FROM scheduled WHERE id = ?').run(r.id);
    message = createMessage({ user, topic, parentId, text: r.body, urgent: !!r.urgent, attach, viaAi: !!r.via_ai, agent: r.agent });
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  sendToUser(user.id, 'later.changed');
  return message;
}
route('POST', '/api/scheduled/:id/send', ({ params, user }) => ({ message: sendScheduled(mySched(params.id, user)) }));
// ---- Schedules ("plans" in the app): things that happen by themselves, once or again and again. Private to the person who made them ----
// remind = a private reminder, post = a message in a topic, ask = a task for their own AI. The server does the first two.
// An "ask" waits until the Loft desktop app on their computer picks it up, because that is where their AI is signed in.
const PLAN_KINDS = ['remind', 'post', 'ask'], PLAN_AGENTS = { claude: 'Claude', chat: 'Chat' };
const CLAIM_MS = 10 * 60_000; // how long the desktop app has to finish before the task is offered again
const planOut = (r) => ({ id: r.id, kind: r.kind, text: r.text, topic_id: r.topic_id, topic_name: r.topic_id ? q('SELECT name FROM topics WHERE id = ?').get(r.topic_id).name : null, agent: r.agent, made_by: r.made_by,
  repeat: r.repeat, date: r.date, days: r.days, dom: r.dom, time: r.time, tz: r.tz, next_at: r.next_at, paused: !!r.paused, waiting: r.waiting_at, running: !!r.claimed_at, ready_at: r.ready_at, result: r.result, last_at: r.last_at, error: r.error });
const myPlan = (id, user) => q('SELECT * FROM schedules WHERE id = ? AND user_id = ?').get(Number(id), user.id) || fail(404, 'Plan not found');
function planFrom(body, old = {}, viaAgent = null) {
  const kind = body.kind ?? old.kind;
  if (!PLAN_KINDS.includes(kind)) fail(400, 'kind must be remind, post or ask');
  const text = body.text != null || !old.id ? str(body.text, 4000, 'text', { required: true }) : old.text;
  const topic = kind === 'remind' ? null : body.topic !== undefined ? resolveTopic(body.topic, { optional: true }) : old.topic_id ? { id: old.topic_id } : null;
  if (kind === 'post' && !topic) fail(400, 'Pick a topic to post in');
  const agent = kind === 'ask' ? body.agent ?? old.agent ?? (viaAgent === 'Chat' ? 'chat' : 'claude') : null;
  if (agent && !Object.hasOwn(PLAN_AGENTS, agent)) fail(400, 'agent must be claude or chat');
  const p = { kind, text, topic_id: topic ? topic.id : null, agent, repeat: body.repeat ?? old.repeat, date: null, days: null, dom: null, time: body.time ?? old.time, tz: body.tz ?? old.tz };
  if (!isTime(p.time)) fail(400, 'time must look like 09:30');
  if (!validTz(p.tz)) fail(400, 'tz must be a timezone like America/New_York');
  if (p.repeat === 'once') {
    p.date = body.date ?? old.date;
    if (!isDate(p.date)) fail(400, 'Pick a date');
  } else if (p.repeat === 'days') {
    p.days = [...new Set(String(body.days ?? old.days ?? ''))].sort().join('');
    if (!/^[0-6]{1,7}$/.test(p.days)) fail(400, 'Pick at least one day');
  } else if (p.repeat === 'month') {
    p.dom = Number(body.dom ?? old.dom);
    if (!Number.isInteger(p.dom) || p.dom < 1 || p.dom > 31) fail(400, 'Pick a day of the month');
  } else fail(400, 'repeat must be once, days or month');
  return p;
}
const PLAN_COLS = ['kind', 'text', 'topic_id', 'agent', 'repeat', 'date', 'days', 'dom', 'time', 'tz'];
const firstRun = (p) => { const at = nextRun(p, now()); return p.repeat === 'once' ? futureTime(at ?? 0, 'date') : at; };
// When an AI sets something up, its person hears about it right away.
const planChanged = (user, r, viaAi, what) => { sendToUser(user.id, 'later.changed'); if (viaAi) sendToUser(user.id, 'schedule.by_ai', { what, text: r.text.slice(0, 80) }); };
route('POST', '/api/schedules', ({ req, user, body, viaAi }) => {
  const by = viaAi ? agentOf(req, viaAi) || 'AI' : null, p = planFrom(body, {}, by), at = firstRun(p);
  if (q('SELECT COUNT(*) c FROM schedules WHERE user_id = ?').get(user.id).c >= 50) fail(400, 'You already have 50 plans. Delete one first');
  const id = q(`INSERT INTO schedules (user_id, made_by, next_at, created_at, ${PLAN_COLS.join(', ')}) VALUES (?, ?, ?, ?, ${PLAN_COLS.map(() => '?').join(', ')})`)
    .run(user.id, by, at, now(), ...PLAN_COLS.map((c) => p[c])).lastInsertRowid;
  const r = myPlan(id, user); planChanged(user, r, viaAi, 'added');
  return { schedule: planOut(r) };
});
route('PATCH', '/api/schedules/:id', ({ req, params, user, body, viaAi }) => {
  const old = myPlan(params.id, user), p = planFrom(body, old), paused = body.paused != null ? body.paused === true : !!old.paused;
  const moved = ['repeat', 'date', 'days', 'dom', 'time', 'tz'].some((c) => p[c] !== old[c]) || (old.paused && !paused);
  const at = paused ? null : moved ? firstRun(p) : old.next_at;
  // A message goes out under the name of whoever last wrote it: the person or their AI.
  const by = p.text === old.text ? old.made_by : viaAi ? agentOf(req, viaAi) || 'AI' : null;
  q(`UPDATE schedules SET ${PLAN_COLS.map((c) => `${c} = ?`).join(', ')}, made_by = ?, paused = ?, next_at = ?, error = NULL WHERE id = ?`).run(...PLAN_COLS.map((c) => p[c]), by, paused ? 1 : 0, at, old.id);
  if (paused || p.kind !== 'ask') q('UPDATE schedules SET waiting_at = NULL, claimed_at = NULL, claim_key = NULL WHERE id = ?').run(old.id);
  const r = myPlan(old.id, user); planChanged(user, r, viaAi, 'changed');
  return { schedule: planOut(r) };
});
route('DELETE', '/api/schedules/:id', ({ params, user, viaAi }) => {
  const r = myPlan(params.id, user);
  q('DELETE FROM schedules WHERE id = ?').run(r.id);
  planChanged(user, r, viaAi, 'deleted');
  return { ok: true };
});
// "Done" on a reminder or a private answer.
route('POST', '/api/schedules/:id/seen', ({ params, user }) => {
  const r = myPlan(params.id, user);
  if (r.repeat === 'once' && !r.next_at && !r.waiting_at) q('DELETE FROM schedules WHERE id = ?').run(r.id);
  else q('UPDATE schedules SET ready_at = NULL, result = NULL WHERE id = ?').run(r.id);
  sendToUser(user.id, 'later.changed');
  return { ok: true };
});
// Something for this person only: show it on every device they have.
function planReady(r, title, body) {
  sendToUser(r.user_id, 'later.changed');
  sendToUser(r.user_id, 'schedule.due', { id: r.id, title, body });
  if (apns.configured) pushTo(r.user_id, { aps: { alert: { title, body: pushText(body).slice(0, 160) }, sound: 'default', 'thread-id': 'reminders' }, url: '#/later' }).catch((e) => console.error('[push]', e.message));
}
// Posts to the topic and moves the schedule on in one step, so nothing can go out twice.
function planPost(r, text, { viaAi, agent, next }) {
  const user = q('SELECT * FROM users WHERE id = ?').get(r.user_id), topic = q('SELECT * FROM topics WHERE id = ?').get(r.topic_id);
  db.exec('BEGIN');
  let message;
  try {
    if (r.repeat === 'once') q('DELETE FROM schedules WHERE id = ?').run(r.id);
    else q('UPDATE schedules SET next_at = ?, last_at = ?, error = NULL, waiting_at = NULL, claimed_at = NULL, claim_key = NULL WHERE id = ?').run(next, now(), r.id);
    message = createMessage({ user, topic, parentId: null, text, urgent: false, attach: [], viaAi, agent });
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  sendToUser(r.user_id, 'later.changed');
  return message;
}
function firePlan(r, next) {
  const t = now();
  if (r.kind === 'post') return planPost(r, r.text, { viaAi: !!r.made_by, agent: r.made_by === 'AI' ? null : r.made_by, next });
  if (r.kind === 'remind') {
    q('UPDATE schedules SET next_at = ?, last_at = ?, ready_at = ?, error = NULL WHERE id = ?').run(next, t, t, r.id);
    return planReady(r, '⏰ Reminder', r.text);
  }
  // If the computer was off for several rounds, the task still runs only once.
  q('UPDATE schedules SET next_at = ?, waiting_at = COALESCE(waiting_at, ?), tries = 0, error = NULL WHERE id = ?').run(next, t, r.id);
  sendToUser(r.user_id, 'later.changed');
}
route('POST', '/api/schedules/:id/run', ({ params, user, viaAi }) => {
  if (viaAi) fail(403, 'Only you can do this, not an AI');
  const r = myPlan(params.id, user);
  if (r.waiting_at) fail(400, r.claimed_at ? 'It is already running' : 'It is already waiting for Loft on your computer');
  firePlan(r, r.repeat === 'once' ? null : r.next_at);
  return { ok: true };
});
// The desktop app takes a waiting task. Only one window or computer can get it, with a key that works until the time is up.
route('POST', '/api/schedules/:id/claim', ({ params, user, viaAi }) => {
  if (viaAi) fail(403, 'Only you can do this, not an AI');
  const r = myPlan(params.id, user);
  if (!r.waiting_at || r.claimed_at) return { claimed: false };
  const key = tempKey(user, { run: true });
  q('UPDATE schedules SET claimed_at = ?, claim_key = ?, tries = tries + 1 WHERE id = ?').run(now(), key, r.id);
  sendToUser(user.id, 'later.changed');
  return { claimed: true, key, schedule: planOut(myPlan(r.id, user)) };
});
route('POST', '/api/schedules/:id/done', ({ params, user, body, viaAi }) => {
  if (viaAi) fail(403, 'Only you can do this, not an AI');
  const r = myPlan(params.id, user);
  if (!r.claim_key || body.key !== r.claim_key) return { ok: false }; // paused, or taken over after it ran out of time
  tempKeys.delete(r.claim_key);
  const label = PLAN_AGENTS[r.agent], text = String(body.text || '').trim().slice(0, 9000), error = body.error ? String(body.error).slice(0, 400) : null;
  if (!error && text && r.topic_id) return { ok: true, message: planPost(r, text, { viaAi: true, agent: label, next: r.next_at }) };
  const once = r.repeat === 'once' && !r.next_at;
  if (!error && !text && once && r.topic_id) q('DELETE FROM schedules WHERE id = ?').run(r.id); // it did the work without anything to say
  else {
    const result = error ? r.result : text || (once ? 'Done. Nothing to report.' : null);
    q('UPDATE schedules SET waiting_at = NULL, claimed_at = NULL, claim_key = NULL, last_at = ?, error = ?, result = ?, ready_at = ? WHERE id = ?').run(now(), error, result, error || !result ? r.ready_at : now(), r.id);
    if (!error && result) planReady(r, `✦ ${label}: ${r.text.split('\n')[0].slice(0, 60)}`, result);
  }
  sendToUser(user.id, 'later.changed');
  return { ok: true };
});
function runSchedules() {
  for (const r of q('SELECT * FROM schedules WHERE next_at <= ? ORDER BY next_at, id').all(now())) {
    const next = r.repeat === 'once' ? null : nextRun(r, now());
    try { firePlan(r, next); } catch (e) {
      console.error('[schedules] could not run', r.id, e.message);
      q('UPDATE schedules SET next_at = ?, error = ? WHERE id = ?').run(next, e instanceof HttpError ? e.message : 'Something went wrong', r.id);
      sendToUser(r.user_id, 'later.changed');
    }
  }
  for (const r of q('SELECT * FROM schedules WHERE claimed_at < ?').all(now() - CLAIM_MS)) { // the app was closed halfway: offer it again, twice at most
    if (r.tries < 3) q('UPDATE schedules SET claimed_at = NULL, claim_key = NULL WHERE id = ?').run(r.id);
    else q('UPDATE schedules SET waiting_at = NULL, claimed_at = NULL, claim_key = NULL, error = ? WHERE id = ?').run(`${PLAN_AGENTS[r.agent]} did not finish. Press Run now to try again`, r.id);
    sendToUser(r.user_id, 'later.changed');
  }
}
function runLater() {
  for (const r of q('SELECT * FROM scheduled WHERE send_at <= ? AND error IS NULL ORDER BY send_at, id').all(now())) {
    try { sendScheduled(r); } catch (e) {
      console.error('[later] could not send', r.id, e.message);
      q('UPDATE scheduled SET error = ? WHERE id = ?').run(e instanceof HttpError ? e.message : 'Something went wrong', r.id);
      sendToUser(r.user_id, 'later.changed');
    }
  }
  for (const r of q('SELECT * FROM reminders WHERE fired = 0 AND remind_at <= ? ORDER BY remind_at, id').all(now())) {
    q('UPDATE reminders SET fired = 1 WHERE id = ?').run(r.id);
    const message = getMessage(r.message_id);
    sendToUser(r.user_id, 'reminder.due', { reminder: { id: r.id, message } });
    if (apns.configured) pushTo(r.user_id, {
      aps: { alert: { title: '⏰ Reminder', subtitle: `${message.agent ? `${message.user.name}'s ${message.agent}` : message.user.name} ${placeFor(message, r.user_id)}`, body: pushText(messageText(message)).slice(0, 160) || 'A message you saved for later' }, sound: 'default', 'thread-id': 'reminders' },
      url: `#/m/${message.id}`,
    }).catch((e) => console.error('[push]', e.message));
  }
}
setInterval(() => { for (const run of [runLater, runSchedules, runTalks, runAsks]) try { run(); } catch (e) { console.error('[later]', e); } }, 5000).unref();

route('GET', '/api/messages/:id', ({ params }) => ({ message: getMessage(params.id) }));
route('GET', '/api/messages/:id/thread', ({ params }) => {
  const m = getMessage(params.id);
  const root = m.parent_id ? getMessage(m.parent_id) : m;
  const replies = hydrateMessages(q(`${MSG_SELECT} WHERE m.parent_id = ? ORDER BY m.id`).all(root.id));
  return { root, replies };
});
route('PATCH', '/api/messages/:id', ({ params, user, body, viaAi }) => {
  const m = getMessage(params.id);
  if (body.body != null) {
    if (m.user.id !== user.id) fail(403, 'You can only edit your own messages');
    if (viaAi && !m.via_ai) fail(403, 'An AI can only change messages an AI wrote. This one was typed by a person');
    if (viaAi && m.live) fail(400, 'That is a living message: use update_live_message');
    q('UPDATE messages SET body = ?, edited_at = ? WHERE id = ?').run(str(body.body, 10000, 'body', { required: true }), now(), m.id);
  }
  if (body.pinned != null) q('UPDATE messages SET pinned = ? WHERE id = ?').run(body.pinned ? 1 : 0, m.id);
  const message = getMessage(m.id);
  broadcast('message.updated', { message, by_ai: viaAi && body.body != null });
  return { message };
});
route('DELETE', '/api/messages/:id', ({ params, user }) => {
  const m = getMessage(params.id);
  if (m.user.id !== user.id) fail(403, 'You can only delete your own messages');
  const gone = q('SELECT id, key FROM files WHERE message_id IN (SELECT id FROM messages WHERE id = ? OR parent_id = ?)').all(m.id, m.id);
  q('DELETE FROM messages WHERE id = ?').run(m.id);
  for (const f of gone) removeFile(f);
  broadcast('message.deleted', { id: m.id, topic_id: m.topic_id, parent_id: m.parent_id });
  if (m.parent_id) broadcast('message.updated', { message: getMessage(m.parent_id) });
  return { ok: true };
});
route('POST', '/api/messages/:id/reactions', ({ req, params, user, body, viaAi }) => {
  const m = getMessage(params.id);
  const emoji = str(body.emoji, 16, 'emoji', { required: true });
  const had = q('SELECT 1 FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').get(m.id, user.id, emoji);
  if (viaAi) { // an AI adds (or removes) on purpose; it never flips a reaction by accident
    const agentHdr = String(req.headers['x-loft-agent'] || '').trim();
    const agent = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,23}$/.test(agentHdr) ? agentHdr : null;
    if (body.remove === true) q('DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').run(m.id, user.id, emoji);
    else if (!had) q('INSERT INTO reactions (message_id, user_id, emoji, agent, created_at) VALUES (?, ?, ?, ?, ?)').run(m.id, user.id, emoji, agent, now());
  } else if (had) q('DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').run(m.id, user.id, emoji);
  else q('INSERT INTO reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)').run(m.id, user.id, emoji, now());
  const message = getMessage(m.id);
  broadcast('message.updated', { message });
  return { message };
});
route('POST', '/api/topics/:topic/read', ({ params, user, body }) => {
  const t = resolveTopic(params.topic, { dm: true });
  const last = Number(body.last_id) || q('SELECT COALESCE(MAX(id),0) m FROM messages WHERE topic_id = ?').get(t.id).m;
  q(`INSERT INTO reads (user_id, topic_id, last_read_id) VALUES (?, ?, ?)
     ON CONFLICT(user_id, topic_id) DO UPDATE SET last_read_id = MAX(last_read_id, excluded.last_read_id)`).run(user.id, t.id, last);
  return { ok: true };
});
// ---- Direct messages ----
// With a teammate, or with your own Claude or Chat. Opening one makes it; nobody hears about it until something is written.
route('POST', '/api/dms', ({ user, body, viaAi }) => {
  notAi(viaAi);
  const agent = body.agent != null ? (Object.hasOwn(PLAN_AGENTS, body.agent) ? body.agent : fail(400, 'agent must be claude or chat')) : null;
  const other = agent ? null : q('SELECT id FROM users WHERE id = ?').get(Number(body.user)) || fail(404, 'There is no such person here');
  if (other && other.id === user.id) fail(400, 'You can’t write to yourself here');
  const people = other ? [user.id, other.id].sort((a, b) => a - b) : [user.id];
  const name = `dm:${people.join(':')}${agent ? `:${agent}` : ''}`; // no topic can be called this
  if (!q('SELECT 1 FROM topics WHERE name = ?').get(name)) {
    db.exec('BEGIN');
    try {
      const id = q("INSERT INTO topics (name, kind, agent, created_by, created_at) VALUES (?, 'dm', ?, ?, ?)").run(name, agent, user.id, now()).lastInsertRowid;
      for (const p of people) q('INSERT INTO topic_members (topic_id, user_id) VALUES (?, ?)').run(id, p);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  return { dm: dmRows(user.id).find((d) => d.name === name) };
});
// Adds one direct message to a topic or subtopic, as it was: who wrote it, when, and its files, card or poll. The original stays private.
route('POST', '/api/messages/:id/share', ({ params, user, body, viaAi }) => {
  notAi(viaAi);
  const m = getMessage(params.id), topic = resolveTopic(body.topic), text = str(body.comment, 10000, 'comment') || '';
  if (!membersOf(m.topic_id)) fail(400, 'Only a direct message can be added to a topic');
  const attach = q('SELECT * FROM files WHERE message_id = ? ORDER BY id').all(m.id).filter((f) => fs.existsSync(filePath(f))).map((f) => {
    const copy = { ...f, key: crypto.randomBytes(18).toString('base64url') };
    fs.copyFileSync(filePath(f), filePath(copy));
    return { id: q('INSERT INTO files (key, filename, size, pages, mime, w, h, text, created_by, via_ai, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(copy.key, f.filename, f.size, f.pages, f.mime, f.w, f.h, f.text, user.id, f.via_ai, now()).lastInsertRowid };
  });
  const card = m.live && liveRow(m.id);
  return { message: createMessage({ user, topic, parentId: null, text, urgent: false, attach, viaAi: false, agent: null,
    poll: m.poll && { options: m.poll.options.map((o) => o.text), multi: m.poll.multi }, live: card && { title: card.title, html: card.html, height: card.height, state: JSON.parse(card.state) },
    shared: { user_id: m.user.id, agent: m.agent, via_ai: m.via_ai, body: m.body, created_at: m.created_at, topic_id: m.topic_id, message_id: m.id } }) };
});
// What you write to your own AI waits until the Loft desktop app on your computer picks it up, because that is where the AI is signed in.
// Everything waiting in one conversation (the chat itself, or one thread) gets one answer.
const asksFor = (userId) => q(`SELECT topic_id, parent_id, SUM(state = 'waiting') AS waiting, SUM(state = 'working') AS working, MAX(CASE WHEN state = 'failed' THEN error END) AS error
  FROM agent_asks WHERE user_id = ? GROUP BY topic_id, parent_id`).all(userId);
const asksChanged = (userId) => sendToUser(userId, 'asks.changed', { asks: asksFor(userId) });
function askAgentIn(m, origin) {
  q("DELETE FROM agent_asks WHERE topic_id = ? AND parent_id IS ? AND state = 'failed'").run(m.topic_id, m.parent_id); // it reads those with the rest of the chat
  q('INSERT INTO agent_asks (message_id, topic_id, parent_id, user_id, origin, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(m.id, m.topic_id, m.parent_id, m.user.id, origin || null, now());
  asksChanged(m.user.id);
}
const agentDm = (ref) => { const t = resolveTopic(ref, { dm: true }); return t.agent ? t : fail(400, 'That is not a chat with your AI'); };
route('POST', '/api/topics/:topic/claim', ({ params, user, body, viaAi }) => {
  notAi(viaAi);
  const t = agentDm(params.topic), parent = Number(body.parent_id) || null;
  const rows = q('SELECT * FROM agent_asks WHERE topic_id = ? AND parent_id IS ? ORDER BY message_id').all(t.id, parent);
  const waiting = rows.filter((r) => r.state === 'waiting');
  if (!waiting.length || rows.some((r) => r.state === 'working')) return { claimed: false }; // another window or computer has it
  const key = tempKey(user, { dm: t.id });
  for (const r of waiting) q("UPDATE agent_asks SET state = 'working', claimed_at = ?, claim_key = ?, tries = tries + 1 WHERE message_id = ?").run(now(), key, r.message_id);
  asksChanged(user.id);
  const first = waiting[0].message_id, last = waiting[waiting.length - 1].message_id;
  const all = hydrateMessages(q(`${MSG_SELECT} WHERE m.topic_id = ? AND ${parent ? '(m.id = ? OR m.parent_id = ?)' : 'm.parent_id IS NULL'} ORDER BY m.id DESC LIMIT 30`).all(t.id, ...(parent ? [parent, parent] : []))).reverse();
  return { claimed: true, key, message_id: last, parent_id: parent, chat: t.name, prompt: dmPrompt({ name: user.name, label: PLAN_AGENTS[t.agent], chat: t.name, parent, before: all.filter((m) => m.id < first || m.agent), fresh: all.filter((m) => m.id >= first && !m.agent) }) };
});
route('POST', '/api/topics/:topic/answer', ({ params, user, body, viaAi, origin }) => {
  notAi(viaAi);
  const t = agentDm(params.topic), rows = body.key ? q("SELECT * FROM agent_asks WHERE topic_id = ? AND claim_key = ? AND state = 'working'").all(t.id, String(body.key)) : [];
  if (!rows.length) return { message: null }; // deleted, or taken over after it ran out of time
  tempKeys.delete(String(body.key));
  const text = String(body.text || '').trim().slice(0, 9000), error = body.error ? String(body.error).slice(0, 400) : null, label = PLAN_AGENTS[t.agent];
  if (error) q("UPDATE agent_asks SET state = 'failed', error = ?, claimed_at = NULL, claim_key = NULL WHERE claim_key = ?").run(error, String(body.key));
  else q('DELETE FROM agent_asks WHERE claim_key = ?').run(String(body.key));
  const message = !error && text ? createMessage({ user, topic: t, parentId: rows[0].parent_id, text, urgent: false, attach: [], viaAi: true, agent: label }) : null;
  asksChanged(user.id);
  // Asked from somewhere else, like the phone: tell them there that the answer is in.
  if (message && apns.configured && !statusOf(user)?.quiet && rows.some((r) => !r.origin || r.origin !== origin)) {
    pushTo(user.id, { aps: { alert: { title: label, body: pushText(text).slice(0, 160) }, sound: 'default', 'thread-id': `topic-${t.id}` }, url: `#/m/${message.id}` }).catch((e) => console.error('[push]', e.message));
  }
  return { message };
});
route('POST', '/api/topics/:topic/retry', ({ params, user, viaAi }) => {
  notAi(viaAi);
  q("UPDATE agent_asks SET state = 'waiting', tries = 0, error = NULL WHERE topic_id = ? AND state = 'failed'").run(agentDm(params.topic).id);
  asksChanged(user.id);
  return { ok: true };
});
// "@claude" in a DM with a teammate: a key with which your AI can see this one DM while it answers.
route('POST', '/api/topics/:topic/key', ({ params, user, viaAi }) => {
  notAi(viaAi);
  const t = resolveTopic(params.topic, { dm: true });
  if (!membersOf(t.id)) fail(400, 'Only a direct message needs this');
  return { key: tempKey(user, { dm: t.id }) };
});
// "@claude" anywhere else: every open page of yours sees it, and the first one to take the message is the only one that replies.
route('POST', '/api/messages/:id/take', ({ params, user, viaAi }) => {
  notAi(viaAi);
  const m = getMessage(params.id);
  if (m.user.id !== user.id) fail(403, 'Only your own messages can start your AI');
  return { taken: q('INSERT OR IGNORE INTO agent_takes (message_id) VALUES (?)').run(m.id).changes === 1 };
});
function runAsks() {
  for (const { user_id: id } of q("SELECT DISTINCT user_id FROM agent_asks WHERE state = 'working' AND claimed_at < ?").all(now() - CLAIM_MS)) { // the app was closed halfway: offer it once more
    q("UPDATE agent_asks SET state = CASE WHEN tries < 2 THEN 'waiting' ELSE 'failed' END, error = CASE WHEN tries < 2 THEN NULL ELSE 'It did not finish' END, claimed_at = NULL, claim_key = NULL WHERE user_id = ? AND state = 'working' AND claimed_at < ?").run(id, now() - CLAIM_MS);
    asksChanged(id);
  }
}

// ---- iPhone push notifications (APNs) ----
const apns = createApns(process.env, { host: { origin: process.env.APNS_ORIGIN } }); // APNS_ORIGIN is for tests only
const pushText = (s) => String(s || '').replace(/```[\s\S]*?```/g, ' code ').replace(/[*_`>#~]/g, '').replace(/\s+/g, ' ').trim();
async function pushTo(userId, payload) {
  const rows = q('SELECT token, env FROM push_tokens WHERE user_id = ?').all(userId);
  let sent = 0;
  for (const r of rows) {
    const res = await apns.send(r.token, payload, { sandbox: r.env === 'sandbox' });
    if (res.ok) sent++; else if (apns.dead(res)) q('DELETE FROM push_tokens WHERE token = ?').run(r.token);
    else console.error('[push] failed', res.status, res.reason);
  }
  return sent;
}
// Who hears about a new message: people it mentions (@name, @everyone), everyone already in the thread it replies to, and in a DM always the other person.
async function pushForMessage(m) {
  if (!apns.configured || !q('SELECT 1 FROM push_tokens LIMIT 1').get()) return;
  const inThread = m.parent_id ? new Set(q('SELECT DISTINCT user_id FROM messages WHERE id = ? OR parent_id = ?').all(m.parent_id, m.parent_id).map((r) => r.user_id)) : new Set();
  const people = membersOf(m.topic_id), body = pushText(messageText(m)) || (m.attachments && m.attachments.length ? `📎 ${m.attachments[0].filename}` : '');
  const who = m.agent ? `${m.user.name}'s ${m.agent}` : m.user.name;
  for (const u of q('SELECT * FROM users WHERE id != ? AND id IN (SELECT user_id FROM push_tokens)').all(m.user.id)) {
    if (people && !people.includes(u.id)) continue; // not in this DM, whatever it says
    const mentioned = !people && mentionRe(u).test(m.body || '');
    if (!mentioned && !people && !inThread.has(u.id)) continue;
    if (statusOf(u)?.quiet && !m.urgent) continue; // they paused notifications; only urgent messages get through
    await pushTo(u.id, {
      aps: { alert: { title: people ? who : `${who} in #${m.topic_name}${m.parent_id ? ' · thread' : ''}`, subtitle: mentioned ? 'Mentioned you' : people && m.parent_id ? 'In a thread' : undefined, body: body.slice(0, 160) || 'New message' },
        sound: 'default', badge: computeNew(u).length, 'thread-id': `topic-${m.topic_id}` },
      url: `#/m/${m.id}`,
    });
  }
}
route('POST', '/api/push/register', ({ user, body, viaAi }) => {
  if (viaAi) fail(403, 'Only the app can register for push');
  const token = String(body.token || '').toLowerCase();
  if (!/^[0-9a-f]{32,200}$/.test(token)) fail(400, 'Not a valid device token');
  q(`INSERT INTO push_tokens (token, user_id, env, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, env = excluded.env`).run(token, user.id, body.env === 'sandbox' ? 'sandbox' : 'production', now());
  return { ok: true, configured: apns.configured };
});
route('POST', '/api/push/unregister', ({ user, body }) => {
  q('DELETE FROM push_tokens WHERE token = ? AND user_id = ?').run(String(body.token || '').toLowerCase(), user.id);
  return { ok: true };
});
route('GET', '/api/push/status', ({ user }) => ({ configured: apns.configured, devices: q('SELECT COUNT(*) c FROM push_tokens WHERE user_id = ?').get(user.id).c }));
route('POST', '/api/push/test', async ({ user, viaAi }) => {
  if (viaAi) fail(403, 'Only you can send yourself a test');
  if (!apns.configured) fail(503, 'Push is not set up on this server yet (the Apple key is missing)');
  const sent = await pushTo(user.id, { aps: { alert: { title: 'Loft', body: 'Push notifications are working 🎉' }, sound: 'default' } });
  if (!sent) fail(404, 'No iPhone is registered yet. Open the Loft iPhone app, allow notifications, then try again.');
  return { ok: true, sent };
});

// ---- "New": threads and mentions you have missed ----
const NEW_WINDOW = 30 * 86_400_000;
function mentionRe(user) {
  const n = user.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\w])@(${n}|everyone|channel|here)(?![\\w])`, 'i');
}
// One item per thread (or top-level message) with something you have not seen:
// replies in threads you are part of, and any message that mentions you.
function computeNew(user) {
  const cleared = (q('SELECT cleared_id c FROM new_state WHERE user_id = ?').get(user.id) || {}).c || 0;
  const re = mentionRe(user);
  const dms = dmRows(user.id).filter((d) => !d.agent), mine = new Set(dms.map((d) => d.id));
  const rows = q(`SELECT m.id, m.topic_id, m.parent_id, m.user_id, m.body FROM messages m JOIN topics t ON t.id = m.topic_id
    WHERE t.archived = 0 AND m.created_at >= ? AND (t.kind = 'topic' OR (m.parent_id IS NOT NULL AND t.id IN (${[...mine].join(',')}))) ORDER BY m.id`).all(now() - NEW_WINDOW);
  const topicRead = new Map(q('SELECT topic_id, last_read_id FROM reads WHERE user_id = ?').all(user.id).map((r) => [r.topic_id, r.last_read_id]));
  const threadRead = new Map(q('SELECT root_id, last_read_id FROM thread_reads WHERE user_id = ?').all(user.id).map((r) => [r.root_id, r.last_read_id]));
  const groups = new Map();
  for (const m of rows) { const k = m.parent_id || m.id; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(m); }
  const out = [];
  for (const [rootId, msgs] of groups) {
    const root = msgs.find((m) => m.id === rootId) || q('SELECT id, topic_id, parent_id, user_id, body FROM messages WHERE id = ?').get(rootId);
    if (!root) continue;
    const own = [...msgs, root].filter((m) => m.user_id === user.id).map((m) => m.id), isDm = mine.has(root.topic_id);
    const myLast = own.length ? Math.max(...own) : 0;
    const base = Math.max(threadRead.get(rootId) || 0, cleared);
    const unread = msgs.filter((m) => {
      if (m.user_id === user.id) return false;
      const floor = Math.max(base, m.id === rootId ? (topicRead.get(m.topic_id) || 0) : 0);
      if (m.id <= floor) return false;
      if (myLast || isDm) return m.id > myLast; // you are in this thread: everything after your last message counts
      return re.test(m.body); // you are not: only the messages that mention you
    });
    if (!unread.length) continue;
    out.push({ root_id: rootId, latest_id: unread[unread.length - 1].id, unread: unread.length, mentioned: unread.some((m) => re.test(m.body)), involved: !!myLast });
  }
  for (const d of dms) { // one line per person who wrote to you, however much they wrote
    const u = q('SELECT COUNT(*) c, MAX(id) last FROM messages WHERE topic_id = ? AND parent_id IS NULL AND user_id != ? AND id > ? AND created_at >= ?').get(d.id, user.id, Math.max(d.last_read_id, cleared), now() - NEW_WINDOW);
    if (u.c) out.push({ root_id: u.last, latest_id: u.last, unread: u.c, mentioned: false, involved: true, dm: true });
  }
  out.sort((a, b) => b.latest_id - a.latest_id);
  return out.slice(0, 100);
}
route('GET', '/api/new', ({ user }) => {
  const items = computeNew(user);
  if (!items.length) return { items: [], count: 0, mentions: 0 };
  const ids = [...new Set(items.flatMap((i) => [i.root_id, i.latest_id]))];
  const byId = new Map(hydrateMessages(q(`${MSG_SELECT} WHERE m.id IN (${ids.map(() => '?').join(',')})`).all(...ids)).map((m) => [m.id, m]));
  const full = items.map((i) => ({ ...i, root: byId.get(i.root_id), latest: byId.get(i.latest_id) })).filter((i) => i.root && i.latest);
  return { items: full, count: full.length, mentions: full.filter((i) => i.mentioned).length, dms: full.filter((i) => i.dm).length };
});
// Owner-only: permanently delete all content for everyone: messages, attachments, notes, ideas, calendar events and the idea map.
// Kept: accounts (names, colours, sign-in keys, AI connections) and the topics themselves.
route('POST', '/api/admin/clear-messages', ({ user, body, viaAi }) => {
  if (viaAi) fail(403, 'Only you can do this, not an AI');
  const owner = q('SELECT MIN(id) AS id FROM users').get().id;
  if (user.id !== owner) fail(403, 'Only the person who created this workspace can clear all messages');
  if (body.confirm !== 'DELETE ALL MESSAGES') fail(400, 'Confirmation text is missing');
  for (const f of q('SELECT * FROM files').all()) removeFile(f);
  const n = q('SELECT COUNT(*) c FROM messages').get().c;
  q('DELETE FROM messages').run();
  for (const t of ['note_talks', 'notes', 'ideas', 'idea_votes', 'cal_events', 'map_edges', 'map_scanned', 'map_nodes', 'map_meta', 'scheduled', 'schedules']) q(`DELETE FROM ${t}`).run();
  q('DELETE FROM reads').run(); q('DELETE FROM thread_reads').run(); q('DELETE FROM new_state').run();
  broadcast('messages.cleared', {});
  return { ok: true, deleted: n };
});
route('GET', '/api/new/count', ({ user }) => { const items = computeNew(user); return { count: items.length, mentions: items.filter((i) => i.mentioned).length, dms: items.filter((i) => i.dm).length }; });
route('POST', '/api/threads/:id/read', ({ params, user, body }) => {
  const m = getMessage(params.id); const root = m.parent_id || m.id;
  const last = Number(body.last_id) || q('SELECT COALESCE(MAX(id), 0) m FROM messages WHERE id = ? OR parent_id = ?').get(root, root).m;
  q(`INSERT INTO thread_reads (user_id, root_id, last_read_id) VALUES (?, ?, ?)
     ON CONFLICT(user_id, root_id) DO UPDATE SET last_read_id = MAX(last_read_id, excluded.last_read_id)`).run(user.id, root, last);
  return { ok: true };
});
route('POST', '/api/new/read', ({ user }) => {
  const last = q('SELECT COALESCE(MAX(id), 0) m FROM messages').get().m;
  q(`INSERT INTO new_state (user_id, cleared_id) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET cleared_id = excluded.cleared_id`).run(user.id, last);
  return { ok: true };
});
// "Someone is typing" signal. Nothing is stored; clients hide it after a few seconds.
const lastTyping = new Map();
route('POST', '/api/topics/:topic/typing', ({ params, user, body }) => {
  const t = resolveTopic(params.topic, { dm: true });
  const parent = Number(body.parent_id) || null;
  const key = `${user.id}:${t.id}:${parent}`;
  if (Date.now() - (lastTyping.get(key) || 0) > 2000) {
    lastTyping.set(key, Date.now());
    if (lastTyping.size > 5000) lastTyping.clear();
    broadcast('typing', { user_id: user.id, name: user.name, topic_id: t.id, parent_id: parent });
  }
  return { ok: true };
});
route('GET', '/api/pins', ({ query }) => {
  const t = resolveTopic(query.get('topic'), { optional: true, dm: true });
  const rows = t ? q(`${MSG_SELECT} WHERE m.pinned = 1 AND m.topic_id = ? ORDER BY m.id DESC`).all(t.id)
    : q(`${MSG_SELECT} WHERE m.pinned = 1 AND t.kind = 'topic' ORDER BY m.id DESC`).all();
  return { messages: hydrateMessages(rows) };
});

// Notes
route('GET', '/api/notes', ({ query }) => {
  const t = resolveTopic(query.get('topic'), { optional: true });
  const rows = t ? q(`${NOTE_SELECT} WHERE n.topic_id = ? ORDER BY n.updated_at DESC`).all(t.id)
    : q(`${NOTE_SELECT} ORDER BY n.updated_at DESC`).all();
  return { notes: rows.map((n) => noteOut(n, false)) };
});
route('GET', '/api/notes/:id', ({ params }) => {
  const note = getNote(params.id), talks = noteTalks(note.id);
  return { note, talks, ...(talks.length ? { team: q('SELECT name FROM users ORDER BY id').all().map((u) => u.name) } : {}) };
});
route('POST', '/api/notes', ({ user, body, viaAi, origin }) => {
  const title = str(body.title, 200, 'title') || 'Untitled';
  const text = str(body.body, 200000, 'body') || '';
  const t = resolveTopic(body.topic ?? body.topic_id, { optional: true });
  const ts = now();
  const id = q('INSERT INTO notes (topic_id, title, body, via_ai, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(t ? t.id : null, title, text, viaAi ? 1 : 0, user.id, user.id, ts, ts).lastInsertRowid;
  const note = getNote(id);
  broadcast('note.changed', { note, by: user.id, origin });
  return { note };
});
route('PATCH', '/api/notes/:id', ({ params, user, body, viaAi, origin }) => {
  const cur = getNote(params.id);
  if (body.base_version != null && Number(body.base_version) !== cur.version) {
    throw Object.assign(new HttpError(409, 'This note was changed by someone else'), { extra: { note: cur } });
  }
  let title = cur.title, text = cur.body, topicId = cur.topic_id;
  if (body.title != null) title = str(body.title, 200, 'title') || 'Untitled';
  if (body.body != null) {
    const incoming = String(body.body);
    if (body.mode === 'append') text = cur.body ? `${cur.body.replace(/\s+$/, '')}\n\n${incoming}` : incoming;
    else if (body.mode === 'prepend') text = cur.body ? `${incoming}\n\n${cur.body}` : incoming;
    else text = incoming;
    if (text.length > 200000) fail(400, 'Note is too long');
  }
  if (body.topic !== undefined || body.topic_id !== undefined) {
    const t = resolveTopic(body.topic ?? body.topic_id, { optional: true });
    topicId = t ? t.id : null;
  }
  q('UPDATE notes SET title = ?, body = ?, topic_id = ?, version = version + 1, updated_by = ?, updated_at = ?, via_ai = CASE WHEN ? THEN 1 ELSE via_ai END WHERE id = ?')
    .run(title, text, topicId, user.id, now(), viaAi ? 1 : 0, cur.id);
  const note = getNote(cur.id);
  broadcast('note.changed', { note, by: user.id, origin });
  if (viaAi && body.body != null && !['append', 'prepend'].includes(body.mode)) talksInNote(cur, note);
  return { note };
});
route('DELETE', '/api/notes/:id', ({ params }) => {
  const n = getNote(params.id);
  q('DELETE FROM notes WHERE id = ?').run(n.id);
  broadcast('note.deleted', { id: n.id, topic_id: n.topic_id });
  return { ok: true };
});

// ---------------------------------------------------------------- talking into a note
// What someone said, written down while they talk. It stays with the note but apart from its text, so the AI that turns it into a
// note can't change it. States: talking, waiting (for their own AI), working, done (it is in the note), kept (not in the note).
const TALK_MAX = 200_000, TALK_IDLE = 30 * 60_000;
const TALK_SELECT = 'SELECT k.*, u.name AS by_name, a.name AS ai_name FROM note_talks k JOIN users u ON u.id = k.user_id LEFT JOIN users a ON a.id = k.ai_user';
const talkOut = (t, full = true) => ({ id: t.id, note_id: t.note_id, user_id: t.user_id, by: t.by_name, ai_user: t.ai_user ?? t.user_id, ai_by: t.ai_name || t.by_name, state: t.state, error: t.error, seconds: t.seconds, length: t.text.length,
  undo: t.state === 'done' && t.before_body != null ? t.after_version : null, created_at: t.created_at, updated_at: t.updated_at, ...(full ? { text: t.text } : {}) });
const noteTalks = (noteId) => q(`${TALK_SELECT} WHERE k.note_id = ? ORDER BY k.id`).all(noteId).map((t) => talkOut(t));
const getTalk = (id, user, whose = 'user_id') => { // whose: the person who talked, or the person whose AI organizes it
  const t = q(`${TALK_SELECT} WHERE k.id = ?`).get(Number(id));
  return t && (!user || (whose === 'ai' ? t.ai_user ?? t.user_id : t.user_id) === user.id) ? t : fail(404, 'What was said is not here anymore');
};
const notAi = (viaAi) => { if (viaAi) fail(403, 'Only you can do this, not an AI'); };
function setTalk(id, cols, extra = {}) {
  const keys = Object.keys(cols);
  q(`UPDATE note_talks SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...Object.values(cols), now(), id);
  const t = getTalk(id);
  broadcast('note.talk', { talk: talkOut(t, false), ...extra });
  if (cols.state) sendToUser(t.ai_user ?? t.user_id, 'later.changed');
  return t;
}
function dropTalk(t) {
  q('DELETE FROM note_talks WHERE id = ?').run(t.id);
  broadcast('note.talk', { gone: t.id, note_id: t.note_id });
  sendToUser(t.ai_user ?? t.user_id, 'later.changed');
}
// Nothing was said and the page is gone: a note that was only made for this talk goes too.
function dropLeftover(t) {
  dropTalk(t);
  const n = q('SELECT * FROM notes WHERE id = ?').get(t.note_id);
  if (!n || n.version !== 1 || n.body.trim() || !n.title.startsWith('Voice note, ') || noteTalks(n.id).length) return;
  q('DELETE FROM notes WHERE id = ?').run(n.id);
  broadcast('note.deleted', { id: n.id, topic_id: n.topic_id });
}
// New words are added at the end ("at" = how much the sender thinks is saved already), or "text" replaces everything.
function talkWords(t, body) {
  if (t.state === 'working') fail(409, 'Your AI is organizing this right now');
  let text = t.text, extra = {};
  if (body.text != null) { text = String(body.text); extra = { reload: true }; }
  else if (body.add != null) {
    if (Number(body.at) !== t.text.length) throw Object.assign(new HttpError(409, 'Some words are missing'), { extra: { at: t.text.length } });
    text += String(body.add); extra = { at: t.text.length, add: String(body.add) };
  }
  if (text.length > TALK_MAX) fail(400, 'That is too long for one recording');
  const seconds = Math.min(86400, Math.max(t.seconds, Math.round(Number(body.seconds)) || 0));
  return { cols: { text, seconds }, extra };
}
// An AI rewrote the note: whatever was said and not in it yet is in it now. The text from before is kept for Undo.
function talksInNote(before, note) {
  for (const t of q("SELECT id FROM note_talks WHERE note_id = ? AND state IN ('waiting', 'working', 'kept')").all(note.id)) {
    setTalk(t.id, { state: 'done', error: null, claimed_at: null, claim_key: null, before_title: before.title, before_body: before.body.trim() ? before.body : null, before_ai: before.via_ai ? 1 : 0, after_version: note.version }, { title: note.title });
  }
  q("UPDATE note_talks SET after_version = ? WHERE note_id = ? AND state = 'done' AND after_version = ? AND updated_at > ?").run(note.version, note.id, before.version, now() - 10 * 60_000); // it saved twice in one go
}
route('POST', '/api/notes/:id/talks', ({ params, user, viaAi }) => {
  notAi(viaAi);
  const note = getNote(params.id), ts = now();
  const id = q("INSERT INTO note_talks (note_id, user_id, state, created_at, updated_at) VALUES (?, ?, 'talking', ?, ?)").run(note.id, user.id, ts, ts).lastInsertRowid;
  const talk = getTalk(id);
  broadcast('note.talk', { talk: talkOut(talk, false) });
  return { talk: talkOut(talk) };
});
route('PATCH', '/api/talks/:id', ({ params, user, body, viaAi }) => {
  notAi(viaAi);
  const t = getTalk(params.id, user), { cols, extra } = talkWords(t, body);
  return { talk: talkOut(setTalk(t.id, t.state === 'talking' ? cols : { ...cols, state: 'talking', error: null }, extra), false) };
});
route('POST', '/api/talks/:id/finish', ({ params, user, body, viaAi }) => {
  notAi(viaAi);
  const t = getTalk(params.id, user);
  if (t.state !== 'talking' && (body.text != null ? String(body.text) === t.text : !body.add)) return { talk: talkOut(t, false) }; // finished already
  const { cols, extra } = talkWords(t, body);
  if (!cols.text.trim()) { (body.leaving ? dropLeftover : dropTalk)(t); return { talk: null }; }
  return { talk: talkOut(setTalk(t.id, { ...cols, state: 'waiting', error: null, tries: 0 }, extra), false) };
});
route('POST', '/api/talks/:id/organize', ({ params, user, viaAi }) => {
  notAi(viaAi);
  const t = getTalk(params.id);
  if (t.state !== 'kept') fail(400, 'This is already being organized');
  return { talk: talkOut(setTalk(t.id, { state: 'waiting', error: null, tries: 0, ai_user: user.id }), false) }; // whoever asks, their AI does it
});
route('POST', '/api/talks/:id/claim', ({ params, user, viaAi }) => {
  notAi(viaAi);
  const t = getTalk(params.id, user, 'ai');
  if (t.state !== 'waiting') return { claimed: false };
  const key = tempKey(user, { note: t.note_id });
  setTalk(t.id, { state: 'working', claimed_at: now(), claim_key: key, tries: t.tries + 1 });
  return { claimed: true, key, prompt: organizePrompt({ id: t.note_id, name: user.name }) };
});
route('POST', '/api/talks/:id/done', ({ params, user, body, viaAi }) => {
  notAi(viaAi);
  tempKeys.delete(String(body.key || ''));
  const t = getTalk(params.id, user, 'ai');
  if (t.state !== 'working' || body.key !== t.claim_key) return { talk: talkOut(t, false) }; // saved, or taken over after it ran out of time
  const why = String(body.error || body.text || 'Your AI did not save the note').trim().slice(0, 300);
  return { talk: talkOut(setTalk(t.id, { state: 'kept', error: why, claimed_at: null, claim_key: null }), false) };
});
// Puts the note back to how it was before the AI worked the words in. Only while nobody has changed it since.
route('POST', '/api/talks/:id/undo', ({ params, user, viaAi, origin }) => {
  notAi(viaAi);
  const t = getTalk(params.id), cur = getNote(t.note_id);
  if (t.state !== 'done' || t.before_body == null) fail(400, 'There is nothing to undo');
  if (cur.version !== t.after_version) fail(409, 'The note was changed since, so this can’t be undone');
  q('UPDATE notes SET title = ?, body = ?, version = version + 1, via_ai = ?, updated_by = ?, updated_at = ? WHERE id = ?').run(t.before_title, t.before_body, t.before_ai || 0, user.id, now(), cur.id);
  for (const x of q("SELECT id FROM note_talks WHERE note_id = ? AND state = 'done' AND after_version = ?").all(cur.id, t.after_version)) setTalk(x.id, { state: 'kept', error: null, before_title: null, before_body: null, after_version: null });
  const note = getNote(cur.id);
  broadcast('note.changed', { note, by: user.id, origin: null });
  return { note };
});
route('DELETE', '/api/talks/:id', ({ params, viaAi }) => { notAi(viaAi); dropTalk(getTalk(params.id)); return { ok: true }; });
function runTalks() {
  for (const t of q("SELECT * FROM note_talks WHERE state = 'working' AND claimed_at < ?").all(now() - CLAIM_MS)) { // the app was closed halfway: offer it again, twice at most
    setTalk(t.id, t.tries < 3 ? { state: 'waiting', claimed_at: null, claim_key: null } : { state: 'kept', claimed_at: null, claim_key: null, error: 'Your AI did not finish' });
  }
  for (const t of q("SELECT * FROM note_talks WHERE state = 'talking' AND updated_at < ?").all(now() - TALK_IDLE)) { // the app or phone it came from is gone
    if (t.text.trim()) setTalk(t.id, { state: 'waiting' }); else dropLeftover(t);
  }
}

// ---------------------------------------------------------------- idea map (read-only for people; the AI maintains it)
db.exec(`CREATE TABLE IF NOT EXISTS map_nodes (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  topic_id INTEGER REFERENCES topics(id) ON DELETE SET NULL,
  weight INTEGER NOT NULL DEFAULT 3,
  sources TEXT NOT NULL DEFAULT '[]',
  idea_id INTEGER REFERENCES ideas(id) ON DELETE SET NULL,
  agent TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_map_title ON map_nodes(title COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS map_edges (
  id INTEGER PRIMARY KEY,
  a INTEGER NOT NULL REFERENCES map_nodes(id) ON DELETE CASCADE,
  b INTEGER NOT NULL REFERENCES map_nodes(id) ON DELETE CASCADE,
  weight INTEGER NOT NULL DEFAULT 3,
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (a, b)
);
CREATE TABLE IF NOT EXISTS map_scanned (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  scanned_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS map_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);`);
// The map is the product in the middle, its parts ("areas") around it, and the ideas under each part. '' = not sorted yet.
if (!hasColumn('map_nodes', 'area')) db.exec("ALTER TABLE map_nodes ADD COLUMN area TEXT NOT NULL DEFAULT ''");
const metaGet = (k) => { const r = q('SELECT v FROM map_meta WHERE k = ?').get(k); try { return r ? JSON.parse(r.v) : null; } catch { return null; } };
const metaSet = (k, v) => q('INSERT INTO map_meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, JSON.stringify(v));
const MAP_MIN_BODY = 20; // shorter messages ("ok", "lol") are not worth scanning
const UNUSED_SQL = `FROM messages m JOIN users u ON u.id = m.user_id JOIN topics t ON t.id = m.topic_id
  WHERE t.kind = 'topic' AND m.via_ai = 0 AND length(m.body || COALESCE(json_extract(m.shared, '$.body'), '')) >= ${MAP_MIN_BODY}
    AND NOT EXISTS (SELECT 1 FROM map_scanned s WHERE s.message_id = m.id)
    AND NOT EXISTS (SELECT 1 FROM ideas i WHERE i.source_message_id = m.id)`;
const unscannedCount = (topicId) => q(`SELECT COUNT(*) c ${UNUSED_SQL}${topicId ? ' AND m.topic_id = ?' : ''}`).get(...(topicId ? [topicId] : [])).c;
const clamp15 = (v, d) => (v == null || v === '' ? d : Math.min(5, Math.max(1, Math.round(Number(v)) || d)));
function mapNodesOut(rows) {
  const srcIds = [...new Set(rows.flatMap((r) => JSON.parse(r.sources || '[]')))];
  const msgs = srcIds.length ? q(`SELECT m.id, m.body || COALESCE(json_extract(m.shared, '$.body'), '') AS body, m.created_at, m.topic_id, u.name AS user_name FROM messages m JOIN users u ON u.id = m.user_id JOIN topics t ON t.id = m.topic_id WHERE t.kind = 'topic' AND m.id IN (${srcIds.map(() => '?').join(',')})`).all(...srcIds) : [];
  const byId = new Map(msgs.map((m) => [m.id, m]));
  return rows.map((n) => ({
    id: n.id, title: n.title, summary: n.summary, area: n.area, topic_id: n.topic_id, topic_name: n.topic_name || null, weight: n.weight,
    idea_id: n.idea_id || null, idea_status: n.idea_status || null, agent: n.agent || null, by: n.by_name || null,
    created_at: n.created_at, updated_at: n.updated_at,
    sources: JSON.parse(n.sources || '[]').map((id) => byId.get(id)).filter(Boolean).slice(-8)
      .map((m) => ({ id: m.id, user: m.user_name, topic_id: m.topic_id, excerpt: m.body.replace(/\s+/g, ' ').slice(0, 180), created_at: m.created_at })),
  }));
}
const MAP_NODE_SELECT = `SELECT n.*, t.name AS topic_name, u.name AS by_name, i.status AS idea_status FROM map_nodes n
  LEFT JOIN topics t ON t.id = n.topic_id LEFT JOIN users u ON u.id = n.created_by LEFT JOIN ideas i ON i.id = n.idea_id`;
const mapEdgeOut = (e) => ({ id: e.id, a: e.a, b: e.b, weight: e.weight, label: e.label });
function mapRunState() { const r = metaGet('run'); return r && r.running && Date.now() - r.at < 6 * 60_000 ? r : null; }
function needAi(viaAi) { if (!viaAi) fail(403, 'The idea map is kept up to date by your AI. Press “Update with AI”, or ask your agent (for example “update the idea map”).'); }
const mapProduct = () => metaGet('product');
function setMapProduct(b, user, ai) {
  const p = { name: str(b.name, 60, 'product name', { required: true }), about: str(b.about, 300, 'product description') || '', by: user.name, ai: !!ai, at: now() };
  metaSet('product', p); return p;
}
const mapAreas = () => q('SELECT area AS name, COUNT(*) AS count FROM map_nodes GROUP BY area ORDER BY MAX(weight) DESC, COUNT(*) DESC, MIN(id)').all();

route('GET', '/api/map', () => ({
  product: mapProduct(),
  nodes: mapNodesOut(q(`${MAP_NODE_SELECT} ORDER BY n.id`).all()),
  edges: q('SELECT * FROM map_edges ORDER BY id').all().map(mapEdgeOut),
  unscanned: unscannedCount(), last: metaGet('last'), run: mapRunState(),
}));
route('GET', '/api/map/unused', ({ query }) => {
  const t = resolveTopic(query.get('topic'), { optional: true });
  const limit = Math.min(150, Math.max(1, Number(query.get('limit')) || 60));
  const rows = q(`SELECT m.*, u.name AS user_name, u.color AS user_color, t.name AS topic_name ${UNUSED_SQL}${t ? ' AND m.topic_id = ?' : ''} ORDER BY m.id LIMIT ?`).all(...(t ? [t.id] : []), limit);
  return { messages: hydrateMessages(rows), remaining: unscannedCount(t && t.id) - rows.length };
});
// A person pressing "Update with AI" only flags that an update is under way; the content is written by the AI.
route('POST', '/api/map/status', ({ user, body }) => {
  const run = { running: !!body.running, by: user.name, at: now() };
  metaSet('run', run); broadcast('map.status', { run: run.running ? run : null });
  return { ok: true, prompt: MAP_PROMPT };
});
// What the team is building is the one thing on the map people write themselves, because everything is sorted around it.
route('PUT', '/api/map/product', ({ user, body, viaAi }) => {
  const product = setMapProduct(body, user, viaAi);
  broadcast('map.changed', { nodes: [], removed_nodes: [] });
  return { product };
});
route('POST', '/api/map/update', ({ user, body, viaAi, req }) => {
  needAi(viaAi);
  const ts = now();
  const nodesIn = (Array.isArray(body.nodes) ? body.nodes : []).slice(0, 60);
  const edgesIn = (Array.isArray(body.edges) ? body.edges : []).slice(0, 200);
  const agentHdr = String(req.headers['x-loft-agent'] || '');
  const agent = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,23}$/.test(agentHdr) ? agentHdr : null;
  const touchedNodes = new Set(); const touchedEdges = new Set(); const removedNodes = []; const removedEdges = [];
  let added = 0; let updated = 0; let linked = 0;
  const findNode = (ref) => {
    if (ref == null || ref === '') return null;
    return (typeof ref === 'number' || /^\d+$/.test(String(ref))) ? q('SELECT * FROM map_nodes WHERE id = ?').get(Number(ref)) : q('SELECT * FROM map_nodes WHERE title = ? COLLATE NOCASE').get(String(ref).trim());
  };
  const areaName = (v) => { const a = str(v, 40, 'area') || ''; const same = a && q('SELECT area FROM map_nodes WHERE area = ? COLLATE NOCASE LIMIT 1').get(a); return same ? same.area : a; };
  const mustNode = (ref) => findNode(ref) || fail(400, `No map idea called “${ref}”. Add it in "nodes" first.`);
  const markScanned = (ids) => { for (const id of ids) q('INSERT OR IGNORE INTO map_scanned (message_id, scanned_at) SELECT id, ? FROM messages WHERE id = ?').run(ts, id); };
  const idList = (v) => (Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 500);
  db.exec('BEGIN');
  try {
    if (body.product) setMapProduct(body.product, user, true);
    // Removing comes first, so an idea can take over the title of one it replaces.
    for (const ref of Array.isArray(body.remove_nodes) ? body.remove_nodes.slice(0, 200) : []) {
      const n = findNode(ref); if (!n) continue;
      for (const e of q('SELECT id FROM map_edges WHERE a = ? OR b = ?').all(n.id, n.id)) removedEdges.push(e.id);
      q('DELETE FROM map_nodes WHERE id = ?').run(n.id); removedNodes.push(n.id);
    }
    for (const n of nodesIn) {
      const title = str(n.title, 80, 'title', { required: true });
      const cur = (n.id != null ? findNode(n.id) : null) || findNode(title);
      const twin = cur && q('SELECT id FROM map_nodes WHERE title = ? COLLATE NOCASE AND id <> ?').get(title, cur.id);
      if (twin) fail(400, `“${title}” is already on the map as node ${twin.id}. Update that one and remove node ${cur.id}.`);
      const area = n.area === undefined ? undefined : areaName(n.area);
      const topic = n.topic !== undefined || n.topic_id !== undefined ? resolveTopic(n.topic ?? n.topic_id, { optional: true }) : undefined;
      const src = idList(n.sources).filter((id) => q("SELECT 1 FROM messages m JOIN topics t ON t.id = m.topic_id WHERE m.id = ? AND t.kind = 'topic'").get(id));
      const ideaId = n.idea_id && q('SELECT id FROM ideas WHERE id = ?').get(Number(n.idea_id)) ? Number(n.idea_id) : undefined;
      if (cur) {
        const sources = [...new Set([...JSON.parse(cur.sources || '[]'), ...src])].slice(-40);
        q('UPDATE map_nodes SET title = ?, area = ?, summary = ?, topic_id = ?, weight = ?, sources = ?, idea_id = ?, agent = COALESCE(?, agent), updated_at = ? WHERE id = ?')
          .run(title, area ?? cur.area, n.summary === undefined ? cur.summary : (str(n.summary, 600, 'summary') || ''), topic === undefined ? cur.topic_id : (topic ? topic.id : null),
            clamp15(n.weight, cur.weight), JSON.stringify(sources), ideaId === undefined ? cur.idea_id : ideaId, agent, ts, cur.id);
        touchedNodes.add(cur.id); updated++;
      } else {
        const id = q('INSERT INTO map_nodes (title, area, summary, topic_id, weight, sources, idea_id, agent, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(title, area || '', str(n.summary, 600, 'summary') || '', topic ? topic.id : null, clamp15(n.weight, 3), JSON.stringify(src.slice(-40)), ideaId ?? null, agent, user.id, ts, ts).lastInsertRowid;
        touchedNodes.add(Number(id)); added++;
      }
      markScanned(src);
    }
    for (const e of edgesIn) {
      const x = mustNode(e.from ?? e.a); const y = mustNode(e.to ?? e.b);
      if (x.id === y.id) fail(400, 'An idea cannot link to itself.');
      const [a, b] = x.id < y.id ? [x.id, y.id] : [y.id, x.id];
      const cur = q('SELECT * FROM map_edges WHERE a = ? AND b = ?').get(a, b);
      const label = e.label === undefined ? undefined : (str(e.label, 80, 'label') || '');
      if (cur) {
        q('UPDATE map_edges SET weight = ?, label = ?, updated_at = ? WHERE id = ?').run(clamp15(e.weight, cur.weight), label === undefined ? cur.label : label, ts, cur.id);
        touchedEdges.add(cur.id);
      } else {
        touchedEdges.add(Number(q('INSERT INTO map_edges (a, b, weight, label, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(a, b, clamp15(e.weight, 3), label || '', ts, ts).lastInsertRowid)); linked++;
      }
    }
    for (const e of Array.isArray(body.remove_edges) ? body.remove_edges.slice(0, 100) : []) {
      const x = mustNode(e.from ?? e.a); const y = mustNode(e.to ?? e.b);
      const cur = q('SELECT id FROM map_edges WHERE a = ? AND b = ?').get(Math.min(x.id, y.id), Math.max(x.id, y.id));
      if (cur) { q('DELETE FROM map_edges WHERE id = ?').run(cur.id); removedEdges.push(cur.id); touchedEdges.delete(cur.id); }
    }
    markScanned(idList(body.scanned));
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  const prev = metaGet('last');
  const same = prev && prev.by === user.name && ts - prev.at < 4 * 60_000;
  const last = { at: ts, by: user.name, agent, added: (same ? prev.added : 0) + added, updated: (same ? prev.updated : 0) + updated, linked: (same ? prev.linked : 0) + linked };
  metaSet('last', last);
  const nodes = touchedNodes.size ? mapNodesOut(q(`${MAP_NODE_SELECT} WHERE n.id IN (${[...touchedNodes].map(() => '?').join(',')})`).all(...touchedNodes)) : [];
  const edges = touchedEdges.size ? q(`SELECT * FROM map_edges WHERE id IN (${[...touchedEdges].map(() => '?').join(',')})`).all(...touchedEdges).map(mapEdgeOut) : [];
  const unscanned = unscannedCount();
  broadcast('map.changed', { nodes, edges, removed_nodes: removedNodes, removed_edges: removedEdges, unscanned, last });
  return { added, updated, linked, removed: removedNodes.length, unscanned, areas: mapAreas(), product: mapProduct(), nodes: nodes.map((n) => ({ id: n.id, title: n.title })) };
});

// Ideas
route('GET', '/api/ideas', ({ query }) => {
  const t = resolveTopic(query.get('topic'), { optional: true });
  const status = query.get('status');
  const where = []; const args = [];
  const who = query.get('assignee');
  if (t) { where.push('i.topic_id = ?'); args.push(t.id); }
  if (status) { if (!IDEA_STATUSES.includes(status)) fail(400, `status must be one of ${IDEA_STATUSES.join(', ')}`); where.push('i.status = ?'); args.push(status); }
  let ideas = q(`${IDEA_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY i.updated_at DESC`).all(...args).map(ideaOut);
  if (who) { const [uid] = resolveAttendees([who]); ideas = ideas.filter((i) => i.assignees.some((a) => a.id === uid)); }
  return { ideas };
});
route('GET', '/api/ideas/:id', ({ params }) => ({ idea: getIdea(params.id) }));
route('POST', '/api/ideas', ({ user, body, viaAi }) => {
  const title = str(body.title, 200, 'title', { required: true });
  const text = str(body.body, 20000, 'body') || '';
  const status = body.status || 'new';
  if (!IDEA_STATUSES.includes(status)) fail(400, `status must be one of ${IDEA_STATUSES.join(', ')}`);
  let t = resolveTopic(body.topic ?? body.topic_id, { optional: true });
  let src = null;
  if (body.source_message_id != null) {
    src = q('SELECT id, topic_id FROM messages WHERE id = ?').get(Number(body.source_message_id));
    if (!src || !canSee(src.topic_id)) fail(404, `Message not found: ${body.source_message_id}`);
    if (membersOf(src.topic_id)) fail(400, 'That is a direct message. Add it to a topic first');
    if (!t) t = { id: src.topic_id };
  }
  const ts = now();
  const assignees = resolveAttendees(body.assignees) || [];
  const id = q('INSERT INTO ideas (topic_id, title, body, status, source_message_id, via_ai, created_by, created_at, updated_at, assignees) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(t ? t.id : null, title, text, status, src ? src.id : null, viaAi ? 1 : 0, user.id, ts, ts, JSON.stringify(assignees)).lastInsertRowid;
  const idea = getIdea(id);
  broadcast('idea.changed', { idea });
  return { idea };
});
route('PATCH', '/api/ideas/:id', ({ params, body }) => {
  const cur = getIdea(params.id);
  const title = body.title != null ? str(body.title, 200, 'title', { required: true }) : cur.title;
  const text = body.body != null ? str(body.body, 20000, 'body') : cur.body;
  const status = body.status ?? cur.status;
  if (!IDEA_STATUSES.includes(status)) fail(400, `status must be one of ${IDEA_STATUSES.join(', ')}`);
  let topicId = cur.topic_id;
  if (body.topic !== undefined || body.topic_id !== undefined) {
    const t = resolveTopic(body.topic ?? body.topic_id, { optional: true }); topicId = t ? t.id : null;
  }
  const assignees = resolveAttendees(body.assignees) || cur.assignees.map((a) => a.id);
  q('UPDATE ideas SET title = ?, body = ?, status = ?, topic_id = ?, assignees = ?, updated_at = ? WHERE id = ?').run(title, text, status, topicId, JSON.stringify(assignees), now(), cur.id);
  const idea = getIdea(cur.id);
  broadcast('idea.changed', { idea });
  return { idea };
});
route('POST', '/api/ideas/:id/vote', ({ params, user }) => {
  const cur = getIdea(params.id);
  if (cur.voter_ids.includes(user.id)) q('DELETE FROM idea_votes WHERE idea_id = ? AND user_id = ?').run(cur.id, user.id);
  else q('INSERT INTO idea_votes (idea_id, user_id) VALUES (?, ?)').run(cur.id, user.id);
  const idea = getIdea(cur.id);
  broadcast('idea.changed', { idea });
  return { idea };
});
route('DELETE', '/api/ideas/:id', ({ params }) => {
  const cur = getIdea(params.id);
  q('DELETE FROM ideas WHERE id = ?').run(cur.id);
  broadcast('idea.deleted', { id: cur.id });
  return { ok: true };
});

// Calendar (shared team calendar; each event can belong to a topic)
const EVENT_SELECT = `SELECT e.*, t.name AS topic_name, cu.name AS created_by_name, uu.name AS updated_by_name
  FROM cal_events e LEFT JOIN topics t ON t.id = e.topic_id LEFT JOIN users cu ON cu.id = e.created_by LEFT JOIN users uu ON uu.id = e.updated_by`;
const DAY = 86_400_000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
function eventOut(e) {
  const ids = JSON.parse(e.attendees || '[]');
  const people = ids.length ? q(`SELECT id, name, color FROM users WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids) : [];
  return {
    id: e.id, title: e.title, description: e.description, location: e.location,
    topic_id: e.topic_id, topic_name: e.topic_name, all_day: !!e.all_day,
    start: new Date(e.start_at).toISOString(), end: new Date(e.end_at).toISOString(),
    ...(e.all_day ? { start_date: isoDay(e.start_at), end_date: isoDay(e.end_at - 1) } : {}),
    attendees: ids.map((id) => people.find((p) => p.id === id)).filter(Boolean),
    via_ai: !!e.via_ai, created_by: e.created_by_name, updated_by: e.updated_by_name, created_at: e.created_at, updated_at: e.updated_at,
  };
}
const getEvent = (id) => {
  const e = q(`${EVENT_SELECT} WHERE e.id = ?`).get(Number(id));
  if (!e) fail(404, `Event not found: ${id}`);
  return eventOut(e);
};
// Accepts ISO 8601 ("2026-03-04T15:00:00-08:00"), a plain date ("2026-03-04") or epoch ms.
function parseWhen(v, field) {
  if (v == null || v === '') return null;
  if (typeof v === 'number' || /^\d{10,}$/.test(String(v))) return Number(v);
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return Date.parse(s + 'T00:00:00Z');
  const t = Date.parse(s);
  if (Number.isNaN(t)) fail(400, `${field} must be an ISO date/time like 2026-03-04T15:00:00-08:00 or a date like 2026-03-04`);
  return t;
}
function resolveAttendees(list) {
  if (list == null) return null;
  if (!Array.isArray(list)) fail(400, 'attendees must be a list of names or user ids');
  const ids = [];
  for (const a of list.slice(0, 50)) {
    const u = typeof a === 'number' || /^\d+$/.test(String(a)) ? q('SELECT id FROM users WHERE id = ?').get(Number(a))
      : q('SELECT id FROM users WHERE name = ? COLLATE NOCASE').get(String(a).replace(/^@/, '').trim());
    if (!u) fail(400, `No teammate called ${a}`);
    if (!ids.includes(u.id)) ids.push(u.id);
  }
  return ids;
}
// Works out start/end for create and update. All-day events cover whole UTC days [start, end).
function eventTimes(body, cur) {
  const allDay = body.all_day != null ? !!body.all_day : cur ? cur.all_day : false;
  let start = parseWhen(body.start, 'start'); let end = parseWhen(body.end, 'end');
  if (start == null) { if (!cur) fail(400, 'start is required'); start = Date.parse(cur.start); }
  if (end == null) {
    if (cur && body.start == null) end = Date.parse(cur.end);
    else if (cur && body.start != null) end = start + (Date.parse(cur.end) - Date.parse(cur.start));
    else end = start + (allDay ? DAY : 60 * 60_000);
  }
  if (allDay) {
    start = Math.floor(start / DAY) * DAY;
    // A plain end date is inclusive for people ("Mar 4 to Mar 6"), so cover through the end of that day.
    end = Math.max(start + DAY, Math.ceil((typeof body.end === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.end) ? end + DAY : end) / DAY) * DAY);
  }
  if (end < start) fail(400, 'end must be after start');
  if (end - start > 366 * DAY) fail(400, 'Events can be at most a year long');
  return { start, end, allDay };
}
route('GET', '/api/calendar', ({ query }) => {
  const from = parseWhen(query.get('from'), 'from') ?? now() - DAY;
  const to = parseWhen(query.get('to'), 'to') ?? from + 31 * DAY;
  if (to - from > 400 * DAY) fail(400, 'Range is too long (max about a year)');
  const t = resolveTopic(query.get('topic'), { optional: true });
  const where = ['e.start_at < ?', 'e.end_at > ?']; const args = [to, from];
  if (t) { where.push('e.topic_id = ?'); args.push(t.id); }
  let rows = q(`${EVENT_SELECT} WHERE ${where.join(' AND ')} ORDER BY e.start_at LIMIT 1000`).all(...args).map(eventOut);
  const who = query.get('attendee');
  if (who) { const [id] = resolveAttendees([who]); rows = rows.filter((e) => e.attendees.some((a) => a.id === id)); }
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString(), events: rows };
});
route('GET', '/api/calendar/:id', ({ params }) => ({ event: getEvent(params.id) }));
route('POST', '/api/calendar', ({ user, body, viaAi }) => {
  const title = str(body.title, 200, 'title', { required: true });
  const { start, end, allDay } = eventTimes(body, null);
  const t = resolveTopic(body.topic ?? body.topic_id, { optional: true });
  const attendees = resolveAttendees(body.attendees) || [];
  const ts = now();
  const id = q(`INSERT INTO cal_events (topic_id, title, description, location, start_at, end_at, all_day, attendees, via_ai, created_by, updated_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(t ? t.id : null, title, str(body.description, 5000, 'description') || '', str(body.location, 300, 'location') || '',
    start, end, allDay ? 1 : 0, JSON.stringify(attendees), viaAi ? 1 : 0, user.id, user.id, ts, ts).lastInsertRowid;
  const event = getEvent(id);
  broadcast('calendar.changed', { event });
  if (t) broadcast('topic.changed', {});
  return { event };
});
route('PATCH', '/api/calendar/:id', ({ params, user, body, viaAi }) => {
  const cur = getEvent(params.id);
  const { start, end, allDay } = eventTimes(body, cur);
  const title = body.title != null ? str(body.title, 200, 'title', { required: true }) : cur.title;
  const description = body.description != null ? str(body.description, 5000, 'description') : cur.description;
  const location = body.location != null ? str(body.location, 300, 'location') : cur.location;
  let topicId = cur.topic_id;
  if (body.topic !== undefined || body.topic_id !== undefined) { const t = resolveTopic(body.topic ?? body.topic_id, { optional: true }); topicId = t ? t.id : null; }
  const attendees = resolveAttendees(body.attendees) || cur.attendees.map((a) => a.id);
  q(`UPDATE cal_events SET title = ?, description = ?, location = ?, start_at = ?, end_at = ?, all_day = ?, attendees = ?, topic_id = ?, updated_by = ?, updated_at = ?,
     via_ai = CASE WHEN ? THEN 1 ELSE via_ai END WHERE id = ?`)
    .run(title, description, location, start, end, allDay ? 1 : 0, JSON.stringify(attendees), topicId, user.id, now(), viaAi ? 1 : 0, cur.id);
  const event = getEvent(cur.id);
  broadcast('calendar.changed', { event });
  broadcast('topic.changed', {});
  return { event };
});
route('DELETE', '/api/calendar/:id', ({ params }) => {
  const e = getEvent(params.id);
  q('DELETE FROM cal_events WHERE id = ?').run(e.id);
  broadcast('calendar.deleted', { id: e.id, topic_id: e.topic_id });
  if (e.topic_id) broadcast('topic.changed', {});
  return { ok: true };
});

// ---------------------------------------------------------------- PDF attachments
// Files live in DATA_DIR/files under an unguessable key and are served at /files/<key>/<name>.
// Upload first (raw body, base64, generated from Markdown, or a one-time upload link), then
// post a message with attachment_ids. Unattached uploads are removed after a day.
const FILE_MAX = 25 * 1024 * 1024;
const isPdf = (f) => !f.mime || f.mime === 'application/pdf';
const filePath = (f) => path.join(FILES_DIR, `${f.key}.${isPdf(f) ? 'pdf' : 'bin'}`);
// Types a browser may show inline. Everything else is always a download, so an uploaded .html or .svg can never run on our origin.
const INLINE = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', txt: 'text/plain; charset=utf-8' };
const fileOut = (f) => ({ id: f.id, filename: f.filename, size: f.size, mime: f.mime || 'application/pdf', pages: f.pages, w: f.w || null, h: f.h || null, url: `/files/${f.key}/${encodeURIComponent(f.filename)}`, via_ai: !!f.via_ai, message_id: f.message_id });
const pdfName = (n) => {
  const base = String(n || 'document').replace(/:/g, ' -').replace(/[\\/\0-\x1f"<>|*?]/g, '_').replace(/\.pdf$/i, '').trim().slice(0, 100) || 'document';
  return `${base}.pdf`;
};
function removeFile(f) {
  q('DELETE FROM files WHERE id = ?').run(f.id);
  fs.rm(filePath(f), { force: true }, () => {});
}
// Any file a person attaches. PDFs keep their page count and AI reading; everything else is stored as is.
function storeAnyFile(buf, filename, user, viaAi, size = []) {
  if (!buf || !buf.length) fail(400, 'The file is empty');
  if (buf.length > FILE_MAX) fail(413, 'That file is too large (max 25 MB)');
  const name = String(filename || 'file').replace(/:/g, ' -').replace(/[\\/\0-\x1f"<>|*?]/g, '_').trim().slice(0, 140) || 'file';
  const ext = (name.match(/\.([A-Za-z0-9]{1,8})$/) || [])[1]?.toLowerCase() || '';
  if (ext === 'pdf' && buf.subarray(0, 1024).indexOf('%PDF-') !== -1) return storePdf(buf, name, user, viaAi);
  const mime = ext !== 'pdf' && INLINE[ext] ? INLINE[ext] : 'application/octet-stream';
  const key = crypto.randomBytes(18).toString('base64url');
  fs.writeFileSync(path.join(FILES_DIR, `${key}.bin`), buf);
  const id = q('INSERT INTO files (key, filename, size, mime, w, h, created_by, via_ai, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(key, name, buf.length, mime, ...(size.length === 2 && size.every((n) => Number.isInteger(n) && n > 0 && n <= 50_000) ? size : [null, null]), user.id, viaAi ? 1 : 0, now()).lastInsertRowid;
  return fileOut(q('SELECT * FROM files WHERE id = ?').get(id));
}
function storePdf(buf, filename, user, viaAi, pages = null) {
  if (!buf || !buf.length) fail(400, 'The file is empty');
  if (buf.length > FILE_MAX) fail(413, 'PDF too large (max 25 MB)');
  if (buf.subarray(0, 1024).indexOf('%PDF-') === -1) fail(400, 'That is not a PDF file');
  if (pages == null) pages = (buf.toString('latin1').match(/\/Type\s*\/Page(?![a-z])/g) || []).length || null;
  const key = crypto.randomBytes(18).toString('base64url');
  fs.writeFileSync(path.join(FILES_DIR, `${key}.pdf`), buf);
  const id = q('INSERT INTO files (key, filename, size, pages, created_by, via_ai, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(key, pdfName(filename), buf.length, pages, user.id, viaAi ? 1 : 0, now()).lastInsertRowid;
  return fileOut(q('SELECT * FROM files WHERE id = ?').get(id));
}
const uploadLinks = new Map(); // one-time token -> { userId, viaAi, filename, expires }
setInterval(() => {
  const t = now();
  for (const [k, v] of uploadLinks) if (v.expires < t) uploadLinks.delete(k);
  for (const f of q(`SELECT id, key FROM files WHERE message_id IS NULL AND created_at < ?
    AND id NOT IN (SELECT j.value FROM scheduled s, json_each(s.attachment_ids) j)`).all(t - 86_400_000)) removeFile(f);
}, 3_600_000).unref();

route('POST', '/api/files', async ({ req, query, user, viaAi }) => { const buf = await readRaw(req, FILE_MAX); return { file: viaAi ? storePdf(buf, query.get('name'), user, viaAi) : storeAnyFile(buf, query.get('name'), user, viaAi, [Number(query.get('w')), Number(query.get('h'))]) }; }, { raw: true });
route('POST', '/api/files/base64', ({ body, user, viaAi }) => {
  const data = String(body.data || '').replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
  if (!data) fail(400, 'data (base64) is required');
  return { file: storePdf(Buffer.from(data, 'base64'), body.filename, user, viaAi) };
}, { maxBody: 36_000_000 });
route('POST', '/api/files/markdown', ({ body, user, viaAi }) => {
  const title = str(body.title, 200, 'title', { required: true });
  const markdown = str(body.markdown, 500_000, 'markdown', { required: true });
  const { buffer, pages } = markdownToPdf(markdown, { title, author: user.name });
  return { file: storePdf(buffer, body.filename || title, user, viaAi, pages) };
}, { maxBody: 2_000_000 });
route('POST', '/api/files/upload-link', ({ req, body, user, viaAi }) => {
  const token = crypto.randomBytes(24).toString('base64url');
  const expires = now() + 15 * 60_000;
  uploadLinks.set(token, { userId: user.id, viaAi, filename: body.filename || null, expires });
  const proto = (TRUST_PROXY && req.headers['x-forwarded-proto']) || 'http';
  const base = /^https?:\/\/[^/\s]+$/.test(req.headers['x-loft-base'] || '') ? req.headers['x-loft-base'] : `${proto}://${req.headers.host}`;
  return { url: `${base}/api/files/upload/${token}`, expires_at: expires };
});
route('POST', '/api/files/upload/:token', async ({ req, params, query }) => {
  const link = uploadLinks.get(params.token);
  if (!link || link.expires < now()) fail(404, 'This upload link has expired or was already used');
  uploadLinks.delete(params.token);
  const owner = q('SELECT * FROM users WHERE id = ?').get(link.userId);
  return { file: storePdf(await readRaw(req, FILE_MAX), query.get('name') || link.filename, owner, link.viaAi) };
}, { auth: false, raw: true });
// A file follows its message: whoever can't see that can't get the file. One that isn't sent yet is only for the person who added it.
function findFile(ref) {
  const f = /^\d+$/.test(ref) ? q('SELECT * FROM files WHERE id = ?').get(Number(ref)) : q('SELECT * FROM files WHERE key = ?').get(ref);
  const m = f && f.message_id && q('SELECT topic_id FROM messages WHERE id = ?').get(f.message_id);
  if (!f || (m ? !canSee(m.topic_id) : f.created_by !== viewer.getStore()?.id)) fail(404, 'File not found');
  return f;
}
route('GET', '/api/files/:id', ({ params }) => ({ file: fileOut(findFile(params.id)) }));
// Text of a PDF, for the AI: extracted once with pdf.js (via unpdf) and cached.
const extracting = new Map();
async function pdfPages(f) {
  if (f.text) return JSON.parse(f.text);
  if (!extracting.has(f.id)) {
    extracting.set(f.id, (async () => {
      const { getDocumentProxy, extractText } = await import('unpdf');
      const data = new Uint8Array(fs.readFileSync(filePath(f)));
      let pdf;
      try { pdf = await getDocumentProxy(data); }
      catch (e) { fail(422, /password/i.test(e.message) ? 'This PDF is password-protected, so it can\'t be read' : `This PDF couldn't be read (${e.message})`); }
      const { totalPages, text } = await extractText(pdf, { mergePages: false });
      const pages = text.map((t) => String(t || '').normalize('NFKC').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim());
      q('UPDATE files SET text = ?, pages = ? WHERE id = ?').run(JSON.stringify(pages), totalPages, f.id);
      return pages;
    })().finally(() => extracting.delete(f.id)));
  }
  return extracting.get(f.id);
}
route('GET', '/api/files/:ref/text', async ({ params, query }) => {
  const f = findFile(params.ref);
  if (!isPdf(f)) fail(400, `${f.filename} is not a PDF, so it can't be read as text (it is a ${f.mime} file)`);
  const pages = await pdfPages(f);
  const total = pages.length;
  let from = 1, to = total;
  const m = String(query.get('pages') || '').match(/^(\d+)(?:\s*-\s*(\d+))?$/);
  if (m) { from = Math.max(1, +m[1]); to = Math.min(total, m[2] ? +m[2] : +m[1]); }
  // Cap one response at ~80k characters; the caller asks for the next pages.
  const out = []; let chars = 0;
  for (let n = from; n <= to; n++) {
    const t = pages[n - 1] || '';
    if (out.length && chars + t.length > 80_000) break;
    out.push({ page: n, text: t.length > 80_000 ? t.slice(0, 80_000) + ' …[page truncated]' : t }); chars += t.length;
  }
  const textChars = pages.reduce((a, t) => a + t.replace(/\s/g, '').length, 0);
  const scanned = textChars < 30 * Math.max(1, total);
  const msg = f.message_id ? q('SELECT m.id, m.topic_id, t.name AS topic_name, u.name AS user_name FROM messages m JOIN topics t ON t.id = m.topic_id JOIN users u ON u.id = m.user_id WHERE m.id = ?').get(f.message_id) : null;
  const res = { file: fileOut({ ...f, pages: total }), total_pages: total, pages: out, next_page: out.length && out[out.length - 1].page < to ? out[out.length - 1].page + 1 : null, scanned, message: msg };
  if (scanned && query.get('include_pdf') === '1' && f.size <= 10 * 1048576) res.pdf_base64 = fs.readFileSync(filePath(f)).toString('base64');
  return res;
});
route('DELETE', '/api/files/:id', ({ params, user }) => {
  const f = q('SELECT * FROM files WHERE id = ?').get(Number(params.id));
  if (!f) fail(404, 'File not found');
  if (f.created_by !== user.id) fail(403, 'You can only delete your own files');
  removeFile(f);
  if (f.message_id) { const m = getMessage(f.message_id); broadcast('message.updated', { message: m }); }
  return { ok: true };
});

// Search + activity (both heavily used by the MCP server)
// Words like from:zane in:product has:file narrow a search. Names can be cut short (from:za) or quoted (from:"Jo Ann").
function searchFilters(raw) {
  const f = {};
  const term = raw.replace(/(^|\s)(from|in|has):(?:"([^"]*)"|(\S*))/gi, (_, pre, key, quoted, word) => { const v = (quoted ?? word).replace(/^[@#]/, '').trim(); if (v) f[key.toLowerCase()] = v; return pre; }).replace(/\s+/g, ' ').trim();
  return { term, f };
}
const HAS = {
  file: 'EXISTS (SELECT 1 FROM files fl WHERE fl.message_id = m.id)',
  image: "EXISTS (SELECT 1 FROM files fl WHERE fl.message_id = m.id AND fl.mime LIKE 'image/%')",
  link: "(m.body LIKE '%http://%' OR m.body LIKE '%https://%')",
  poll: 'EXISTS (SELECT 1 FROM polls pl WHERE pl.message_id = m.id)',
  live: 'EXISTS (SELECT 1 FROM live_messages lm WHERE lm.message_id = m.id)',
};
route('GET', '/api/search', ({ query }) => {
  const { term, f } = searchFilters(str(query.get('q'), 200, 'q', { required: true }));
  const esc = (v) => v.replace(/[\\%_]/g, (c) => '\\' + c);
  const like = `%${esc(term)}%`;
  const limit = Math.min(Number(query.get('limit')) || 30, 100);
  const none = { messages: [], notes: [], ideas: [], term };
  // An exact name wins; otherwise the first one that starts like that.
  const byName = (table, v) => q(`SELECT * FROM ${table} WHERE name LIKE ? ESCAPE '\\'${table === 'topics' ? " AND kind = 'topic'" : ''} ORDER BY (name = ? COLLATE NOCASE) DESC, name LIMIT 1`).get(`${esc(v)}%`, v);
  let t = resolveTopic(query.get('topic'), { optional: true });
  if (f.in && !(t = byName('topics', f.in) || q("SELECT * FROM topics WHERE parent_id IS NOT NULL AND name LIKE ? ESCAPE '\\' ORDER BY name LIMIT 1").get(`%/${esc(f.in)}%`))) return none;
  const who = f.from ? byName('users', f.from) : null;
  if (f.from && !who) return none;
  const has = f.has ? HAS[{ files: 'file', images: 'image', picture: 'image', pictures: 'image', links: 'link', polls: 'poll' }[f.has.toLowerCase()] || f.has.toLowerCase()] : null;
  if ((f.has && !has) || (!term && !f.in && !who && !has)) return none;
  const where = ["(m.body LIKE ? ESCAPE '\\' OR json_extract(m.shared, '$.body') LIKE ? ESCAPE '\\')", seenSql()], args = [like, like];
  if (t) where.push(`m.topic_id IN (${withSubtopics(t)})`);
  if (who) { where.push('m.user_id = ?'); args.push(who.id); }
  if (has) where.push(has);
  const messages = hydrateMessages(q(`${MSG_SELECT} WHERE ${where.join(' AND ')} ORDER BY m.id DESC LIMIT ?`).all(...args, limit));
  if (who || has) return { ...none, messages }; // those only make sense for messages
  const ntf = t ? ` AND n.topic_id IN (${withSubtopics(t)})` : '';
  const notes = q(`${NOTE_SELECT} WHERE (n.title LIKE ? ESCAPE '\\' OR n.body LIKE ? ESCAPE '\\')${ntf} ORDER BY n.updated_at DESC LIMIT ?`).all(like, like, limit).map((n) => noteOut(n, false));
  const itf = t ? ` AND i.topic_id IN (${withSubtopics(t)})` : '';
  const ideas = q(`${IDEA_SELECT} WHERE (i.title LIKE ? ESCAPE '\\' OR i.body LIKE ? ESCAPE '\\')${itf} ORDER BY i.updated_at DESC LIMIT ?`).all(like, like, limit).map(ideaOut);
  return { messages, notes, ideas, term };
});

route('GET', '/api/activity', ({ query }) => {
  const hours = Math.min(Math.max(Number(query.get('hours')) || 24, 1), 24 * 90);
  const since = parseSince(query.get('since')) ?? now() - hours * 3600_000;
  const t = resolveTopic(query.get('topic'), { optional: true });
  const within = (col) => (t ? ` AND ${col} IN (${withSubtopics(t)})` : ''); // a topic brings its subtopics along; DMs are never part of this
  const rows = q(`${MSG_SELECT} WHERE m.created_at >= ? AND t.kind = 'topic'${within('m.topic_id')} ORDER BY m.id LIMIT 2000`).all(since);
  const msgs = hydrateMessages(rows);
  // Pull in thread roots that are older than the window so replies keep their context.
  const missingRoots = [...new Set(msgs.filter((m) => m.parent_id && !msgs.some((x) => x.id === m.parent_id)).map((m) => m.parent_id))];
  const roots = missingRoots.length ? hydrateMessages(q(`${MSG_SELECT} WHERE m.id IN (${missingRoots.map(() => '?').join(',')})`).all(...missingRoots)) : [];
  const byTopic = new Map();
  for (const m of [...roots.map((r) => ({ ...r, before_window: true })), ...msgs]) {
    if (!byTopic.has(m.topic_id)) byTopic.set(m.topic_id, { topic: { id: m.topic_id, name: m.topic_name }, messages: [] });
    byTopic.get(m.topic_id).messages.push(m);
  }
  for (const g of byTopic.values()) g.messages.sort((a, b) => a.id - b.id);
  const notes = q(`${NOTE_SELECT} WHERE n.updated_at >= ?${within('n.topic_id')} ORDER BY n.updated_at DESC`).all(since).map((n) => noteOut(n, false));
  const ideas = q(`${IDEA_SELECT} WHERE i.updated_at >= ?${within('i.topic_id')} ORDER BY i.updated_at DESC`).all(since).map(ideaOut);
  return { since, topics: [...byTopic.values()], notes, ideas };
});


// MCP download: the script with this server's URL and the caller's token baked in.
route('GET', '/api/mcp/script', ({ req, user }) => {
  const src = fs.readFileSync(path.join(ROOT, 'mcp', 'loft-mcp.js'), 'utf8');
  const proto = req.headers['x-forwarded-proto'] || 'http';
  const url = `${proto}://${req.headers.host}`;
  const out = src.replace('"%%LOFT_URL%%"', JSON.stringify(url)).replace('"%%LOFT_TOKEN%%"', JSON.stringify(user.token));
  return { raw: out, type: 'application/javascript; charset=utf-8', filename: 'loft-mcp.js' };
});


// ---------------------------------------------------------------- static files
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
function serveStatic(req, res, pathname) {
  const pub = path.join(ROOT, 'public');
  let file = path.normalize(path.join(pub, decodeURIComponent(pathname)));
  if (!file.startsWith(pub)) { res.writeHead(403); return res.end(); }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(pub, 'index.html');
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

// ---------------------------------------------------------------- server
const userByToken = (token) => (token ? q('SELECT * FROM users WHERE token = ?').get(token) : null);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  // Security headers for everything we serve.
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https') res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  try {
    if (url.pathname === '/healthz') return send(res, 200, { ok: true });
    if (url.pathname === '/api/events') {
      const user = userByToken(url.searchParams.get('token'));
      if (!user) return send(res, 401, { error: 'Not signed in' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(': connected\n\n');
      const client = { res, userId: user.id };
      clients.add(client);
      broadcast('presence', { online: onlineIds() });
      req.on('close', () => { clients.delete(client); broadcast('presence', { online: onlineIds() }); });
      return;
    }
    const ph = url.pathname.match(/^\/photos\/([A-Za-z0-9_-]{20,})$/);
    if (ph && req.method === 'GET') {
      const p = q('SELECT mime, data FROM user_photos WHERE key = ?').get(ph[1]);
      if (!p) return send(res, 404, { error: 'Photo not found' });
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.writeHead(200, { 'Content-Type': p.mime, 'Content-Length': p.data.length, 'Cache-Control': 'private, max-age=31536000, immutable' });
      return res.end(p.data);
    }
    const lv = url.pathname.match(/^\/live\/([A-Za-z0-9_-]{32})$/);
    if (lv) {
      const l = q('SELECT * FROM live_messages WHERE key = ?').get(lv[1]);
      if (!l) return send(res, 404, { error: 'Not found' });
      res.setHeader('Content-Security-Policy', LIVE_CSP); res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      const people = q('SELECT id, name, color FROM users ORDER BY name').all();
      return res.end(framePage({ title: l.title, height: l.height, people, ...liveState(l) }, l.html));
    }
    const fm = url.pathname.match(/^\/files\/([A-Za-z0-9_-]{20,})\/[^/]+$/);
    if (fm && req.method === 'GET') {
      const f = q('SELECT * FROM files WHERE key = ?').get(fm[1]);
      const fp = f && filePath(f);
      if (!f || !fs.existsSync(fp)) return send(res, 404, { error: 'File not found' });
      const mime = f.mime || 'application/pdf', inline = mime !== 'application/octet-stream' && !url.searchParams.has('download');
      if (mime === 'application/pdf') res.removeHeader('Content-Security-Policy'); // the browser's PDF viewer needs plugins
      else res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.writeHead(200, {
        'Content-Type': mime, 'Content-Length': f.size, 'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${f.filename.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.filename)}`,
        'Cache-Control': 'private, max-age=86400',
      });
      return fs.createReadStream(fp).pipe(res);
    }
    if (url.pathname === '/mcp/loft-mcp.js') {
      // Plain copy without credentials (configure with LOFT_URL / LOFT_TOKEN env vars).
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Content-Disposition': 'attachment; filename="loft-mcp.js"' });
      return fs.createReadStream(path.join(ROOT, 'mcp', 'loft-mcp.js')).pipe(res);
    }
    if (url.pathname === '/mcp' || /^\/mcp\/[0-9a-f]{16,}$/.test(url.pathname)) return await handleMcp(req, res, url);
    if (!url.pathname.startsWith('/api/')) return serveStatic(req, res, url.pathname);

    const r = routes.find((r) => r.method === req.method && r.re.test(url.pathname));
    if (!r) return send(res, 404, { error: 'Not found' });
    const m = url.pathname.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
    const user = userByToken(token);
    if (r.auth && !user) return send(res, 401, { error: 'Not signed in (missing or invalid token)' });
    const body = r.raw ? null : ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readBody(req, r.maxBody) : {};
    const viaAi = String(req.headers['x-loft-client'] || '').toLowerCase() === 'mcp';
    const origin = String(req.headers['x-loft-session'] || '').slice(0, 64) || null;
    const out = await viewer.run({ id: user ? user.id : 0, ai: viaAi, dm: Number(req.headers['x-loft-dm']) || null }, () => r.handler({ req, res, params, query: url.searchParams, user, body, viaAi, origin }));
    if (out && out.raw != null) {
      res.writeHead(200, { 'Content-Type': out.type, 'Content-Disposition': `attachment; filename="${out.filename}"`, 'Cache-Control': 'no-store' });
      return res.end(out.raw);
    }
    send(res, 200, out);
  } catch (err) {
    if (err instanceof HttpError) return send(res, err.status, { error: err.message, ...(err.extra || {}) });
    console.error(err);
    send(res, 500, { error: 'Server error' });
  }
});

// ---------------------------------------------------------------- MCP over HTTP
// Claude (or any MCP client) connects here directly, so tools update whenever the server deploys.
// Auth: "Authorization: Bearer <sign-in key>", or the key in the path (/mcp/<key>) for clients
// that can't send headers. The user's timezone comes from the X-Loft-TZ header or ?tz=.
// Which AI apps are connected, so Loft can show "AI connected". MCP over HTTP is stateless,
// so "connected" means the app has used your key recently. initialize carries the app's name;
// later requests are matched by the Mcp-Session-Id we hand back (or the app used most recently).
const AI_LABELS = { 'claude-ai': 'Claude', 'claude-code': 'Claude Code', 'claude-desktop': 'Claude Desktop', cursor: 'Cursor', 'cursor-vscode': 'Cursor', vscode: 'VS Code', windsurf: 'Windsurf', zed: 'Zed' };
const aiLabel = (name) => AI_LABELS[String(name).toLowerCase()] || String(name).replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const aiOut = (c) => ({ id: c.id, name: c.name, label: aiLabel(c.name), via_bridge: !!c.via_bridge, first_seen: c.first_seen, last_seen: c.last_seen });
const AI_CONNECTED_MS = 30 * 86_400_000;
const aiTouched = new Map(); // client row id -> last write time (throttle writes)
function noteAiClient(user, body, req) {
  const msgs = Array.isArray(body) ? body : [body];
  const viaBridge = req.headers['x-loft-bridge'] === '1' ? 1 : 0;
  const t = now();
  const init = msgs.find((m) => m && m.method === 'initialize');
  let row;
  if (init) {
    const info = (init.params && init.params.clientInfo) || {};
    const name = String(info.name || 'unknown').slice(0, 60);
    const before = q('SELECT * FROM ai_clients WHERE user_id = ? AND name = ? AND via_bridge = ?').get(user.id, name, viaBridge);
    q(`INSERT INTO ai_clients (user_id, name, version, via_bridge, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, name, via_bridge) DO UPDATE SET last_seen = excluded.last_seen, version = excluded.version`)
      .run(user.id, name, String(info.version || '').slice(0, 30), viaBridge, t, t);
    row = q('SELECT * FROM ai_clients WHERE user_id = ? AND name = ? AND via_bridge = ?').get(user.id, name, viaBridge);
    aiTouched.set(row.id, t);
    if (!before || t - before.last_seen > AI_CONNECTED_MS) broadcast('ai.connected', { user_id: user.id, client: aiOut(row) });
    return `${row.id}.${crypto.randomBytes(12).toString('base64url')}`;
  }
  const sid = String(req.headers['mcp-session-id'] || '');
  const rid = Number(sid.split('.')[0]);
  row = (rid && q('SELECT * FROM ai_clients WHERE id = ? AND user_id = ?').get(rid, user.id))
    || q('SELECT * FROM ai_clients WHERE user_id = ? ORDER BY last_seen DESC LIMIT 1').get(user.id);
  if (row && t - (aiTouched.get(row.id) || 0) > 60_000) { aiTouched.set(row.id, t); q('UPDATE ai_clients SET last_seen = ? WHERE id = ?').run(t, row.id); }
  return sid || null;
}
route('GET', '/api/me/ai', ({ user }) => {
  const clients = q('SELECT * FROM ai_clients WHERE user_id = ? ORDER BY last_seen DESC').all(user.id).map(aiOut);
  return { connected: clients.some((c) => now() - c.last_seen < AI_CONNECTED_MS), clients };
});
route('DELETE', '/api/me/ai/:id', ({ user, params }) => {
  q('DELETE FROM ai_clients WHERE id = ? AND user_id = ?').run(Number(params.id), user.id);
  return { ok: true };
});

async function handleMcp(req, res, url) {
  if (req.method === 'OPTIONS') { res.writeHead(204, { Allow: 'POST' }); return res.end(); }
  if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST', 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'Use POST (MCP streamable HTTP, JSON responses)' })); }
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : url.pathname.slice(5) || null;
  const temp = tempKeys.get(token), pass = temp && temp.until > now() ? temp : null, readOnly = !!pass && !pass.run && !pass.note && !pass.dm;
  const user = userByToken(pass ? pass.token : token);
  if (!user) return send(res, 401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Not signed in: use your Loft sign-in key (Loft → Connect AI)' } });
  const body = await readBody(req, 40_000_000); // tool calls may carry a base64 PDF
  const sessionId = noteAiClient(user, body, req);
  if (sessionId) res.setHeader('Mcp-Session-Id', sessionId);
  const proto = (TRUST_PROXY && req.headers['x-forwarded-proto']) || 'http';
  const mcp = createMcp({
    base: `${proto}://${req.headers.host}`,
    tz: String(req.headers['x-loft-tz'] || url.searchParams.get('tz') || ''),
    api: async (method, p, payload) => {
      if (readOnly && method !== 'GET') throw new Error('This key can only read Loft, not change it');
      if (pass && pass.run && method !== 'GET' && p.startsWith('/api/schedules')) throw new Error('A scheduled task cannot set up, change or delete schedules');
      const oneNote = pass && pass.note ? `/api/notes/${pass.note}` : null;
      if (oneNote && method !== 'GET') {
        if (method !== 'PATCH' || p !== oneNote) throw new Error(`This key can only change note ${pass.note}`);
        if (pass.version == null) throw new Error('Read the note with read_note before you change it');
        payload = { ...payload, base_version: pass.version }; // never write over something a person typed in the meantime
      }
      const r = await fetch(`http://127.0.0.1:${server.address().port}${p}`, {
        method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}`, 'X-Loft-Client': 'mcp', 'X-Loft-Base': `${proto}://${req.headers.host}`, ...(pass && pass.dm ? { 'X-Loft-DM': String(pass.dm) } : {}), ...(req.headers['x-loft-agent'] ? { 'X-Loft-Agent': String(req.headers['x-loft-agent']) } : {}) },
        body: payload ? JSON.stringify(payload) : undefined,
      });
      const data = await r.json().catch(() => ({}));
      if (r.status === 409 && oneNote) throw new Error('Someone changed this note while you were working. Read it again with read_note, then save again');
      if (!r.ok) throw new Error(data.error || `Loft returned HTTP ${r.status}`);
      if (oneNote && p === oneNote && data.note) pass.version = data.note.version;
      return data;
    },
  });
  const msgs = Array.isArray(body) ? body : [body];
  const out = (await Promise.all(msgs.map((m) => mcp.handle(m)))).filter(Boolean);
  if (!out.length) { res.writeHead(202); return res.end(); }
  send(res, 200, Array.isArray(body) ? out : out[0]);
}

server.listen(PORT, HOST, () => {
  console.log(`\n  Loft is running → http://localhost:${PORT}`);
  console.log(`  Data: ${path.join(DATA_DIR, 'loft.db')}${INVITE_CODE ? '   (invite code required)' : ''}\n`);
});
