/* Loft web client — vanilla JS, no build step. */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = window.escapeHtml;
const md = (s, o) => window.renderMarkdown(s, o);
const SESSION = Math.random().toString(36).slice(2);
const EMOJIS = ['👍', '❤️', '😂', '🎉', '🙌', '👀', '✅', '🔥', '🙏', '💯', '🤔', '😮', '😢', '🚀', '👏', '➕'];
const STATUS = { new: '💭 New', exploring: '🔍 Exploring', doing: '🚧 Doing', done: '✅ Done', parked: '🅿️ Parked' };

const S = {
  token: localStorage.getItem('loft_token'), me: null, config: null,
  topics: [], dms: [], asks: [], users: [], online: new Set(), route: {},
  messages: [], hasMore: false, chatLoad: null, eventSource: null, eventLastSeen: 0, thread: null, editingId: null, editDraft: '',
  notes: [], note: null, noteDirty: false, noteSaving: false, noteTimer: null, noteConflict: null, noteEditing: null,
  ideas: [], pins: [],
};

// ------------------------------------------------------------------ utils
async function api(method, path, body, headers) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${S.token}`, 'X-Loft-Session': SESSION, ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && S.me) checkKey(); // the key was replaced on another device
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status, data });
  return data;
}
let toastTimer;
// toast('Saved') or toast('Deleted', { action: 'Undo', onAction })
function toast(msg, opts = {}) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>${opts.action ? `<button>${esc(opts.action)}</button>` : ''}`;
  if (opts.action) $('button', t).onclick = () => { t.hidden = true; opts.onAction(); };
  t.hidden = false; t.classList.remove('in'); void t.offsetWidth; t.classList.add('in');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), opts.ms || (opts.action ? 6000 : 2600));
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
const photoOf = (u) => { const known = u && u.id && (S.me && S.me.id === u.id ? S.me : S.users.find((x) => x.id === u.id)); return (known || u || {}).photo || ''; };
const avatar = (u, cls = '') => photoOf(u) ? `<div class="avatar photo ${cls}" style="background-image:url('${esc(photoOf(u))}')" title="${esc(u.name || '')}"></div>` : `<div class="avatar ${cls}" style="background:${u?.color || '#999'}" title="${esc(u?.name || '')}">${esc((u?.name || '?')[0].toUpperCase())}</div>`;
const topicById = (id) => S.topics.find((t) => t.id === id) || S.dms.find((d) => d.id === id); // a direct message is a private topic
const currentTopic = () => topicById(S.route.topicId) || null;
const setTopics = (r) => { S.topics = r.topics; S.dms = r.dms || []; S.asks = r.asks || []; };
const userByName = (n) => S.users.find((u) => u.name.toLowerCase() === String(n).toLowerCase());
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const plain = (s) => String(s || '').replace(/- \[[ xX]\]/g, '☐').replace(/[#*_`>]+/g, '').replace(/\s+/g, ' ').trim();
function decorate(root) {
  for (const el of $$('.mention', root)) if (S.me && (el.dataset.mention.toLowerCase() === S.me.name.toLowerCase() || EVERYONE.includes(el.dataset.mention.toLowerCase()))) el.classList.add('me');
}

// ------------------------------------------------------------------ boot / join
// Server briefly away (an update, bad wifi): wait for it. It is no reason to sign anyone out.
async function keepTrying(fn) {
  for (let wait = 1000; ; wait = Math.min(wait * 1.6, 10_000)) {
    try { return await fn(); } catch { toast('Can’t reach Loft. Trying again…'); await new Promise((r) => setTimeout(r, wait)); }
  }
}
// Which saved key works? "next" is one being switched to: it is saved before the server is asked to change.
// null = none of them; throws when the server can't be asked.
async function findKey() {
  for (const key of new Set([localStorage.getItem('loft_token'), localStorage.getItem('loft_token_next'), S.token])) {
    if (!key) continue;
    const r = await fetch('/api/me', { headers: { Authorization: `Bearer ${key}` } });
    if (r.ok) return { key, user: (await r.json()).user };
    if (r.status !== 401) throw new Error('not ready');
  }
  return null;
}
let checkingKey = false;
async function checkKey() {
  if (checkingKey) return; checkingKey = true;
  try {
    await new Promise((r) => setTimeout(r, 1200)); // if this device did it, let it save the new key first
    const found = await findKey();
    if (!found) { localStorage.removeItem('loft_token'); localStorage.removeItem('loft_token_next'); return location.reload(); }
    if (found.user.id !== S.me.id) return location.reload();
    S.token = found.key; localStorage.setItem('loft_token', found.key); localStorage.removeItem('loft_token_next');
    connectEvents(true);
  } catch {} finally { checkingKey = false; }
}
async function boot() {
  S.config = await keepTrying(async () => { const r = await fetch('/api/config'); if (!r.ok) throw new Error('not ready'); return r.json(); });
  document.title = S.config.workspace;
  $('#join-workspace').textContent = S.config.workspace;
  $('#ws-name').textContent = S.config.workspace;
  $('#invite-row').hidden = !S.config.invite_required;
  if (S.token) {
    const found = await keepTrying(findKey);
    if (found) { S.token = found.key; S.me = found.user; localStorage.setItem('loft_token', found.key); } else { S.token = null; localStorage.removeItem('loft_token'); }
    localStorage.removeItem('loft_token_next');
  }
  if (!S.me) { showJoin(); return offerApp(); }
  await startApp();
}

function showJoin() {
  $('#join').hidden = false; $('#app').hidden = true;
  const form = $('#join-form');
  const invite = new URLSearchParams(location.search).get('invite');
  if (invite) form.invite.value = invite;
  if (!matchMedia('(hover: none)').matches) form.elements.name.focus(); // on phones this opens the keyboard and scrolls the page away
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

function renderMe() {
  $('#me').innerHTML = `<a href="#/account" class="me-avatar" aria-label="Your account">${avatar(S.me, 'sm')}</a><span class="me-text"><a href="#/account" title="Your account">${esc(S.me.name)}</a><button type="button" class="me-status" data-action="status-open">${statusFor(S.me.id) ? esc(statusLine(statusFor(S.me.id))) : 'Set a status'}</button></span><a href="#/account" class="icon-btn me-gear" title="Account and settings" aria-label="Account and settings">⚙️</a>`;
  if (S.route.tab === 'account') renderAccountProfile();
}

async function startApp() {
  $('#app').hidden = false;
  const [topics, users] = await keepTrying(() => Promise.all([api('GET', '/api/topics'), api('GET', '/api/users')]));
  setTopics(topics); S.users = users.users; S.online = new Set(users.online);
  renderMe();
  renderTeam();
  connectEvents();
  if (IOS_APP) IOS_APP.postMessage('enable-push'); // the iPhone app asks iOS for permission and sends back a device token
  if (!IOS_APP && !localStorage.getItem('loft_notify_asked') && ((DESKTOP && DESKTOP.notify) || (window.Notification && Notification.permission === 'default'))) {
    localStorage.setItem('loft_notify_asked', '1');
    if (DESKTOP && DESKTOP.notify) setTimeout(notifyTest, 2500); // the first real notification is what makes macOS / Windows ask
    else setTimeout(notifyModal, 1500);
  }
  window.addEventListener('hashchange', onRoute);
  refreshNewCount(); refreshLater();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { syncCurrentChat(); refreshTopics(); markRead(); } });
  onRoute();
  refreshAiStatus(); refreshAgents(); rescueTalk(); offerApp();
}

// ------------------------------------------------------------------ Your own AI in Loft (desktop app only)
// With the desktop app, "@claude ..." (Claude Code) or "@chat ..." (OpenAI Codex) in your own message is
// answered by that tool on this computer, using your own sign-in. Replies show as "<you>'s Claude" / "<you>'s Chat".
// Only your own messages trigger it, so teammates can't drive your AI.
const AGENT_IDS = ['claude', 'chat'];
const agentRe = (id) => new RegExp(`(^|[^\\w])@${id}\\b[,:]?`, 'gi');
const agentLabel = (id) => (S.agents && S.agents[id] && S.agents[id].label) || (id === 'chat' ? 'Chat' : 'Claude');
const authorName = (m) => (!m.agent ? m.user.name : (dmOf(m.topic_id) || {}).agent ? m.agent : `${m.user.name}'s ${m.agent}`);
const activeAgents = () => (S.agents ? AGENT_IDS.filter((id) => S.agents[id] && S.agents[id].enabled && S.agents[id].found) : []);
const agentHandled = new Set(); const agentBusy = new Map(); // "topic:root" -> agent id
async function refreshAgents() {
  if (!DESKTOP || !DESKTOP.agentStatus) return;
  S.agents = await DESKTOP.agentStatus().catch(() => null);
  if ($('#agents-local')) $('#agents-local').outerHTML = agentsLocalHtml();
  renderTeam(); renderMessages(); runAsks();
  talkPaint(); runTalks(); // something said may be waiting for the AI that was just turned on
}
function agentsLocalHtml() {
  if (!DESKTOP || !DESKTOP.agentStatus) return `<div id="agents-local" class="ai-local"><div><b>Talk to your AI right here in Loft</b></div><p class="muted small">Get the Loft desktop app and you can write <code>@claude …</code> (Claude) or <code>@chat …</code> (ChatGPT / OpenAI) in any topic or thread. Your own AI answers there as “${esc(S.me.name)}’s Claude” or “${esc(S.me.name)}’s Chat”.</p></div>`;
  if (!S.agents) return '<div id="agents-local" class="ai-local"><span class="muted small">Checking what’s installed…</span></div>';
  const row = (id, what, note) => { const a = S.agents[id] || {};
    return `<div class="agent-row ${a.enabled && a.found ? 'on' : ''}"><label class="switch-row"><input type="checkbox" data-action="agent-toggle" data-agent="${id}" ${a.enabled ? 'checked' : ''} ${a.found ? '' : 'disabled'}><span><b>@${id}</b> · ${what}<br>${a.found ? `<span class="muted small">${esc(a.version || 'Installed')} found. ${note}</span>` : `<span class="muted small">Loft couldn’t find the <code>${id === 'chat' ? 'codex' : 'claude'}</code> command on this computer. Install it from ${esc(a.install || '')} (the Codex app alone isn’t enough, you need the command-line tool), sign in, then quit and reopen Loft.</span>`}</span></label></div>`; };
  return `<div id="agents-local" class="ai-local"><div><b>Talk to your AI in Loft</b></div>
    <p class="muted small">Write <code>@claude …</code> or <code>@chat …</code> in a message. Your own AI answers in its thread as “${esc(S.me.name)}’s Claude” or “${esc(S.me.name)}’s Chat”. You can also talk to it in private under Direct messages. It uses the AI app already signed in on this computer (no API key) and only works while this app is open. Only your own messages can start it.</p>
    ${row('claude', 'Claude (Claude Code)', 'It can use Loft’s tools only: no files, no terminal.')}
    ${row('chat', 'ChatGPT / OpenAI (Codex CLI)', 'It can use Loft’s tools, and can also read files on this computer.')}
  </div>`;
}
const claudeTypingHtml = () => {
  if (!S.thread) return '';
  const id = agentBusy.get(`${S.thread.root.topic_id}:${S.thread.root.id}`); if (!id) return '';
  return `<div class="msg claude-typing"><div class="avatar" style="background:var(--ai)">✦</div><div class="msg-main"><div class="msg-head"><span class="name">${esc(S.me.name)}'s ${esc(agentLabel(id))}</span><span class="ai-badge">✦ AI</span></div><div class="typing-bubble"><i></i><i></i><i></i></div></div></div>`;
};
// A tagged message gets one reply, however many pages and computers you have Loft open on: the first to take it. A desktop app that can
// answer takes it right away. The others give it a moment first, so they only get it when nothing can answer (or that computer is asleep).
const takeMessage = async (m) => (await api('POST', `/api/messages/${m.id}/take`, {})).taken;
// Someone pinged an agent that can't answer: leave a short, fixed explanation in the thread.
function agentUnavailableText(id) {
  const who = `${S.me.name}'s ${agentLabel(id)}`, a = S.agents && S.agents[id];
  const why = !DESKTOP ? `It only runs inside the Loft desktop app, and you're using the web or phone version.`
    : !a || !a.found ? `It isn't installed on ${S.me.name}'s computer.`
    : `It's turned off in the Loft desktop app.`;
  return `✦ ${who} isn't available right now. ${why} Your message was saved. Open the desktop app with it switched on and ask again, or ask a teammate.`;
}
async function agentUnavailable(m, id) {
  if (agentHandled.has(m.id)) return; agentHandled.add(m.id);
  await new Promise((r) => setTimeout(r, 4000));
  if (!await takeMessage(m).catch(() => false)) return;
  try { await api('POST', `/api/topics/${threadPlace.get(m.parent_id || m.id) || m.topic_id}/messages`, { body: agentUnavailableText(id), parent_id: m.parent_id || m.id }, aiHeaders(m, id)); } catch (e) { toast(`✦ ${agentUnavailableText(id)}`); }
}
// Threads where an agent said it will keep listening, so the next message needs no @tag. "topic:root:agent" -> last activity
const agentListen = new Map(); const LISTEN_MS = 30 * 60_000;
const listenKey = (m, id) => `${m.topic_id}:${m.parent_id || m.id}:${id}`;
const threadPlace = new Map(); // thread -> the topic it was moved to, for an answer that is still on its way
function threadMoved(m) {
  for (const id of AGENT_IDS) for (const [k, t] of agentListen) if (k.endsWith(`:${m.id}:${id}`)) { agentListen.delete(k); agentListen.set(listenKey({ topic_id: m.topic_id, id: m.id }, id), t); }
  threadPlace.set(m.id, m.topic_id);
}
const listeningAgent = (m) => { if (!m.parent_id) return null; const now = Date.now(); for (const id of AGENT_IDS) { const k = listenKey(m, id), t = agentListen.get(k); if (t && now - t < LISTEN_MS) return id; if (t) agentListen.delete(k); } return null; };
// A listening agent first decides, quietly, whether this message is for it. The typing bubble only appears once it says yes.
const agentTriaged = new Set();
async function followUp(m, id) {
  if (agentTriaged.has(m.id)) return; agentTriaged.add(m.id);
  let respond = true;
  try {
    const root = m.parent_id || m.id;
    const t = await api('GET', `/api/messages/${root}/thread`);
    const context = [t.root, ...t.replies].filter((x) => x.id !== m.id).slice(-8).map((x) => `${x.agent ? `${x.user.name}'s ${x.agent}` : x.user.name}: ${String(x.body).slice(0, 400)}`).join('\n');
    const r = await DESKTOP.agentDecide({ agent: id, author: S.me.name, context, text: m.body });
    if (r && r.ok) respond = r.respond;
  } catch { /* if the check fails, fall back to answering */ }
  if (respond) askAgent(m, id, true); else agentListen.set(listenKey(m, id), Date.now()); // not for me: keep watching
}
function renderListening() {
  const el = $('#thread-listen'); if (!el) return;
  const t = S.thread && S.thread.root, id = t && listeningAgent({ topic_id: t.topic_id, id: t.id, parent_id: t.id });
  el.hidden = !id; if (id) el.innerHTML = `<span class="dots ai"><i></i><i></i><i></i></span> ✦ ${esc(S.me.name)}'s ${esc(agentLabel(id))} is listening here. No need to @tag it.`;
}
// Your AI changed something it made earlier instead of posting it again: show you where.
const agentChanges = []; // not shown yet, oldest first: { m, at }
function showChange(m) {
  const el = $(`#thread-msg-${m.id}`) || $(`#main-msg-${m.id}`);
  if (!el) return toast(`✦ Changed in ${inPlace(m)}`, { action: 'Show', onAction: () => { location.hash = `#/m/${m.id}`; } });
  el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); el.classList.add('flash');
}
async function askAgent(m, id, followup = false) {
  if (agentHandled.has(m.id)) return; agentHandled.add(m.id);
  if (!await takeMessage(m).catch(() => true)) return;
  const root = m.parent_id || m.id; const busyKey = `${m.topic_id}:${root}`;
  agentBusy.set(busyKey, id); renderTyping();
  if (!m.parent_id && S.route.topicId === m.topic_id) await openThread(m.id).catch(() => {}); else renderThreadMessages(true);
  const text = m.body.replace(agentRe(id), '$1').trim() || m.body, asked = Date.now();
  let res;
  try { res = await DESKTOP.agentAsk({ agent: id, ...await askAccess(m, text), topic: m.topic_name, messageId: m.id, parentId: m.parent_id || 0, author: S.me.name, followup }); }
  catch (e) { res = { ok: false, error: e.message }; }
  agentBusy.delete(busyKey); renderTyping(); renderThreadMessages();
  if (!res.ok) return toast(`✦ ${res.error}`);
  if (res.listen) agentListen.set(listenKey(m, id), Date.now()); else agentListen.delete(listenKey(m, id));
  renderListening();
  if (res.silent || !res.text) { const i = agentChanges.findIndex((c) => c.at >= asked); if (i >= 0) showChange(agentChanges.splice(i, 1)[0].m); return; }
  try {
    const { message } = await api('POST', `/api/topics/${threadPlace.get(root) || m.topic_id}/messages`, { body: res.text, parent_id: root }, aiHeaders(m, id));
    if (S.thread && S.thread.root.id === root && !S.thread.replies.some((x) => x.id === message.id)) { S.thread.replies.push(message); renderThreadMessages(true); }
  } catch (e) { fail(e); }
}

// ------------------------------------------------------------------ AI connection status
async function refreshAiStatus() {
  const r = await api('GET', '/api/me/ai').catch(() => null); if (!r) return;
  S.ai = r;
  const btn = $('#connect-ai-btn');
  btn.classList.toggle('connected', r.connected);
  btn.innerHTML = r.connected ? '<span class="ai-dot"></span>AI connected' : '✦ Connect AI';
  btn.title = r.connected ? `Connected: ${r.clients.filter((c) => Date.now() - c.last_seen < 30 * 864e5).map((c) => c.label).join(', ')}` : 'Connect Claude or another AI app';
  for (const el of $$('#ai-status')) el.outerHTML = aiStatusHtml(); // the account page and the Connect AI window can both show it
}
const aiStatusHtml = () => {
  const r = S.ai || { connected: false, clients: [] };
  if (!r.clients.length) return '<div id="ai-status"></div>';
  return `<div id="ai-status" class="ai-status ${r.connected ? 'on' : ''}">
    <div class="ai-status-head">${r.connected ? '<span class="ai-dot"></span><b>Your AI is connected</b>' : '<b>No AI used in the last 30 days</b>'}</div>
    ${r.clients.map((c) => `<div class="ai-client"><span><b>${esc(c.label)}</b>${c.via_bridge ? ' <span class="muted small">(via loft-mcp.js)</span>' : ''}</span><span class="muted small" title="${fullTime(c.last_seen)}">last used ${ago(c.last_seen)}</span><button class="link-btn small" data-action="forget-ai" data-id="${c.id}" title="Remove from this list. To disconnect it, remove Loft in that app's settings.">Remove</button></div>`).join('')}
    <p class="muted small">Apps that used your sign-in key. To disconnect one, remove Loft in that app's settings.</p>
  </div>`;
};
// ------------------------------------------------------------------ live events
function connectEvents(reconnecting = false) {
  if (S.eventSource) S.eventSource.close();
  let opened = false;
  const es = new EventSource(`/api/events?token=${encodeURIComponent(S.token)}&session=${SESSION}`);
  S.eventSource = es;
  S.eventLastSeen = Date.now();
  es.onopen = () => { S.eventLastSeen = Date.now(); if (opened || reconnecting) { refreshTopics(); refreshLater(); reloadView(); liveResync(); } opened = true; loftCalls.load(); };
  es.onmessage = (e) => { S.eventLastSeen = Date.now(); try { handleEvent(JSON.parse(e.data)); } catch (err) { console.error(err); } };
}
setInterval(() => { if (S.eventSource && Date.now() - S.eventLastSeen > 70_000) connectEvents(true); }, 20_000);

const refreshTopics = debounce(async () => {
  try {
    setTopics(await api('GET', '/api/topics'));
    renderSidebar(); renderTeam(); renderHeader(); runAsks();
  } catch (e) { console.error('Could not refresh topics', e); }
}, 250);

function upsert(list, item, key = 'id') {
  const i = list.findIndex((x) => x[key] === item[key]);
  if (i >= 0) list[i] = { ...list[i], ...item }; else list.push(item);
}

function handleEvent(ev) {
  if (/^(idea|event|calendar|presence|user|topic|message\.created)/.test(ev.type)) livePoke();
  switch (ev.type) {
    case 'presence': S.online = new Set(ev.online); renderTeam(); break;
    case 'typing': if (ev.user_id !== S.me.id) showTyping(ev); break;
    case 'ai.connected': if (ev.user_id === S.me.id) { refreshAiStatus(); toast(`✦ ${ev.client.label} is connected to Loft`); } break;
    case 'user.joined': if (!S.users.some((u) => u.id === ev.user.id)) S.users.push(ev.user); renderTeam(); break;
    case 'messages.cleared': S.messages = []; S.catch = null; closeThread(); refreshTopics(); refreshNewCount(); refreshLater(); reloadView(); toast('The workspace content was wiped'); break;
    case 'signed.out': checkKey(); break;
    case 'user.updated': {
      const i = S.users.findIndex((u) => u.id === ev.user.id); if (i >= 0) S.users[i] = ev.user; else S.users.push(ev.user);
      if (S.me && S.me.id === ev.user.id) S.me = ev.user;
      renderTeam(); renderMe();
      for (const m of [...(S.messages || []), ...(S.thread ? [S.thread.root, ...(S.thread.replies || [])] : [])]) if (m.user && m.user.id === ev.user.id) m.user = { ...m.user, ...ev.user };
      if (S.messages) renderMessages(); break;
    }
    case 'call.changed': case 'call.signal': case 'call.moved': loftCalls.event(ev); break;
    case 'topic.changed': case 'pins.changed': refreshTopics(); break;
    case 'asks.changed': asksChanged(ev.asks); break;
    case 'later.changed': refreshLater(); break;
    case 'schedule.due': planDue(ev); break;
    case 'schedule.by_ai': planByAi(ev); break;
    case 'reminder.due': if (!document.body.classList.contains('thread-window')) reminderDue(ev); break;
    case 'message.created': {
      const m = ev.message;
      if (!document.body.classList.contains('thread-window')) maybeNotify(m);
      if (m.user.id === S.me.id && !m.via_ai && !(dmOf(m.topic_id) || {}).agent && !document.body.classList.contains('thread-window')) {
        const hit = (id) => new RegExp(`(^|[^\\w])@${id}\\b`, 'i').test(m.body);
        const id = activeAgents().find(hit);
        if (id) askAgent(m, id); else { const off = AGENT_IDS.find(hit); if (off) agentUnavailable(m, off); else { const L = listeningAgent(m); if (L && activeAgents().includes(L)) followUp(m, L); } }
      }
      clearTyping(m.user.id, m.topic_id, m.parent_id);
      newSoon();
      if (m.user.id === S.me.id && allLocal().some((x) => x.pending && !x.failed && x.body === m.body && (x.parent_id || null) === (m.parent_id || null))) break; // our own; the POST reply swaps it in
      if (!m.parent_id && S.chatLoad && S.chatLoad.topicId === m.topic_id) {
        S.chatLoad.messages.push(m); // a snapshot request must not overwrite a newer live event
      } else if (!m.parent_id && S.route.tab === 'chat' && S.route.topicId === m.topic_id) {
        if (!S.messages.some((x) => x.id === m.id)) {
          const box = $('#messages'); const atBottom = box && box.scrollHeight - box.scrollTop - box.clientHeight < 140;
          S.messages.push(m); if (!atBottom && m.user.id !== S.me.id) S.newCount = (S.newCount || 0) + 1;
          renderMessages(m.user.id === S.me.id); markRead();
        }
      } else if (!m.parent_id || !topicById(m.topic_id)) refreshTopics();
      if (m.parent_id && S.thread && S.thread.root.id === m.parent_id && !S.thread.replies.some((x) => x.id === m.id)) {
        S.thread.replies.push(m); renderThreadMessages(m.user.id === S.me.id);
      }
      break;
    }
    case 'live.changed': liveChanged(ev); break;
    case 'message.moved': messagesMoved(ev); break;
    case 'message.updated': {
      const m = ev.message; if (ev.by_ai && m.user.id === S.me.id) { agentChanges.push({ m, at: Date.now() }); agentChanges.splice(0, agentChanges.length - 10); }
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
    case 'note.talk': talkEvent(ev); break;
    case 'note.deleted':
      S.notes = S.notes.filter((n) => n.id !== ev.id); renderNotesList();
      if (S.note && S.note.id === ev.id) { S.note = null; S.noteDirty = false; toast('This note was deleted'); renderNoteEditor(); }
      talkEvent({ deleted: ev.id });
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
  if (parts[0] === 'dm' && parts[1]) return { dm: parts[1].toLowerCase(), topic: null, tab: parts[2] === 'pins' ? 'pins' : 'chat', noteId: null };
  if (['new', 'later', 'account', 'notes', 'ideas', 'pins', 'calendar', 'stats'].includes(parts[0])) return { topic: null, tab: parts[0], noteId: parts[1] ? Number(parts[1]) : null };
  return null;
}
const EVERYONE = ['everyone', 'channel', 'here'];
window.loftIsMention = (n) => { n = String(n).toLowerCase(); return EVERYONE.includes(n) || AGENT_IDS.includes(n) || (S.users || []).some((u) => u.name.toLowerCase() === n); };
window.loftTopicHref = (slug) => { const t = (S.topics || []).find((x) => x.name.toLowerCase() === String(slug).toLowerCase()); return t ? topicHref(t) : ''; };
const topicHref = (t, tab = '') => t.kind === 'dm' ? dmHref(t.agent || t.user_id, tab) : `#/t/${encodeURIComponent(t.name)}${tab && tab !== 'chat' ? '/' + tab : ''}`;
const noteHref = (n) => { const t = n.topic_id && topicById(n.topic_id); return S.route.topicId && t ? `${topicHref(t, 'notes')}/${n.id}` : `#/notes/${n.id}`; };

async function onRoute() {
  const tw = location.hash.match(/^#\/thread\/(\d+)$/);
  if (tw) { // a thread in its own window: no sidebar, no chat behind it
    document.body.classList.add('thread-window');
    S.route = { topic: null, tab: 'thread', topicId: null };
    try { await openThread(Number(tw[1])); document.title = `Thread · ${placeOf(S.thread.root)}`; } catch (e) { fail(e); }
    return;
  }
  const mm = location.hash.match(/^#\/m\/(\d+)$/);
  if (mm) {
    try { const { message } = await api('GET', `/api/messages/${mm[1]}`); if (!topicById(message.topic_id)) setTopics(await api('GET', '/api/topics')); const t = topicById(message.topic_id); if (t) history.replaceState(null, '', topicHref(t)); await onRoute(); jumpToMessage(message); }
    catch (e) { fail(e); }
    return;
  }
  const r = parseRoute();
  const first = S.topics.find((t) => !t.archived) || S.topics[0];
  if (!r) { if (first) location.replace(topicHref(first)); return; }
  let topic = null;
  if (r.topic) {
    topic = S.topics.find((t) => t.name === r.topic);
    if (!topic) { toast(`#${r.topic} not found`); if (first) location.replace(topicHref(first)); return; }
  } else if (r.dm) {
    try { topic = await openDm(r.dm); } catch (e) { fail(e); if (first) location.replace(topicHref(first)); return; }
  }
  if (S.noteDirty) await saveNote();
  if (r.tab !== 'notes' || r.noteId !== S.noteEditing) S.noteEditing = null; // a note always opens as a preview
  if (S.picking) stopPicking();
  const prev = S.route;
  S.route = { ...r, topicId: topic ? topic.id : null };
  if (topic) S.lastChatId = topic.id;
  if (r.topic) S.lastTopicId = topic.id;
  $('#app').classList.remove('drawer');
  const sameView = prev.topicId === S.route.topicId && prev.tab === r.tab;
  renderSidebar(); renderTeam(); renderHeader(); renderTabbar(); setTimeout(talkPaint);
  if (r.tab !== 'chat' && r.tab !== 'pins' && r.tab !== 'new' && r.tab !== 'later' && S.thread) closeThread();
  try {
    if (r.tab === 'chat') { if (!sameView) await loadChat(); }
    else if (r.tab === 'new') { if (!sameView) await loadNew(); }
    else if (r.tab === 'later') { if (!sameView) await loadLater(); }
    else if (r.tab === 'account') { if (!sameView) await loadAccount(); }
    else if (r.tab === 'stats') { if (!sameView) await loadStats(); }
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
const notifyReady = () => !!(DESKTOP && DESKTOP.notify) || !!(window.Notification && Notification.permission === 'granted');
function pushNotify({ title, body, tag, silent, onclick }) {
  if (DESKTOP && DESKTOP.notify) { notifyClicks.set(tag, onclick); return DESKTOP.notify({ title, body, tag, silent }); }
  const n = new Notification(title, { body, tag, silent }); n.onclick = () => { window.focus(); onclick(); n.close(); }; return Promise.resolve({ ok: true });
}
const notifyClicks = new Map();
let notifyErrorShown = false;
if (DESKTOP && DESKTOP.onNotifyClick) DESKTOP.onNotifyClick((tag) => { const f = notifyClicks.get(tag); notifyClicks.delete(tag); if (f) f(); });
function maybeNotify(m) {
  const own = m.user.id === S.me.id;
  if (own && !(m.via_ai && m.agent)) return; // your own typing never notifies, but your agent's replies do
  if (!notifyReady()) return;
  if (isQuiet() && !m.urgent) return; // you paused them; only urgent messages get through
  const focused = document.visibilityState === 'visible' && document.hasFocus();
  const viewing = (S.route.tab === 'chat' && S.route.topicId === m.topic_id && !m.parent_id) || (S.thread && S.thread.root.id === m.parent_id);
  if (focused && viewing) return;
  const dm = /^dm:/.test(m.topic_name);
  const mentionsMe = !dm && new RegExp(`(^|[^\\w])@(${S.me.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|everyone|channel|here)(?![\\w])`, 'i').test(m.body);
  const myThread = S.thread && S.thread.root.id === m.parent_id;
  Promise.resolve().then(() => pushNotify({ title: `${authorName(m)}${m.via_ai && !m.agent ? ' (via AI)' : ''}${dm ? '' : ` in #${m.topic_name}`}${m.parent_id ? ' · thread' : ''}`,
    body: (messageText(m) || (m.attachments.length ? `📎 ${m.attachments[0].filename}` : '')).replace(/[*_`>#]/g, '').slice(0, 180), tag: `loft-${m.id}`, silent: own || dm ? false : (!mentionsMe && !myThread), onclick: () => goMessage(m) }))
    .then((r) => { if (r && r.ok === false && !notifyErrorShown) { notifyErrorShown = true; toast(r.error || 'Could not show notifications'); } })
    .catch((e) => { if (!notifyErrorShown) { notifyErrorShown = true; toast(`Could not show notifications: ${e.message}`); } });
  if (DESKTOP && (mentionsMe || (dm && !own))) DESKTOP.attention();
}
// The iPhone app: real push notifications through Apple, so they arrive even when the app is closed.
const IOS_APP = /LoftiOS/.test(navigator.userAgent) && window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.loft;
window.loftNativePush = async (token, env) => { if (!S.token) return; S.pushToken = token; S.pushEnv = env; try { await api('POST', '/api/push/register', { token, env }); } catch (e) { console.error('push register', e); } };
async function iosPushTest() {
  try { await api('POST', '/api/push/test', {}); toast('Sent. It should reach your phone in a few seconds.'); } catch (e) { toast(e.message || 'Could not send a test'); }
}
function notifyModal() {
  if (IOS_APP) {
    return openModal(`<h3>🔔 Notifications</h3><p style="margin:0 0 12px;line-height:1.5">Loft sends a push notification to this iPhone when someone <b>writes to you directly</b>, <b>mentions you</b> (or uses <b>@everyone</b>) or <b>replies in a thread you’re in</b>, even when the app is closed.</p>
      <p class="muted" style="margin:0 0 14px;font-size:13px">Not getting them? Open the iPhone Settings app → Notifications → Loft and allow notifications, and check that Focus / Do Not Disturb is off.</p>
      <div class="actions"><button type="button" class="btn" data-close>Close</button><button type="button" class="btn primary" data-action="ios-push-test">Send a test</button></div>`);
  }
  const p = DESKTOP && DESKTOP.notify ? 'granted' : window.Notification ? Notification.permission : 'unsupported';
  const where = DESKTOP ? (navigator.platform.startsWith('Mac') ? 'System Settings → Notifications → Loft' : 'Windows Settings → System → Notifications → Loft') : 'your browser’s site settings (the lock icon by the address)';
  const msg = p === 'granted' ? '<b>On.</b> You will get a notification when someone posts and you are not looking at that chat. It is loud for direct messages, when you are mentioned or when someone replies in your thread.'
    : p === 'denied' ? `<b>Blocked.</b> Loft was told no, so it can’t ask again. Turn it back on in ${where}, then reopen Loft.`
    : p === 'unsupported' ? '<b>Not supported</b> in this browser. Try the desktop app, or Chrome, Edge or Firefox.'
    : '<b>Not on yet.</b> Press the button and allow it when your computer asks.';
  openModal(`<h3>🔔 Notifications</h3><p style="margin:0 0 12px;line-height:1.5">${msg}</p>
    <p class="muted" style="margin:0 0 14px;font-size:13px">They only work while Loft is running. On Windows, closing the window keeps Loft in the system tray; choose Quit Loft there to stop it. ${DESKTOP ? `On your computer also check ${where} and that Focus / Do Not Disturb is off.` : ''}</p>
    <div class="actions"><button type="button" class="btn" data-close>Close</button>${p === 'default' ? '<button type="button" class="btn primary" data-action="notify-enable">Turn on</button>' : ''}${p === 'granted' ? '<button type="button" class="btn primary" data-action="notify-test">Send a test</button>' : ''}</div>`);
}
async function notifyEnable() { try { await Notification.requestPermission(); } catch {} notifyModal(); if (window.Notification && Notification.permission === 'granted') notifyTest(); }
async function notifyTest() {
  try { const r = await pushNotify({ title: 'Loft', body: 'Notifications are working. You will see this when someone writes to you.', tag: 'loft-test', silent: false, onclick: () => {} }); if (r && r.ok === false) return toast(r.error); toast('Sent a test notification. Nothing showing? Check your computer’s notification settings for Loft.'); }
  catch (e) { toast('Could not show a notification: ' + e.message); }
}
function updateBadge() {
  const total = [...S.topics, ...S.dms].filter((t) => !t.archived).reduce((a, t) => a + (t.unread || 0), 0);
  if (!document.body.classList.contains('thread-window')) document.title = `${total ? `(${total}) ` : ''}${S.config.workspace}`;
  if (DESKTOP) DESKTOP.setBadge(total);
}

const subName = (t) => t.name.split('/').pop();
// Subtopics stay folded under their topic until you press its arrow. This device remembers which ones you opened.
const openSubs = new Set(JSON.parse(localStorage.getItem('loft_open_subs') || '[]'));
function toggleSubs(id, open = !openSubs.has(id)) {
  if (open) openSubs.add(id); else openSubs.delete(id);
  localStorage.setItem('loft_open_subs', JSON.stringify([...openSubs]));
  const focused = document.activeElement && document.activeElement.matches('.sub-toggle');
  renderSidebar(); if (focused) { const b = $(`.sub-toggle[data-id="${id}"]`); if (b) b.focus(); }
}
// The topics you pinned stay at the top of your own list. A pinned one takes its subtopics along; a pinned subtopic stands there by itself.
const PIN_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3h8l-1 6.5 3 3V15H6v-2.5l3-3z"/><path d="M12 15v6"/></svg>';
const pinButton = (t, cls) => { const does = t.pinned ? 'Unpin from the top of your list' : 'Pin to the top of your list'; return t.archived && !t.pinned ? '' : `<button type="button" class="${cls} topic-pin ${t.pinned ? 'on' : ''}" data-action="pin-topic" data-id="${t.id}" title="${does}" aria-label="${does}: #${esc(t.name)}" aria-pressed="${!!t.pinned}">${PIN_ICON}</button>`; };
async function pinTopic(id) {
  const t = S.topics.find((x) => x.id === id), on = !t.pinned, focused = document.activeElement && document.activeElement.matches('#main-header .topic-pin');
  t.pinned = on ? Math.max(0, ...S.topics.map((x) => x.pinned || 0)) + 1 : null; // shown right away, the server's own number follows
  renderSidebar(); renderHeader();
  if (focused) $('#main-header .topic-pin').focus();
  try { await api('POST', `/api/topics/${id}/pin`, { on }); } catch (e) { refreshTopics(); throw e; }
}
function renderSidebar() {
  updateBadge();
  const list = S.topics.filter((t) => !t.archived || t.id === S.route.topicId), under = (t) => !t.pinned && t.parent_id && list.some((p) => p.id === t.parent_id);
  const row = (t) => {
    const subs = list.filter((x) => under(x) && x.parent_id === t.id), open = openSubs.has(t.id), here = (x) => x.id === S.route.topicId;
    // a folded topic answers for what is inside it: lit up when you are in one, and its number counts their new messages too
    const inside = open ? [] : subs, news = [t, ...inside].reduce((n, x) => n + (here(x) ? 0 : x.unread || 0), 0);
    const mark = subs.length ? `<button type="button" class="hash sub-toggle ${open ? 'open' : ''}" data-action="toggle-subs" data-id="${t.id}" aria-expanded="${open}" title="${open ? 'Hide' : 'Show'} subtopics" aria-label="${open ? 'Hide' : 'Show'} subtopics of #${esc(t.name)}"><span>#</span><svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.2 2 8.2 6l-4 4"/></svg></button>` : '<span class="hash">#</span>';
    return `
    <a href="${topicHref(t)}" class="topic-link ${under(t) ? 'sub' : ''} ${here(t) || inside.some(here) ? 'active' : ''} ${news ? 'unread' : ''} ${t.archived ? 'archived' : ''}">
      ${mark}<span class="tname">${esc(under(t) ? subName(t) : t.name)}</span>${t.parent_id || t.archived ? '' : `<button type="button" class="icon-btn sub-add" data-action="new-topic" data-parent="${t.id}" title="New subtopic in #${esc(t.name)}" aria-label="New subtopic">＋</button>`}${pinButton(t, 'icon-btn')}${[t, ...inside].map((x) => loftCalls.mark(x.id)).join('')}${news ? `<span class="badge">${news}</span>` : ''}
    </a>${open ? subs.map(row).join('') : ''}`; };
  const pins = list.filter((t) => t.pinned).sort((a, b) => a.pinned - b.pinned);
  $('#pinned-head').hidden = $('#pinned-list').hidden = !pins.length;
  $('#pinned-list').innerHTML = pins.map(row).join('');
  $('#topic-list').innerHTML = list.filter((t) => !t.pinned && !under(t)).map(row).join('');
  renderLaterLink();
  for (const a of $$('.side-link')) a.classList.toggle('active', !S.route.topicId && a.dataset.nav === S.route.tab);
}
// Phone bottom bar: Chat · Notes · Ideas · Map · Calendar. Inside a topic it stays in that topic.
const TAB_ICONS = {
  chat: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H11l-4.2 3.6a.5.5 0 0 1-.8-.4V16h-.5A2.5 2.5 0 0 1 4 13.5z"/>',
  notes: '<path d="M7 3h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  ideas: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V17h5v-1.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z"/>',
  calendar: '<rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 10h16M8.5 3v4M15.5 3v4"/>',
};
function renderTabbar() {
  const bar = $('#tabbar'); if (!bar) return;
  const here = currentTopic(), t = here && here.kind !== 'dm' ? here : null; const tab = S.route.tab;
  const home = here || topicById(S.lastChatId) || S.topics.find((x) => !x.archived) || S.topics[0];
  const items = [
    ['chat', 'Chat', home ? topicHref(home) : '#/', tab === 'chat' || tab === 'pins'],
    ['notes', 'Notes', t ? topicHref(t, 'notes') : '#/notes', tab === 'notes'],
    ['ideas', 'Ideas', t ? topicHref(t, 'ideas') : '#/ideas', tab === 'ideas'],
    ['calendar', 'Calendar', t ? topicHref(t, 'calendar') : '#/calendar', tab === 'calendar'],
  ];
  bar.innerHTML = items.map(([k, label, href, on]) => `<a class="tb ${on ? 'on' : ''}" href="${href}"><svg viewBox="0 0 24 24" width="25" height="25" fill="${on ? 'currentColor' : 'none'}" fill-opacity=".14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${TAB_ICONS[k]}</svg><span>${label}</span></a>`).join('');
}
function renderHeader() {
  const t = currentTopic(); const tab = S.route.tab;
  if (!t) {
    const title = { new: '⚡ New', later: '⏰ Planned', account: 'Your account', notes: '📝 All notes', ideas: '💡 Ideas board', pins: '📌 Pinned messages', calendar: '📅 Team calendar', stats: '📊 Your stats' }[tab] || '';
    $('#main-header').innerHTML = `<div class="main-title" style="padding-bottom:12px"><button class="menu-btn" data-action="menu" aria-label="Menu">☰</button><h2>${title}</h2><span class="desc" style="cursor:default">${tab === 'new' ? 'What you haven’t seen yet' : tab === 'later' || tab === 'stats' ? 'Only you can see this' : tab === 'account' ? 'Profile and settings' : 'Across every topic'}</span>${tab === 'later' ? '<button class="btn primary sm" style="margin-left:auto" data-action="plan-new">+ Plan</button>' : ''}</div>`;
    return;
  }
  if (t.kind === 'dm') { $('#main-header').innerHTML = dmHeader(t); return; }
  const up = t.parent_id && topicById(t.parent_id);
  const tabs = [['chat', 'Chat', ''], ['notes', 'Notes', t.note_count], ['ideas', 'Ideas', t.open_ideas], ['calendar', 'Calendar', t.upcoming_events], ['pins', 'Pinned', '']];
  $('#main-header').innerHTML = `
    <div class="main-title">
      <button class="menu-btn" data-action="menu" aria-label="Menu">☰</button><h2>${up ? `<a class="crumb" href="${topicHref(up)}">#${esc(up.name)}</a><span class="crumb">/</span>${esc(subName(t))}` : `#${esc(t.name)}`}</h2>
      <span class="desc" data-action="edit-topic" title="Edit topic">${t.description ? esc(t.description) : 'Add a description'}</span>
      ${t.archived ? '<span class="chip">archived</span>' : ''}
      <span class="spacer"></span>
      ${pinButton(t, 'btn ghost sm')}
      ${loftCalls.button(t)}
      <button class="btn ghost sm" data-action="summarize-hint" title="Ask your AI about this topic">✦ Ask AI</button>
      <button class="btn ghost sm" data-action="edit-topic">Edit</button>
    </div>
    <nav class="tabs">${tabs.map(([k, label, n]) => `<a class="tab ${tab === k ? 'active' : ''}" href="${topicHref(t, k)}">${label}${n ? `<span class="count">${n}</span>` : ''}</a>`).join('')}</nav>`;
}

// ------------------------------------------------------------------ messages
const fmtSize = (n) => n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`;
const attExt = (f) => ((f.filename || '').match(/\.([A-Za-z0-9]{1,5})$/) || [, 'FILE'])[1].toUpperCase();
const isImage = (f) => /^image\/(png|jpeg|gif|webp)$/.test(f.mime || '');
const attIcon = (f) => `<span class="att-icon ${f.mime && f.mime !== 'application/pdf' ? 'other' : ''}">${esc(attExt(f))}</span>`;
const attachmentsHtml = (list) => {
  if (!list || !list.length) return '';
  const pics = list.filter(isImage), rest = list.filter((f) => !isImage(f));
  return (pics.length ? `<div class="pics">${pics.map((f) => pictureHtml(f, pics.length > 1)).join('')}</div>` : '') + (rest.length ? `<div class="atts">${rest.map((f) => `
  <div class="att"><a class="att-main" href="${esc(f.url)}" target="_blank" rel="noopener" title="Open ${esc(f.filename)}">${attIcon(f)}<span class="att-text"><b>${esc(f.filename)}</b><small>${f.pages ? `${f.pages} page${f.pages === 1 ? '' : 's'} · ` : ''}${fmtSize(f.size)}${f.via_ai ? ' · ✦ made by AI' : ''}</small></span></a><a class="att-dl" href="${esc(f.url)}?download=1" title="Download">⬇</a></div>`).join('')}</div>` : '');
};
const QUICK = ['👍', '✅', '😂'];
function messageHtml(m, { compact = false, ctx = 'main', showTopic = false, unreadMark = false } = {}) {
  const mine = m.user.id === S.me.id;
  const editing = S.editingId === m.id && ctx !== 'list';
  const reactions = m.reactions.length ? `<div class="reactions">${m.reactions.map((r) => `<button class="reaction ${r.user_ids.includes(S.me.id) ? 'mine' : ''}" data-action="toggle-reaction" data-id="${m.id}" data-emoji="${esc(r.emoji)}" title="${esc(r.users.join(', '))} reacted">${r.emoji}<span>${r.users.length}</span></button>`).join('')}<button class="reaction add" data-action="react" data-id="${m.id}" title="Add reaction">☺︎+</button></div>` : '';
  const last = m.reply_users && m.reply_users.length ? m.reply_users : [];
  const thread = ctx !== 'thread' && !m.parent_id && m.reply_count
    ? `<button class="thread-link" data-action="open-thread" data-id="${m.id}">${last.slice(0, 3).map((u) => avatar(u, 'xs')).join('')}<b>${m.reply_count} ${m.reply_count === 1 ? 'reply' : 'replies'}</b><span class="muted">${ago(m.last_reply_at)}</span><span class="go">›</span></button>` : '';
  const actions = ctx === 'list' || m.pending ? '' : `<div class="msg-actions">
      ${QUICK.map((e) => `<button class="qr" title="React ${e}" data-action="toggle-reaction" data-id="${m.id}" data-emoji="${e}">${e}</button>`).join('')}
      <button title="More reactions" data-action="react" data-id="${m.id}">☺︎</button>
      <span class="sep"></span>
      ${ctx === 'main' ? `<button title="Reply in thread" data-action="open-thread" data-id="${m.id}">↩︎</button>` : ''}
      ${dmOf(m.topic_id) ? `<button title="Add to a topic" data-action="share-dm" data-id="${m.id}">#</button>` : ''}
      ${mine ? `<button title="Edit" data-action="edit" data-id="${m.id}">✎</button>` : ''}
      <button title="More" data-action="msg-menu" data-id="${m.id}">⋯</button>
    </div>`;
  const body = editing
    ? `<div class="edit-box"><textarea data-edit="${m.id}">${esc(S.editDraft)}</textarea><div class="row"><button class="btn sm primary" data-action="save-edit" data-id="${m.id}">Save</button><button class="btn sm" data-action="cancel-edit">Cancel</button><span class="muted small">Enter to save · Esc to cancel</span></div></div>`
    : `${m.body && !(m.live && m.body === m.live.title) ? `<div class="body">${md(m.body)}</div>` : ''}${m.shared ? sharedHtml(m) : pollHtml(m) + attachmentsHtml(m.attachments)}`;
  const tchip = showTopic ? `<a class="chip topic-chip" href="${topicHref({ name: m.topic_name })}">#${esc(m.topic_name)}</a>` : '';
  const status = m.pending ? (m.failed
    ? `<div class="send-failed">Couldn't send. <button class="link-btn" data-action="retry-send" data-id="${m.id}">Try again</button> · <button class="link-btn" data-action="discard-send" data-id="${m.id}">Discard</button></div>` : '') : '';
  const left = compact ? `<span class="hover-time" title="${fullTime(m.created_at)}">${timeLabel(m.created_at).replace(/\s?[AP]M$/i, '')}</span>` : m.agent ? `<div class="avatar agent" title="${esc(authorName(m))}">✦</div>` : avatar(m.user);
  return `${unreadMark ? '<div class="new-divider" id="new-divider"><span>New</span></div>' : ''}<div class="msg ${compact ? 'compact' : ''} ${m.pinned ? 'pinned' : ''} ${m.urgent ? 'urgent' : ''} ${m.pending ? 'pending' : ''} ${m.failed ? 'failed' : ''} ${mine ? 'mine' : ''} ${ctx === 'main' && S.picking && S.picking.has(m.id) ? 'picked' : ''}" id="${ctx}-msg-${m.id}" data-id="${m.id}">
    ${left}
    <div class="msg-main">
      ${compact ? '' : `<div class="msg-head"><span class="name">${esc(authorName(m))}</span>${m.agent ? '' : statusMark(m.user.id)}${m.agent ? '<span class="ai-badge" title="An AI assistant, not ' + esc(m.user.name) + '">✦ AI</span>' : m.via_ai ? '<span class="ai-badge" title="Posted by an AI assistant on this person\'s behalf">✦ via AI</span>' : ''}<span class="time" title="${fullTime(m.created_at)}">${timeLabel(m.created_at)}</span>${m.edited_at ? '<span class="edited" title="Edited ' + fullTime(m.edited_at) + '">(edited)</span>' : ''}${m.pinned ? '<span class="pin-badge" title="Pinned">📌 Pinned</span>' : ''}${tchip}</div>`}
      ${m.urgent ? '<div class="urgent-line"><span class="urgent-badge" title="Marked urgent by the sender">🚨 URGENT</span></div>' : ''}${body}${m.shared && !editing ? '' : liveHtml(m)}${status}${reactions}${thread}
    </div>${actions}</div>`;
}
function messageListHtml(list, opts = {}) {
  let html = '', prev = null;
  for (const m of list) {
    const day = dayLabel(m.created_at);
    if (opts.days !== false && (!prev || dayLabel(prev.created_at) !== day)) html += `<div class="day-divider"><span>${day}</span></div>`;
    const compact = !opts.noCompact && prev && prev.user.id === m.user.id && m.via_ai === prev.via_ai && (m.agent || null) === (prev.agent || null) && m.created_at - prev.created_at < 5 * 60e3 && dayLabel(prev.created_at) === day;
    html += messageHtml(m, { ...opts, compact: compact && m.id !== opts.unreadFrom, unreadMark: m.id === opts.unreadFrom }); prev = m;
  }
  return html;
}
const composerHtml = (kind, placeholder) => `
  <form class="composer" data-composer="${kind}">
    <div class="composer-box">
      <textarea rows="1" placeholder="${esc(placeholder)}"></textarea>
      <div class="pending-atts"></div>
      <div class="composer-bar">
        <button class="cbtn" type="button" data-action="fmt" data-f="bold" title="Bold (⌘B)"><b>B</b></button>
        <button class="cbtn" type="button" data-action="fmt" data-f="italic" title="Italic (⌘I)"><i>I</i></button>
        <button class="cbtn" type="button" data-action="fmt" data-f="code" title="Code (⌘E)"><code>&lt;/&gt;</code></button>
        <button class="cbtn" type="button" data-action="fmt" data-f="link" title="Link (⌘K with text selected)">🔗</button>
        <button class="cbtn" type="button" data-action="fmt" data-f="list" title="Bulleted list">•≡</button>
        <span class="csep"></span>
        <button class="cbtn" type="button" data-action="fmt" data-f="mention" title="Mention someone">@</button>
        <button class="cbtn attach-btn" type="button" data-action="attach-pdf" title="Attach files (or paste / drop them)">📎</button><input type="file" multiple hidden data-attach>
        <button class="cbtn urgent-toggle" type="button" data-action="toggle-urgent" aria-pressed="false" title="Mark urgent: it gets a red marker so it stands out">🚨</button>
        <button class="cbtn poll-btn" type="button" data-action="poll-new" title="Start a poll" aria-label="Start a poll">📊</button>
        <span class="spacer"></span>
        <span class="enter-hint"><kbd>Enter</kbd> send · <kbd>Shift</kbd>+<kbd>Enter</kbd> new line</span>
 <button class="cbtn later-btn" type="button" data-action="send-later" title="Send later" aria-label="Send later" hidden>🕒</button>
        <button class="send-btn" type="submit" disabled title="Send (Enter)"><svg viewBox="0 0 16 16" width="15" height="15"><path d="M2 8l11-5-4 12-2-5z" fill="currentColor"/></svg></button>
      </div>
    </div>
    <div class="typing" data-typing></div>
  </form>`;

// Unsent text is kept per topic/thread, so switching away doesn't lose it.
const draftKey = (form) => form.dataset.composer === 'thread' ? (S.thread ? `t${S.thread.root.id}` : null) : `c${S.route.topicId}`;
const drafts = JSON.parse(localStorage.getItem('loft_drafts') || '{}');
const saveDrafts = debounce(() => localStorage.setItem('loft_drafts', JSON.stringify(drafts)), 400);
function saveDraft(form) { const k = draftKey(form); if (!k) return; const v = $('textarea', form).value; if (v.trim()) drafts[k] = v; else delete drafts[k]; saveDrafts(); }
function restoreDraft(form) { const k = draftKey(form); const ta = $('textarea', form); ta.value = (k && drafts[k]) || ''; autoresize(ta); renderPending(form); }

async function loadChat() {
  const t = currentTopic();
  const load = { topicId: t.id, messages: [] };
  S.chatLoad = load;
  $('#main-body').innerHTML = `<div class="messages-wrap"><div class="messages" id="messages"><div class="empty">Loading…</div></div><button class="jump-new" id="jump-new" data-action="jump-bottom" hidden></button></div>${composerHtml('main', t.agent ? `Ask ${dmName(t)} anything` : `Message ${t.kind === 'dm' ? dmName(t) : `#${t.name}`}`)}`;
  const form = $('#main-body form.composer'); restoreDraft(form);
  const unread = t.unread || 0;
  let r;
  try { r = await api('GET', `/api/topics/${t.id}/messages?limit=150`); }
  catch (e) { if (S.chatLoad === load) S.chatLoad = null; throw e; }
  if (S.chatLoad !== load) return;
  S.chatLoad = null;
  if (S.route.topicId !== t.id || S.route.tab !== 'chat') return;
  const real = [...r.messages, ...load.messages];
  const pending = S.messages.filter((x) => x.pending && x.topic_id === t.id && !real.some((m) => m.user.id === x.user.id && m.body === x.body && (m.parent_id || null) === (x.parent_id || null)));
  const byId = new Map([...real, ...pending].map((m) => [m.id, m]));
  S.messages = [...byId.values()].sort((a, b) => a.id - b.id); S.hasMore = r.has_more; S.newCount = 0;
  // Where "New" goes: the first of the last `unread` messages from other people.
  S.unreadFrom = null;
  if (unread) { let n = 0; for (let i = S.messages.length - 1; i >= 0; i--) { if ((S.messages[i].user.id !== S.me.id || (t.agent && S.messages[i].agent)) && ++n === unread) { S.unreadFrom = S.messages[i].id; break; } } }
  renderMessages(true);
  const nd = $('#new-divider'); if (nd) { $('#messages').stick = false; nd.scrollIntoView({ block: 'center' }); holdAt('#new-divider'); }
  markRead();
  // On a phone, focusing without a tap leaves the field "focused" with no keyboard, and iOS then ignores the real tap. Leave it for the user.
  if (!matchMedia('(hover: none)').matches) $('textarea', form).focus();
}
async function syncCurrentChat() {
  const t = currentTopic(), moves = movedCount;
  if (!t || S.route.tab !== 'chat' || S.chatLoad) return;
  try {
    const r = await api('GET', `/api/topics/${t.id}/messages?limit=150`);
    if (S.route.topicId !== t.id || S.route.tab !== 'chat' || S.chatLoad || moves !== movedCount) return;
    const seen = new Set(S.messages.map((m) => m.id));
    const fresh = r.messages.filter((m) => !seen.has(m.id) && !S.messages.some((x) => x.pending && !x.failed && x.user.id === m.user.id && x.body === m.body && (x.parent_id || null) === (m.parent_id || null)));
    if (!fresh.length) return;
    S.messages.push(...fresh);
    S.messages.sort((a, b) => a.id - b.id);
    renderMessages(); markRead();
  } catch (e) { console.error('Could not refresh chat', e); }
}
setInterval(() => { if (document.visibilityState === 'visible') syncCurrentChat(); }, 15_000);
function renderMessages(forceBottom = false) {
  const box = $('#messages'); if (!box) return;
  const nearBottom = forceBottom || box.scrollHeight - box.scrollTop - box.clientHeight < 140;
  const prevTop = box.scrollTop;
  const t = currentTopic();
  if (t && t.kind === 'dm') drawList(box, (S.hasMore ? '<div class="load-older"><button class="btn sm" data-action="load-older">Load older messages</button></div>' : `<div class="chan-start">${dmWelcome(t)}</div>`) + messageListHtml(S.messages, { unreadFrom: S.unreadFrom }) + askHtml(t.id));
  else drawList(box, S.messages.length
    ? (S.hasMore ? `<div class="load-older"><button class="btn sm" data-action="load-older">Load older messages</button></div>` : `<div class="chan-start"><div class="chan-icon">#</div><h3>Welcome to #${esc(t ? t.name : '')}</h3><p class="muted">${t && t.description ? esc(t.description) + ' · ' : ''}This is the very beginning of the topic.</p></div>`) + messageListHtml(S.messages, { unreadFrom: S.unreadFrom })
    : `<div class="empty chan-start"><div class="chan-icon">#</div><h3>This is the start of #${esc(t ? t.name : '')}</h3><p class="muted">${t && t.description ? esc(t.description) + '<br>' : ''}Say hi, share an idea, or start a thread.</p></div>`);
  decorate(box);
  box.scrollTop = prevTop; stickToBottom(box, nearBottom);
  if (nearBottom) S.newCount = 0;
  updateJump();
  const ta = $('textarea[data-edit]', box); if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
}
// Date labels stick to the top while you scroll. Each one is hidden once the next one reaches it, or they would pile up.
function updateDayLabel(box) {
  const days = $$('.day-divider', box), at = days.map((d) => d.getBoundingClientRect());
  days.forEach((d, i) => d.classList.toggle('past', !!at[i + 1] && at[i + 1].top < at[i].bottom));
}
function updateJump() {
  const box = $('#messages'); const j = $('#jump-new'); if (!box || !j) return;
  updateDayLabel(box);
  const far = box.scrollHeight - box.scrollTop - box.clientHeight > 300;
  if (!far) S.newCount = 0;
  j.hidden = !far;
  j.textContent = S.newCount ? `↓ ${S.newCount} new message${S.newCount === 1 ? '' : 's'}` : '↓ Jump to latest';
  j.classList.toggle('has-new', !!S.newCount);
}
// Pictures and drawings get their height after the list is drawn. If you were at the newest message, stay there.
// The same goes for when the list itself gets shorter: the phone keyboard opening, or the message box growing.
const listSize = new ResizeObserver((all) => { for (const { target: b } of all) if (b.stick) stickToBottom(b, true); });
function stickToBottom(box, on) { listSize.observe(box); box.scrollTop = on ? box.scrollHeight : box.scrollTop; box.stick = on; box.lastTop = box.scrollTop; }
document.addEventListener('load', (e) => {
  const box = e.target.tagName === 'IMG' && e.target.closest('.messages');
  if (box && box.stick) stickToBottom(box, true);
}, true);
document.addEventListener('scroll', (e) => {
  const b = e.target;
  if (b.classList && b.classList.contains('messages')) {
    if (b.scrollHeight - b.scrollTop - b.clientHeight < 40) b.stick = true;
    else if (b.scrollTop < (b.lastTop || 0) - 4) b.stick = false; // you scrolled up yourself
    b.lastTop = b.scrollTop;
  }
  if (e.target.id === 'messages') updateJump();
  if (e.target.classList && e.target.classList.contains('messages') && $('.msg-menu')) { $$('.msg-menu').forEach((p) => p.remove()); $$('.msg.menu-open').forEach((x) => x.classList.remove('menu-open')); }
}, true);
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
  t.unread = 0; renderSidebar(); renderTeam();
  api('POST', `/api/topics/${t.id}/read`, { last_id: last }).then(() => { if (t.kind === 'dm') refreshNewCount(); }).catch(() => {});
}, 300);

// Pending file uploads per composer, attached when the message is sent.
const pendingFiles = new WeakMap();
const canSend = (form) => !!$('textarea', form).value.trim() || (pendingFiles.get(form) || []).some((f) => f.id);
function renderPending(form) {
  const list = pendingFiles.get(form) || [];
  $('.pending-atts', form).innerHTML = list.map((f, i) => `<span class="pending-att ${f.id ? '' : 'uploading'}">📎 ${esc(f.name)}${f.id ? '' : ' · uploading…'}<button type="button" data-action="unattach" data-i="${i}" title="Remove">✕</button></span>`).join('');
  const ready = canSend(form) && !list.some((f) => !f.id);
  $('.send-btn', form).disabled = !ready; $('.later-btn', form).hidden = !ready;
}
async function uploadFiles(form, files) {
  const list = pendingFiles.get(form) || []; pendingFiles.set(form, list);
  for (const file of files) {
    if (file.size > 25 * 1048576) { toast(`${file.name} is over 25 MB`); continue; }
    const entry = { name: file.name, id: null }; list.push(entry); renderPending(form);
    try {
      const res = await fetch(`/api/files?name=${encodeURIComponent(file.name)}${await pictureSize(file)}`, { method: 'POST', headers: { Authorization: `Bearer ${S.token}`, 'Content-Type': file.type || 'application/octet-stream' }, body: file });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`);
      entry.id = data.file.id;
    } catch (e) { list.splice(list.indexOf(entry), 1); fail(e); }
    renderPending(form);
  }
}

let tmpSeq = 0;
// What the message box holds right now, or null when there is nothing to send yet.
function composerPayload(form) {
  const text = $('textarea', form).value.trim(), files = pendingFiles.get(form) || [];
  if (files.some((f) => !f.id) || (!text && !files.length)) return null;
  const root = form.dataset.composer === 'thread' ? S.thread.root : null;
  return { topicId: root ? root.topic_id : S.route.topicId, body: text, parent_id: root ? root.id : undefined, urgent: $('.urgent-toggle', form).classList.contains('on') || undefined, attachment_ids: files.length ? files.map((f) => f.id) : undefined };
}
function clearComposer(form) {
  const ta = $('textarea', form), urgentBtn = $('.urgent-toggle', form);
  ta.value = ''; autoresize(ta); urgentBtn.classList.remove('on'); urgentBtn.setAttribute('aria-pressed', 'false');
  pendingFiles.set(form, []); renderPending(form); saveDraft(form);
}
async function sendMessage(form) {
  const payload = composerPayload(form); if (!payload) return;
  closeSuggest();
  const files = pendingFiles.get(form) || [], kind = form.dataset.composer;
  clearComposer(form);
  // Show it right away; swap in the real message when the server answers.
  const tmp = { id: -(++tmpSeq), pending: true, payload, kind, body: payload.body, user: S.me, created_at: Date.now(), reactions: [], attachments: files.map((f) => ({ filename: f.name, url: '#', size: 0 })), urgent: !!payload.urgent, topic_id: payload.topicId, parent_id: payload.parent_id || null };
  S.unreadFrom = null;
  pushLocal(tmp);
  postPending(tmp);
}
function pushLocal(m) {
  if (m.kind === 'thread') { if (S.thread && S.thread.root.id === m.parent_id) { S.thread.replies.push(m); renderThreadMessages(true); } }
  else if (S.route.topicId === m.topic_id) { S.messages.push(m); renderMessages(true); }
}
function replaceLocal(tmpId, real) {
  for (const list of [S.messages, S.thread ? S.thread.replies : []]) {
    const i = list.findIndex((x) => x.id === tmpId);
    if (i < 0) continue;
    if (real && !list.some((x) => x.id === real.id)) list[i] = real; else list.splice(i, 1);
  }
  renderMessages(); renderThreadMessages();
}
async function postPending(tmp) {
  tmp.failed = false;
  const p = tmp.payload;
  try {
    const { message } = await api('POST', `/api/topics/${p.topicId}/messages`, { body: p.body, parent_id: p.parent_id, urgent: p.urgent, attachment_ids: p.attachment_ids });
    replaceLocal(tmp.id, message);
  } catch (e) { tmp.failed = true; renderMessages(); renderThreadMessages(); fail(e); }
}
const allLocal = () => [...S.messages, ...(S.thread ? S.thread.replies : [])];

function autoresize(ta) { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 220) + 'px'; }

function findMsg(id) {
  id = Number(id);
  return allLocal().find((m) => m.id === id) || S.messages.find((m) => m.id === id) || (S.thread && (S.thread.root.id === id ? S.thread.root : S.thread.replies.find((m) => m.id === id))) || S.pins.find((m) => m.id === id);
}

// ------------------------------------------------------------------ composer helpers
// Wrap the selection (or insert a placeholder) with Markdown.
function formatText(form, f) {
  const ta = $('textarea', form); ta.focus();
  const a = ta.selectionStart, b = ta.selectionEnd, sel = ta.value.slice(a, b);
  const wrap = (l, r, ph) => { const inner = sel || ph; ta.setRangeText(l + inner + r, a, b, 'end'); if (!sel) ta.setSelectionRange(a + l.length, a + l.length + inner.length); };
  if (f === 'bold') wrap('**', '**', 'bold');
  else if (f === 'italic') wrap('_', '_', 'italic');
  else if (f === 'code') sel.includes('\n') ? wrap('```\n', '\n```', 'code') : wrap('`', '`', 'code');
  else if (f === 'link') { if (/^https?:\/\//.test(sel)) { ta.setRangeText(`[link](${sel})`, a, b, 'end'); ta.setSelectionRange(a + 1, a + 5); } else wrap('[', '](https://)', 'text'); }
  else if (f === 'list') { const ls = ta.value.lastIndexOf('\n', a - 1) + 1; const block = ta.value.slice(ls, b); ta.setRangeText(block.split('\n').map((l) => (l.startsWith('- ') ? l : '- ' + l)).join('\n'), ls, b, 'end'); }
  else if (f === 'mention') { const pre = a && !/\s/.test(ta.value[a - 1]) ? ' @' : '@'; ta.setRangeText(pre, a, b, 'end'); }
  autoresize(ta); renderPending(form); saveDraft(form); updateSuggest(ta);
}

// @name and #topic suggestions while typing.
let SG = null;
function updateSuggest(ta) {
  const pos = ta.selectionStart; const before = ta.value.slice(0, pos);
  const m = before.match(/(^|[\s(])([@#])([\w.\/-]{0,60})$/);
  if (!m) return closeSuggest();
  const [, , sym, word] = m; const w = word.toLowerCase();
  const items = sym === '@'
    ? [...S.users, ...activeAgents().filter((a) => !userByName(a)).map((a) => ({ id: -1, name: a, color: '#9a5cd0', ai: true }))].filter((u) => u.name.toLowerCase().includes(w)).sort((x, y) => x.name.toLowerCase().startsWith(w) ? -1 : y.name.toLowerCase().startsWith(w) ? 1 : 0).slice(0, 6)
      .map((u) => ({ insert: '@' + u.name, html: `${avatar(u, 'xs')}<b>${esc(u.name)}</b>${u.ai ? '<span class="muted">your own AI answers</span>' : u.id === S.me.id ? '<span class="muted">you</span>' : S.online.has(u.id) ? '<span class="on">● online</span>' : ''}` }))
    : S.topics.filter((t) => !t.archived && t.name.includes(w)).slice(0, 6).map((t) => ({ insert: '#' + t.name, html: `<span class="hash">#</span><b>${esc(t.name)}</b>${t.description ? `<span class="muted">${esc(t.description.slice(0, 40))}</span>` : ''}` }));
  if (sym === '@' && !dmOf(S.thread && ta.closest('[data-composer="thread"]') ? S.thread.root.topic_id : S.route.topicId) && ['everyone', 'channel', 'here'].some((k) => k.startsWith(w))) items.unshift({ insert: '@everyone', html: '<span class="avatar xs" style="background:var(--accent)">@</span><b>everyone</b><span class="muted">notify the whole team</span>' });
  if (!items.length) return closeSuggest();
  const form = ta.closest('form');
  SG = { ta, items, i: SG && SG.ta === ta ? Math.min(SG.i, items.length - 1) : 0, start: pos - word.length - 1 };
  let box = $('.suggest', form);
  if (!box) { box = document.createElement('div'); box.className = 'suggest'; (ta.closest('.composer-box') || ta.parentElement).appendChild(box); }
  box.innerHTML = `<div class="sg-head">${sym === '@' ? 'People' : 'Topics'}<span>↑↓ to choose · Tab or Enter to insert</span></div>` + items.map((it, i) => `<button type="button" class="sg-item ${i === SG.i ? 'sel' : ''}" data-action="pick-suggest" data-i="${i}">${it.html}</button>`).join('');
}
function closeSuggest() { SG = null; $$('.suggest').forEach((b) => b.remove()); }
function applySuggest(i) {
  if (!SG) return; const { ta, items, start } = SG; const it = items[i]; if (!it) return;
  ta.setRangeText(it.insert + ' ', start, ta.selectionStart, 'end');
  closeSuggest(); ta.focus(); autoresize(ta);
  const form = ta.closest('form.composer'); if (form) { renderPending(form); saveDraft(form); }
}

// Who reacted: press and hold a reaction chip on a phone (hover shows the same on a computer).
function whoReacted(id, emoji) {
  const m = findMsg(id); if (!m) return;
  const rows = (emoji ? m.reactions.filter((r) => r.emoji === emoji) : m.reactions);
  if (!rows.length) return;
  openModal(`<h3>Reactions</h3>${rows.map((r) => `<div class="who-row"><span class="who-emoji">${r.emoji}</span><div><b>${r.users.length} ${r.users.length === 1 ? 'person' : 'people'}</b><div class="muted">${r.users.map((u) => esc(u)).join(', ')}</div></div></div>`).join('')}
    <div class="actions"><button type="button" class="btn primary" data-close>Done</button></div>`);
}

// "⋯" menu on a message.
function msgMenu(btn, id) {
  const m = findMsg(id); if (!m) return;
  $$('.emoji-pop, .msg-menu').forEach((p) => p.remove());
  const mine = m.user.id === S.me.id;
  const pop = document.createElement('div'); pop.className = 'msg-menu';
  const touch = matchMedia('(hover: none)').matches;
  pop.innerHTML = `${touch ? `<div class="mm-react">${[...QUICK, '🎉', '❤️', '👀'].map((e) => `<button data-action="toggle-reaction" data-id="${m.id}" data-emoji="${e}">${e}</button>`).join('')}<button data-action="react" data-id="${m.id}">☺︎</button></div><hr>` : ''}
    ${touch && m.reactions.length ? `<button data-action="who-reacted" data-id="${m.id}">👥 Who reacted</button>` : ''}
    <button data-action="open-thread" data-id="${m.parent_id || m.id}">↩︎ Reply in thread</button>
    ${m.parent_id ? '' : `<button data-action="quote" data-id="${m.id}">❝ Quote in reply</button>`}
    ${dmOf(m.topic_id) ? `<button data-action="share-dm" data-id="${m.id}"># Add to a topic…</button>` : ''}
    ${canMove(m) ? `<button data-action="move-msg" data-id="${m.id}">↪︎ Move to another topic…</button>` : ''}
    <button data-action="copy-link" data-id="${m.id}">🔗 Copy link</button>
    <button data-action="copy" data-text="${esc(messageText(m))}">⧉ Copy text</button>
    <hr>
    <button data-action="remind" data-id="${m.id}">⏰ ${reminderFor(m.id) ? `Reminder: ${whenLabel(reminderFor(m.id).remind_at)}` : 'Remind me'}</button>
    ${m.poll && mine ? `<button data-action="poll-close" data-id="${m.id}" data-closed="${m.poll.closed ? 0 : 1}">📊 ${m.poll.closed ? 'Reopen poll' : 'End poll'}</button>` : ''}
    <button data-action="pin" data-id="${m.id}">📌 ${m.pinned ? 'Unpin' : dmOf(m.topic_id) ? 'Pin in this chat' : 'Pin to topic'}</button>
    ${dmOf(m.topic_id) ? '' : `<button data-action="to-idea" data-id="${m.id}">💡 Turn into idea</button>
    <button data-action="to-note" data-id="${m.id}">📝 Save to a note</button>`}
    ${mine ? `<hr><button data-action="edit" data-id="${m.id}">✎ Edit</button><button class="danger" data-action="delete" data-id="${m.id}">🗑 Delete</button>` : ''}`;
  document.body.appendChild(pop);
  if (touch && innerWidth <= 720) { pop.classList.add('sheet'); btn.closest('.msg').classList.add('menu-open'); return; }
  const r = btn.getBoundingClientRect(); const pr = pop.getBoundingClientRect();
  let top = r.bottom + 4; if (top + pr.height > innerHeight - 8) top = r.top - pr.height - 4;
  pop.style.top = `${Math.max(8, top)}px`; pop.style.left = `${Math.max(8, r.right - pr.width)}px`;
  btn.closest('.msg').classList.add('menu-open');
}

// Typing indicators.
const typers = new Map(); // key topic:parent -> Map(userId -> {name, t})
const typingKey = (topicId, parentId) => `${topicId}:${parentId || 0}`;
function showTyping(ev) {
  const k = typingKey(ev.topic_id, ev.parent_id);
  if (!typers.has(k)) typers.set(k, new Map());
  const map = typers.get(k); const old = map.get(ev.user_id); if (old) clearTimeout(old.t);
  map.set(ev.user_id, { name: ev.name, t: setTimeout(() => { map.delete(ev.user_id); renderTyping(); }, 5000) });
  renderTyping();
}
function clearTyping(userId, topicId, parentId) { const map = typers.get(typingKey(topicId, parentId)); if (map && map.has(userId)) { clearTimeout(map.get(userId).t); map.delete(userId); renderTyping(); } }
function renderTyping() {
  for (const form of $$('form.composer')) {
    const el = $('[data-typing]', form); if (!el) continue;
    const k = form.dataset.composer === 'thread' ? (S.thread && typingKey(S.thread.root.topic_id, S.thread.root.id)) : typingKey(S.route.topicId, null);
    const names = [...((k && typers.get(k)) || new Map()).values()].map((x) => x.name);
    const busyId = [...agentBusy].find(([b]) => { const [t, r] = b.split(':').map(Number); return form.dataset.composer === 'thread' ? S.thread && S.thread.root.id === r : t === S.route.topicId; });
    if (busyId) { el.innerHTML = `<span class="dots ai"><i></i><i></i><i></i></span><b>✦ ${esc(S.me.name)}'s ${esc(agentLabel(busyId[1]))}</b> is working on it…`; continue; }
    el.innerHTML = names.length ? `<span class="dots"><i></i><i></i><i></i></span><b>${esc(names.slice(0, 2).join(' and '))}${names.length > 2 ? ` and ${names.length - 2} more` : ''}</b> ${names.length > 1 ? 'are' : 'is'} typing…` : '';
  }
}
const sendTyping = (() => { let last = 0; return (form) => {
  if (Date.now() - last < 2500) return; last = Date.now();
  const thread = form.dataset.composer === 'thread';
  const topicId = thread ? S.thread && S.thread.root.topic_id : S.route.topicId; if (!topicId) return;
  api('POST', `/api/topics/${topicId}/typing`, { parent_id: thread ? S.thread.root.id : null }).catch(() => {});
}; })();

// ------------------------------------------------------------------ thread panel
async function openThread(id, flashId) {
  const panel = $('#thread-panel');
  const r = await api('GET', `/api/messages/${id}/thread`);
  S.thread = r;
  panel.innerHTML = `<div class="thread-resize" title="Drag to resize"></div><div class="thread-head"><div><h3>Thread</h3><div class="muted">${esc(placeOf(r.root))}</div></div><div class="thread-tools"><button class="icon-btn thread-pop" data-action="thread-popup" title="Open in a new window">⧉</button><button class="icon-btn" data-action="close-thread" title="Close">✕</button></div></div>
    <div class="listen-note" id="thread-listen" hidden></div>
    <div class="messages" id="thread-messages"></div>${composerHtml('thread', 'Reply…')}`;
  panel.hidden = false; applyThreadLayout();
  markThreadRead(r.root.id);
  restoreDraft($('form.composer', panel));
  renderThreadMessages(true); renderListening();
  if (flashId) { const el = $(`#thread-msg-${flashId}`); if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); holdAt(`#thread-msg-${flashId}`); } }
  if (!matchMedia('(hover: none)').matches) $('textarea', panel).focus();
}
function renderThreadMessages(forceBottom = false) {
  const box = $('#thread-messages'); if (!box || !S.thread) return;
  const nearBottom = forceBottom || box.scrollHeight - box.scrollTop - box.clientHeight < 140;
  const n = S.thread.replies.length;
  drawList(box, messageHtml(S.thread.root, { ctx: 'thread' }) + `<div class="reply-divider">${n} ${n === 1 ? 'reply' : 'replies'}</div>` + messageListHtml(S.thread.replies, { ctx: 'thread', days: false }) + claudeTypingHtml() + askHtml(S.thread.root.topic_id, S.thread.root.id));
  decorate(box);
  if (nearBottom) stickToBottom(box, true);
  const ta = $('textarea[data-edit]', box); if (ta) ta.focus();
  renderTyping();
}
// ------------------------------------------------------------------ New: what you have missed
let newTimer = null;
function setNewBadge(count, mentions) {
  S.newCount = count; S.newMentions = mentions;
  const b = $('#new-badge'); if (!b) return;
  b.hidden = !count; b.textContent = count; b.classList.toggle('mention', !!mentions);
}
async function refreshNewCount() { try { const r = await api('GET', '/api/new/count'); setNewBadge(r.count, r.mentions); } catch {} }
// Something changed: refresh the badge, and the list if you are looking at it.
function newSoon() { clearTimeout(newTimer); newTimer = setTimeout(() => { refreshNewCount(); if (S.route && S.route.tab === 'new') loadNew(true); }, 400); }
async function markThreadRead(rootId) {
  try { await api('POST', `/api/threads/${rootId}/read`, {}); } catch { return; }
  const row = $(`.new-item[data-root="${rootId}"]`); if (row) row.classList.add('seen');
  refreshNewCount();
}
function newItemHtml(i) {
  const r = i.root, l = i.latest, more = i.unread - 1;
  const where = i.dm ? 'Direct message' : esc(placeOf(r));
  const head = i.dm ? `${esc(authorName(l))} wrote to you` : l.id === r.id ? `${esc(authorName(l))} mentioned you` : (i.mentioned ? `${esc(authorName(l))} mentioned you in a thread` : `${esc(authorName(l))} replied in a thread`);
  return `<div class="new-item" data-action="open-new" data-root="${i.root_id}" data-latest="${i.latest_id}" ${i.dm ? `data-dm="${r.topic_id}"` : ''}>
    ${avatar(l.user)}
    <div class="new-main">
      <div class="new-head"><b>${head}</b>${i.mentioned ? '<span class="new-at">@ You</span>' : ''}<span class="muted">${where} · ${ago(l.created_at)}</span></div>
      <div class="new-body">${esc(plain(messageText(l)).slice(0, 220)) || (l.attachments.length ? `📎 ${esc(l.attachments[0].filename)}` : '')}</div>
      ${l.id !== r.id ? `<div class="new-root muted">On: ${esc(authorName(r))}: ${esc(plain(r.body)).slice(0, 90)}</div>` : ''}
      ${more > 0 ? `<div class="new-more">+${more} more new ${more === 1 ? 'message' : 'messages'}${i.dm ? '' : ' in this thread'}</div>` : ''}
    </div></div>`;
}
async function loadNew(silent = false) {
  if (!silent) $('#main-body').innerHTML = `<div class="list-view new-view" id="new-view"><div class="empty">Loading…</div></div>`;
  let r; try { r = await api('GET', '/api/new'); } catch (e) { return fail(e); }
  setNewBadge(r.count, r.mentions);
  const box = $('#new-view'); if (!box || S.route.tab !== 'new') return;
  S.newItems = r.items;
  box.innerHTML = catchHtml() + (r.items.length
    ? `<div class="new-bar"><span>${r.count} to catch up on${r.mentions ? ` · <b>${r.mentions}</b> ${r.mentions === 1 ? 'mention' : 'mentions'}` : ''}</span><span class="row">${catchButton()}<button class="btn sm" data-action="new-read-all">Mark all as read</button></span></div>${r.items.map(newItemHtml).join('')}`
    : `<div class="empty"><h3>You’re all caught up</h3>Direct messages, threads you’re in and anything that mentions you will show up here when you’ve missed it.${catchButton('<p>', '</p>')}</div>`);
}
// The thread panel can be dragged to any width, or opened in its own window.
const threadWidth = () => Math.min(Math.max(Number(localStorage.getItem('loft_thread_w')) || 400, 300), Math.round(window.innerWidth * 0.7));
function applyThreadLayout() { $('#thread-panel').style.setProperty('--thread-w', threadWidth() + 'px'); }
function popOutThread() {
  if (!S.thread) return;
  const id = S.thread.root.id;
  const w = window.open(`${location.origin}${location.pathname}#/thread/${id}`, `loft-thread-${id}`, 'popup,width=520,height=720');
  if (!w) return toast('Your browser blocked the new window. Allow pop-ups for Loft and try again.');
  closeThread();
}
document.addEventListener('pointerdown', (e) => {
  const h = e.target.closest && e.target.closest('.thread-resize'); if (!h) return;
  e.preventDefault();
  const panel = $('#thread-panel'); document.body.classList.add('resizing');
  const move = (ev) => { const w = Math.min(Math.max(window.innerWidth - ev.clientX, 300), Math.round(window.innerWidth * 0.7)); localStorage.setItem('loft_thread_w', w); panel.style.setProperty('--thread-w', w + 'px'); };
  const up = () => { document.body.classList.remove('resizing'); document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); };
  document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
});
function closeThread() {  if (document.body.classList.contains('thread-window')) return window.close(); S.thread = null; $('#thread-panel').hidden = true; $('#thread-panel').innerHTML = ''; }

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
  box.innerHTML = `<div class="notes-new"><button class="btn primary" data-action="note-new">＋ New note</button><button class="btn" data-action="talk-new" title="Talk, and your AI turns it into a tidy note">🎙 Talk</button></div>` + (S.notes.length ? S.notes.map((n) => `
    <a class="note-item ${S.note && S.note.id === n.id ? 'active' : ''}" href="${noteHref(n)}" style="text-decoration:none;color:inherit">
      <span class="t">${esc(n.title || 'Untitled')}</span>
      <span class="x">${esc(plain(n.excerpt ?? (n.body || '').slice(0, 160)))}</span>
      <span class="meta">${n.via_ai ? '<span class="ai-badge">✦ AI</span>' : ''}${!S.route.topicId && n.topic_name ? `<span class="chip">#${esc(n.topic_name)}</span>` : ''}${ago(n.updated_at)}${n.updated_by ? ' · ' + esc(n.updated_by) : ''}</span>
    </a>`).join('') : '<p class="muted small" style="padding:8px">No notes yet. Notes are shared docs your whole team (and your AI) can edit.</p>');
  talkPaint();
}
async function selectNote(id) {
  if (!id) {
    if (S.notes.length) { location.replace(noteHref(S.notes[0])); return; }
    S.note = null; renderNoteEditor(); return;
  }
  if (S.note && S.note.id === id) return;
  try {
    const { note, talks } = await api('GET', `/api/notes/${id}`);
    S.note = note; S.noteDirty = false; S.noteConflict = null; noteOpened(talks);
    renderNoteEditor(); renderNotesList();
  } catch (e) { fail(e); }
}
function renderNoteEditor() {
  const box = $('#note-editor'); if (!box) return;
  const n = S.note;
  if (!n) { box.innerHTML = `<div class="empty"><h3>No note selected</h3>Create a note to start writing together.</div>`; return; }
  const editing = S.noteEditing === n.id;
  const topicOpts = `<option value="">No topic</option>` + S.topics.map((t) => `<option value="${t.id}" ${t.id === n.topic_id ? 'selected' : ''}>#${esc(t.name)}</option>`).join('');
  box.innerHTML = `
    <div class="note-toolbar">
      <select data-note-topic style="width:auto;padding:3px 8px;font-size:12.5px">${topicOpts}</select>
      <span class="save-state" id="save-state"></span>
      <span class="spacer"></span>
      <button class="btn sm" data-action="talk-here" title="Talk, and your AI works it into this note">🎙<span> Talk</span></button>
      ${editing ? '<button class="btn sm primary" data-action="note-done">Done</button>' : '<button class="btn sm" data-action="note-edit">✎ Edit</button>'}
      <button class="btn ghost sm" data-action="note-copy-link" title="Copy a reference to paste in chat">🔗</button>
      <button class="btn ghost sm danger" data-action="note-delete" title="Delete note">🗑</button>
    </div>
    <div id="note-banner"></div>
    <div class="note-scroll"><div class="note-inner">
      ${editing ? '<input class="note-title" data-note-title placeholder="Untitled" maxlength="200">' : '<h1 class="note-title" data-note-title></h1>'}
      <div id="note-talk"></div>
      ${editing ? `<textarea class="note-body" data-note-body placeholder="Start writing… Markdown works: # heading, - list, - [ ] task, **bold**"></textarea>` : `<div class="note-preview body" id="note-preview"></div>`}
      <div id="note-said"></div>
    </div></div>`;
  if (editing) { $('[data-note-title]', box).value = n.title; $('[data-note-body]', box).value = n.body; } else notePreview();
  setSaveState(); renderConflict(); talkPaint();
}
function notePreview() {
  const n = S.note, pv = $('#note-preview'); if (!pv) return;
  $('h1[data-note-title]').textContent = n.title || 'Untitled';
  pv.innerHTML = n.body.trim() ? md(n.body, { tasks: true }) : '<p class="muted">This note is empty. Press Edit to write something.</p>'; decorate(pv);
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
  if (body && document.activeElement !== title) title.value = note.title;
  if (body) { const { selectionStart: a, selectionEnd: b } = body; body.value = note.body; if (document.activeElement === body) body.setSelectionRange(a, b); }
  notePreview(); setSaveState();
}
async function newNote(prefill = {}) {
  const t = currentTopic();
  const { note } = await api('POST', '/api/notes', { title: prefill.title || 'Untitled', body: prefill.body || '', topic: prefill.topic ?? (t ? t.id : undefined) });
  S.noteEditing = note.id; // it is empty, so you want to write
  if (S.route.tab === 'notes') { upsert(S.notes, { ...note, excerpt: '' }); }
  location.hash = noteHref(note);
  setTimeout(() => { const ti = $('[data-note-title]'); if (ti && ti.value === 'Untitled') ti.select(); }, 80);
}

// ------------------------------------------------------------------ ideas board
async function loadIdeas() {
  const t = currentTopic();
  $('#main-body').innerHTML = `<div class="board-bar" id="board-bar"></div><div class="board" id="board"></div>`;
  S.ideas = (await api('GET', `/api/ideas${t ? `?topic=${t.id}` : ''}`)).ideas;
  renderBoard();
}
function renderBoard() {
  const box = $('#board'); if (!box) return;
  const f = S.ideaFilter || 'all';
  const mine = S.ideas.filter((i) => i.assignees.some((a) => a.id === S.me.id)).length;
  const unassigned = S.ideas.filter((i) => !i.assignees.length).length;
  const bar = $('#board-bar');
  if (bar) bar.innerHTML = `<div class="seg">${[['all', 'Everyone'], ['mine', `Mine${mine ? ` · ${mine}` : ''}`], ['none', `Unassigned${unassigned ? ` · ${unassigned}` : ''}`]].map(([k, l]) => `<button class="${f === k ? 'on' : ''}" data-action="idea-filter" data-f="${k}">${l}</button>`).join('')}</div>`;
  const shown = (i) => f === 'all' || (f === 'mine' ? i.assignees.some((a) => a.id === S.me.id) : !i.assignees.length);
  box.innerHTML = Object.entries(STATUS).map(([st, label]) => {
    const items = S.ideas.filter((i) => i.status === st && shown(i)).sort((a, b) => (b.voter_ids.length - a.voter_ids.length) || (b.updated_at - a.updated_at));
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
          <span class="spacer"></span>${i.assignees.length ? `<span class="assignees" title="Assigned to ${esc(i.assignees.map((a) => a.name).join(', '))}">${i.assignees.slice(0, 4).map((a) => avatar(a, 'sm')).join('')}${i.assignees.length > 4 ? `<span class="more">+${i.assignees.length - 4}</span>` : ''}</span>` : `<span class="unassigned" title="Nobody is assigned">Unassigned</span>`}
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
    <div><div class="small" style="margin-bottom:6px;color:var(--muted);font-weight:500">Assigned to</div><div class="cal-people">${S.users.map((u) => `<label class="person"><input type="checkbox" name="who" value="${u.id}" ${(idea ? idea.assignees : []).some((a) => a.id === u.id) ? 'checked' : ''}>${avatar(u, 'xs')}${esc(u.name)}${u.id === S.me.id ? ' (me)' : ''}</label>`).join('')}</div></div>
    ${idea ? `<div class="muted small">Added by ${esc(idea.created_by || 'someone')} ${ago(idea.created_at)}${idea.voters.length ? ` · upvoted by ${esc(idea.voters.join(', '))}` : ''}${idea.source_message_id ? ` · <a href="#" data-action="open-source" data-id="${idea.source_message_id}">view source message</a>` : ''}</div>` : ''}
    <div class="actions">${idea ? '<button type="button" class="btn danger left" data-del>Delete</button>' : ''}<button type="button" class="btn" data-close>Cancel</button><button class="btn primary">${idea ? 'Save' : 'Add idea'}</button></div>`, { form: true });
  m.title.value = i.title; m.body.value = i.body;
  m.onsubmit = async (e) => {
    e.preventDefault();
    const payload = { title: m.title.value, body: m.body.value, status: m.status.value, topic: m.topic.value || null, assignees: $$('input[name=who]:checked', m).map((x) => Number(x.value)) };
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

// Calendar lives in calendar.js.

// ------------------------------------------------------------------ pins
async function loadPins(silent = false) {
  const t = currentTopic();
  if (!silent) $('#main-body').innerHTML = `<div class="list-view" id="pins"><div class="empty">Loading…</div></div>`;
  S.pins = (await api('GET', `/api/pins${t ? `?topic=${t.id}` : ''}`)).messages;
  const box = $('#pins'); if (!box) return;
  drawList(box, S.pins.length ? messageListHtml(S.pins, { ctx: 'list', showTopic: !t, noCompact: true, days: false }).replace(/class="msg /g, 'data-action="open-thread-from-list" class="msg ')
    : `<div class="empty"><h3>Nothing pinned yet</h3>Hover a message and hit 📌 to keep decisions and key links easy to find.</div>`);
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
function themeGrid() {
  const T = window.loftTheme, cur = T.get();
  const sw = (c) => `<i class="s" style="background:${c[0]}"></i><div class="m" style="background:${c[1]}"><b style="background:${c[3]}"></b><b style="background:${c[3]}"></b><u style="background:${c[2]}"></u></div>`;
  const card = (id) => {
    const half = id === 'system';
    const body = half ? `<div class="sw">${sw(T.themes.light)}<div style="width:1px;background:rgba(128,128,128,.4)"></div>${sw(T.themes.dark)}</div>` : `<div class="sw">${sw(T.themes[id])}</div>`;
    return `<button type="button" class="theme-card ${id === cur ? 'on' : ''}" data-action="theme-pick" data-theme="${id}">${body}<span class="n">${esc(T.labels[id])}</span></button>`;
  };
  return T.groups.map(([kind, ids]) => `${kind ? `<div class="theme-kind">${kind}</div>` : ''}<div class="theme-grid">${ids.map(card).join('')}</div>`).join('');
}
function clearAllModal() {
  const m = openModal(`<h3 style="color:#e5484d">Wipe all content</h3>
    <p style="line-height:1.5;margin:0 0 10px">This permanently deletes <b>every message, attachment, note, idea and calendar event, for everyone</b>. Accounts, sign-in keys, AI connections and the topics themselves are kept. It cannot be undone.</p>
    <label>Type <b>DELETE</b> to confirm<input name="c" autocomplete="off"></label>
    <div class="actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" style="background:#e5484d" disabled>Delete everything</button></div>`, { form: true });
  const go = $('button.primary', m); m.c.oninput = () => { go.disabled = m.c.value.trim() !== 'DELETE'; };
  m.onsubmit = async (e) => { e.preventDefault(); if (m.c.value.trim() !== 'DELETE') return; try { const r = await api('POST', '/api/admin/clear-messages', { confirm: 'DELETE ALL MESSAGES' }); closeModal(); toast(`Wiped: ${r.deleted} messages and all notes, ideas and events`); } catch (err) { toast(err.message); } };
}
function closeModal() { $('#modal-root').innerHTML = ''; }

function topicModal(t = null, parentId = t && t.parent_id) {
  const hasSubs = t && S.topics.some((x) => x.parent_id === t.id);
  const m = openModal(`
    <h3>${t ? `Edit #${esc(t.name)}` : 'New topic'}</h3>
    <label>Name<input name="name" maxlength="40" required placeholder="e.g. launch-plan"></label>
    <label>What's it for?<input name="description" maxlength="300" placeholder="Optional one-liner"></label>
    ${hasSubs ? '' : `<label>Inside<select name="parent"><option value="">Nothing, it’s a main topic</option>${topicOptions(parentId, (x) => x.parent_id || (t && x.id === t.id))}</select></label>`}
    ${t ? `<label style="display:flex;flex-direction:row;gap:8px;align-items:center"><input type="checkbox" name="archived" style="width:auto" ${t.archived ? 'checked' : ''}> Archived (hidden from the sidebar${hasSubs ? ', with its subtopics' : ''})</label>` : ''}
    <div class="actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">${t ? 'Save' : 'Create topic'}</button></div>`, { form: true });
  if (t) { m.name.value = subName(t); m.description.value = t.description; }
  m.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const body = { name: m.name.value, description: m.description.value, parent: m.parent && m.parent.tagName === 'SELECT' ? m.parent.value || null : undefined };
      if (t) body.archived = m.archived.checked;
      const { topic } = t ? await api('PATCH', `/api/topics/${t.id}`, body) : await api('POST', '/api/topics', body);
      setTopics(await api('GET', '/api/topics'));
      closeModal(); if (topic.parent_id && (!t || t.parent_id !== topic.parent_id)) toggleSubs(topic.parent_id, true); // show where it went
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

// ⌘K: jump to a topic, page or person, or search everything. from: in: has: narrow it down.
function searchModal() {
  const m = openModal(`<input placeholder="Search or jump to…" data-q autocomplete="off" autocapitalize="off" spellcheck="false"><div class="search-chips">${['from:', 'in:', 'has:image', 'has:file', 'has:link'].map((c) => `<button type="button" data-chip="${c}">${c}</button>`).join('')}</div><div class="search-results" id="sr"></div>`, { cls: 'search-modal' });
  const input = $('[data-q]', m), box = $('#sr', m); input.focus();
  let items = [], sel = 0, turn = 0;
  const quote = (n) => (/\s/.test(n) ? `"${n}"` : n);
  const hl = (text, t) => { const s = esc(text); if (!t) return s; return s.replace(new RegExp(esc(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig'), (x) => `<mark>${x}</mark>`); };
  const snip = (text, t) => { const i = Math.max(0, text.toLowerCase().indexOf(t.toLowerCase())); return text.slice(Math.max(0, i - 40), i + 120).replace(/\s+/g, ' '); };
  const paint = () => $$('.sr-item', m).forEach((el, i) => { el.classList.toggle('sel', i === sel); if (i === sel) el.scrollIntoView({ block: 'nearest' }); });
  const setText = (v) => { input.value = v; input.focus(); input.setSelectionRange(v.length, v.length); run(); };
  const PAGES = [['⚡', 'New', '#/new'], ['⏰', 'Planned', '#/later'], ['📝', 'All notes', '#/notes'], ['💡', 'Ideas board', '#/ideas'], ['📅', 'Calendar', '#/calendar'], ['📌', 'Pinned', '#/pins'], ['📊', 'Your stats', '#/stats'], ['⚙️', 'Account and settings', '#/account']];
  const go = (href) => () => { location.hash = href; };
  const fill = (key, name) => Object.assign(() => setText(`${input.value.replace(/\S*$/, '')}${key}:${quote(name)} `), { stay: true });
  const group = (title, rows) => { if (!rows.length) return ''; return `<div class="sr-group">${title}</div>${rows.map(([act, html, meta = '']) => { items.push(act); return `<button type="button" class="sr-item" data-i="${items.length - 1}"><span class="snip">${html}</span>${meta ? `<span class="meta">${meta}</span>` : ''}</button>`; }).join('')}`; };
  const starts = (name, w) => name.toLowerCase().split(/[\s_\/-]+/).some((p) => p.startsWith(w)) || name.toLowerCase().startsWith(w);
  const topicRow = (t, act) => [act || go(topicHref(t)), `<span class="hash">#</span> ${esc(t.name)}`, t.unread ? `${t.unread} unread` : ''];
  function jumps(v) { // places that match what is typed, from what is already on this device
    const w = v.toLowerCase(), live = S.topics.filter((t) => !t.archived);
    const key = v.match(/(?:^|\s)(from|in):"?[@#]?([^"\s]*)$/i);
    if (key) {
      const part = key[2].toLowerCase();
      return key[1].toLowerCase() === 'from' ? group('People', S.users.filter((u) => starts(u.name, part)).slice(0, 8).map((u) => [fill('from', u.name), esc(u.name)]))
        : group('Topics', live.filter((t) => starts(t.name, part)).slice(0, 8).map((t) => topicRow(t, fill('in', t.name))));
    }
    if (!w) return group('Jump to', [...live].sort((a, b) => (b.unread > 0) - (a.unread > 0) || (b.last_activity || 0) - (a.last_activity || 0)).slice(0, 6).map((t) => topicRow(t)));
    if (/(^|\s)(from|in|has):/i.test(v)) return '';
    const bare = w.replace(/^[#@]/, '');
    return group('Jump to', [...live.filter((t) => w[0] !== '@' && starts(t.name, bare)).slice(0, 5).map((t) => topicRow(t)), ...PAGES.filter((p) => /^\w/.test(w) && starts(p[1], w)).map(([i, n, h]) => [go(h), `${i} ${n}`])])
      + group('People', [...(w[0] === '#' ? [] : [...AGENT_IDS.filter((id) => dmAgents().includes(id)).map((id) => [id, agentLabel(id)]), ...S.users.filter((u) => u.id !== S.me.id).map((u) => [u.id, u.name])].filter(([, n]) => starts(n, bare)).slice(0, 4).map(([id, n]) => [go(dmHref(id)), `💬 ${esc(n)}`, 'Message'])),
        ...S.users.filter((u) => w[0] !== '#' && starts(u.name, bare)).slice(0, 4).map((u) => [Object.assign(() => setText(`from:${quote(u.name)} `), { stay: true }), `🔎 ${esc(u.name)}`, 'Search their messages'])]);
  }
  const show = (html) => {
    box.innerHTML = html; paint();
    for (const b of $$('.sr-item', box)) b.onclick = () => pick(Number(b.dataset.i));
  };
  const pick = (i) => { const act = items[i]; if (!act) return; if (!act.stay) { closeModal(); $('#app').classList.remove('drawer'); } act(); };
  const find = debounce(async (v, my) => {
    let r; try { r = await api('GET', `/api/search?q=${encodeURIComponent(v)}`); } catch (e) { return fail(e); }
    if (my !== turn || !box.isConnected) return; // something newer was typed
    const t = r.term, keep = sel; items = []; let html = jumps(input.value.trimStart());
    html += group('Messages', r.messages.map((x) => [() => goMessage(x), hl(snip(messageText(x), t), t) || `📎 ${esc((x.attachments[0] || {}).filename || '')}`, `${esc(authorName(x))} in ${esc(inPlace(x))} · ${ago(x.created_at)}${x.parent_id ? ' · in a thread' : ''}`]));
    html += group('Notes', r.notes.map((x) => [go(x.topic_name ? `#/t/${encodeURIComponent(x.topic_name)}/notes/${x.id}` : `#/notes/${x.id}`), `📝 ${hl(x.title, t)}`, `${x.topic_name ? '#' + esc(x.topic_name) + ' · ' : ''}${hl(snip(x.excerpt, t), t)}`]));
    html += group('Ideas', r.ideas.map((x) => [() => { location.hash = x.topic_name ? `#/t/${encodeURIComponent(x.topic_name)}/ideas` : '#/ideas'; setTimeout(() => ideaModal(x), 150); }, `💡 ${hl(x.title, t)}`, `${STATUS[x.status]}${x.topic_name ? ' · #' + esc(x.topic_name) : ''}`]));
    sel = Math.min(keep, Math.max(0, items.length - 1));
    show(html || `<p class="muted small" style="padding:10px 12px">No results for “${esc(v)}”.</p>`);
  }, 180);
  function run() {
    const v = input.value.trimStart(), my = ++turn; sel = 0; items = [];
    show(jumps(v) || (v.trim() ? '<p class="muted small" style="padding:10px 12px">Searching…</p>' : ''));
    if (v.trim()) find(v.trim(), my);
  }
  for (const c of $$('[data-chip]', m)) c.onclick = () => setText(`${input.value.trim() ? input.value.trim() + ' ' : ''}${c.dataset.chip}${c.dataset.chip.endsWith(':') ? '' : ' '}`);
  input.oninput = run;
  input.onkeydown = (e) => {
    if (e.key === 'ArrowDown') { sel = Math.max(0, Math.min(sel + 1, items.length - 1)); paint(); e.preventDefault(); }
    if (e.key === 'ArrowUp') { sel = Math.max(sel - 1, 0); paint(); e.preventDefault(); }
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); pick(sel); }
  };
  run();
}
// Scroll to a message in the open topic and highlight it, or open its thread.
function jumpToMessage(m) {
  if (m.parent_id) return openThread(m.parent_id, m.id).catch(fail);
  setTimeout(() => { const el = $(`#main-msg-${m.id}`); if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.add('flash'); holdAt(`#main-msg-${m.id}`); } else openThread(m.id).catch(fail); }, 150);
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
  refreshAiStatus(); refreshAgents();
  const connected = S.ai && S.ai.connected;
  openModal(`
    <h3>${connected ? '✦ AI connected' : `✦ Connect your AI to ${esc(S.config.workspace)}`}</h3>
    ${aiStatusHtml()}
    <div class="ai-hero">Claude (or any AI app that supports MCP) can work inside ${esc(S.config.workspace)} as <b>${esc(S.me.name)}</b>. Anything it writes is labelled <span class="ai-badge">✦ via AI</span>. The tools live on this server, so <b>you set this up once</b>: new features show up automatically when the server updates. Ask it to:
      <ul><li>Summarize a topic or catch you up on what you missed</li><li>Turn a messy discussion into a clean note</li><li>Pull ideas out of chat onto the Ideas board and organize them</li><li>Search across everything and answer questions</li><li>Manage the team calendar: schedule, move and clean up events</li></ul></div>
    ${agentsLocalHtml()}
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
  if (!e.target.closest('.suggest') && !e.target.closest('.composer textarea, textarea[data-edit]')) closeSuggest();
  if (!e.target.closest('[data-action="msg-menu"]')) { $$('.msg-menu').forEach((p) => p.remove()); $$('.msg.menu-open').forEach((x) => x.classList.remove('menu-open')); }
  const el = e.target.closest('[data-action]'); if (!el) {
    if (!e.target.closest('.emoji-pop')) $$('.emoji-pop').forEach((p) => p.remove());
    return;
  }
  const a = el.dataset.action; const id = Number(el.dataset.id);
  if (a !== 'react' && a !== 'pick-emoji') $$('.emoji-pop').forEach((p) => p.remove());
  try {
    switch (a) {
      case 'open-search': return searchModal();
      case 'new-topic': e.preventDefault(); return topicModal(null, Number(el.dataset.parent) || null);
      case 'toggle-subs': e.preventDefault(); return toggleSubs(id);
      case 'pin-topic': e.preventDefault(); return void await pinTopic(id);
      case 'edit-topic': return topicModal(currentTopic());
      case 'connect-ai': return connectAiModal();
      case 'agent-toggle': { const id = el.dataset.agent; const r = await DESKTOP.agentEnable(id, el.checked); S.agents[id].enabled = r.enabled; $('#agents-local').outerHTML = agentsLocalHtml(); renderTeam(); asksChanged(S.asks); return toast(r.enabled ? `✦ Your ${agentLabel(id)} will answer when you write @${id}` : `@${id} is off`); }
      case 'forget-ai': await api('DELETE', `/api/me/ai/${el.dataset.id}`); return refreshAiStatus();
      case 'msg-menu': return msgMenu(el, id);
      case 'copy-link': { const m = findMsg(id); await navigator.clipboard.writeText(`${location.origin}/#/m/${m.id}`).catch(() => {}); return toast('Link copied'); }
      case 'quote': { const x = findMsg(id), m = { body: messageText(x) }; const ta = $('#main-body form.composer textarea'); if (!ta) return; ta.value = `${m.body.split('\n').map((l) => '> ' + l).join('\n')}\n\n${ta.value}`; autoresize(ta); ta.focus(); renderPending(ta.closest('form')); return; }
      case 'retry-send': { const m = allLocal().find((x) => x.id === id); if (m) { m.failed = false; renderMessages(); renderThreadMessages(); postPending(m); } return; }
      case 'discard-send': { const m = allLocal().find((x) => x.id === id); if (m) { replaceLocal(m.id, null); const ta = $(m.kind === 'thread' ? '#thread-panel textarea' : '#main-body form.composer textarea'); if (ta && !ta.value) { ta.value = m.body; autoresize(ta); } } return; }
      case 'jump-bottom': { const box = $('#messages'); S.newCount = 0; box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' }); return; }
      case 'fmt': return formatText(el.closest('form'), el.dataset.f);
      case 'pick-suggest': return applySuggest(Number(el.dataset.i));
      case 'attach-pdf': $('input[data-attach]', el.closest('form')).click(); return;
      case 'unattach': { const form = el.closest('form'); const list = pendingFiles.get(form) || []; const [f] = list.splice(Number(el.dataset.i), 1); renderPending(form); if (f && f.id) api('DELETE', `/api/files/${f.id}`).catch(() => {}); return; }
      case 'toggle-urgent': el.classList.toggle('on'); el.setAttribute('aria-pressed', el.classList.contains('on')); $('textarea', el.closest('form')).focus(); return;
      case 'invite': return inviteModal();
      case 'download-mcp': return downloadMcp();
      case 'reveal-key': $('#secret').textContent = S.token; return;
      case 'copy': await navigator.clipboard.writeText(el.dataset.text); return toast('Copied');
      case 'notify-open': return notifyModal();
      case 'open-new': if (el.dataset.dm) { const d = dmOf(Number(el.dataset.dm)); if (d) location.hash = topicHref(d); return; } return openThread(Number(el.dataset.root), Number(el.dataset.latest)).catch(fail);
      case 'new-read-all': return api('POST', '/api/new/read', {}).then(() => loadNew(true)).catch(fail);
      case 'who-reacted': { $$('.msg-menu').forEach((p) => p.remove()); $$('.msg.menu-open').forEach((x) => x.classList.remove('menu-open')); return whoReacted(id); }
      case 'theme-pick': { window.loftTheme.set(el.dataset.theme); $$('.theme-card').forEach((c) => c.classList.toggle('on', c.dataset.theme === el.dataset.theme)); return; }
      case 'clear-all-open': e.preventDefault(); return clearAllModal();
      case 'notify-enable': return notifyEnable();
      case 'ios-push-test': return iosPushTest();
      case 'notify-test': return notifyTest();
      case 'logout': return signOutModal();
      case 'summarize-hint': {
        const t = currentTopic();
        await navigator.clipboard.writeText(`Summarize #${t.name} in Loft from the last 3 days: key decisions, open questions, action items with owners, and new ideas. Then save the summary as a note in #${t.name}.`).catch(() => {});
        return toast('Prompt copied — paste it into Claude (connect it via ✦ Connect AI)');
      }
      case 'open-thread': return openThread(id);
      case 'open-thread-from-list': { if (e.target.closest('a')) return; const m = findMsg(id); return openThread(m.parent_id || m.id, m.id); }
      case 'open-source': { e.preventDefault(); closeModal(); const { message } = await api('GET', `/api/messages/${id}`); return goMessage(message); }
      case 'close-thread': return closeThread();
      case 'thread-popup': return popOutThread();
      case 'load-older': return loadOlder();
      case 'react': {
        $$('.emoji-pop').forEach((p) => p.remove());
        const msgEl = el.closest('.msg'); const pop = document.createElement('div'); pop.className = 'emoji-pop';
        pop.innerHTML = EMOJIS.map((x) => `<button data-action="toggle-reaction" data-id="${id}" data-emoji="${x}">${x}</button>`).join('');
        msgEl.appendChild(pop); return;
      }
      case 'toggle-reaction': {
        $$('.emoji-pop').forEach((p) => p.remove());
        // Update the count right away; the server's event confirms it.
        const m = findMsg(id); const emoji = el.dataset.emoji;
        if (m && m.reactions) {
          const r = m.reactions.find((x) => x.emoji === emoji);
          if (r && r.user_ids.includes(S.me.id)) { r.user_ids = r.user_ids.filter((u) => u !== S.me.id); r.users = r.users.filter((u) => u !== S.me.name); if (!r.user_ids.length) m.reactions = m.reactions.filter((x) => x !== r); }
          else if (r) { r.user_ids.push(S.me.id); r.users.push(S.me.name); }
          else m.reactions.push({ emoji, user_ids: [S.me.id], users: [S.me.name] });
          renderMessages(); renderThreadMessages();
        }
        return api('POST', `/api/messages/${id}/reactions`, { emoji });
      }
      case 'pin': { const m = findMsg(id); await api('PATCH', `/api/messages/${id}`, { pinned: !m.pinned }); return toast(m.pinned ? 'Unpinned' : 'Pinned'); }
      case 'to-idea': { const x = findMsg(id), m = { ...x, body: messageText(x) }; const first = m.body.split('\n')[0].replace(/[#*_`>]/g, '').trim(); return ideaModal(null, { title: first.slice(0, 120), body: m.body.length > first.length ? m.body : '', topic_id: m.topic_id, source_message_id: m.id }); }
      case 'to-note': { const m = findMsg(id); return toNoteModal({ ...m, body: messageText(m) }); }
      case 'edit': { const m = findMsg(id); S.editingId = id; S.editDraft = m.body; renderMessages(); renderThreadMessages(); return; }
      case 'cancel-edit': S.editingId = null; renderMessages(); renderThreadMessages(); return;
      case 'save-edit': return saveEdit(id);
      case 'delete': if (confirm('Delete this message? Its thread replies are deleted too.')) await api('DELETE', `/api/messages/${id}`); return;
      case 'note-new': return newNote();
      case 'note-edit': { if (!S.note) return; S.noteEditing = S.note.id; renderNoteEditor(); return $('[data-note-body]').focus({ preventScroll: true }); }
      case 'note-done': S.noteEditing = null; if (S.noteDirty) await saveNote(); return renderNoteEditor();
      case 'note-delete': if (S.note && confirm(`Delete “${S.note.title}”? This can't be undone.`)) { const nid = S.note.id; S.noteDirty = false; await api('DELETE', `/api/notes/${nid}`); S.note = null; S.notes = S.notes.filter((n) => n.id !== nid); location.hash = S.route.topicId ? topicHref(currentTopic(), 'notes') : '#/notes'; renderNotesList(); renderNoteEditor(); } return;
      case 'note-copy-link': await navigator.clipboard.writeText(`📝 [${S.note.title}](${location.origin}/${noteHref(S.note)})`); return toast('Link copied — paste it in chat');
      case 'conflict-theirs': S.note = S.noteConflict; S.noteConflict = null; S.noteDirty = false; return renderNoteEditor();
      case 'conflict-mine': S.note.version = S.noteConflict.version; S.noteConflict = null; renderConflict(); return saveNote();
      case 'idea-new': return ideaModal(null, { status: el.dataset.status });
      case 'idea-vote': e.stopPropagation(); return api('POST', `/api/ideas/${id}/vote`);
      case 'native-switch': e.preventDefault(); window.webkit.messageHandlers.loft.postMessage('change-server'); return;
      case 'menu': $('#app').classList.toggle('drawer'); return;
      case 'menu-close': $('#app').classList.remove('drawer'); return;
      case 'idea-filter': S.ideaFilter = el.dataset.f; return renderBoard();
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
  if (t.matches('.composer textarea')) { const f = t.closest('form'); autoresize(t); renderPending(f); saveDraft(f); if (t.value.trim()) sendTyping(f); updateSuggest(t); }
  if (t.matches('textarea[data-edit]')) updateSuggest(t);
  if (t.matches('textarea[data-edit]')) S.editDraft = t.value;
  if (t.matches('[data-note-title], [data-note-body]')) noteInput();
});
document.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.matches('input[data-attach]')) { const files = [...t.files]; t.value = ''; uploadFiles(t.closest('form'), files); return; }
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
document.addEventListener('drop', (e) => { const f = e.target.closest && e.target.closest('form.composer'); if (!f) return; e.preventDefault(); f.classList.remove('drop'); uploadFiles(f, [...e.dataTransfer.files]); });
document.addEventListener('paste', (e) => {
  const f = e.target.closest && e.target.closest('form.composer'); if (!f) return;
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) { e.preventDefault(); uploadFiles(f, files); }
});
document.addEventListener('submit', (e) => {
  const f = e.target.closest('form.composer'); if (!f) return;
  e.preventDefault(); sendMessage(f);
});
document.addEventListener('keydown', (e) => {
  const t = e.target;
  if (SG && t === SG.ta) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); SG.i = (SG.i + (e.key === 'ArrowDown' ? 1 : -1) + SG.items.length) % SG.items.length; $$('.sg-item').forEach((b, i) => b.classList.toggle('sel', i === SG.i)); return; }
    if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && !e.isComposing) { e.preventDefault(); e.stopImmediatePropagation(); return applySuggest(SG.i); }
    if (e.key === 'Escape') { e.preventDefault(); return closeSuggest(); }
  }
  if (t.matches('.composer textarea') && (e.metaKey || e.ctrlKey) && !e.shiftKey) {
    const picked = e.target.selectionStart !== e.target.selectionEnd; // ⌘K links the selected words; with nothing selected it opens search
    const f = { b: 'bold', i: 'italic', e: 'code', k: picked ? 'link' : '' }[e.key.toLowerCase()];
    if (f) { e.preventDefault(); e.stopImmediatePropagation(); return formatText(t.closest('form'), f); }
  }
  if (e.key === 'Escape' && $('.msg-menu')) { $$('.msg-menu').forEach((p) => p.remove()); $$('.msg.menu-open').forEach((x) => x.classList.remove('menu-open')); return; }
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

// Not before the other scripts are here: on a slow connection the server can answer first.
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => boot().catch(fail)); else boot().catch(fail);

// Touch screens have no hover, so there is no actions bar to tap: press and hold a message instead (touch.js).

// Inside the iOS app the sign-in screen can hand control back to the native server picker.
if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.loft && $('#native-switch')) $('#native-switch').hidden = false;
