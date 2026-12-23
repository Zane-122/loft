/* Catch me up: one card on the New page with what you missed while you were away. Desktop app only, because your own
   AI (Claude Code or Codex, already signed in on this computer) writes it. Nobody else sees it and nothing is posted.
   Uses app.js globals. */

// Tell the server you are around, on every device, so a catch-up starts from when you really left.
let hereAt = 0;
function stillHere() {
  if (!S.me || Date.now() - hereAt < 5 * 60_000) return;
  hereAt = Date.now(); api('POST', '/api/me/here', {}).catch(() => { hereAt = 0; });
}
for (const ev of ['pointerdown', 'keydown']) document.addEventListener(ev, stillHere, { capture: true, passive: true });

S.catch = null; // { state: 'working' | 'done' | 'error', range, since, ... }
const CATCH_RANGES = [['away', 'Since you were last here'], ['24', 'Last 24 hours'], ['72', 'Last 3 days'], ['168', 'Last week']];
const CATCH_PARTS = [['waiting', 'Waiting on you', 6], ['decided', 'Decided', 6], ['changed', 'What changed', 8]];
const catchButton = (before = '', after = '') => (DESKTOP && DESKTOP.agentAsk && !S.catch ? `${before}<button class="btn sm" data-action="catch-me-up" title="Your own AI reads what you missed and sums it up, just for you">✦ Catch me up</button>${after}` : '');

const catchPrompt = (since, hours) => `This is the "Catch me up" button in Loft, not a message in a topic. ${S.me.name} was away and wants to know what they missed. Your reply is shown only to them, inside the app, and is not posted.
Call get_activity with hours=${hours} (if the result is cut off, call it once per topic instead). Only count what happened after ${new Date(since).toISOString()}. Use read_thread when a thread needs more context. You can only read, so do not try to post, react or change anything.
Then reply with JSON only, no other words, in this shape:
{"waiting":[{"text":"...","msg":123}],"decided":[{"text":"...","msg":123}],"changed":[{"text":"...","msg":123}]}
- waiting: questions or requests from teammates meant for ${S.me.name} (by name, by @mention, to everyone, or in reply to them) that they have not answered yet. Leave out anything already answered or dealt with.
- decided: things the team clearly settled. Leave out ideas still being discussed.
- changed: other news worth knowing, most important first. Join related messages into one line. Skip small talk, and skip what ${S.me.name} did themselves.
- At most 5, 5 and 6 lines, and fewer is better. Put each thing in one list only. An empty list is fine; never pad and never guess.
- text: one plain sentence under 140 characters that says who did what. Call ${S.me.name} "you". No Markdown and no ids in it.
- msg: the number from [msg N] of the one message to open for it. For a note use "note": N instead, for an idea "idea": N.`;

async function catchMeUp(range = 'away') {
  if (S.catch && S.catch.state === 'working') return;
  if (!S.agents) await refreshAgents();
  const agents = activeAgents();
  if (!agents.length) { connectAiModal(); return toast('Turn on @claude or @chat first, then try again'); }
  const c = S.catch = { state: 'working', range, agent: agents.includes('claude') ? 'claude' : agents[0], count: 0 };
  if (S.route.tab === 'new') loadNew(true); // swaps the button for the card
  try {
    const { away_from: from, key } = await api('POST', '/api/catchup', {});
    const t = Date.now(), hours = Number(range) || 0;
    c.since = Math.max(hours ? t - hours * 36e5 : from || t - 864e5, t - 14 * 864e5);
    c.known = hours > 0 || !!from; // the first time, Loft does not know yet when you left
    const a = await api('GET', `/api/activity?since=${c.since}`);
    const all = a.topics.flatMap((g) => g.messages), byId = (list) => new Map(list.map((x) => [x.id, x]));
    const seen = { msg: byId(all), note: byId(a.notes), idea: byId(a.ideas) };
    c.count = all.filter((m) => !m.before_window && m.user.id !== S.me.id).length;
    c.parts = [];
    if (c.count || a.notes.some((n) => n.updated_by !== S.me.name) || a.ideas.length) {
      renderCatch();
      const res = await DESKTOP.agentAsk({ agent: c.agent, token: key, text: catchPrompt(c.since, Math.ceil((t - c.since) / 36e4) / 10), topic: 'new', messageId: 0, parentId: 0, author: S.me.name });
      if (!res.ok) throw new Error(res.error);
      c.parts = catchParts(res.text || '', seen);
      if (!c.parts) c.raw = res.text || '';
    }
    c.state = 'done';
  } catch (e) { console.error(e); c.state = 'error'; c.error = e.message; }
  if (S.catch !== c) return; // closed while it was working
  renderCatch();
  if (S.route.tab !== 'new' && c.state === 'done') toast('Your catch-up is ready', { action: 'View', onAction: () => { location.hash = '#/new'; } });
}
// The answer comes from an AI: keep only what has the right shape, and only link to things that really are there.
function catchParts(text, seen) {
  let j; try { j = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); } catch { return null; }
  if (!j || typeof j !== 'object') return null;
  return CATCH_PARTS.map(([key, title, max]) => ({ title, rows: (Array.isArray(j[key]) ? j[key] : [])
    .filter((x) => x && typeof x.text === 'string' && x.text.trim()).slice(0, max)
    .map((x) => ({ text: x.text.replace(/\s*\[(msg|note|idea) \d+\]/g, '').trim().slice(0, 300), msg: seen.msg.get(Number(x.msg)), note: seen.note.get(Number(x.note)), idea: seen.idea.get(Number(x.idea)) })) }))
    .filter((p) => p.rows.length);
}

function catchRow(x) {
  const inTopic = (o) => (o.topic_name ? `#${esc(o.topic_name)} · ` : '');
  const [href, icon, meta] = x.msg ? [`#/m/${x.msg.id}`, avatar(x.msg.user, 'xs'), `#${esc(x.msg.topic_name)} · ${ago(x.msg.created_at)}`]
    : x.note ? [`#/notes/${x.note.id}`, '📝', `${inTopic(x.note)}note`] : x.idea ? ['#/ideas', '💡', `${inTopic(x.idea)}idea`] : ['', '·', ''];
  const inner = `<span class="catch-ico">${icon}</span><span class="catch-text">${esc(x.text)}</span><span class="muted">${meta}</span>`;
  return href ? `<a class="catch-row" href="${href}">${inner}</a>` : `<div class="catch-row">${inner}</div>`;
}
function catchBody(c) {
  const who = `${esc(S.me.name)}’s ${esc(agentLabel(c.agent))}`, n = `${c.count} ${c.count === 1 ? 'message' : 'messages'}`;
  if (c.state === 'working') return `<p class="muted"><span class="dots ai"><i></i><i></i><i></i></span> ${who} is reading ${c.count ? n : 'what you missed'}. You can keep using Loft.</p>`;
  if (c.state === 'error') return `<p>${esc(c.error)}</p><button class="btn sm" data-action="catch-again">Try again</button>`;
  if (c.raw) return `<div class="body">${md(c.raw)}</div>`; // not the shape we asked for, but still worth reading
  if (c.parts && c.parts.length) return c.parts.map((p) => `<div class="catch-part"><div class="catch-title">${p.title}</div>${p.rows.map(catchRow).join('')}</div>`).join('') + `<p class="muted small">Written by ${who} from ${n}. It can miss things. Only you see this.</p>`;
  return `<p class="muted">${c.count ? `Nothing important in ${n}.` : 'Nothing happened. You didn’t miss a thing.'}</p>`;
}
function catchHtml() {
  const c = S.catch; if (!c) return '<div id="catch"></div>';
  const label = (k, l) => (k !== 'away' || !c.since || c.range !== 'away' ? l : c.known ? `${l} (${dayLabel(c.since)}, ${timeLabel(c.since)})` : `${l} (last 24 hours for now)`);
  return `<div id="catch" class="catch"><div class="catch-head"><b>✦ Catch me up</b><select id="catch-range" aria-label="How far back" ${c.state === 'working' ? 'disabled' : ''}>${CATCH_RANGES.map(([k, l]) => `<option value="${k}" ${k === c.range ? 'selected' : ''}>${label(k, l)}</option>`).join('')}</select><button class="btn ghost sm" data-action="catch-close" title="Close" aria-label="Close">✕</button></div>${catchBody(c)}</div>`;
}
function renderCatch() { const el = $('#catch'); if (el) el.outerHTML = catchHtml(); }

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]'); if (!el) return;
  switch (el.dataset.action) {
    case 'catch-me-up': return catchMeUp();
    case 'catch-again': return catchMeUp(S.catch.range);
    case 'catch-close': S.catch = null; return loadNew(true);
  }
});
document.addEventListener('change', (e) => { if (e.target.id === 'catch-range') catchMeUp(e.target.value); });
