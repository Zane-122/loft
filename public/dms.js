/* Direct messages: with a teammate, or with your own Claude or Chat. And adding one of those messages to a topic. */

// ------------------------------------------------------------------ names
const dmOf = (topicId) => S.dms.find((d) => d.id === topicId) || null;
const dmUser = (d) => (d && d.user_id ? S.users.find((u) => u.id === d.user_id) : null) || { id: 0, name: 'Someone', color: '#999' };
const dmName = (d) => (d.agent ? agentLabel(d.agent) : dmUser(d).name);
const dmHref = (who, tab = '') => `#/dm/${who}${tab === 'pins' ? '/pins' : ''}`;
// Where a message is, in words: "#product/bugs", or the other person's name.
const placeOf = (m) => { const d = dmOf(m.topic_id); return d ? dmName(d) : /^dm:/.test(m.topic_name || '') ? 'Direct message' : `#${m.topic_name}`; };
const inPlace = (m) => (dmOf(m.topic_id) || /^dm:/.test(m.topic_name || '') ? `your messages with ${placeOf(m)}` : placeOf(m));
const messageText = (m) => [m.body, m.shared && m.shared.body].filter(Boolean).join('\n\n');

// ------------------------------------------------------------------ sidebar and header
// Your own AI first, then everyone else. Claude is always there, so people can find it.
function dmAgents() {
  const ids = AGENT_IDS.filter((id) => activeAgents().includes(id) || S.dms.some((d) => d.agent === id && d.last_activity));
  return ids.length ? ids : ['claude'];
}
function renderTeam() {
  const row = (href, d, mark, name, extra = '') => { const on = d && d.id === S.route.topicId, n = d && !on ? d.unread : 0;
    return `<a href="${href}" class="topic-link dm-link ${on ? 'active' : ''} ${n ? 'unread' : ''}">${mark}<span class="tname">${esc(name)}</span>${extra}${d ? loftCalls.mark(d.id) : ''}${n ? `<span class="badge">${n}</span>` : ''}</a>`; };
  const people = S.users.filter((u) => u.id !== S.me.id).sort((a, b) => (S.online.has(b.id) - S.online.has(a.id)) || a.name.localeCompare(b.name));
  $('#team-list').innerHTML = dmAgents().map((id) => row(dmHref(id), S.dms.find((d) => d.agent === id), '<span class="dm-ai">✦</span>', agentLabel(id), '<span class="team-status">Your own AI</span>')).join('')
    + people.map((u) => row(dmHref(u.id), S.dms.find((d) => d.user_id === u.id), `<span class="dot ${S.online.has(u.id) ? 'on' : ''}" title="${S.online.has(u.id) ? 'Online' : 'Offline'}"></span>`, u.name,
      flameOf(u) + (activeStatus(u) ? `<span class="team-status" title="${esc(statusTitle(u.status))}">${esc(statusLine(u.status))}</span>` : ''))).join('');
  if (dmOf(S.route.topicId)) renderHeader();
}
function dmHeader(d) {
  const u = dmUser(d), on = S.online.has(u.id), st = d.agent ? null : activeStatus(u) && statusLine(u.status);
  const sub = d.agent ? 'Your own AI · only you can see this' : `${on ? 'Online' : 'Offline'}${st ? ` · ${st}` : ''} · only you two can see this`;
  return `<div class="main-title"><button class="menu-btn" data-action="menu" aria-label="Menu">☰</button><h2 class="dm-title">${d.agent ? '<span class="dm-ai">✦</span>' : `<span class="dot ${on ? 'on' : ''}"></span>`}${esc(dmName(d))}</h2><span class="desc" style="cursor:default">${esc(sub)}</span><span class="spacer"></span>${loftCalls.button(d)}</div>
    <nav class="tabs">${[['chat', 'Chat'], ['pins', 'Pinned']].map(([k, label]) => `<a class="tab ${S.route.tab === k ? 'active' : ''}" href="${topicHref(d, k)}">${label}</a>`).join('')}</nav>`;
}
function dmWelcome(d) {
  const name = esc(dmName(d)), icon = d.agent ? '✦' : esc(dmName(d)[0].toUpperCase());
  return `<div class="chan-icon">${icon}</div><h3>${d.agent ? `You and ${name}` : name}</h3><p class="muted">${d.agent
    ? `This is your own chat with ${name}. Just write, no @ needed. It can look things up in Loft and post for you.${DESKTOP ? '' : '<br>It answers from the Loft desktop app on your computer, so keep that open.'}`
    : `Only you and ${name} can see this. Your AI can’t, unless you ask it something here with @claude.`}</p>`;
}
// Opens the DM with a person or an AI. The first time, that also makes it.
async function openDm(who) {
  const agent = AGENT_IDS.includes(who) ? who : null, id = Number(who);
  const have = S.dms.find((d) => (agent ? d.agent === agent : d.user_id === id));
  if (have) return have;
  const { dm } = await api('POST', '/api/dms', agent ? { agent } : { user: id });
  upsert(S.dms, dm);
  return dmOf(dm.id);
}

// ------------------------------------------------------------------ your own AI answers
// What you write to it waits on the server until the desktop app on your computer picks it up, one answer per chat or thread at a time.
const asking = new Set();
async function runAsks() {
  if (!DESKTOP || !DESKTOP.agentAsk || !S.me || document.body.classList.contains('thread-window')) return;
  for (const a of S.asks) {
    const d = dmOf(a.topic_id), key = `${a.topic_id}:${a.parent_id || 0}`;
    if (!d || !a.waiting || a.working || asking.has(key) || !activeAgents().includes(d.agent)) continue;
    asking.add(key);
    answerAsk(d, a.parent_id).catch((e) => console.error('Could not answer', e)).finally(() => { asking.delete(key); setTimeout(runAsks, 50); });
  }
}
async function answerAsk(d, parent) {
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const c = await api('POST', `/api/topics/${d.id}/claim`, { parent_id: parent });
  if (!c.claimed) return pause(3000); // another computer has it
  const started = Date.now();
  let res;
  for (let i = 0; i < 25; i++) { // the app works on two things at a time, so wait for a free place
    try { res = await DESKTOP.agentAsk({ agent: d.agent, token: c.key, text: c.prompt, topic: c.chat, messageId: c.message_id, parentId: parent || 0, author: S.me.name }); } catch (e) { res = { ok: false, error: e.message }; }
    if (res.ok || !/^Already working on two/.test(res.error)) break;
    await pause(6000);
  }
  const answer = { key: c.key, ...(res.ok ? { text: res.text || '' } : { error: res.error || 'Something went wrong' }) };
  for (let i = 0; ; i++) { try { await api('POST', `/api/topics/${d.id}/answer`, answer); break; } catch (e) { if (i >= 5) throw e; await pause(3000); } }
  if (res.ok && !res.text) { const i = agentChanges.findIndex((x) => x.at >= started); if (i >= 0) showChange(agentChanges.splice(i, 1)[0].m); }
}
setInterval(() => { if (S.asks.length) runAsks(); }, 15_000); // in case an assistant was only just turned on, or another computer gave up
// Under the last message: it is thinking, it waits for your computer, or it could not answer.
function askHtml(topicId, parent = null) {
  const d = dmOf(topicId), a = d && d.agent && S.asks.find((x) => x.topic_id === topicId && (x.parent_id || null) === (parent || null));
  if (!a) return '';
  const name = esc(agentLabel(d.agent)), here = DESKTOP && DESKTOP.agentAsk && S.agents && S.agents[d.agent];
  const left = 4000 + (askSince.get(`${topicId}:${parent || 0}`) || 0) - Date.now(), soon = a.waiting && !here && left > 0; // give your computer a moment to start
  if (soon) { clearTimeout(askTimer); askTimer = setTimeout(() => { renderMessages(); renderThreadMessages(); }, left + 50); }
  if (a.working || soon || (a.waiting && here && activeAgents().includes(d.agent))) return `<div class="msg claude-typing"><div class="avatar agent">✦</div><div class="msg-main"><div class="msg-head"><span class="name">${name}</span><span class="ai-badge">✦ AI</span></div><div class="typing-bubble"><i></i><i></i><i></i></div></div></div>`;
  const note = (text, action, label) => `<div class="ask-note"><span>${text}</span>${action ? `<button type="button" class="btn sm" ${action}>${label}</button>` : ''}</div>`;
  if (a.error && !a.waiting) return note(`${name} couldn’t answer. ${esc(a.error)}`, `data-action="ask-retry" data-id="${topicId}"`, 'Try again');
  if (here && here.found) return note(`${name} is turned off on this computer.`, `data-action="ask-turn-on" data-agent="${d.agent}"`, 'Turn on');
  if (here) return note(`Loft can’t find ${name} on this computer.`, 'data-action="connect-ai"', 'Set up');
  return note(`Saved. ${name} answers when the Loft app is open on your computer.`);
}
const askSince = new Map(); let askTimer; // "topic:thread" -> when this page first saw it waiting
function asksChanged(asks) {
  for (const a of asks) { const k = `${a.topic_id}:${a.parent_id || 0}`; if (!a.waiting) askSince.delete(k); else if (!askSince.has(k)) askSince.set(k, Date.now()); }
  for (const k of [...askSince.keys()]) if (!asks.some((a) => `${a.topic_id}:${a.parent_id || 0}` === k)) askSince.delete(k);
  S.asks = asks; renderMessages(); renderThreadMessages(); runAsks();
}

// "@claude" in a DM with a person: your AI gets to see this one DM, only for this answer.
const aiHeaders = (m, id) => ({ 'X-Loft-Client': 'mcp', 'X-Loft-Agent': agentLabel(id), ...(dmOf(m.topic_id) ? { 'X-Loft-DM': String(m.topic_id) } : {}) });
async function askAccess(m, text) {
  const d = dmOf(m.topic_id); if (!d) return { token: S.token, text };
  const { key } = await api('POST', `/api/topics/${m.topic_id}/key`, {});
  return { token: key, text: `(This is a private chat between ${S.me.name} and ${dmName(d)}. Only those two can see it, so don’t repeat it anywhere else unless ${S.me.name} asks. For Loft’s tools this chat is the topic "${m.topic_name}".)\n\n${text}` };
}

// ------------------------------------------------------------------ a direct message in a topic
function sharedHtml(m) {
  const x = m.shared, by = x.agent ? `${x.user.name}'s ${x.agent}` : x.user.name, mine = dmOf(x.topic_id);
  return `<div class="shared-msg"><div class="shared-head">${x.agent ? '<span class="avatar xs agent">✦</span>' : avatar(x.user, 'xs')}<b>${esc(by)}</b><span class="muted" title="${fullTime(x.created_at)}">${dayLabel(x.created_at)}, ${timeLabel(x.created_at)} · from a direct message</span>${mine ? `<a class="muted" href="#/m/${x.message_id}">Open</a>` : ''}</div>
    ${x.body && !(m.live && x.body === m.live.title) ? `<div class="body">${md(x.body)}</div>` : ''}${pollHtml(m)}${attachmentsHtml(m.attachments)}${liveHtml(m)}</div>`;
}
const topicOptions = (picked, skip = () => false) => S.topics.filter((t) => (!t.archived || t.id === picked) && !skip(t)).map((t) => `<option value="${t.id}" ${t.id === picked ? 'selected' : ''}>#${esc(t.name)}</option>`).join('');
function shareModal(msg) {
  const last = topicById(S.lastTopicId), files = msg.attachments || [];
  const text = plain(msg.live && msg.body === msg.live.title ? '' : msg.body), extra = [msg.poll && '📊 Poll', msg.live && `✦ ${esc(msg.live.title)}`, files.length && `📎 ${files.map((f) => esc(f.filename)).join(', ')}`].filter(Boolean);
  const m = openModal(`<h3>Add to a topic</h3>
    <div class="shared-msg"><div class="shared-head">${msg.agent ? '<span class="avatar xs agent">✦</span>' : avatar(msg.user, 'xs')}<b>${esc(authorName(msg))}</b><span class="muted">${dayLabel(msg.created_at)}, ${timeLabel(msg.created_at)}</span></div><div class="shared-peek">${esc(text.slice(0, 400))}${extra.length ? `<div class="muted small">${extra.join(' · ')}</div>` : ''}</div></div>
    <label>Topic<select name="topic">${topicOptions(last && !last.archived ? last.id : null)}</select></label>
    <label>Add a note<textarea name="comment" rows="2" placeholder="Optional"></textarea></label>
    <p class="muted small" style="margin:0">Everyone in Loft can see it there. The rest of this chat stays private.</p>
    <div class="actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Add to topic</button></div>`, { form: true });
  m.onsubmit = async (e) => {
    e.preventDefault(); const go = $('button.primary', m); go.disabled = true;
    try {
      const { message } = await api('POST', `/api/messages/${msg.id}/share`, { topic: m.topic.value, comment: m.comment.value });
      closeModal(); toast(`Added to #${message.topic_name}`, { action: 'Show', onAction: () => { location.hash = `#/m/${message.id}`; } });
    } catch (err) { go.disabled = false; fail(err); }
  };
  m.topic.focus();
}

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action]'); if (!el) return;
  try {
    switch (el.dataset.action) {
      case 'share-dm': return shareModal(findMsg(Number(el.dataset.id)));
      case 'ask-retry': return void await api('POST', `/api/topics/${el.dataset.id}/retry`, {});
      case 'ask-turn-on': { const id = el.dataset.agent, r = await DESKTOP.agentEnable(id, true); S.agents[id].enabled = r.enabled; renderTeam(); return asksChanged(S.asks); }
    }
  } catch (err) { fail(err); }
});
