#!/usr/bin/env node
/*
 * Loft MCP server: lets Claude (or any MCP client) read and organize your Loft workspace.
 * Single file, zero dependencies, Node 18+. Speaks MCP over stdio.
 *
 * Config (env vars override the values baked in when downloaded from Loft):
 *   LOFT_URL    e.g. http://localhost:4321
 *   LOFT_TOKEN  your sign-in key (Loft → Connect AI)
 *
 * Claude Desktop config:  { "mcpServers": { "loft": { "command": "node", "args": ["/full/path/loft-mcp.js"] } } }
 * Claude Code:            claude mcp add loft -- node /full/path/loft-mcp.js
 */
'use strict';

const BAKED_URL = "%%LOFT_URL%%";
const BAKED_TOKEN = "%%LOFT_TOKEN%%";
const baked = (v) => (v.startsWith('%%') ? '' : v);
const BASE = (process.env.LOFT_URL || baked(BAKED_URL) || 'http://localhost:4321').replace(/\/+$/, '');
const TOKEN = process.env.LOFT_TOKEN || baked(BAKED_TOKEN);
const VERSION = '1.1.0';
const STATUSES = ['new', 'exploring', 'doing', 'done', 'parked'];

const log = (...a) => process.stderr.write(`[loft-mcp] ${a.join(' ')}\n`);

// ------------------------------------------------------------------ Loft API
async function api(method, path, body) {
  if (!TOKEN) throw new Error('No Loft sign-in key configured. Download the MCP file from Loft → Connect AI, or set LOFT_TOKEN.');
  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}`, 'X-Loft-Client': 'mcp' },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new Error(`Could not reach Loft at ${BASE}. Is the server running? (${e.message})`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Loft returned HTTP ${res.status}`);
  return data;
}
const qs = (o) => {
  const p = Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}=${encodeURIComponent(v)}`);
  return p.length ? `?${p.join('&')}` : '';
};

// ------------------------------------------------------------------ formatting (LLM-friendly plain text)
const pad = (n) => String(n).padStart(2, '0');
function fmtTime(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fmtMsg(m, indent = '') {
  const flags = [m.via_ai ? 'via AI' : '', m.pinned ? 'pinned' : '', m.edited_at ? 'edited' : ''].filter(Boolean);
  const head = `${indent}[msg ${m.id}] ${fmtTime(m.created_at)} ${m.user.name}${flags.length ? ` (${flags.join(', ')})` : ''}:`;
  const bodyIndent = indent.replace('↳', ' ');
  const body = m.body.split('\n').map((l) => `${bodyIndent}  ${l}`).join('\n');
  const extra = [];
  if (m.reactions && m.reactions.length) extra.push(`reactions: ${m.reactions.map((r) => `${r.emoji}×${r.users.length} (${r.users.join(', ')})`).join(' ')}`);
  if (!m.replies && m.reply_count) extra.push(`${m.reply_count} thread repl${m.reply_count === 1 ? 'y' : 'ies'} (read_thread ${m.id})`);
  let out = `${head}\n${body}${extra.length ? `\n${bodyIndent}  [${extra.join(' · ')}]` : ''}`;
  if (m.replies && m.replies.length) out += '\n' + m.replies.map((r) => fmtMsg(r, indent + '    ↳ ')).join('\n');
  return out;
}
const fmtNoteLine = (n) => `- [note ${n.id}] "${n.title}"${n.topic_name ? ` in #${n.topic_name}` : ''} · updated ${fmtTime(n.updated_at)}${n.updated_by ? ` by ${n.updated_by}` : ''}${n.via_ai ? ' (AI-edited)' : ''}${n.excerpt ? `\n    ${n.excerpt.slice(0, 140)}` : ''}`;
const fmtIdea = (i) => `- [idea ${i.id}] (${i.status}) ${i.title}${i.topic_name ? ` · #${i.topic_name}` : ''} · ▲${i.voters.length}${i.voters.length ? ` (${i.voters.join(', ')})` : ''} · by ${i.created_by || 'unknown'}${i.source_message_id ? ` · from msg ${i.source_message_id}` : ''}${i.body ? `\n    ${i.body.replace(/\n+/g, ' ').slice(0, 300)}` : ''}`;

// ------------------------------------------------------------------ tools
// Calendar times: shown in this computer's timezone, with the offset, so the AI can reason about "tomorrow 3pm".
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local time';
function offsetStr(d) { const o = -d.getTimezoneOffset(); const a = Math.abs(o); return `UTC${o >= 0 ? '+' : '-'}${pad(Math.floor(a / 60))}:${pad(a % 60)}`; }
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const fmtDay = (d) => `${DOW[d.getDay()]} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const nowLine = () => { const n = new Date(); return `Now: ${fmtDay(n)} ${pad(n.getHours())}:${pad(n.getMinutes())} (${TZ}, ${offsetStr(n)})`; };
function fmtEvent(e) {
  let when;
  if (e.all_day) {
    const s = new Date(e.start_date + 'T00:00:00'); const en = new Date(e.end_date + 'T00:00:00');
    when = e.start_date === e.end_date ? `${fmtDay(s)} all day` : `${fmtDay(s)} → ${fmtDay(en)} all day`;
  } else {
    const s = new Date(e.start); const en = new Date(e.end);
    const t = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    when = s.toDateString() === en.toDateString() ? `${fmtDay(s)} ${t(s)}–${t(en)}` : `${fmtDay(s)} ${t(s)} → ${fmtDay(en)} ${t(en)}`;
  }
  const bits = [e.topic_name ? `#${e.topic_name}` : '', e.location, e.attendees.length ? `with ${e.attendees.map((a) => a.name).join(', ')}` : '', e.via_ai ? 'AI-edited' : ''].filter(Boolean);
  return `- [event ${e.id}] ${when} "${e.title}"${bits.length ? ' · ' + bits.join(' · ') : ''}${e.description ? `\n    ${e.description.replace(/\n+/g, ' ').slice(0, 300)}` : ''}`;
}
// Local "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM" (no offset) → ISO with this computer's offset, so the server stores the right instant.
function toIso(v, allDay) {
  if (v == null || v === '') return undefined;
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return allDay ? s : new Date(s + 'T00:00:00').toISOString();
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?$/.test(s)) return new Date(s.replace(' ', 'T')).toISOString();
  return s; // already has Z or an offset
}
const WHEN_DESC = 'Local date/time like "2026-03-04T15:00" (read as this computer\'s timezone, see list_events "Now:"), or with an explicit offset like "2026-03-04T15:00:00-08:00". For all-day events use a date "2026-03-04".';
const eventFields = {
  title: { type: 'string' },
  start: { type: 'string', description: WHEN_DESC },
  end: { type: 'string', description: 'Same format as start. Optional: defaults to 1 hour after start (or the same day for all-day). For all-day events the end date is inclusive.' },
  all_day: { type: 'boolean' },
  location: { type: 'string', description: 'Room, address or video link' },
  description: { type: 'string', description: 'Agenda, prep notes, links' },
  topic: { type: 'string', description: 'Topic the event belongs to (optional)' },
  attendees: { type: 'array', items: { type: 'string' }, description: 'Teammate names. Replaces the whole list on update.' },
};
const eventBody = (a) => ({
  title: a.title, all_day: a.all_day, location: a.location, description: a.description, attendees: a.attendees,
  start: toIso(a.start, a.all_day), end: toIso(a.end, a.all_day),
  ...(a.topic !== undefined ? { topic: a.topic ? String(a.topic).replace(/^#/, '') : null } : {}),
});

const topicArg = { type: 'string', description: 'Topic name (e.g. "product" or "#product") or numeric id' };
const RO = { readOnlyHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

const tools = [
  {
    name: 'list_topics',
    description: 'Overview of the Loft workspace: every topic (channel) with its description, message/note/open-idea counts and last activity, plus the team members. Start here.',
    inputSchema: { type: 'object', properties: { include_archived: { type: 'boolean', description: 'Also list archived topics' } } },
    annotations: RO,
    async run({ include_archived }) {
      const [{ topics }, { users, online }, { user }] = await Promise.all([api('GET', '/api/topics'), api('GET', '/api/users'), api('GET', '/api/me')]);
      const rows = topics.filter((t) => include_archived || !t.archived).map((t) =>
        `- #${t.name} (id ${t.id})${t.archived ? ' [archived]' : ''}: ${t.description || 'no description'} · ${t.message_count} messages · ${t.note_count} notes · ${t.open_ideas} open ideas · last activity ${t.last_activity ? fmtTime(t.last_activity) : 'never'}`);
      return `You are acting as ${user.name} in this Loft workspace (${BASE}).\n\nTopics:\n${rows.join('\n') || '(none)'}\n\nTeam: ${users.map((u) => u.name + (online.includes(u.id) ? ' (online)' : '')).join(', ')}`;
    },
  },
  {
    name: 'read_topic',
    description: 'Read the chat in a topic, oldest to newest, with thread replies inlined. Use this to summarize a conversation, find decisions, or get context before posting.',
    inputSchema: {
      type: 'object', required: ['topic'],
      properties: {
        topic: topicArg,
        hours: { type: 'number', description: 'Only messages (or threads with replies) from the last N hours. Omit for the most recent messages.' },
        limit: { type: 'number', description: 'Max top-level messages (default 100, max 500)' },
        include_replies: { type: 'boolean', description: 'Inline thread replies (default true)' },
      },
    },
    annotations: RO,
    async run({ topic, hours, limit, include_replies = true }) {
      const since = hours ? Date.now() - hours * 3600_000 : undefined;
      const r = await api('GET', `/api/topics/${encodeURIComponent(String(topic).replace(/^#/, ''))}/messages${qs({ limit: limit || 100, since, include_replies: include_replies ? 1 : undefined })}`);
      const head = `#${r.topic.name}: ${r.topic.description || 'no description'}\n${r.messages.length} top-level message(s)${hours ? ` active in the last ${hours}h` : ''}${r.has_more ? ' (older messages exist; raise limit to see more)' : ''}.`;
      return `${head}\n\n${r.messages.map((m) => fmtMsg(m)).join('\n\n') || '(no messages)'}`;
    },
  },
  {
    name: 'read_thread',
    description: 'Read one thread: the root message and all its replies.',
    inputSchema: { type: 'object', required: ['message_id'], properties: { message_id: { type: 'number', description: 'Id of the root message or any reply in the thread' } } },
    annotations: RO,
    async run({ message_id }) {
      const r = await api('GET', `/api/messages/${message_id}/thread`);
      return `Thread in #${r.root.topic_name}:\n\n${fmtMsg({ ...r.root, replies: r.replies })}`;
    },
  },
  {
    name: 'get_activity',
    description: 'Everything that happened across the workspace (or one topic) in a time window: new messages and thread replies grouped by topic, notes edited, ideas added or moved. Ideal for "catch me up", daily digests and weekly summaries.',
    inputSchema: {
      type: 'object',
      properties: { hours: { type: 'number', description: 'Look back this many hours (default 24, max 2160)' }, topic: { ...topicArg, description: 'Limit to one topic (optional)' } },
    },
    annotations: RO,
    async run({ hours = 24, topic }) {
      const r = await api('GET', `/api/activity${qs({ hours, topic: topic && String(topic).replace(/^#/, '') })}`);
      const parts = [`Activity since ${fmtTime(r.since)} (last ${hours}h)${topic ? ` in #${String(topic).replace(/^#/, '')}` : ''}:`];
      if (!r.topics.length && !r.notes.length && !r.ideas.length) return parts[0] + '\n\nNothing new.';
      for (const g of r.topics) {
        parts.push(`\n## #${g.topic.name} (${g.messages.filter((m) => !m.before_window).length} new)`);
        const roots = g.messages.filter((m) => !m.parent_id).map((m) => ({ ...m, replies: g.messages.filter((r) => r.parent_id === m.id) }));
        for (const m of roots) parts.push((m.before_window ? '(older thread with new replies)\n' : '') + fmtMsg(m));
      }
      if (r.notes.length) parts.push(`\n## Notes edited\n${r.notes.map(fmtNoteLine).join('\n')}`);
      if (r.ideas.length) parts.push(`\n## Ideas added or changed\n${r.ideas.map(fmtIdea).join('\n')}`);
      return parts.join('\n');
    },
  },
  {
    name: 'search',
    description: 'Full-text search across messages, notes and ideas.',
    inputSchema: { type: 'object', required: ['query'], properties: { query: { type: 'string' }, topic: { ...topicArg, description: 'Limit to one topic (optional)' }, limit: { type: 'number', description: 'Max results per kind (default 30)' } } },
    annotations: RO,
    async run({ query, topic, limit }) {
      const r = await api('GET', `/api/search${qs({ q: query, topic: topic && String(topic).replace(/^#/, ''), limit })}`);
      const out = [`Search results for "${query}":`];
      out.push(`\nMessages (${r.messages.length}):\n${r.messages.map((m) => `#${m.topic_name}${m.parent_id ? ` (thread ${m.parent_id})` : ''} ${fmtMsg(m)}`).join('\n') || '(none)'}`);
      out.push(`\nNotes (${r.notes.length}):\n${r.notes.map(fmtNoteLine).join('\n') || '(none)'}`);
      out.push(`\nIdeas (${r.ideas.length}):\n${r.ideas.map(fmtIdea).join('\n') || '(none)'}`);
      return out.join('\n');
    },
  },
  {
    name: 'post_message',
    description: 'Post a message to a topic, or reply in a thread. Posts appear as the user with a "via AI" label. Markdown is supported. Only post when the user asked you to.',
    inputSchema: {
      type: 'object', required: ['topic', 'text'],
      properties: { topic: topicArg, text: { type: 'string', description: 'Message body (Markdown)' }, thread_id: { type: 'number', description: 'Reply in this thread (id of the root or any reply)' } },
    },
    annotations: WRITE,
    async run({ topic, text, thread_id }) {
      const { message } = await api('POST', `/api/topics/${encodeURIComponent(String(topic).replace(/^#/, ''))}/messages`, { body: text, parent_id: thread_id });
      return `Posted [msg ${message.id}] in #${message.topic_name}${message.parent_id ? ` (thread ${message.parent_id})` : ''}.`;
    },
  },
  {
    name: 'create_topic',
    description: 'Create a new topic (channel).',
    inputSchema: { type: 'object', required: ['name'], properties: { name: { type: 'string', description: 'Short name, lowercase-with-dashes' }, description: { type: 'string' } } },
    annotations: WRITE,
    async run({ name, description }) {
      const { topic } = await api('POST', '/api/topics', { name, description });
      return `Created #${topic.name} (id ${topic.id}).`;
    },
  },
  {
    name: 'list_notes',
    description: 'List shared notes (docs), optionally for one topic, newest first, with excerpts.',
    inputSchema: { type: 'object', properties: { topic: { ...topicArg, description: 'Only notes in this topic (optional)' } } },
    annotations: RO,
    async run({ topic }) {
      const { notes } = await api('GET', `/api/notes${qs({ topic: topic && String(topic).replace(/^#/, '') })}`);
      return notes.length ? `${notes.length} note(s):\n${notes.map(fmtNoteLine).join('\n')}` : 'No notes yet.';
    },
  },
  {
    name: 'read_note',
    description: 'Read the full Markdown content of a note.',
    inputSchema: { type: 'object', required: ['note_id'], properties: { note_id: { type: 'number' } } },
    annotations: RO,
    async run({ note_id }) {
      const { note } = await api('GET', `/api/notes/${note_id}`);
      return `[note ${note.id}] "${note.title}"${note.topic_name ? ` in #${note.topic_name}` : ''} · version ${note.version} · updated ${fmtTime(note.updated_at)}${note.updated_by ? ` by ${note.updated_by}` : ''}\n\n${note.body || '(empty)'}`;
    },
  },
  {
    name: 'create_note',
    description: 'Create a shared note (Markdown doc), e.g. to save a summary, meeting notes, a plan or an organized list of ideas. Supports headings, lists, "- [ ] tasks", **bold**, links.',
    inputSchema: { type: 'object', required: ['title', 'body'], properties: { title: { type: 'string' }, body: { type: 'string', description: 'Markdown content' }, topic: { ...topicArg, description: 'Topic to file it under (optional)' } } },
    annotations: WRITE,
    async run({ title, body, topic }) {
      const { note } = await api('POST', '/api/notes', { title, body, topic: topic && String(topic).replace(/^#/, '') });
      return `Created [note ${note.id}] "${note.title}"${note.topic_name ? ` in #${note.topic_name}` : ''}. Open it in Loft: ${BASE}/#/${note.topic_name ? `t/${note.topic_name}/notes` : 'notes'}/${note.id}`;
    },
  },
  {
    name: 'update_note',
    description: 'Edit a note. mode "append" (default) adds text at the end, which is safest when others may be editing; "prepend" adds at the top; "replace" overwrites the whole body (read it first). Can also rename or move it to a topic.',
    inputSchema: {
      type: 'object', required: ['note_id'],
      properties: {
        note_id: { type: 'number' }, body: { type: 'string', description: 'Markdown text' },
        mode: { type: 'string', enum: ['append', 'prepend', 'replace'] }, title: { type: 'string' },
        topic: { ...topicArg, description: 'Move the note to this topic' },
      },
    },
    annotations: { ...WRITE, destructiveHint: true },
    async run({ note_id, body, mode = 'append', title, topic }) {
      const payload = { title, mode };
      if (body != null) payload.body = body;
      if (topic) payload.topic = String(topic).replace(/^#/, '');
      const { note } = await api('PATCH', `/api/notes/${note_id}`, payload);
      return `Updated [note ${note.id}] "${note.title}" (now version ${note.version}).`;
    },
  },
  {
    name: 'list_ideas',
    description: `List ideas from the Ideas board with status (${STATUSES.join(' → ')}), votes, author and source message.`,
    inputSchema: { type: 'object', properties: { topic: { ...topicArg, description: 'Only ideas in this topic (optional)' }, status: { type: 'string', enum: STATUSES } } },
    annotations: RO,
    async run({ topic, status }) {
      const { ideas } = await api('GET', `/api/ideas${qs({ topic: topic && String(topic).replace(/^#/, ''), status })}`);
      if (!ideas.length) return 'No ideas match.';
      const by = STATUSES.map((s) => [s, ideas.filter((i) => i.status === s)]).filter(([, l]) => l.length);
      return by.map(([s, l]) => `${s.toUpperCase()} (${l.length})\n${l.map(fmtIdea).join('\n')}`).join('\n\n');
    },
  },
  {
    name: 'create_idea',
    description: 'Add an idea card to the Ideas board. Link it to the chat message it came from with source_message_id when you extract ideas from conversations. Check list_ideas first to avoid duplicates.',
    inputSchema: {
      type: 'object', required: ['title'],
      properties: {
        title: { type: 'string', description: 'Short, specific title' }, details: { type: 'string', description: 'Why it matters, context, open questions' },
        topic: topicArg, status: { type: 'string', enum: STATUSES }, source_message_id: { type: 'number' },
      },
    },
    annotations: WRITE,
    async run({ title, details, topic, status, source_message_id }) {
      const { idea } = await api('POST', '/api/ideas', { title, body: details, topic: topic && String(topic).replace(/^#/, ''), status, source_message_id });
      return `Added [idea ${idea.id}] "${idea.title}" (${idea.status})${idea.topic_name ? ` in #${idea.topic_name}` : ''}.`;
    },
  },
  {
    name: 'update_idea',
    description: 'Update an idea: move it between statuses, rewrite title/details (e.g. when merging duplicates), or move it to another topic.',
    inputSchema: {
      type: 'object', required: ['idea_id'],
      properties: { idea_id: { type: 'number' }, title: { type: 'string' }, details: { type: 'string' }, status: { type: 'string', enum: STATUSES }, topic: topicArg },
    },
    annotations: WRITE,
    async run({ idea_id, title, details, status, topic }) {
      const { idea } = await api('PATCH', `/api/ideas/${idea_id}`, { title, body: details, status, ...(topic ? { topic: String(topic).replace(/^#/, '') } : {}) });
      return `Updated [idea ${idea.id}] "${idea.title}" → ${idea.status}.`;
    },
  },
  {
    name: 'list_events',
    description: 'List events on the team calendar. Always call this before scheduling, to see what exists, check for clashes and get the current date and timezone ("Now:" line).',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Start of range, e.g. "2026-03-01" (default: now)' },
        days: { type: 'number', description: 'How many days from "from" (default 14, max 366)' },
        topic: { ...topicArg, description: 'Only events in this topic (optional)' },
        attendee: { type: 'string', description: 'Only events this teammate is attending (optional)' },
      },
    },
    annotations: RO,
    async run({ from, days = 14, topic, attendee }) {
      const start = from ? new Date(toIso(from, false)) : new Date();
      const end = new Date(start.getTime() + Math.min(Math.max(Number(days) || 14, 1), 366) * 864e5);
      const { events } = await api('GET', `/api/calendar${qs({ from: start.toISOString(), to: end.toISOString(), topic: topic && String(topic).replace(/^#/, ''), attendee })}`);
      return `${nowLine()}\nEvents ${fmtDay(start)} → ${fmtDay(end)}${topic ? ` in #${String(topic).replace(/^#/, '')}` : ''}${attendee ? ` with ${attendee}` : ''}:\n${events.length ? events.map(fmtEvent).join('\n') : '(none)'}`;
    },
  },
  {
    name: 'create_event',
    description: 'Add an event to the team calendar. Check list_events first for duplicates and clashes. Only create events the user asked for or confirmed.',
    inputSchema: { type: 'object', required: ['title', 'start'], properties: eventFields },
    annotations: WRITE,
    async run(a) {
      const { event } = await api('POST', '/api/calendar', eventBody(a));
      return `Added:\n${fmtEvent(event)}`;
    },
  },
  {
    name: 'update_event',
    description: 'Change an event: reschedule (start/end; moving start alone keeps the duration), rename, change location, topic, notes or attendees. Only pass the fields to change.',
    inputSchema: { type: 'object', required: ['event_id'], properties: { event_id: { type: 'number' }, ...eventFields } },
    annotations: WRITE,
    async run({ event_id, ...a }) {
      const { event } = await api('PATCH', `/api/calendar/${event_id}`, eventBody(a));
      return `Updated:\n${fmtEvent(event)}`;
    },
  },
  {
    name: 'delete_event',
    description: 'Delete an event from the team calendar. Confirm with the user first.',
    inputSchema: { type: 'object', required: ['event_id'], properties: { event_id: { type: 'number' } } },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    async run({ event_id }) {
      const { event } = await api('GET', `/api/calendar/${event_id}`);
      await api('DELETE', `/api/calendar/${event_id}`);
      return `Deleted [event ${event.id}] "${event.title}".`;
    },
  },
  {
    name: 'pin_message',
    description: 'Pin (or unpin) a message, e.g. a decision or key link, so the team can find it in the Pinned tab.',
    inputSchema: { type: 'object', required: ['message_id'], properties: { message_id: { type: 'number' }, pinned: { type: 'boolean', description: 'Default true' } } },
    annotations: WRITE,
    async run({ message_id, pinned = true }) {
      await api('PATCH', `/api/messages/${message_id}`, { pinned });
      return `${pinned ? 'Pinned' : 'Unpinned'} msg ${message_id}.`;
    },
  },
];

// ------------------------------------------------------------------ prompts (show up as slash-commands / templates in clients)
const prompts = [
  {
    name: 'summarize_topic',
    description: 'Summarize a Loft topic: decisions, open questions, action items, ideas',
    arguments: [{ name: 'topic', description: 'Topic name', required: true }, { name: 'days', description: 'How many days back (default 3)' }],
    text: ({ topic, days = 3 }) => `Summarize the #${String(topic).replace(/^#/, '')} topic in Loft over the last ${days} day(s).
Use read_topic with hours=${Number(days) * 24} (thread replies included). Then write a concise summary with these sections:
1. TL;DR (2-3 sentences)
2. Decisions made (who decided, with [msg id])
3. Open questions / disagreements
4. Action items: "- [ ] task (owner)"
5. New ideas raised
Show me the summary, then ask whether to save it as a note in that topic (create_note titled "Summary: #topic, <date range>") and whether to add any new ideas to the Ideas board.`,
  },
  {
    name: 'catch_me_up',
    description: 'What did I miss in Loft?',
    arguments: [{ name: 'hours', description: 'How far back (default 24)' }],
    text: ({ hours = 24 }) => `Catch me up on Loft. Call list_topics, then get_activity with hours=${hours}.
Give me a short digest grouped by topic: what happened, anything that mentions me or needs my reply (quote [msg id]), decisions, and notes or ideas that changed. Put the most important items first. Keep it skimmable.`,
  },
  {
    name: 'organize_ideas',
    description: 'Pull ideas out of chat and tidy up the Ideas board',
    arguments: [{ name: 'topic', description: 'Topic (optional, default: whole workspace)' }, { name: 'days', description: 'How many days of chat to scan (default 7)' }],
    text: ({ topic, days = 7 }) => `Help organize ideas in Loft${topic ? ` for #${String(topic).replace(/^#/, '')}` : ''}.
1. list_ideas${topic ? ` for that topic` : ''} to see the current board.
2. Scan chat with get_activity (hours=${Number(days) * 24}${topic ? `, topic=${topic}` : ''}) for ideas, proposals and feature requests that are not on the board yet.
3. Propose: new idea cards (title, 1-2 line details, source [msg id]), duplicates to merge, and status changes (new/exploring/doing/done/parked) with a one-line reason each. Group related ideas into themes.
4. Ask me to confirm, then apply with create_idea (with source_message_id) and update_idea. Finally offer to write an "Ideas overview" note grouping the themes.`,
  },
  {
    name: 'meeting_notes',
    description: 'Turn a discussion into clean meeting notes',
    arguments: [{ name: 'topic', description: 'Topic name', required: true }, { name: 'hours', description: 'Window in hours (default 4)' }],
    text: ({ topic, hours = 4 }) => `Turn the last ${hours} hours of #${String(topic).replace(/^#/, '')} in Loft into meeting notes.
Read it with read_topic (hours=${hours}). Write Markdown with: Attendees (who spoke), Agenda/topics covered, Decisions, Action items as "- [ ] task — owner", Follow-ups.
Then save it with create_note in that topic, titled "Notes: <short subject> (<date>)", and pin the most important decision message with pin_message if there is a clear one (ask first).`,
  },
  {
    name: 'schedule_from_chat',
    description: 'Find meetings and deadlines agreed in chat and put them on the calendar',
    arguments: [{ name: 'topic', description: 'Topic (optional, default: whole workspace)' }, { name: 'days', description: 'How many days of chat to scan (default 7)' }],
    text: ({ topic, days = 7 }) => `Help keep the Loft calendar up to date${topic ? ` for #${String(topic).replace(/^#/, '')}` : ''}.
1. list_events for the next 30 days${topic ? ` in that topic` : ''} (note the "Now:" line for today's date and timezone).
2. Scan chat with get_activity (hours=${Number(days) * 24}${topic ? `, topic=${topic}` : ''}) for meetings, calls, launches and deadlines people agreed on.
3. Propose a list: events to add (title, date/time, attendees, topic, source [msg id]), events whose time changed in chat, and any clashes. Mark anything ambiguous (no time, unclear date) instead of guessing.
4. Ask me to confirm, then apply with create_event / update_event. Put the source [msg id] in each event's description.`,
  },
];

// ------------------------------------------------------------------ JSON-RPC over stdio
const write = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const reply = (id, result) => write({ jsonrpc: '2.0', id, result });
const replyErr = (id, code, message) => write({ jsonrpc: '2.0', id, error: { code, message } });

async function handle(msg) {
  const { id, method, params = {} } = msg;
  const isRequest = id !== undefined && id !== null;
  try {
    switch (method) {
      case 'initialize':
        return reply(id, {
          protocolVersion: params.protocolVersion || '2025-06-18',
          capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
          serverInfo: { name: 'loft', title: 'Loft', version: VERSION },
          instructions: 'Loft is the team\'s chat + shared notes + ideas board. Topics are channels; messages can have thread replies; notes are shared Markdown docs; ideas move through new → exploring → doing → done/parked; the calendar holds team events (use list_events first to get today\'s date and timezone). Read before you write. Cite messages as [msg id]. Only post messages, edit notes, change ideas or calendar events when the user asks; prefer update_note mode "append" over "replace".',
        });
      case 'notifications/initialized':
      case 'notifications/cancelled':
        return;
      case 'ping':
        return reply(id, {});
      case 'tools/list':
        return reply(id, { tools: tools.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations })) });
      case 'tools/call': {
        const tool = tools.find((t) => t.name === params.name);
        if (!tool) return replyErr(id, -32602, `Unknown tool: ${params.name}`);
        try {
          const text = await tool.run(params.arguments || {});
          return reply(id, { content: [{ type: 'text', text }] });
        } catch (e) {
          return reply(id, { content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true });
        }
      }
      case 'prompts/list':
        return reply(id, { prompts: prompts.map(({ name, description, arguments: args }) => ({ name, description, arguments: args })) });
      case 'prompts/get': {
        const p = prompts.find((x) => x.name === params.name);
        if (!p) return replyErr(id, -32602, `Unknown prompt: ${params.name}`);
        return reply(id, { description: p.description, messages: [{ role: 'user', content: { type: 'text', text: p.text(params.arguments || {}) } }] });
      }
      case 'resources/list': return reply(id, { resources: [] });
      case 'resources/templates/list': return reply(id, { resourceTemplates: [] });
      default:
        if (isRequest) replyErr(id, -32601, `Method not found: ${method}`);
    }
  } catch (e) {
    log('error', e.stack || e.message);
    if (isRequest) replyErr(id, -32603, e.message);
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    for (const m of Array.isArray(msg) ? msg : [msg]) handle(m);
  }
});
process.stdin.on('end', () => process.exit(0));
log(`ready · ${BASE}${TOKEN ? '' : ' · WARNING: no LOFT_TOKEN set'}`);
