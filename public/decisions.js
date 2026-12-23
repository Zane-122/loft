/* The decision log: mark a message as decided, a small offer under messages that sound like one, and the Decisions page.
   Nobody has to keep it up to date; it fills up from chat. Uses app.js globals. */

// ------------------------------------------------------------------ on a message
function decisionLine(m, ctx) {
  if (m.pending) return '';
  const d = m.decision;
  if (d) {
    const title = `Marked as decided${d.by ? ` by ${esc(d.by)}` : ''} · ${fullTime(d.at)}`;
    return d.replaced_by
      ? `<div class="decided-line"><a class="decided-badge old" href="#/m/${d.replaced_by}" title="${title}">☑️ Decided, since replaced · <u>see the new one</u></a></div>`
      : `<div class="decided-line"><a class="decided-badge" href="#/decisions" title="${title}">☑️ Decided</a></div>`;
  }
  if (!m.maybe_decision || ctx === 'list' || Date.now() - m.created_at > 2 * 864e5) return '';
  return `<div class="decided-line"><span class="decide-hint">Sounds like a decision<button data-action="decide" data-id="${m.id}">☑️ Save it</button><button class="x" data-action="decide-skip" data-id="${m.id}" title="Not a decision" aria-label="Not a decision">✕</button></span></div>`;
}
const sendDecision = async (method, id, body, sub = '') => {
  const { message } = await api(method, `/api/messages/${id}/decision${sub}`, body);
  handleEvent({ type: 'message.updated', message });
};

// ------------------------------------------------------------------ the page
S.decisions = []; S.decisionFilter = '';
const saidIn = (m) => plain(m.body) || (m.attachments[0] ? `📎 ${m.attachments[0].filename}` : '');
const decisionTitle = (m) => m.decision.text || saidIn(m);
let decisionTurn = 0, decisionTimer = 0;
async function loadDecisions(silent = false) {
  if (!silent) {
    S.decisionFilter = '';
    $('#main-body').innerHTML = `<div class="list-view new-view" id="decisions"><input class="dec-find" id="dec-find" placeholder="Find a decision" autocomplete="off" hidden><div id="dec-list"><div class="empty">Loading…</div></div></div>`;
    $('#dec-find').oninput = (e) => { S.decisionFilter = e.target.value; renderDecisions(); };
  }
  const turn = ++decisionTurn;
  const { decisions } = await api('GET', '/api/decisions');
  if (turn !== decisionTurn) return;
  S.decisions = decisions; renderDecisions();
}
// Any message changing can change the log, so wait a moment and fetch it once.
function decisionsSoon() { if (S.route.tab !== 'decisions') return; clearTimeout(decisionTimer); decisionTimer = setTimeout(() => { if (S.route.tab === 'decisions') loadDecisions(true).catch(() => {}); }, 150); }
function decisionHtml({ message: m, thread }) {
  const d = m.decision, newer = d.replaced_by && S.decisions.find((x) => x.message.id === d.replaced_by);
  const title = decisionTitle(m);
  return `<div class="new-item dec-item ${d.replaced_by ? 'old' : ''}" data-action="decision-open" data-id="${m.id}">
    ${m.agent ? `<div class="avatar agent" title="${esc(authorName(m))}">✦</div>` : avatar(m.user)}
    <div class="new-main">
      <div class="dec-title">${esc(title.slice(0, 300))}${title.length > 300 ? '…' : ''}</div>
      ${d.text ? `<div class="new-body muted">“${esc(saidIn(m).slice(0, 200))}”</div>` : ''}
      ${thread ? `<div class="new-root muted">In reply to ${esc(thread.name)}: ${esc(plain(thread.body)).slice(0, 120)}</div>` : ''}
      ${newer ? `<div class="new-root">Replaced by: ${esc(decisionTitle(newer.message).slice(0, 120))}</div>` : ''}
      <div class="dec-meta muted">${esc(authorName(m))} · #${esc(m.topic_name)} · <span title="${fullTime(d.at)}">${dayLabel(d.at)}</span>${d.by && d.by !== m.user.name ? ` · saved by ${esc(d.by)}` : ''}${m.edited_at > d.at ? ' · message edited since' : ''}</div>
    </div>
    <button class="btn ghost sm" data-action="decision-edit" data-id="${m.id}">Edit</button></div>`;
}
function renderDecisions() {
  const box = $('#dec-list'); if (!box) return;
  const all = S.decisions, w = S.decisionFilter.trim().toLowerCase();
  $('#dec-find').hidden = all.length < 6 && !w;
  const hit = ({ message: m, thread }) => [m.decision.text, m.body, authorName(m), `#${m.topic_name}`, thread && thread.body].some((x) => x && x.toLowerCase().includes(w));
  const list = w ? all.filter(hit) : all;
  const live = list.filter((x) => !x.message.decision.replaced_by), old = list.filter((x) => x.message.decision.replaced_by);
  const open = $('#dec-old') ? $('#dec-old').open : false;
  box.innerHTML = !all.length
    ? `<div class="empty"><h3>No decisions yet</h3>When something is settled in chat, open that message’s ⋯ menu and choose ☑️ Mark as decided. Loft also offers it under messages that sound like a decision.</div>`
    : !list.length ? `<div class="empty">Nothing matches “${esc(S.decisionFilter)}”</div>`
      : live.map(decisionHtml).join('') + (old.length ? `<details class="dec-old" id="dec-old" ${open || w ? 'open' : ''}><summary>Replaced (${old.length})</summary>${old.map(decisionHtml).join('')}</details>` : '');
}
function decisionModal(id) {
  const x = S.decisions.find((y) => y.message.id === id); if (!x) return;
  const m = x.message, d = m.decision;
  const others = S.decisions.filter((y) => y.message.id !== id && !y.message.decision.replaced_by);
  const short = (y) => { const t = decisionTitle(y.message); return `${t.slice(0, 70)}${t.length > 70 ? '…' : ''}`; };
  const f = openModal(`<h3>Edit decision</h3>
    <label>In short<input name="text" maxlength="300" autocomplete="off"></label>
    <p class="muted small dec-hint">Optional. Leave it empty to show the message itself.</p>
    ${d.replaced_by ? '' : others.length ? `<label>Replaces an older decision<select name="replaces"><option value="">No</option>${others.map((y) => `<option value="${y.message.id}">${esc(short(y))}</option>`).join('')}</select></label>` : ''}
    <div class="actions"><button type="button" class="btn danger left" data-remove>Remove</button>${d.replaced_by ? '<button type="button" class="btn" data-current>Make current again</button>' : ''}<button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></div>`, { form: true });
  f.text.value = d.text || ''; f.text.placeholder = saidIn(m).slice(0, 80);
  const run = (work, said) => async () => { try { await work(); closeModal(); toast(said); } catch (e) { fail(e); } };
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
      case 'undecide': await sendDecision('DELETE', id); return toast('Removed from Decisions');
      case 'decide-skip': return await sendDecision('POST', id, {}, '/skip');
      case 'decision-open': location.hash = `#/m/${id}`; return;
      case 'decision-edit': return decisionModal(id);
    }
  } catch (err) { fail(err); }
});
