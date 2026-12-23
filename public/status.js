/* Your status ("Focusing until 3:00"), with the option to pause notifications while it lasts. Uses app.js globals. */
const STATUS_PRESETS = [['🎧', 'Focusing', true], ['📅', 'In a meeting', true], ['🍜', 'At lunch', false], ['🌴', 'Away', true]];
const activeStatus = (u) => (u && u.status && (!u.status.until || u.status.until > Date.now()) ? u.status : null);
const statusFor = (id) => activeStatus(S.me && S.me.id === id ? S.me : S.users.find((u) => u.id === id));
const statusLine = (s) => `${s.emoji} ${s.text}`.trim();
const statusTitle = (s) => `${statusLine(s)}${s.until ? ` · until ${whenLabel(s.until).replace('Today, ', '')}` : ''}${s.quiet ? ' · notifications paused' : ''}`;
const isQuiet = () => !!statusFor(S.me.id)?.quiet;
const statusMark = (id) => { const s = statusFor(id); return s ? `<span class="status-mark" title="${esc(statusTitle(s))}">${esc(s.emoji || '💬')}</span>` : ''; };

function statusModal() {
  const cur = statusFor(S.me.id);
  const n = new Date(), ends = [['30 minutes', () => Date.now() + 30 * 60_000], ['1 hour', () => Date.now() + 3_600_000], ['2 hours', () => Date.now() + 7_200_000], ['Today', () => hourOn(0, 24)], ['Until I clear it', () => null]];
  let emoji = cur ? cur.emoji : '', end = 1;
  const m = openModal(`<h3>Set a status</h3>
    <div class="status-presets">${STATUS_PRESETS.map(([e, t], i) => `<button type="button" data-p="${i}">${e} ${t}</button>`).join('')}</div>
    <div class="status-field"><span class="status-emoji"></span><input name="text" maxlength="60" placeholder="What are you up to?" aria-label="Status"></div>
    <div class="status-ends" role="group" aria-label="For how long">${ends.map(([l], i) => `<button type="button" data-e="${i}">${l}</button>`).join('')}</div>
    <label class="check-row"><input type="checkbox" name="quiet"> <span>Pause my notifications<small class="muted">Urgent messages and your reminders still come through</small></span></label>
    <div class="actions">${cur ? '<button type="button" class="btn left" data-clear>Clear status</button>' : ''}<button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></div>`, { form: true });
  const paint = () => {
    $('.status-emoji', m).textContent = emoji || '💬';
    $$('[data-e]', m).forEach((b, i) => b.classList.toggle('on', i === end));
    $$('[data-p]', m).forEach((b, i) => b.classList.toggle('on', STATUS_PRESETS[i][1] === m.text.value));
  };
  if (cur) { m.text.value = cur.text; m.quiet.checked = cur.quiet; end = cur.until ? -1 : 4; } // -1: keep the end it already has
  for (const b of $$('[data-p]', m)) b.onclick = () => { const p = STATUS_PRESETS[b.dataset.p]; emoji = p[0]; m.text.value = p[1]; m.quiet.checked = p[2]; if (end < 0) end = 1; paint(); };
  for (const b of $$('[data-e]', m)) b.onclick = () => { end = Number(b.dataset.e); paint(); };
  m.text.oninput = () => { if (STATUS_PRESETS.some((p) => p[0] === emoji) && !STATUS_PRESETS.some((p) => p[1] === m.text.value)) emoji = ''; paint(); };
  const save = async (body) => {
    try { const { user } = await api('PUT', '/api/me/status', body); closeModal(); handleEvent({ type: 'user.updated', user }); toast(user.status ? statusTitle(user.status) : 'Status cleared'); } catch (e) { fail(e); }
  };
  m.onsubmit = (e) => {
    e.preventDefault(); const text = m.text.value.trim();
    if (!text) return cur ? save({}) : m.text.focus();
    save({ emoji: emoji || '💬', text, quiet: m.quiet.checked, until: end < 0 ? cur.until : ends[end][1]() ?? undefined });
  };
  if ($('[data-clear]', m)) $('[data-clear]', m).onclick = () => save({});
  paint();
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-action="status-open"]')) statusModal(); });
// Statuses end by themselves: refresh the names when one does.
let statusShown = '';
setInterval(() => {
  if (!S.me) return;
  const key = S.users.map((u) => (activeStatus(u) ? u.id : '')).join();
  if (key === statusShown) return;
  statusShown = key; renderTeam(); renderMe(); if (!S.editingId) { renderMessages(); renderThreadMessages(); }
}, 20_000);
