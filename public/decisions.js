/* The decision log: mark a message as decided, a small offer under messages that sound like one, and the Decisions page.
   Nobody has to keep it up to date; it fills up from chat. It is built from the app's own parts: message rows (like Pinned),
   the switch from the Ideas board, and reaction pills. Uses app.js globals. */

// ------------------------------------------------------------------ on a message: pills in the reactions row
function decisionChips(m, ctx) {
  if (m.pending) return '';
  const d = m.decision;
  if (d) {
    const title = `Marked as decided${d.by ? ` by ${esc(d.by)}` : ''} · ${fullTime(d.at)}`;
    return d.replaced_by
      ? `<a class="reaction dec-chip old" href="#/m/${d.replaced_by}" title="${title}. Click for the newer decision">🤝<span>Replaced</span></a>`
      : `<a class="reaction dec-chip" href="#/decisions" title="${title}">🤝<span>Decided</span></a>`;
  }
  if (!m.maybe_decision || ctx === 'list' || Date.now() - m.created_at > 2 * 864e5) return '';
  return `<button class="reaction dec-chip" data-action="decide" data-id="${m.id}" title="Sounds like a decision. Save it to the Decisions page">🤝<span>Save as decision?</span></button><button class="dec-no" data-action="decide-skip" data-id="${m.id}" title="Not a decision" aria-label="Not a decision">✕</button>`;
}
const sendDecision = async (method, id, body, sub = '') => {
  const { message } = await api(method, `/api/messages/${id}/decision${sub}`, body);
  handleEvent({ type: 'message.updated', message });
};

// ------------------------------------------------------------------ the page
S.decisions = []; S.decisionFilter = ''; S.decisionView = 'current';
const saidIn = (m) => plain(m.body) || (m.attachments[0] ? `📎 ${m.attachments[0].filename}` : '');
const decisionTitle = (m) => m.decision.text || saidIn(m);
const shortDay = (ts) => { const l = dayLabel(ts); return l === 'Today' || l === 'Yesterday' ? l : new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric', year: new Date(ts).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }); };
let decisionTurn = 0, decisionTimer = 0;
async function fetchDecisions() {
  const turn = ++decisionTurn;
  const { decisions } = await api('GET', '/api/decisions');
  if (turn === decisionTurn) S.decisions = decisions;
}
async function loadDecisions(silent = false) {
  if (!silent) {
    S.decisionFilter = ''; S.decisionView = 'current';
    $('#main-body').innerHTML = `<div class="board-bar dec-bar" id="dec-bar" hidden><div class="seg" id="dec-seg"></div><input id="dec-find" placeholder="Find a decision" aria-label="Find a decision" autocomplete="off"></div><div class="list-view" id="decisions"><div class="empty">Loading…</div></div>`;
    $('#dec-find').oninput = (e) => { S.decisionFilter = e.target.value; renderDecisions(); };
  }
  await fetchDecisions(); renderDecisions();
}
// Any message changing can change the log, so wait a moment and fetch it once.
function decisionsSoon() { if (S.route.tab !== 'decisions') return; clearTimeout(decisionTimer); decisionTimer = setTimeout(() => { if (S.route.tab === 'decisions') loadDecisions(true).catch(() => {}); }, 150); }
function decisionHtml({ message: m, thread }) {
  const d = m.decision, newer = d.replaced_by && S.decisions.find((x) => x.message.id === d.replaced_by);
  return `<div class="msg dec ${d.replaced_by ? 'old' : ''}" data-action="decision-open" data-id="${m.id}">
    ${m.agent ? `<div class="avatar agent" title="${esc(authorName(m))}">✦</div>` : avatar(m.user)}
    <div class="msg-main">
      <div class="msg-head"><span class="name">${esc(authorName(m))}</span><span class="time" title="Saved ${d.by ? `by ${esc(d.by)} ` : ''}${fullTime(d.at)}">${shortDay(d.at)}</span>${m.edited_at > d.at ? `<span class="edited" title="Edited ${fullTime(m.edited_at)}, after it was decided">(edited since)</span>` : ''}<a class="chip topic-chip" href="${topicHref({ name: m.topic_name })}">#${esc(m.topic_name)}</a></div>
      ${thread ? `<div class="dec-side">↩︎ ${esc(thread.name)}: ${esc(plain(thread.body)).slice(0, 160)}</div>` : ''}
      ${d.text ? `<div class="body">${esc(d.text)}</div><div class="dec-side">“${esc(saidIn(m)).slice(0, 220)}”</div>` : `${m.body ? `<div class="body">${md(m.body)}</div>` : ''}${attachmentsHtml(m.attachments)}`}
      ${newer ? `<a class="thread-link dec-newer" href="#/m/${newer.message.id}">🤝 <b>Now: ${esc(decisionTitle(newer.message).slice(0, 120))}</b><span class="go">›</span></a>` : ''}
    </div>
    <div class="msg-actions"><button title="Edit decision" data-action="decision-edit" data-id="${m.id}">✎</button><button title="More" data-action="msg-menu" data-id="${m.id}">⋯</button></div></div>`;
}
function renderDecisions() {
  const box = $('#decisions'); if (!box) return;
  const all = S.decisions, w = S.decisionFilter.trim().toLowerCase();
  const isOld = (x) => !!x.message.decision.replaced_by, olds = all.filter(isOld).length;
  if (!olds) S.decisionView = 'current';
  const v = S.decisionView, find = all.length > 5 || !!w;
  $('#dec-bar').hidden = !olds && !find;
  $('#dec-seg').hidden = !olds; $('#dec-find').hidden = !find;
  $('#dec-seg').innerHTML = [['current', `Current · ${all.length - olds}`], ['old', `Replaced · ${olds}`]].map(([k, l]) => `<button class="${v === k ? 'on' : ''}" data-action="decision-view" data-v="${k}">${l}</button>`).join('');
  const hit = ({ message: m, thread }) => [m.decision.text, m.body, authorName(m), `#${m.topic_name}`, thread && thread.body].some((x) => x && x.toLowerCase().includes(w));
  const list = all.filter((x) => isOld(x) === (v === 'old') && (!w || hit(x)));
  box.innerHTML = list.map(decisionHtml).join('') || (w ? `<div class="empty">Nothing matches “${esc(S.decisionFilter)}”</div>`
    : `<div class="empty"><h3>${all.length ? 'No current decisions' : 'No decisions yet'}</h3>When something is settled in chat, choose 🤝 Mark as decided in that message’s menu. Loft also offers it when a message sounds like a decision.</div>`);
  decorate(box);
}
async function decisionModal(id) {
  if (!S.decisions.some((y) => y.message.id === id)) await fetchDecisions(); // opened from chat
  const x = S.decisions.find((y) => y.message.id === id); if (!x) return;
  const m = x.message, d = m.decision;
  const others = S.decisions.filter((y) => y.message.id !== id && !y.message.decision.replaced_by);
  const short = (y) => { const t = decisionTitle(y.message); return `${t.slice(0, 70)}${t.length > 70 ? '…' : ''}`; };
  const f = openModal(`<h3>Decision</h3>
    <label>Title<input name="text" maxlength="300" placeholder="Optional. Shows the message if empty" autocomplete="off"></label>
    ${!d.replaced_by && others.length ? `<label>Replaces<select name="replaces"><option value="">Nothing</option>${others.map((y) => `<option value="${y.message.id}">${esc(short(y))}</option>`).join('')}</select></label>` : ''}
    <div class="muted small">“${esc(saidIn(m).slice(0, 140))}”<br>${esc(authorName(m))} in #${esc(m.topic_name)}${d.by ? ` · saved by ${esc(d.by)} ${ago(d.at)}` : ''} · <a href="#/m/${m.id}" data-src>view message</a></div>
    <div class="actions"><button type="button" class="btn danger left" data-remove>Remove</button>${d.replaced_by ? '<button type="button" class="btn" data-current>Make current</button>' : ''}<button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></div>`, { form: true });
  f.text.value = d.text || '';
  const run = (work, said) => async () => { try { await work(); closeModal(); toast(said); } catch (e) { fail(e); } };
  $('[data-src]', f).onclick = closeModal;
  $('[data-remove]', f).onclick = run(() => sendDecision('DELETE', id), 'Removed. The message is still in chat');
  if (d.replaced_by) $('[data-current]', f).onclick = run(() => sendDecision('PUT', id, { current: true }), 'Current again');
  f.onsubmit = (e) => { e.preventDefault(); const old = f.replaces && Number(f.replaces.value); run(() => sendDecision('PUT', id, { text: f.text.value, ...(old ? { replaces: old } : {}) }), 'Saved')(); };
  if (!matchMedia('(hover: none)').matches) f.text.focus();
}

// ------------------------------------------------------------------ clicks
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action]'); if (!el) return;
  const id = Number(el.dataset.id);
  try {
    switch (el.dataset.action) {
      case 'decide': await sendDecision('PUT', id, {}); return toast('Saved to Decisions', { action: 'View', onAction: () => { location.hash = '#/decisions'; } });
      case 'decide-skip': return await sendDecision('POST', id, {}, '/skip');
      case 'decision-open': if (!e.target.closest('a')) location.hash = `#/m/${id}`; return; // a link inside the row goes where it says
      case 'decision-edit': return await decisionModal(id);
      case 'decision-view': S.decisionView = el.dataset.v; return renderDecisions();
    }
  } catch (err) { fail(err); }
});
