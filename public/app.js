/* Loft web client — vanilla JS, no build step. */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = window.escapeHtml;
const md = (s, o) => window.renderMarkdown(s, o);
const SESSION = Math.random().toString(36).slice(2);
const EMOJIS = ['👍', '❤️', '😂', '🎉', '🙌', '👀', '✅', '🔥'];
const STATUS = { new: '💭 New', exploring: '🔍 Exploring', doing: '🚧 Doing', done: '✅ Done', parked: '🅿️ Parked' };

const S = {
  token: localStorage.getItem('loft_token'), me: null, config: null,
  topics: [], users: [], online: new Set(), route: {},
  messages: [], hasMore: false, thread: null, editingId: null, editDraft: '',
  notes: [], note: null, noteDirty: false, noteSaving: false, noteTimer: null, noteConflict: null, noteMode: 'edit',
  ideas: [], pins: [],
};

// ------------------------------------------------------------------ utils
async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${S.token}`, 'X-Loft-Session': SESSION },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status, data });
  return data;
}
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 2600);
}
const fail = (e) => { console.error(e); toast(e.message || 'Something went wrong'); };
const timeLabel = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fullTime = (ts) => new Date(ts).toLocaleString();
function dayLabel(ts) {
  const d = new Date(ts), today = new Date(); const y = new Date(); y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}
function ago(ts) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 50) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)}d ago`;
  return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
}
const avatar = (u, cls = '') => `<div class="avatar ${cls}" style="background:${u?.color || '#999'}" title="${esc(u?.name || '')}">${esc((u?.name || '?')[0].toUpperCase())}</div>`;
const currentTopic = () => S.topics.find((t) => t.id === S.route.topicId) || null;
const topicById = (id) => S.topics.find((t) => t.id === id);
const userByName = (n) => S.users.find((u) => u.name.toLowerCase() === String(n).toLowerCase());
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const plain = (s) => String(s || '').replace(/- \[[ xX]\]/g, '☐').replace(/[#*_`>]+/g, '').replace(/\s+/g, ' ').trim();
function decorate(root) {
  for (const el of $$('.mention', root)) if (S.me && el.dataset.mention.toLowerCase() === S.me.name.toLowerCase()) el.classList.add('me');
}

// ------------------------------------------------------------------ boot / join
async function boot() {
  S.config = await fetch('/api/config').then((r) => r.json());
  document.title = S.config.workspace;
  $('#join-workspace').textContent = S.config.workspace;
  $('#ws-name').textContent = S.config.workspace;
  $('#invite-row').hidden = !S.config.invite_required;
  if (S.token) {
    try { S.me = (await api('GET', '/api/me')).user; } catch { S.token = null; localStorage.removeItem('loft_token'); }
  }
  if (!S.me) return showJoin();
  await startApp();
}

function showJoin() {
  $('#join').hidden = false; $('#app').hidden = true;
  const form = $('#join-form');
  const invite = new URLSearchParams(location.search).get('invite');
  if (invite) form.invite.value = invite;
  form.onsubmit = async (e) => {
    e.preventDefault();
    $('#join-error').textContent = '';
    try {
      const r = await fetch('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: form.name.value, invite: form.invite.value }) });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error);
      S.token = data.token; S.me = data.user; localStorage.setItem('loft_token', data.token);
      history.replaceState(null, '', location.pathname + location.hash);
      $('#join').hidden = true; await startApp();
    } catch (err) { $('#join-error').textContent = err.message; }
  };
  $('#key-signin').onclick = async () => {
    S.token = form.key.value.trim();
    try { S.me = (await api('GET', '/api/me')).user; localStorage.setItem('loft_token', S.token); $('#join').hidden = true; await startApp(); }
    catch { $('#join-error').textContent = 'That key did not work.'; }
  };
}

async function startApp() {
  $('#app').hidden = false;
  const [{ topics }, users] = await Promise.all([api('GET', '/api/topics'), api('GET', '/api/users')]);
  S.topics = topics; S.users = users.users; S.online = new Set(users.online);
  $('#me').innerHTML = `${avatar(S.me, 'sm')}<span style="flex:1">${esc(S.me.name)}</span><button class="icon-btn" title="Sign out" data-action="logout">⎋</button>`;
  renderTeam();
  connectEvents();
  if (window.Notification && Notification.permission === 'default') {
    document.addEventListener('click', () => Notification.requestPermission().catch(() => {}), { once: true });
  }
  window.addEventListener('hashchange', onRoute);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') markRead(); });
  onRoute();
  refreshAssistantButton();
  showAssistantDigest().catch(() => {});
}

// ------------------------------------------------------------------ away assistant
async function refreshAssistantButton() {
  const r = await api('GET', '/api/me/assistant').catch(() => null); if (!r) return;
  S.assistant = r;
  const label = { off: 'off', urgent: 'urgent only', all: 'on' }[r.settings.mode];
  $('#assistant-btn').innerHTML = `🤖 Away assistant <span class="pill ${r.settings.mode !== 'off' ? 'on' : ''}">${label}</span>`;
}
function assistantModal() {
  const r = S.assistant || { settings: { mode: 'off', only_when_away: true, notes: '' }, available: false };
  const s = r.settings;
  const opt = (v, title, desc) => `<label class="choice"><input type="radio" name="mode" value="${v}" ${s.mode === v ? 'checked' : ''} ${!r.available && v !== 'off' ? 'disabled' : ''}><span><b>${title}</b><br><span class="muted small">${desc}</span></span></label>`;
  openModal(`
    <h3>🤖 Away assistant</h3>
    <p class="muted">When a teammate @mentions you and you're away, Claude replies in the thread for you. Every reply is labelled <span class="ai-badge">🤖 away assistant</span> and says it isn't you. It answers from what ${esc(S.config.workspace)} knows about you (your messages, notes and ideas), shows a confidence score, always ends by asking people to wait for you to confirm, never commits you to anything, and replies at most once per thread.</p>
    ${r.available ? '' : '<p class="warn small">This server isn\'t set up for it yet: whoever hosts it needs to add an <code>ANTHROPIC_API_KEY</code> environment variable.</p>'}
    <form id="assistant-form" class="grid-gap">
      ${opt('off', 'Off', 'Mentions wait for you.')}
      ${opt('urgent', 'Urgent mentions only', 'Replies when the sender marks it 🚨 urgent, or Claude judges it urgent (something broken, blocked, or due today).')}
      ${opt('all', 'All mentions', 'Replies to any mention where it has something useful to say.')}
      <label class="check"><input type="checkbox" name="away" ${s.only_when_away ? 'checked' : ''}> Only when I'm offline (no Loft window open)</label>
      <label>Things your assistant should know <span class="muted small">(optional)</span><textarea name="notes" maxlength="1000" placeholder="e.g. On vacation until Monday. Sam covers billing questions. For outages, page Priya.">${esc(s.notes)}</textarea></label>
      <div class="actions"><button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit">Save</button></div>
    </form>`);
  $('#assistant-form').onsubmit = async (e) => {
    e.preventDefault(); const f = e.target;
    try {
      S.assistant = await api('PUT', '/api/me/assistant', { mode: f.mode.value, only_when_away: f.away.checked, notes: f.notes.value });
      closeModal(); refreshAssistantButton(); toast('Away assistant saved');
    } catch (err) { fail(err); }
  };
}
async function showAssistantDigest() {
  const { entries } = await api('GET', '/api/me/assistant/log?unseen=1');
  if (!entries.length) return;
  openModal(`
    <h3>🤖 While you were away</h3>
    <p class="muted">Your assistant answered ${entries.length} mention${entries.length === 1 ? '' : 's'}. Check what it said and follow up where needed. You can delete any of its replies.</p>
    ${entries.map((e) => `<div class="digest-item">
      <div class="small"><b>${esc(e.from || 'Someone')}</b> in #${esc(e.topic_name || '?')} · ${ago(e.created_at)} ${e.urgent ? '<span class="urgent-badge">🚨 URGENT</span>' : ''}</div>
      <div class="quote">${esc(e.trigger_excerpt)}</div>
      <div class="small muted">Assistant replied: ${esc((e.reply || '(deleted)').replace(/^🤖[^\n]*\n+/, '').slice(0, 240))}</div>
      ${e.trigger_id ? `<button class="btn sm" data-action="assistant-open" data-id="${e.thread_id}" data-topic="${topicIdByName(e.topic_name)}">Open thread</button>` : ''}
    </div>`).join('')}
    <div class="actions"><button class="btn primary" data-action="assistant-seen">Got it</button></div>`, { cls: 'wide' });
}
const topicIdByName = (name) => (S.topics.find((t) => t.name === name) || {}).id || '';

// ------------------------------------------------------------------ live events
function connectEvents() {
  let opened = false;
  const es = new EventSource(`/api/events?token=${encodeURIComponent(S.token)}`);
  es.onopen = () => { if (opened) { refreshTopics(); reloadView(); } opened = true; };
  es.onmessage = (e) => { try { handleEvent(JSON.parse(e.data)); } catch (err) { console.error(err); } };
}

const refreshTopics = debounce(async () => {
  S.topics = (await api('GET', '/api/topics')).topics;
  renderSidebar(); renderHeader();
}, 250);

function upsert(list, item, key = 'id') {
  const i = list.findIndex((x) => x[key] === item[key]);
  if (i >= 0) list[i] = { ...list[i], ...item }; else list.push(item);
}

function handleEvent(ev) {
  switch (ev.type) {
    case 'presence': S.online = new Set(ev.online); renderTeam(); break;
    case 'user.joined': if (!S.users.some((u) => u.id === ev.user.id)) S.users.push(ev.user); renderTeam(); break;
    case 'topic.changed': refreshTopics(); break;
    case 'message.created': {
      const m = ev.message;
      maybeNotify(m);
      if (!m.parent_id && S.route.tab === 'chat' && S.route.topicId === m.topic_id) {
        if (!S.messages.some((x) => x.id === m.id)) { S.messages.push(m); renderMessages(m.user.id === S.me.id); markRead(); }
      } else if (!m.parent_id) refreshTopics();
      if (m.parent_id && S.thread && S.thread.root.id === m.parent_id && !S.thread.replies.some((x) => x.id === m.id)) {
        S.thread.replies.push(m); renderThreadMessages(m.user.id === S.me.id);
      }
      break;
    }
    case 'message.updated': {
      const m = ev.message;
      const i = S.messages.findIndex((x) => x.id === m.id);
      if (i >= 0 && S.editingId !== m.id) { S.messages[i] = m; renderMessages(); }
      if (S.thread) {
        if (S.thread.root.id === m.id) { S.thread.root = m; renderThreadMessages(); }
        const j = S.thread.replies.findIndex((x) => x.id === m.id);
        if (j >= 0) { S.thread.replies[j] = m; renderThreadMessages(); }
      }
      if (S.route.tab === 'pins') loadPins(true);
      break;
    }
    case 'message.deleted': {
      S.messages = S.messages.filter((x) => x.id !== ev.id); renderMessages();
      if (S.thread) {
        if (S.thread.root.id === ev.id) closeThread();
        else { S.thread.replies = S.thread.replies.filter((x) => x.id !== ev.id); renderThreadMessages(); }
      }
      break;
    }
    case 'note.changed': onNoteChanged(ev); refreshTopics(); break;
    case 'note.deleted':
      S.notes = S.notes.filter((n) => n.id !== ev.id); renderNotesList();
      if (S.note && S.note.id === ev.id) { S.note = null; S.noteDirty = false; toast('This note was deleted'); renderNoteEditor(); }
      refreshTopics(); break;
    case 'idea.changed': {
      const inView = S.route.tab === 'ideas' && (!S.route.topicId || ev.idea.topic_id === S.route.topicId);
      if (inView) upsert(S.ideas, ev.idea); else S.ideas = S.ideas.filter((x) => x.id !== ev.idea.id);
      renderBoard(); refreshTopics(); break;
    }
    case 'calendar.changed': case 'calendar.deleted':
      if (S.route.tab === 'calendar') reloadCalendar();
      break;
    case 'idea.deleted': S.ideas = S.ideas.filter((x) => x.id !== ev.id); renderBoard(); refreshTopics(); break;
  }
}

// ------------------------------------------------------------------ routing
function parseRoute() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  if (parts[0] === 't' && parts[1]) return { topic: parts[1].toLowerCase(), tab: parts[2] || 'chat', noteId: parts[3] ? Number(parts[3]) : null };
  if (['notes', 'ideas', 'pins', 'calendar'].includes(parts[0])) return { topic: null, tab: parts[0], noteId: parts[1] ? Number(parts[1]) : null };
  return null;
}
const topicHref = (t, tab = '') => `#/t/${encodeURIComponent(t.name)}${tab && tab !== 'chat' ? '/' + tab : ''}`;
const noteHref = (n) => { const t = n.topic_id && topicById(n.topic_id); return S.route.topicId && t ? `${topicHref(t, 'notes')}/${n.id}` : `#/notes/${n.id}`; };

async function onRoute() {
  const r = parseRoute();
  const first = S.topics.find((t) => !t.archived) || S.topics[0];
  if (!r) { if (first) location.replace(topicHref(first)); return; }
  let topic = null;
  if (r.topic) {
    topic = S.topics.find((t) => t.name === r.topic);
    if (!topic) { toast(`#${r.topic} not found`); if (first) location.replace(topicHref(first)); return; }
  }
  if (S.noteDirty) await saveNote();
  const prev = S.route;
  S.route = { ...r, topicId: topic ? topic.id : null };
  const sameView = prev.topicId === S.route.topicId && prev.tab === r.tab;
  renderSidebar(); renderHeader();
  if (r.tab !== 'chat' && r.tab !== 'pins' && S.thread) closeThread();
  try {
    if (r.tab === 'chat') { if (!sameView) await loadChat(); }
    else if (r.tab === 'notes') { if (!sameView) await loadNotes(); selectNote(r.noteId); }
    else if (r.tab === 'ideas') { if (!sameView) await loadIdeas(); }
    else if (r.tab === 'pins') { if (!sameView) await loadPins(); }
    else if (r.tab === 'calendar') { if (!sameView) await loadCalendar(); }
  } catch (e) { fail(e); }
}
// After a reconnect, force the current view to reload (events may have been missed).
function reloadView() { S.route = { ...S.route, topicId: -1, tab: '' }; onRoute(); }

// ------------------------------------------------------------------ sidebar & header
// ------------------------------------------------------------------ notifications & unread badge
const DESKTOP = window.loftDesktop || null;
function maybeNotify(m) {
  if (m.user.id === S.me.id || !window.Notification || Notification.permission !== 'granted') return;
  const focused = document.visibilityState === 'visible' && document.hasFocus();
  const viewing = (S.route.tab === 'chat' && S.route.topicId === m.topic_id && !m.parent_id) || (S.thread && S.thread.root.id === m.parent_id);
  if (focused && viewing) return;
  const mentionsMe = new RegExp(`(^|[^\\w])@${S.me.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`, 'i').test(m.body);
  const myThread = S.thread && S.thread.root.id === m.parent_id;
  // When the app is focused, only interrupt for things aimed at you.
  if (focused && !mentionsMe && !myThread) return;
  const n = new Notification(`${m.user.name}${m.via_ai ? ' (via AI)' : ''} in #${m.topic_name}${m.parent_id ? ' · thread' : ''}`, {
    body: m.body.replace(/[*_`>#]/g, '').slice(0, 180), tag: `loft-${m.id}`, silent: !mentionsMe && !myThread,
  });
  n.onclick = () => { DESKTOP ? DESKTOP.focus() : window.focus(); goMessage(m); n.close(); };
  if (DESKTOP && mentionsMe) DESKTOP.attention();
}
function updateBadge() {
  const total = S.topics.filter((t) => !t.archived).reduce((a, t) => a + (t.unread || 0), 0);
  document.title = `${total ? `(${total}) ` : ''}${S.config.workspace}`;
  if (DESKTOP) DESKTOP.setBadge(total);
}

function renderSidebar() {
  updateBadge();
  $('#topic-list').innerHTML = S.topics.filter((t) => !t.archived || t.id === S.route.topicId).map((t) => `
    <a href="${topicHref(t)}" class="topic-link ${t.id === S.route.topicId ? 'active' : ''} ${t.unread ? 'unread' : ''} ${t.archived ? 'archived' : ''}">
      <span class="hash">#</span><span class="tname">${esc(t.name)}</span>${t.unread && t.id !== S.route.topicId ? `<span class="badge">${t.unread}</span>` : ''}
    </a>`).join('');
  for (const a of $$('.side-link')) a.classList.toggle('active', !S.route.topicId && a.dataset.nav === S.route.tab);
}
function renderTeam() {
  const users = [...S.users].sort((a, b) => (S.online.has(b.id) - S.online.has(a.id)) || a.name.localeCompare(b.name));
  $('#team-list').innerHTML = users.map((u) => `<div class="team-member"><span class="dot ${S.online.has(u.id) ? 'on' : ''}"></span>${esc(u.name)}${u.id === S.me.id ? ' <span style="color:var(--side-muted)">(you)</span>' : ''}</div>`).join('');
}
function renderHeader() {
  const t = currentTopic(); const tab = S.route.tab;
  if (!t) {
    const title = { notes: '📝 All notes', ideas: '💡 Ideas board', pins: '📌 Pinned messages', calendar: '📅 Team calendar' }[tab] || '';
    $('#main-header').innerHTML = `<div class="main-title" style="padding-bottom:12px"><h2>${title}</h2><span class="desc" style="cursor:default">Across every topic</span></div>`;
    return;
  }
  const tabs = [['chat', 'Chat', ''], ['notes', 'Notes', t.note_count], ['ideas', 'Ideas', t.open_ideas], ['calendar', 'Calendar', t.upcoming_events], ['pins', 'Pinned', '']];
  $('#main-header').innerHTML = `
    <div class="main-title">
      <h2>#${esc(t.name)}</h2>
      <span class="desc" data-action="edit-topic" title="Edit topic">${t.description ? esc(t.description) : 'Add a description'}</span>
      ${t.archived ? '<span class="chip">archived</span>' : ''}
      <span class="spacer"></span>
      <button class="btn ghost sm" data-action="summarize-hint" title="Ask your AI about this topic">✦ Ask AI</button>
      <button class="btn ghost sm" data-action="edit-topic">Edit</button>
    </div>
    <nav class="tabs">${tabs.map(([k, label, n]) => `<a class="tab ${tab === k ? 'active' : ''}" href="${topicHref(t, k)}">${label}${n ? `<span class="count">${n}</span>` : ''}</a>`).join('')}</nav>`;
}

// ------------------------------------------------------------------ messages
const fmtSize = (n) => n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`;
const attachmentsHtml = (list) => list && list.length ? `<div class="atts">${list.map((f) => `
  <div class="att"><a class="att-main" href="${esc(f.url)}" target="_blank" rel="noopener" title="Open ${esc(f.filename)}"><span class="att-icon">PDF</span><span class="att-text"><b>${esc(f.filename)}</b><small>${f.pages ? `${f.pages} page${f.pages === 1 ? '' : 's'} · ` : ''}${fmtSize(f.size)}${f.via_ai ? ' · ✦ made by AI' : ''}</small></span></a><a class="att-dl" href="${esc(f.url)}?download=1" title="Download">⬇</a></div>`).join('')}</div>` : '';
function messageHtml(m, { compact = false, ctx = 'main', showTopic = false } = {}) {
  const mine = m.user.id === S.me.id;
  const editing = S.editingId === m.id && ctx !== 'list';
  const reactions = m.reactions.length ? `<div class="reactions">${m.reactions.map((r) => `<button class="reaction ${r.user_ids.includes(S.me.id) ? 'mine' : ''}" data-action="toggle-reaction" data-id="${m.id}" data-emoji="${esc(r.emoji)}" title="${esc(r.users.join(', '))}">${r.emoji} ${r.users.length}</button>`).join('')}</div>` : '';
  const thread = ctx !== 'thread' && !m.parent_id && m.reply_count
    ? `<button class="thread-link" data-action="open-thread" data-id="${m.id}">💬 ${m.reply_count} ${m.reply_count === 1 ? 'reply' : 'replies'} <span class="muted">· last ${ago(m.last_reply_at)}</span></button>` : '';
  const actions = ctx === 'list' ? '' : `<div class="msg-actions">
      <button title="React" data-action="react" data-id="${m.id}">😊</button>
      ${ctx === 'main' ? `<button title="Reply in thread" data-action="open-thread" data-id="${m.id}">💬</button>` : ''}
      <button title="${m.pinned ? 'Unpin' : 'Pin'}" data-action="pin" data-id="${m.id}">📌</button>
      <button title="Turn into idea" data-action="to-idea" data-id="${m.id}">💡</button>
      <button title="Save to a note" data-action="to-note" data-id="${m.id}">📝</button>
      ${mine ? `<button title="Edit" data-action="edit" data-id="${m.id}">✏️</button><button title="Delete" data-action="delete" data-id="${m.id}">🗑</button>` : ''}
    </div>`;
  const body = editing
    ? `<div class="edit-box"><textarea data-edit="${m.id}">${esc(S.editDraft)}</textarea><div class="row"><button class="btn sm primary" data-action="save-edit" data-id="${m.id}">Save</button><button class="btn sm" data-action="cancel-edit">Cancel</button><span class="muted small">Enter to save · Esc to cancel</span></div></div>`
    : `${m.body ? `<div class="body">${md(m.body)}</div>` : ''}${attachmentsHtml(m.attachments)}`;
  const tchip = showTopic ? `<a class="chip topic-chip" href="${topicHref({ name: m.topic_name })}">#${esc(m.topic_name)}</a>` : '';
  return `<div class="msg ${compact ? 'compact' : ''} ${m.pinned ? 'pinned' : ''} ${m.urgent ? 'urgent' : ''}" id="${ctx}-msg-${m.id}" data-id="${m.id}">
    ${avatar(m.user)}
    <div class="msg-main">
      ${compact ? '' : `<div class="msg-head"><span class="name">${esc(m.user.name)}</span>${m.assistant ? '<span class="ai-badge" title="Written by this person\'s away assistant (Claude), not by them">🤖 away assistant</span>' : m.via_ai ? '<span class="ai-badge" title="Posted by an AI assistant on this person\'s behalf">✦ via AI</span>' : ''}<span class="time" title="${fullTime(m.created_at)}">${timeLabel(m.created_at)}</span>${m.edited_at ? '<span class="edited">(edited)</span>' : ''}${m.pinned ? '<span class="pin-badge">📌</span>' : ''}${tchip}</div>`}
      ${m.urgent ? '<div class="urgent-line"><span class="urgent-badge" title="Marked urgent by the sender">🚨 URGENT</span></div>' : ''}${body}${reactions}${thread}
    </div>${actions}</div>`;
}
function messageListHtml(list, opts = {}) {
  let html = '', prev = null;
  for (const m of list) {
    const day = dayLabel(m.created_at);
    if (opts.days !== false && (!prev || dayLabel(prev.created_at) !== day)) html += `<div class="day-divider">${day}</div>`;
    const compact = !opts.noCompact && prev && prev.user.id === m.user.id && m.via_ai === prev.via_ai && m.created_at - prev.created_at < 5 * 60e3 && dayLabel(prev.created_at) === day;
    html += messageHtml(m, { ...opts, compact }); prev = m;
  }
  return html;
}
const composerHtml = (kind, placeholder) => `
  <form class="composer" data-composer="${kind}">
    <div class="composer-box"><textarea rows="1" placeholder="${esc(placeholder)}"></textarea><button class="attach-btn" type="button" data-action="attach-pdf" title="Attach a PDF">📎</button><input type="file" accept="application/pdf,.pdf" multiple hidden data-attach><button class="urgent-toggle" type="button" data-action="toggle-urgent" title="Mark urgent: teammates' away assistants will answer it, and it stands out">🚨</button><button class="send-btn" type="submit" disabled title="Send">➤</button></div>
    <div class="pending-atts"></div>
    <div class="hint">Drop a PDF here or use 📎 · Enter to send · Shift+Enter for a new line · **bold**, \`code\`, - lists, @name, #topic</div>
  </form>`;

async function loadChat() {
  const t = currentTopic();
  $('#main-body').innerHTML = `<div class="messages" id="messages"><div class="empty">Loading…</div></div>${composerHtml('main', `Message #${t.name}`)}`;
  const r = await api('GET', `/api/topics/${t.id}/messages?limit=150`);
  if (S.route.topicId !== t.id) return;
  S.messages = r.messages; S.hasMore = r.has_more;
  renderMessages(true); markRead();
  $('#main-body textarea').focus();
}
function renderMessages(forceBottom = false) {
  const box = $('#messages'); if (!box) return;
  const nearBottom = forceBottom || box.scrollHeight - box.scrollTop - box.clientHeight < 140;
  const prevTop = box.scrollTop;
  const t = currentTopic();
  box.innerHTML = S.messages.length
    ? (S.hasMore ? `<div style="text-align:center;padding:8px"><button class="btn sm" data-action="load-older">Load older messages</button></div>` : '') + messageListHtml(S.messages)
    : `<div class="empty"><h3>This is the start of #${esc(t ? t.name : '')}</h3>${t && t.description ? esc(t.description) + '<br>' : ''}Say hi, share an idea, or start a thread.</div>`;
  decorate(box);
  box.scrollTop = nearBottom ? box.scrollHeight : prevTop;
  const ta = $('textarea[data-edit]', box); if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
}
async function loadOlder() {
  const t = currentTopic(); const box = $('#messages');
  const r = await api('GET', `/api/topics/${t.id}/messages?limit=100&before=${S.messages[0].id}`);
  const h = box.scrollHeight;
  S.messages = [...r.messages, ...S.messages]; S.hasMore = r.has_more;
  renderMessages(); box.scrollTop = box.scrollHeight - h;
}
const markRead = debounce(async () => {
  const t = currentTopic();
  if (!t || S.route.tab !== 'chat' || document.visibilityState !== 'visible' || !S.messages.length) return;
  const last = S.messages[S.messages.length - 1].id;
  t.unread = 0; renderSidebar();
  api('POST', `/api/topics/${t.id}/read`, { last_id: last }).catch(() => {});
}, 300);

// Pending PDF uploads per composer, attached when the message is sent.
const pendingFiles = new WeakMap();
const canSend = (form) => !!$('textarea', form).value.trim() || (pendingFiles.get(form) || []).some((f) => f.id);
function renderPending(form) {
  const list = pendingFiles.get(form) || [];
  $('.pending-atts', form).innerHTML = list.map((f, i) => `<span class="pending-att ${f.id ? '' : 'uploading'}">📄 ${esc(f.name)}${f.id ? '' : ' · uploading…'}<button type="button" data-action="unattach" data-i="${i}" title="Remove">✕</button></span>`).join('');
  $('.send-btn', form).disabled = !canSend(form) || list.some((f) => !f.id);
}
async function uploadPdfs(form, files) {
  const list = pendingFiles.get(form) || []; pendingFiles.set(form, list);
  for (const file of files) {
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') { toast(`${file.name} is not a PDF`); continue; }
    if (file.size > 25 * 1048576) { toast(`${file.name} is over 25 MB`); continue; }
    const entry = { name: file.name, id: null }; list.push(entry); renderPending(form);
    try {
      const res = await fetch(`/api/files?name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { Authorization: `Bearer ${S.token}`, 'Content-Type': 'application/pdf' }, body: file });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`);
      entry.id = data.file.id;
    } catch (e) { list.splice(list.indexOf(entry), 1); fail(e); }
    renderPending(form);
  }
}

async function sendMessage(form) {
  const ta = $('textarea', form); const text = ta.value.trim();
  const files = (pendingFiles.get(form) || []);
  if (files.some((f) => !f.id) || (!text && !files.length)) return;
  const kind = form.dataset.composer;
  const topicId = kind === 'thread' ? S.thread.root.topic_id : S.route.topicId;
  const urgentBtn = $('.urgent-toggle', form); const urgent = urgentBtn.classList.contains('on');
  ta.value = ''; autoresize(ta); $('.send-btn', form).disabled = true; urgentBtn.classList.remove('on');
  pendingFiles.set(form, []); renderPending(form);
  try {
    const { message } = await api('POST', `/api/topics/${topicId}/messages`, { body: text, parent_id: kind === 'thread' ? S.thread.root.id : undefined, urgent: urgent || undefined, attachment_ids: files.length ? files.map((f) => f.id) : undefined });
    if (kind === 'thread') { if (!S.thread.replies.some((x) => x.id === message.id)) { S.thread.replies.push(message); renderThreadMessages(true); } }
    else if (!S.messages.some((x) => x.id === message.id)) { S.messages.push(message); renderMessages(true); }
  } catch (e) { ta.value = text; if (urgent) urgentBtn.classList.add('on'); pendingFiles.set(form, files); renderPending(form); fail(e); }
}
function autoresize(ta) { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 220) + 'px'; }

function findMsg(id) {
  id = Number(id);
  return S.messages.find((m) => m.id === id) || (S.thread && (S.thread.root.id === id ? S.thread.root : S.thread.replies.find((m) => m.id === id))) || S.pins.find((m) => m.id === id);
}

// ------------------------------------------------------------------ thread panel
async function openThread(id, flashId) {
  const panel = $('#thread-panel');
  const r = await api('GET', `/api/messages/${id}/thread`);
  S.thread = r;
  panel.innerHTML = `<div class="thread-head"><div><h3>Thread</h3><div class="muted">#${esc(r.root.topic_name)}</div></div><button class="icon-btn" data-action="close-thread" title="Close">✕</button></div>
    <div class="messages" id="thread-messages"></div>${composerHtml('thread', 'Reply in thread…')}`;
  panel.hidden = false;
  renderThreadMessages(true);
  if (flashId) { const el = $(`#thread-msg-${flashId}`); if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); } }
  $('textarea', panel).focus();
}
function renderThreadMessages(forceBottom = false) {
  const box = $('#thread-messages'); if (!box || !S.thread) return;
  const nearBottom = forceBottom || box.scrollHeight - box.scrollTop - box.clientHeight < 140;
  const n = S.thread.replies.length;
  box.innerHTML = messageHtml(S.thread.root, { ctx: 'thread' }) + `<div class="reply-divider">${n} ${n === 1 ? 'reply' : 'replies'}</div>` + messageListHtml(S.thread.replies, { ctx: 'thread', days: false });
  decorate(box);
  if (nearBottom) box.scrollTop = box.scrollHeight;
  const ta = $('textarea[data-edit]', box); if (ta) ta.focus();
}
function closeThread() { S.thread = null; $('#thread-panel').hidden = true; $('#thread-panel').innerHTML = ''; }

// ------------------------------------------------------------------ notes
async function loadNotes() {
  const t = currentTopic();
  $('#main-body').innerHTML = `<div class="notes-layout"><div class="notes-list" id="notes-list"></div><div class="note-editor" id="note-editor"></div></div>`;
  S.notes = (await api('GET', `/api/notes${t ? `?topic=${t.id}` : ''}`)).notes;
  S.note = null; renderNotesList();
}
function renderNotesList() {
  const box = $('#notes-list'); if (!box) return;
  S.notes.sort((a, b) => b.updated_at - a.updated_at);
  box.innerHTML = `<button class="btn primary" data-action="note-new">＋ New note</button>` + (S.notes.length ? S.notes.map((n) => `
    <a class="note-item ${S.note && S.note.id === n.id ? 'active' : ''}" href="${noteHref(n)}" style="text-decoration:none;color:inherit">
      <span class="t">${esc(n.title || 'Untitled')}</span>
      <span class="x">${esc(plain(n.excerpt ?? (n.body || '').slice(0, 160)))}</span>
      <span class="meta">${n.via_ai ? '<span class="ai-badge">✦ AI</span>' : ''}${!S.route.topicId && n.topic_name ? `<span class="chip">#${esc(n.topic_name)}</span>` : ''}${ago(n.updated_at)}${n.updated_by ? ' · ' + esc(n.updated_by) : ''}</span>
    </a>`).join('') : '<p class="muted small" style="padding:8px">No notes yet. Notes are shared docs your whole team (and your AI) can edit.</p>');
}
async function selectNote(id) {
  if (!id) {
    if (S.notes.length) { location.replace(noteHref(S.notes[0])); return; }
    S.note = null; renderNoteEditor(); return;
  }
  if (S.note && S.note.id === id) return;
  try {
    const { note } = await api('GET', `/api/notes/${id}`);
    S.note = note; S.noteDirty = false; S.noteConflict = null;
    S.noteMode = note.body ? (S.noteMode || 'edit') : 'edit';
    renderNoteEditor(); renderNotesList();
  } catch (e) { fail(e); }
}
function renderNoteEditor() {
  const box = $('#note-editor'); if (!box) return;
  const n = S.note;
  if (!n) { box.innerHTML = `<div class="empty"><h3>No note selected</h3>Create a note to start writing together.</div>`; return; }
  const topicOpts = `<option value="">No topic</option>` + S.topics.map((t) => `<option value="${t.id}" ${t.id === n.topic_id ? 'selected' : ''}>#${esc(t.name)}</option>`).join('');
  box.innerHTML = `
    <div class="note-toolbar">
      <select data-note-topic style="width:auto;padding:3px 8px;font-size:12.5px">${topicOpts}</select>
      <span class="save-state" id="save-state"></span>
      <span class="spacer"></span>
      <div class="seg"><button data-action="note-mode" data-mode="edit" class="${S.noteMode === 'edit' ? 'on' : ''}">Edit</button><button data-action="note-mode" data-mode="preview" class="${S.noteMode === 'preview' ? 'on' : ''}">Preview</button></div>
      <button class="btn ghost sm" data-action="note-copy-link" title="Copy a reference to paste in chat">🔗</button>
      <button class="btn ghost sm danger" data-action="note-delete" title="Delete note">🗑</button>
    </div>
    <div id="note-banner"></div>
    <div class="note-scroll"><div class="note-inner">
      <input class="note-title" data-note-title placeholder="Untitled" maxlength="200">
      ${S.noteMode === 'edit' ? `<textarea class="note-body" data-note-body placeholder="Start writing… Markdown works: # heading, - list, - [ ] task, **bold**"></textarea>` : `<div class="note-preview body" id="note-preview"></div>`}
    </div></div>`;
  $('[data-note-title]', box).value = n.title;
  if (S.noteMode === 'edit') $('[data-note-body]', box).value = n.body;
  else { $('#note-preview').innerHTML = md(n.body, { tasks: true }) || '<p class="muted">Empty note.</p>'; decorate($('#note-preview')); }
  setSaveState(); renderConflict();
}
function setSaveState(text, cls = '') {
  const el = $('#save-state'); if (!el || !S.note) return;
  el.className = 'save-state ' + cls;
  el.textContent = text || `${S.note.via_ai ? '✦ AI-edited · ' : ''}Saved · ${S.note.updated_by ? esc(S.note.updated_by) + ', ' : ''}${ago(S.note.updated_at)}`;
}
function renderConflict() {
  const el = $('#note-banner'); if (!el) return;
  const c = S.noteConflict;
  el.innerHTML = c ? `<div class="banner">⚠️ <span><b>${esc(c.updated_by || 'Someone')}</b> changed this note while you were editing.</span><span class="spacer"></span>
    <button class="btn sm" data-action="conflict-theirs">Load their version</button><button class="btn sm primary" data-action="conflict-mine">Keep mine</button></div>` : '';
}
function noteInput() {
  if (!S.note) return;
  const title = $('[data-note-title]'); const body = $('[data-note-body]');
  S.note.title = title.value; if (body) S.note.body = body.value;
  S.noteDirty = true; setSaveState('Editing…');
  clearTimeout(S.noteTimer); S.noteTimer = setTimeout(saveNote, 700);
}
async function saveNote() {
  clearTimeout(S.noteTimer);
  const n = S.note;
  if (!n || !S.noteDirty || S.noteConflict) return;
  if (S.noteSaving) { S.noteTimer = setTimeout(saveNote, 300); return; }
  S.noteSaving = true; setSaveState('Saving…', 'saving');
  const snap = { title: n.title, body: n.body, topic_id: n.topic_id };
  try {
    const { note } = await api('PATCH', `/api/notes/${n.id}`, { title: snap.title, body: snap.body, base_version: n.version });
    n.version = note.version; n.updated_at = note.updated_at; n.updated_by = note.updated_by;
    if (n.title === snap.title && n.body === snap.body) S.noteDirty = false;
    const li = S.notes.find((x) => x.id === n.id);
    if (li) Object.assign(li, { title: note.title, excerpt: note.body.replace(/\s+/g, ' ').slice(0, 160), updated_at: note.updated_at, updated_by: note.updated_by });
    renderNotesList(); setSaveState();
  } catch (e) {
    if (e.status === 409) { S.noteConflict = e.data.note; renderConflict(); setSaveState('Not saved', 'error'); }
    else setSaveState('Save failed — retrying', 'error');
  } finally {
    S.noteSaving = false;
    if (S.noteDirty && !S.noteConflict) S.noteTimer = setTimeout(saveNote, 1500);
  }
}
function onNoteChanged(ev) {
  const note = ev.note;
  const inList = !S.route.topicId || note.topic_id === S.route.topicId;
  if (S.route.tab === 'notes') {
    const li = { ...note, excerpt: note.body.replace(/\s+/g, ' ').slice(0, 160) }; delete li.body;
    if (inList) upsert(S.notes, li); else S.notes = S.notes.filter((x) => x.id !== note.id);
    renderNotesList();
  }
  if (!S.note || S.note.id !== note.id || ev.origin === SESSION || note.version <= S.note.version) return;
  if (S.noteDirty || S.noteSaving) { S.noteConflict = note; renderConflict(); return; }
  // Apply the remote change in place, keeping the caret where it was.
  S.note = note;
  const body = $('[data-note-body]'); const title = $('[data-note-title]');
  if (title && document.activeElement !== title) title.value = note.title;
  if (body) { const { selectionStart: a, selectionEnd: b } = body; body.value = note.body; if (document.activeElement === body) body.setSelectionRange(a, b); }
  const pv = $('#note-preview'); if (pv) { pv.innerHTML = md(note.body, { tasks: true }); decorate(pv); }
  setSaveState();
}
async function newNote(prefill = {}) {
  const t = currentTopic();
  const { note } = await api('POST', '/api/notes', { title: prefill.title || 'Untitled', body: prefill.body || '', topic: prefill.topic ?? (t ? t.id : undefined) });
  S.noteMode = 'edit';
  if (S.route.tab === 'notes') { upsert(S.notes, { ...note, excerpt: '' }); }
  location.hash = noteHref(note);
  setTimeout(() => { const ti = $('[data-note-title]'); if (ti && ti.value === 'Untitled') ti.select(); }, 80);
}

// ------------------------------------------------------------------ ideas board
async function loadIdeas() {
  const t = currentTopic();
  $('#main-body').innerHTML = `<div class="board" id="board"></div>`;
  S.ideas = (await api('GET', `/api/ideas${t ? `?topic=${t.id}` : ''}`)).ideas;
  renderBoard();
}
function renderBoard() {
  const box = $('#board'); if (!box) return;
  box.innerHTML = Object.entries(STATUS).map(([st, label]) => {
    const items = S.ideas.filter((i) => i.status === st).sort((a, b) => (b.voter_ids.length - a.voter_ids.length) || (b.updated_at - a.updated_at));
    return `<div class="col" data-status="${st}">
      <div class="col-head"><span class="st-${st}">${label}</span><span class="n">${items.length}</span><span class="spacer"></span><button class="icon-btn" title="Add idea" data-action="idea-new" data-status="${st}">＋</button></div>
      ${items.map((i) => `<div class="card" draggable="true" data-id="${i.id}" data-action="idea-open">
        <div class="t">${esc(i.title)}</div>
        ${i.body ? `<div class="x">${esc(i.body)}</div>` : ''}
        <div class="foot">
          <button class="vote ${i.voter_ids.includes(S.me.id) ? 'mine' : ''}" data-action="idea-vote" data-id="${i.id}" title="${esc(i.voters.join(', ') || 'Upvote')}">▲ ${i.voter_ids.length}</button>
          ${!S.route.topicId && i.topic_name ? `<span class="chip">#${esc(i.topic_name)}</span>` : ''}
          ${i.source_message_id ? '<span class="chip" title="Captured from a chat message">💬</span>' : ''}
          ${i.via_ai ? '<span class="ai-badge">✦ AI</span>' : ''}
          <span class="spacer"></span><span>${esc(i.created_by || '')}</span>
        </div></div>`).join('')}
    </div>`;
  }).join('');
}
function ideaModal(idea = null, defaults = {}) {
  const i = idea || { title: defaults.title || '', body: defaults.body || '', status: defaults.status || 'new', topic_id: defaults.topic_id ?? S.route.topicId ?? null };
  const m = openModal(`
    <h3>${idea ? 'Idea' : 'New idea'}</h3>
    <label>Title<input name="title" maxlength="200" required></label>
    <label>Details<textarea name="body" placeholder="Why it matters, rough plan, open questions…"></textarea></label>
    <div class="row">
      <label style="flex:1">Status<select name="status">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${k === i.status ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label style="flex:1">Topic<select name="topic"><option value="">No topic</option>${S.topics.map((t) => `<option value="${t.id}" ${t.id === i.topic_id ? 'selected' : ''}>#${esc(t.name)}</option>`).join('')}</select></label>
    </div>
    ${idea ? `<div class="muted small">Added by ${esc(idea.created_by || 'someone')} ${ago(idea.created_at)}${idea.voters.length ? ` · upvoted by ${esc(idea.voters.join(', '))}` : ''}${idea.source_message_id ? ` · <a href="#" data-action="open-source" data-id="${idea.source_message_id}">view source message</a>` : ''}</div>` : ''}
    <div class="actions">${idea ? '<button type="button" class="btn danger left" data-del>Delete</button>' : ''}<button type="button" class="btn" data-close>Cancel</button><button class="btn primary">${idea ? 'Save' : 'Add idea'}</button></div>`, { form: true });
  m.title.value = i.title; m.body.value = i.body;
  m.onsubmit = async (e) => {
    e.preventDefault();
    const payload = { title: m.title.value, body: m.body.value, status: m.status.value, topic: m.topic.value || null };
    try {
      if (idea) await api('PATCH', `/api/ideas/${idea.id}`, payload);
      else { const { idea: made } = await api('POST', '/api/ideas', { ...payload, source_message_id: defaults.source_message_id }); toast(`Idea added to the board`); if (S.route.tab === 'ideas') upsert(S.ideas, made), renderBoard(); }
      closeModal();
    } catch (err) { fail(err); }
  };
  const del = $('[data-del]', m);
  if (del) del.onclick = async () => { if (confirm('Delete this idea?')) { await api('DELETE', `/api/ideas/${idea.id}`).catch(fail); closeModal(); } };
  m.title.focus();
}

// ------------------------------------------------------------------ calendar
const pad2 = (n) => String(n).padStart(2, '0');
const localDay = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const localTime = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const addDays = (dayStr, n) => { const d = new Date(dayStr + 'T00:00:00'); d.setDate(d.getDate() + n); return localDay(d); };
// The local days an event covers. All-day events are stored as whole UTC days, so use their dates as-is.
function eventDays(e) {
  if (e.all_day) { const out = []; for (let d = e.start_date; d <= e.end_date && out.length < 400; d = addDays(d, 1)) out.push(d); return out; }
  const out = []; const end = new Date(Date.parse(e.end) - 1);
  for (let d = localDay(new Date(e.start)); d <= localDay(end) && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}
const eventTimeLabel = (e) => e.all_day ? 'All day' : `${timeLabel(Date.parse(e.start))}–${timeLabel(Date.parse(e.end))}`;

async function loadCalendar() {
  if (!S.cal) { const n = new Date(); S.cal = { month: new Date(n.getFullYear(), n.getMonth(), 1), events: [], upcoming: [] }; }
  $('#main-body').innerHTML = `<div class="cal-wrap"><div class="cal-main" id="cal-main"><div class="empty">Loading…</div></div><aside class="cal-side" id="cal-side"></aside></div>`;
  await reloadCalendar.now();
}
function calGrid() {
  const m = S.cal.month; const first = new Date(m); first.setDate(1 - m.getDay()); // weeks start on Sunday
  return Array.from({ length: 42 }, (_, i) => { const d = new Date(first); d.setDate(first.getDate() + i); return d; });
}
const reloadCalendar = Object.assign(debounce(() => reloadCalendar.now().catch(fail), 150), {
  now: async () => {
    const t = currentTopic(); const grid = calGrid();
    const end = new Date(grid[41]); end.setDate(end.getDate() + 1);
    const tq = t ? `&topic=${t.id}` : '';
    const [month, upcoming] = await Promise.all([
      api('GET', `/api/calendar?from=${encodeURIComponent(grid[0].toISOString())}&to=${encodeURIComponent(end.toISOString())}${tq}`),
      api('GET', `/api/calendar?from=${encodeURIComponent(new Date().toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 14 * 864e5).toISOString())}${tq}`),
    ]);
    S.cal.events = month.events; S.cal.upcoming = upcoming.events;
    renderCalendar();
  },
});
function renderCalendar() {
  const box = $('#cal-main'); if (!box) return;
  const t = currentTopic(); const today = localDay(new Date()); const m = S.cal.month;
  const byDay = new Map();
  for (const e of S.cal.events) for (const d of eventDays(e)) { if (!byDay.has(d)) byDay.set(d, []); byDay.get(d).push(e); }
  for (const list of byDay.values()) list.sort((a, b) => (b.all_day - a.all_day) || a.start.localeCompare(b.start));
  const chip = (e) => `<button class="cal-ev ${e.all_day ? 'allday' : ''}" data-action="cal-open" data-id="${e.id}" title="${esc(e.title)} · ${eventTimeLabel(e)}">${e.via_ai ? '<span class="ai-dot" title="Added or changed by AI">✦ </span>' : ''}${esc(e.title)}${e.all_day ? '' : `<span class="tm">${timeLabel(Date.parse(e.start))}</span>`}</button>`;
  box.innerHTML = `
    <div class="cal-bar">
      <button class="btn sm" data-action="cal-nav" data-d="-1" title="Previous month">‹</button>
      <button class="btn sm" data-action="cal-nav" data-d="0">Today</button>
      <button class="btn sm" data-action="cal-nav" data-d="1" title="Next month">›</button>
      <h3>${m.toLocaleDateString([], { month: 'long', year: 'numeric' })}</h3>
      <span class="spacer"></span>
      <button class="btn ghost sm" data-action="cal-ai-hint" title="Let Claude manage this calendar">✦ Ask AI</button>
      <button class="btn primary sm" data-action="cal-new">＋ New event</button>
    </div>
    <div class="cal-grid">
      ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => `<div class="cal-dow">${d}</div>`).join('')}
      ${calGrid().map((d) => { const k = localDay(d); const evs = byDay.get(k) || [];
        return `<div class="cal-cell ${d.getMonth() !== m.getMonth() ? 'other' : ''} ${k === today ? 'today' : ''}" data-action="cal-day" data-day="${k}">
          <div class="cal-num">${d.getDate()}</div>${evs.slice(0, 3).map(chip).join('')}${evs.length > 3 ? `<button class="cal-more" data-action="cal-day-list" data-day="${k}">+${evs.length - 3} more</button>` : ''}</div>`; }).join('')}
    </div>`;
  const side = $('#cal-side');
  let last = '';
  side.innerHTML = `<h4>Next 14 days${t ? ` in #${esc(t.name)}` : ''}</h4>` + (S.cal.upcoming.length ? S.cal.upcoming.map((e) => {
    const d = e.all_day ? e.start_date : localDay(new Date(e.start));
    const head = d !== last ? `<div class="cal-up-day">${new Date(d + 'T00:00:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}</div>` : '';
    last = d;
    return `${head}<button class="cal-up" data-action="cal-open" data-id="${e.id}"><span class="t">${esc(e.title)}${e.via_ai ? ' <span class="ai-badge">✦ AI</span>' : ''}</span>
      <span class="meta">${eventTimeLabel(e)}${e.location ? ' · ' + esc(e.location) : ''}${!t && e.topic_name ? ' · #' + esc(e.topic_name) : ''}</span>
      ${e.attendees.length ? `<span class="who">${e.attendees.map((a) => avatar(a, 'xs')).join('')}</span>` : ''}</button>`;
  }).join('') : '<p class="muted small">Nothing scheduled. Click a day to add an event, or ask your AI to.</p>');
}
function findEvent(id) { id = Number(id); return S.cal.events.find((e) => e.id === id) || S.cal.upcoming.find((e) => e.id === id); }
function eventModal(ev = null, day = null) {
  const now = new Date(); now.setMinutes(0, 0, 0); now.setHours(now.getHours() + 1);
  const startD = ev ? (ev.all_day ? ev.start_date : localDay(new Date(ev.start))) : (day || localDay(now));
  const endD = ev ? (ev.all_day ? ev.end_date : localDay(new Date(ev.end))) : startD;
  const startT = ev && !ev.all_day ? localTime(new Date(ev.start)) : localTime(now);
  const endT = ev && !ev.all_day ? localTime(new Date(ev.end)) : localTime(new Date(now.getTime() + 36e5));
  const allDay = ev ? ev.all_day : false;
  const going = new Set(ev ? ev.attendees.map((a) => a.id) : [S.me.id]);
  const topicId = ev ? ev.topic_id : S.route.topicId;
  const m = openModal(`
    <h3>${ev ? 'Event' : 'New event'} ${ev && ev.via_ai ? '<span class="ai-badge" title="Created or last changed by an AI assistant">✦ AI</span>' : ''}</h3>
    <label>Title<input name="title" maxlength="200" required placeholder="e.g. Investor call"></label>
    <label class="check"><input type="checkbox" name="allday" ${allDay ? 'checked' : ''}> All day</label>
    <div class="row cal-when">
      <label>Starts<input type="date" name="sd" value="${startD}" required></label>
      <label class="timed">&nbsp;<input type="time" name="st" value="${startT}"></label>
      <label>Ends<input type="date" name="ed" value="${endD}" required></label>
      <label class="timed">&nbsp;<input type="time" name="et" value="${endT}"></label>
    </div>
    <div class="row">
      <label style="flex:1">Location / link<input name="location" maxlength="300" placeholder="Zoom link, room, address…"></label>
      <label style="flex:1">Topic<select name="topic"><option value="">No topic</option>${S.topics.map((t) => `<option value="${t.id}" ${t.id === topicId ? 'selected' : ''}>#${esc(t.name)}</option>`).join('')}</select></label>
    </div>
    <div><div class="small" style="margin-bottom:4px">Who's going</div><div class="cal-people">${S.users.map((u) => `<label class="person"><input type="checkbox" name="who" value="${u.id}" ${going.has(u.id) ? 'checked' : ''}>${avatar(u, 'xs')}${esc(u.name)}</label>`).join('')}</div></div>
    <label>Notes<textarea name="description" maxlength="5000" placeholder="Agenda, prep, links…"></textarea></label>
    ${ev ? `<div class="muted small">Added by ${esc(ev.created_by || 'someone')}${ev.updated_by && ev.updated_by !== ev.created_by ? ` · last edited by ${esc(ev.updated_by)}` : ''} · ${ago(ev.updated_at)}</div>` : ''}
    <div class="actions">${ev ? '<button type="button" class="btn danger left" data-del>Delete</button>' : ''}<button type="button" class="btn" data-close>Cancel</button><button class="btn primary">${ev ? 'Save' : 'Add event'}</button></div>`, { form: true });
  m.title.value = ev ? ev.title : ''; m.location.value = ev ? ev.location : ''; m.description.value = ev ? ev.description : '';
  const sync = () => $$('.timed', m).forEach((el) => { el.hidden = m.allday.checked; });
  m.allday.onchange = sync; sync();
  m.sd.onchange = () => { if (m.ed.value < m.sd.value) m.ed.value = m.sd.value; };
  m.onsubmit = async (e) => {
    e.preventDefault();
    const all = m.allday.checked;
    const payload = {
      title: m.title.value, all_day: all, location: m.location.value, description: m.description.value, topic: m.topic.value || null,
      attendees: $$('input[name=who]:checked', m).map((x) => Number(x.value)),
      start: all ? m.sd.value : new Date(`${m.sd.value}T${m.st.value || '09:00'}`).toISOString(),
      end: all ? m.ed.value : new Date(`${m.ed.value}T${m.et.value || '10:00'}`).toISOString(),
    };
    try {
      if (ev) await api('PATCH', `/api/calendar/${ev.id}`, payload); else await api('POST', '/api/calendar', payload);
      closeModal(); toast(ev ? 'Event saved' : 'Event added'); reloadCalendar();
    } catch (err) { fail(err); }
  };
  const del = $('[data-del]', m);
  if (del) del.onclick = async () => { if (confirm(`Delete “${ev.title}”?`)) { await api('DELETE', `/api/calendar/${ev.id}`).catch(fail); closeModal(); reloadCalendar(); } };
  m.title.focus();
}
function dayListModal(day) {
  const evs = S.cal.events.filter((e) => eventDays(e).includes(day));
  openModal(`<h3>${new Date(day + 'T00:00:00').toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</h3>
    ${evs.map((e) => `<button class="cal-up" data-action="cal-open" data-id="${e.id}"><span class="t">${esc(e.title)}</span><span class="meta">${eventTimeLabel(e)}</span></button>`).join('')}
    <div class="actions"><button class="btn" data-action="cal-day" data-day="${day}">＋ Add event</button><button class="btn" data-close>Close</button></div>`);
}

// ------------------------------------------------------------------ pins
async function loadPins(silent = false) {
  const t = currentTopic();
  if (!silent) $('#main-body').innerHTML = `<div class="list-view" id="pins"><div class="empty">Loading…</div></div>`;
  S.pins = (await api('GET', `/api/pins${t ? `?topic=${t.id}` : ''}`)).messages;
  const box = $('#pins'); if (!box) return;
  box.innerHTML = S.pins.length ? messageListHtml(S.pins, { ctx: 'list', showTopic: !t, noCompact: true, days: false }).replace(/class="msg /g, 'data-action="open-thread-from-list" class="msg ')
    : `<div class="empty"><h3>Nothing pinned yet</h3>Hover a message and hit 📌 to keep decisions and key links easy to find.</div>`;
  decorate(box);
}

// ------------------------------------------------------------------ modals
function openModal(html, { form = false, cls = '' } = {}) {
  closeModal();
  const root = $('#modal-root');
  root.innerHTML = `<div class="modal-backdrop"><${form ? 'form' : 'div'} class="modal ${cls}">${html}</${form ? 'form' : 'div'}></div>`;
  const bd = $('.modal-backdrop', root);
  bd.addEventListener('mousedown', (e) => { if (e.target === bd) closeModal(); });
  for (const b of $$('[data-close]', root)) b.onclick = closeModal;
  return $('.modal', root);
}
function closeModal() { $('#modal-root').innerHTML = ''; }

function topicModal(t = null) {
  const m = openModal(`
    <h3>${t ? `Edit #${esc(t.name)}` : 'New topic'}</h3>
    <label>Name<input name="name" maxlength="40" required placeholder="e.g. launch-plan"></label>
    <label>What's it for?<input name="description" maxlength="300" placeholder="Optional one-liner"></label>
    ${t ? `<label style="display:flex;flex-direction:row;gap:8px;align-items:center"><input type="checkbox" name="archived" style="width:auto" ${t.archived ? 'checked' : ''}> Archived (hidden from the sidebar)</label>` : ''}
    <div class="actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">${t ? 'Save' : 'Create topic'}</button></div>`, { form: true });
  if (t) { m.name.value = t.name; m.description.value = t.description; }
  m.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const body = { name: m.name.value, description: m.description.value };
      if (t) body.archived = m.archived.checked;
      const { topic } = t ? await api('PATCH', `/api/topics/${t.id}`, body) : await api('POST', '/api/topics', body);
      S.topics = (await api('GET', '/api/topics')).topics;
      closeModal();
      if (!t || topic.name !== t.name) location.hash = topicHref(topic, t ? S.route.tab : 'chat');
      renderSidebar(); renderHeader();
    } catch (err) { fail(err); }
  };
  m.name.focus();
}

async function toNoteModal(msg) {
  const notes = (await api('GET', `/api/notes?topic=${msg.topic_id}`)).notes;
  const quote = `> ${msg.body.split('\n').join('\n> ')}\n> — **${msg.user.name}** in #${msg.topic_name}, ${new Date(msg.created_at).toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
  const m = openModal(`
    <h3>Save message to a note</h3>
    <div class="body muted" style="max-height:120px;overflow:auto;border-left:3px solid var(--line);padding-left:10px">${md(msg.body)}</div>
    <label>Add to<select name="target"><option value="new">➕ A new note</option>${notes.map((n) => `<option value="${n.id}">${esc(n.title)}</option>`).join('')}</select></label>
    <label data-newtitle>New note title<input name="title" maxlength="200"></label>
    <div class="actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save to note</button></div>`, { form: true });
  m.title.value = msg.body.split('\n')[0].replace(/[#*_`>]/g, '').slice(0, 60);
  m.target.onchange = () => { $('[data-newtitle]', m).hidden = m.target.value !== 'new'; };
  m.onsubmit = async (e) => {
    e.preventDefault();
    try {
      let note;
      if (m.target.value === 'new') note = (await api('POST', '/api/notes', { title: m.title.value || 'Untitled', body: quote, topic: msg.topic_id })).note;
      else note = (await api('PATCH', `/api/notes/${m.target.value}`, { body: quote, mode: 'append' })).note;
      closeModal(); toast(`Saved to “${note.title}”`);
    } catch (err) { fail(err); }
  };
}

function searchModal() {
  const m = openModal(`<input placeholder="Search messages, notes and ideas…" data-q autocomplete="off"><div class="search-results" id="sr"><p class="muted small" style="padding:10px 12px">Type to search everything in ${esc(S.config.workspace)}.</p></div>`, { cls: 'search-modal' });
  const input = $('[data-q]', m); input.focus();
  let items = [], sel = 0;
  const hl = (text, q) => { const s = esc(text); const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig'); return s.replace(re, (x) => `<mark>${x}</mark>`); };
  const snip = (text, q) => { const i = text.toLowerCase().indexOf(q.toLowerCase()); return text.slice(Math.max(0, i - 40), i + 120).replace(/\s+/g, ' '); };
  const paint = () => $$('.sr-item', m).forEach((el, i) => el.classList.toggle('sel', i === sel));
  const run = debounce(async () => {
    const qv = input.value.trim(); const box = $('#sr');
    if (!qv) { box.innerHTML = ''; items = []; return; }
    const r = await api('GET', `/api/search?q=${encodeURIComponent(qv)}`);
    items = []; let html = '';
    if (r.messages.length) { html += `<div class="sr-group">Messages</div>`; for (const x of r.messages) { items.push(() => goMessage(x)); html += `<button class="sr-item" data-i="${items.length - 1}"><span class="snip">${hl(snip(x.body, qv), qv)}</span><span class="meta">${esc(x.user.name)} in #${esc(x.topic_name)} · ${ago(x.created_at)}${x.parent_id ? ' · in a thread' : ''}</span></button>`; } }
    if (r.notes.length) { html += `<div class="sr-group">Notes</div>`; for (const x of r.notes) { items.push(() => { location.hash = x.topic_name ? `#/t/${x.topic_name}/notes/${x.id}` : `#/notes/${x.id}`; }); html += `<button class="sr-item" data-i="${items.length - 1}"><span class="snip">📝 ${hl(x.title, qv)}</span><span class="meta">${x.topic_name ? '#' + esc(x.topic_name) + ' · ' : ''}${hl(snip(x.excerpt, qv), qv)}</span></button>`; } }
    if (r.ideas.length) { html += `<div class="sr-group">Ideas</div>`; for (const x of r.ideas) { items.push(() => { location.hash = x.topic_name ? `#/t/${x.topic_name}/ideas` : '#/ideas'; setTimeout(() => ideaModal(x), 150); }); html += `<button class="sr-item" data-i="${items.length - 1}"><span class="snip">💡 ${hl(x.title, qv)}</span><span class="meta">${STATUS[x.status]}${x.topic_name ? ' · #' + esc(x.topic_name) : ''}</span></button>`; } }
    box.innerHTML = html || `<p class="muted small" style="padding:10px 12px">No results for “${esc(qv)}”.</p>`;
    sel = 0; paint();
    for (const b of $$('.sr-item', box)) b.onclick = () => { closeModal(); items[Number(b.dataset.i)](); };
  }, 180);
  input.oninput = run;
  input.onkeydown = (e) => {
    if (e.key === 'ArrowDown') { sel = Math.min(sel + 1, items.length - 1); paint(); e.preventDefault(); }
    if (e.key === 'ArrowUp') { sel = Math.max(sel - 1, 0); paint(); e.preventDefault(); }
    if (e.key === 'Enter' && items[sel]) { closeModal(); items[sel](); }
  };
}
async function goMessage(m) {
  const t = topicById(m.topic_id);
  if (t && (S.route.topicId !== t.id || S.route.tab !== 'chat')) location.hash = topicHref(t);
  setTimeout(() => openThread(m.parent_id || m.id, m.id).catch(fail), 200);
}

function connectAiModal() {
  const origin = location.origin;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const connectorUrl = `${origin}/mcp/${S.token}?tz=${encodeURIComponent(tz)}`;
  const masked = `${origin}/mcp/••••••••••••?tz=${encodeURIComponent(tz)}`;
  const isLocal = /^(localhost|127\.|\[::1\])/.test(location.hostname);
  const ccCmd = `claude mcp add --transport http loft ${origin}/mcp --header "Authorization: Bearer ${S.token}" --header "X-Loft-TZ: ${tz}"`;
  const bridgeCfg = JSON.stringify({ mcpServers: { loft: { command: 'node', args: ['/ABSOLUTE/PATH/TO/loft-mcp.js'] } } }, null, 2);
  const code = (txt, shown = txt) => `<div class="code-block"><pre${shown.includes('\n') ? '' : ' class="wrap"'}>${esc(shown)}</pre><button class="copy" data-action="copy" data-text="${esc(txt)}">Copy</button></div>`;
  openModal(`
    <h3>✦ Connect your AI to ${esc(S.config.workspace)}</h3>
    <div class="ai-hero">Claude (or any AI app that supports MCP) can work inside ${esc(S.config.workspace)} as <b>${esc(S.me.name)}</b>. Anything it writes is labelled <span class="ai-badge">✦ via AI</span>. The tools live on this server, so <b>you set this up once</b>: new features show up automatically when the server updates. Ask it to:
      <ul><li>Summarize a topic or catch you up on what you missed</li><li>Turn a messy discussion into a clean note</li><li>Pull ideas out of chat onto the Ideas board and organize them</li><li>Search across everything and answer questions</li><li>Manage the team calendar: schedule, move and clean up events</li></ul></div>
    <div class="step"><div class="num">A</div><div><h4>Claude app (desktop, web or mobile)</h4>
      ${isLocal ? '<p class="warn small">This server is running on your own computer, so the Claude app can’t reach it. Use B or C, or put the server online first.</p>' : ''}
      <p>In Claude, open <b>Settings → Connectors → Add custom connector</b>, name it <b>Loft</b>, and paste this URL:</p>
      ${code(connectorUrl, masked)}
      <p class="muted small">The URL contains your sign-in key, so don’t share it.</p></div></div>
    <div class="step"><div class="num">B</div><div><h4>Claude Code</h4><p>Run this once in a terminal:</p>${code(ccCmd, ccCmd.replace(S.token, '••••••••••••'))}</div></div>
    <div class="step"><div class="num">C</div><div><h4>Other AI apps (local MCP only)</h4>
      <p>Download a small bridge file (needs <a href="https://nodejs.org" target="_blank" rel="noopener">Node.js 18+</a>). It just forwards to this server, so you never need to download it again. Then point your app at it:</p>
      <button class="btn" data-action="download-mcp">⬇ Download loft-mcp.js</button>${code(bridgeCfg)}</div></div>
    <div class="step"><div class="num">✦</div><div><h4>Try asking</h4>
      <p>“Summarize #product from the last 3 days and save it as a note.”<br>“What did I miss in Loft today?”<br>“Find every idea we've discussed about pricing and put them on the ideas board.”<br>“Put the launch review we agreed on in #product on the calendar, and check for clashes next week.”</p></div></div>
    <div class="step"><div class="num">🔑</div><div><h4>Your sign-in key</h4><p>Use it to sign in on another device. Times are shown to the AI in <b>${esc(tz)}</b>.</p>
      <div class="row"><span class="secret" id="secret">••••••••••••••••••••••••</span><button class="btn sm" data-action="reveal-key">Show</button><button class="btn sm" data-action="copy" data-text="${esc(S.token)}">Copy</button></div></div></div>
    <div class="actions"><button class="btn" data-close>Done</button></div>`, { cls: 'wide' });
}
async function inviteModal() {
  const inv = await api('GET', '/api/invite');
  const link = `${location.origin}/${inv.code ? `?invite=${encodeURIComponent(inv.code)}` : ''}`;
  const code = (txt) => `<div class="row"><span class="secret">${esc(txt)}</span><button class="btn sm" data-action="copy" data-text="${esc(txt)}">Copy</button></div>`;
  openModal(`
    <h3>Invite teammates to ${esc(S.config.workspace)}</h3>
    <div class="step"><div class="num">1</div><div><h4>Send them this link</h4><p>It opens Loft in the browser with the invite code filled in.</p>${code(link)}</div></div>
    <div class="step"><div class="num">2</div><div><h4>Or use the desktop app</h4>
      <p>${inv.download_url ? `Download it <a href="${esc(inv.download_url)}" target="_blank" rel="noopener">here</a>. ` : ''}When the app asks for a workspace, paste the link above.</p></div></div>
    ${inv.code ? `<div class="step"><div class="num">🔑</div><div><h4>Invite code</h4>${code(inv.code)}</div></div>` : '<p class="muted small">This workspace has no invite code, so anyone with the address can join. Set LOFT_INVITE_CODE on the server before putting it on the internet.</p>'}
    <div class="actions"><button class="btn" data-close>Done</button></div>`);
}

async function downloadMcp() {
  const res = await fetch('/api/mcp/script', { headers: { Authorization: `Bearer ${S.token}` } });
  if (!res.ok) return toast('Download failed');
  const blob = await res.blob();
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'loft-mcp.js'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast('Downloaded loft-mcp.js');
}

// ------------------------------------------------------------------ events
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action]'); if (!el) {
    if (!e.target.closest('.emoji-pop')) $$('.emoji-pop').forEach((p) => p.remove());
    return;
  }
  const a = el.dataset.action; const id = Number(el.dataset.id);
  if (a !== 'react' && a !== 'pick-emoji') $$('.emoji-pop').forEach((p) => p.remove());
  try {
    switch (a) {
      case 'open-search': return searchModal();
      case 'new-topic': return topicModal();
      case 'edit-topic': return topicModal(currentTopic());
      case 'connect-ai': return connectAiModal();
      case 'cal-nav': {
        const d = Number(el.dataset.d); const n = new Date();
        S.cal.month = d === 0 ? new Date(n.getFullYear(), n.getMonth(), 1) : new Date(S.cal.month.getFullYear(), S.cal.month.getMonth() + d, 1);
        return reloadCalendar.now();
      }
      case 'cal-new': return eventModal();
      case 'cal-day': if (e.target.closest('.cal-ev, .cal-more')) return; return eventModal(null, el.dataset.day);
      case 'cal-day-list': return dayListModal(el.dataset.day);
      case 'cal-open': { const ev = findEvent(el.dataset.id) || (await api('GET', `/api/calendar/${el.dataset.id}`)).event; return eventModal(ev); }
      case 'cal-ai-hint': {
        const t = currentTopic();
        const p = `Using Loft, look at ${t ? `#${t.name}` : 'our team calendar'} for the next two weeks. Schedule anything we agreed in chat that isn't on the calendar yet, and flag clashes.`;
        await navigator.clipboard.writeText(p).catch(() => {});
        return toast('Prompt copied. Paste it into Claude (needs Connect AI set up).');
      }
      case 'assistant': return assistantModal();
      case 'attach-pdf': $('input[data-attach]', el.closest('form')).click(); return;
      case 'unattach': { const form = el.closest('form'); const list = pendingFiles.get(form) || []; const [f] = list.splice(Number(el.dataset.i), 1); renderPending(form); if (f && f.id) api('DELETE', `/api/files/${f.id}`).catch(() => {}); return; }
      case 'toggle-urgent': el.classList.toggle('on'); el.setAttribute('aria-pressed', el.classList.contains('on')); $('textarea', el.closest('form')).focus(); return;
      case 'assistant-seen': await api('POST', '/api/me/assistant/seen'); closeModal(); return;
      case 'assistant-open': closeModal(); api('POST', '/api/me/assistant/seen').catch(() => {}); return goMessage({ topic_id: Number(el.dataset.topic), id: Number(el.dataset.id), parent_id: null });
      case 'invite': return inviteModal();
      case 'download-mcp': return downloadMcp();
      case 'reveal-key': $('#secret').textContent = S.token; return;
      case 'copy': await navigator.clipboard.writeText(el.dataset.text); return toast('Copied');
      case 'logout': if (confirm('Sign out? Copy your sign-in key first (Connect AI) if you want to sign back in as the same person.')) { localStorage.removeItem('loft_token'); location.reload(); } return;
      case 'summarize-hint': {
        const t = currentTopic();
        await navigator.clipboard.writeText(`Summarize #${t.name} in Loft from the last 3 days: key decisions, open questions, action items with owners, and new ideas. Then save the summary as a note in #${t.name}.`).catch(() => {});
        return toast('Prompt copied — paste it into Claude (connect it via ✦ Connect AI)');
      }
      case 'open-thread': return openThread(id);
      case 'open-thread-from-list': { const m = findMsg(id); return openThread(m.parent_id || m.id, m.id); }
      case 'open-source': { e.preventDefault(); closeModal(); const { message } = await api('GET', `/api/messages/${id}`); return goMessage(message); }
      case 'close-thread': return closeThread();
      case 'load-older': return loadOlder();
      case 'react': {
        $$('.emoji-pop').forEach((p) => p.remove());
        const msgEl = el.closest('.msg'); const pop = document.createElement('div'); pop.className = 'emoji-pop';
        pop.innerHTML = EMOJIS.map((x) => `<button data-action="toggle-reaction" data-id="${id}" data-emoji="${x}">${x}</button>`).join('');
        msgEl.appendChild(pop); return;
      }
      case 'toggle-reaction': $$('.emoji-pop').forEach((p) => p.remove()); return api('POST', `/api/messages/${id}/reactions`, { emoji: el.dataset.emoji });
      case 'pin': { const m = findMsg(id); await api('PATCH', `/api/messages/${id}`, { pinned: !m.pinned }); return toast(m.pinned ? 'Unpinned' : 'Pinned'); }
      case 'to-idea': { const m = findMsg(id); const first = m.body.split('\n')[0].replace(/[#*_`>]/g, '').trim(); return ideaModal(null, { title: first.slice(0, 120), body: m.body.length > first.length ? m.body : '', topic_id: m.topic_id, source_message_id: m.id }); }
      case 'to-note': return toNoteModal(findMsg(id));
      case 'edit': { const m = findMsg(id); S.editingId = id; S.editDraft = m.body; renderMessages(); renderThreadMessages(); return; }
      case 'cancel-edit': S.editingId = null; renderMessages(); renderThreadMessages(); return;
      case 'save-edit': return saveEdit(id);
      case 'delete': if (confirm('Delete this message? Its thread replies are deleted too.')) await api('DELETE', `/api/messages/${id}`); return;
      case 'note-new': return newNote();
      case 'note-mode': S.noteMode = el.dataset.mode; if (S.noteDirty) await saveNote(); return renderNoteEditor();
      case 'note-delete': if (S.note && confirm(`Delete “${S.note.title}”? This can't be undone.`)) { const nid = S.note.id; S.noteDirty = false; await api('DELETE', `/api/notes/${nid}`); S.note = null; S.notes = S.notes.filter((n) => n.id !== nid); location.hash = S.route.topicId ? topicHref(currentTopic(), 'notes') : '#/notes'; renderNotesList(); renderNoteEditor(); } return;
      case 'note-copy-link': await navigator.clipboard.writeText(`📝 [${S.note.title}](${location.origin}/${noteHref(S.note)})`); return toast('Link copied — paste it in chat');
      case 'conflict-theirs': S.note = S.noteConflict; S.noteConflict = null; S.noteDirty = false; return renderNoteEditor();
      case 'conflict-mine': S.note.version = S.noteConflict.version; S.noteConflict = null; renderConflict(); return saveNote();
      case 'idea-new': return ideaModal(null, { status: el.dataset.status });
      case 'idea-vote': e.stopPropagation(); return api('POST', `/api/ideas/${id}/vote`);
      case 'idea-open': return ideaModal(S.ideas.find((i) => i.id === id));
    }
  } catch (err) { fail(err); }
});

async function saveEdit(id) {
  const ta = $(`textarea[data-edit="${id}"]`); const text = ta ? ta.value.trim() : S.editDraft.trim();
  if (!text) return;
  S.editingId = null;
  try { const { message } = await api('PATCH', `/api/messages/${id}`, { body: text }); handleEvent({ type: 'message.updated', message }); }
  catch (e) { fail(e); }
  renderMessages(); renderThreadMessages();
}

document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.matches('.composer textarea')) { autoresize(t); renderPending(t.closest('form')); }
  if (t.matches('textarea[data-edit]')) S.editDraft = t.value;
  if (t.matches('[data-note-title], [data-note-body]')) noteInput();
});
document.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.matches('input[data-attach]')) { const files = [...t.files]; t.value = ''; uploadPdfs(t.closest('form'), files); return; }
  if (t.matches('[data-note-topic]') && S.note) {
    try { const { note } = await api('PATCH', `/api/notes/${S.note.id}`, { topic: t.value || null }); S.note.version = note.version; S.note.topic_id = note.topic_id; toast(t.value ? `Moved to #${note.topic_name}` : 'Removed from topic'); }
    catch (err) { fail(err); }
  }
  if (t.matches('#note-preview input[data-task]') && S.note) {
    S.note.body = window.toggleTask(S.note.body, Number(t.dataset.task)); S.noteDirty = true; saveNote();
    const li = t.closest('li'); if (li) li.classList.toggle('done', t.checked);
  }
});
document.addEventListener('dragover', (e) => { const f = e.target.closest && e.target.closest('form.composer'); if (f && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); f.classList.add('drop'); } });
document.addEventListener('dragleave', (e) => { const f = e.target.closest && e.target.closest('form.composer'); if (f) f.classList.remove('drop'); });
document.addEventListener('drop', (e) => { const f = e.target.closest && e.target.closest('form.composer'); if (!f) return; e.preventDefault(); f.classList.remove('drop'); uploadPdfs(f, [...e.dataTransfer.files]); });
document.addEventListener('submit', (e) => {
  const f = e.target.closest('form.composer'); if (!f) return;
  e.preventDefault(); sendMessage(f);
});
document.addEventListener('keydown', (e) => {
  const t = e.target;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); return searchModal(); }
  if (e.key === 'Escape') {
    if ($('#modal-root').innerHTML) return closeModal();
    if (S.editingId) { S.editingId = null; renderMessages(); renderThreadMessages(); return; }
    if (S.thread) return closeThread();
  }
  if (t.matches('.composer textarea') && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendMessage(t.closest('form')); }
  if (t.matches('textarea[data-edit]') && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); saveEdit(Number(t.dataset.edit)); }
  if (t.matches('[data-note-body]') && (e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); saveNote(); }
  if (t.matches('.composer textarea') && e.key === 'ArrowUp' && !t.value) {
    const mine = [...S.messages].reverse().find((m) => m.user.id === S.me.id);
    if (mine && t.closest('[data-composer="main"]')) { e.preventDefault(); S.editingId = mine.id; S.editDraft = mine.body; renderMessages(); }
  }
});
// Ideas drag & drop
document.addEventListener('dragstart', (e) => { const c = e.target.closest?.('.card'); if (!c) return; e.dataTransfer.setData('text/plain', c.dataset.id); c.classList.add('dragging'); });
document.addEventListener('dragend', (e) => { const c = e.target.closest?.('.card'); if (c) c.classList.remove('dragging'); $$('.col.drop').forEach((x) => x.classList.remove('drop')); });
document.addEventListener('dragover', (e) => { const col = e.target.closest('.col'); if (!col) return; e.preventDefault(); $$('.col.drop').forEach((x) => x !== col && x.classList.remove('drop')); col.classList.add('drop'); });
document.addEventListener('drop', async (e) => {
  const col = e.target.closest('.col'); if (!col) return; e.preventDefault(); col.classList.remove('drop');
  const id = Number(e.dataTransfer.getData('text/plain')); const idea = S.ideas.find((i) => i.id === id);
  if (!idea || idea.status === col.dataset.status) return;
  idea.status = col.dataset.status; renderBoard();
  api('PATCH', `/api/ideas/${id}`, { status: idea.status }).catch(fail);
});
window.addEventListener('beforeunload', (e) => { if (S.noteDirty) { saveNote(); e.preventDefault(); } });
setInterval(() => { if (S.note && !S.noteDirty) setSaveState(); }, 30_000);

boot().catch(fail);
