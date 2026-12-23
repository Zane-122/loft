/* The Planned page (#/later): private reminders, messages waiting to be sent and plans (schedule.js). Plus polls. Uses app.js globals. */

// ------------------------------------------------------------------ picking a time
function whenDay(ts) {
  const d = new Date(ts), today = new Date(), tom = new Date(); tom.setDate(today.getDate() + 1);
  return d.toDateString() === today.toDateString() ? 'Today' : d.toDateString() === tom.toDateString() ? 'Tomorrow'
    : d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}
const whenLabel = (ts) => `${whenDay(ts)}, ${timeLabel(ts)}`;
const hourOn = (days, h) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, 0, 0, 0); return d.getTime(); };
function timePresets() {
  const n = new Date(), out = [['In 20 minutes', 20], ['In 1 hour', 60], ['In 3 hours', 180]].map(([l, m]) => [l, Date.now() + m * 60_000]);
  if (n.getHours() < 15) out.push(['End of today', hourOn(0, 17)]);
  out.push(['Tomorrow morning', hourOn(1, 9)]);
  const toMon = (8 - n.getDay()) % 7 || 7;
  if (toMon > 1) out.push(['Monday morning', hourOn(toMon, 9)]);
  return out;
}
const localInput = (ts) => { const d = new Date(ts); return new Date(ts - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
// One tap on a preset is all it takes; "Pick a time" is there for anything else.
function pickTime(title, button, onPick) {
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); // put the phone keyboard away
  const presets = timePresets();
  const m = openModal(`<h3>${title}</h3>
    <div class="time-list">${presets.map(([l, ts], i) => `<button type="button" data-i="${i}"><b>${l}</b><span class="muted">${whenLabel(ts)}</span></button>`).join('')}</div>
    <div class="time-custom"><input type="datetime-local" name="at" aria-label="Pick a time" value="${localInput(hourOn(1, 9))}" min="${localInput(Date.now())}"><button class="btn primary">${button}</button></div>`, { form: true, cls: 'time-modal' });
  const go = async (ts) => {
    if (!(ts > Date.now())) return toast('That time has already passed');
    try { await onPick(ts); closeModal(); } catch (e) { fail(e); }
  };
  for (const b of $$('.time-list button', m)) b.onclick = () => go(presets[Number(b.dataset.i)][1]);
  m.onsubmit = (e) => { e.preventDefault(); go(new Date(m.at.value).getTime()); };
}

// ------------------------------------------------------------------ the Planned page
S.later = { reminders: [], scheduled: [], schedules: [], due: 0 };
const reminderFor = (messageId) => S.later.reminders.find((r) => r.message && r.message.id === messageId && !r.due);
async function refreshLater() {
  try { S.later = await api('GET', '/api/later'); } catch { return; }
  renderLaterLink();
  if (S.route.tab === 'later') renderLater();
  runPlans(); runTalks();
}
function renderLaterLink() {
  const L = S.later, b = $('#later-badge'); if (!b) return;
  const n = L.due + L.scheduled.filter((x) => x.error).length + planAlerts();
  b.hidden = !n; b.textContent = n;
}
async function loadLater() {
  $('#main-body').innerHTML = `<div class="list-view new-view" id="later-view"><div class="empty">Loading…</div></div>`;
  await refreshLater();
}
function reminderHtml(r) {
  const m = r.message;
  return `<div class="new-item later-item ${r.due ? 'due' : ''}" data-action="open-new" data-root="${m.parent_id || m.id}" data-latest="${m.id}">
    ${avatar(m.user)}
    <div class="new-main">
      <div class="new-head"><b>${esc(authorName(m))}</b><span class="muted">#${esc(m.topic_name)} · ${r.due ? `reminded ${ago(r.remind_at)}` : `⏰ ${whenLabel(r.remind_at)}`}</span></div>
      <div class="new-body">${esc(plain(m.body) || (m.attachments[0] ? `📎 ${m.attachments[0].filename}` : '')).slice(0, 220)}</div>
      <div class="later-actions"><button class="btn sm" data-action="later-done" data-id="${r.id}">${r.due ? '✓ Done' : 'Remove'}</button><button class="btn ghost sm" data-action="remind" data-id="${m.id}">${r.due ? 'Remind me again' : 'Change time'}</button></div>
    </div></div>`;
}
function scheduledHtml(x) {
  return `<div class="new-item later-item sched ${x.error ? 'failed' : ''}">
    <div class="new-main">
      <div class="new-head"><b>To #${esc(x.topic_name)}${x.parent_id ? ' · thread' : ''}</b><span class="muted">🕒 ${whenLabel(x.send_at)}${x.urgent ? ' · 🚨 urgent' : ''}${x.via_ai ? ' · ✦ via AI' : ''}</span></div>
      <div class="new-body">${esc(plain(x.body)).slice(0, 400)}${x.attachments ? ` <span class="muted">📎 ${x.attachments}</span>` : ''}</div>
      ${x.error ? `<div class="later-error">Couldn't send: ${esc(x.error)}</div>` : ''}
      <div class="later-actions"><button class="btn sm" data-action="sched-send" data-id="${x.id}">Send now</button><button class="btn ghost sm" data-action="sched-edit" data-id="${x.id}">Edit</button><button class="btn ghost sm danger" data-action="sched-delete" data-id="${x.id}">Delete</button></div>
    </div></div>`;
}
function renderLater() {
  const box = $('#later-view'); if (!box) return;
  const L = S.later, part = (title, list) => list.length ? `<div class="later-head">${title}</div>${list.map((x) => x[1]).join('')}` : '';
  const byTime = (list) => list.sort((a, b) => a[0] - b[0]), live = L.schedules.filter((x) => x.next_at || x.waiting || x.error);
  const ready = [...L.reminders.filter((r) => r.due).map((r) => [-r.remind_at, reminderHtml(r)]), ...L.schedules.filter((x) => x.ready_at).map((x) => [-x.ready_at, planReadyHtml(x)])];
  // The server does these on the minute. A task for your own AI has to wait until your computer is on.
  const plans = (ask) => live.filter((x) => !x.paused && (x.kind === 'ask') === ask).map((x) => [x.waiting ? 0 : x.next_at || 0, planHtml(x)]);
  const onTime = [...L.reminders.filter((r) => !r.due).map((r) => [r.remind_at, reminderHtml(r)]), ...L.scheduled.map((x) => [x.send_at, scheduledHtml(x)]), ...plans(false)];
  box.innerHTML = part('Ready now', byTime(ready)) + part('On time', byTime(onTime)) + part('When your computer is on', byTime(plans(true))) + part('Paused', L.schedules.filter((x) => x.paused).map((x) => [0, planHtml(x)]))
    || `<div class="empty"><h3>Nothing planned</h3>Post a message every Monday, set yourself a reminder, or have your Claude do something when your computer is on. Only you can see this page.<br><button class="btn primary" style="margin-top:14px" data-action="plan-new">Plan something</button></div>`;
}
function schedEditModal(x) {
  const m = openModal(`<h3>Edit scheduled message</h3>
    <label>Message to #${esc(x.topic_name)}<textarea name="text"></textarea></label>
    <label>Send at<input type="datetime-local" name="at"></label>
    <div class="actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></div>`, { form: true });
  m.text.value = x.body; m.at.value = localInput(x.send_at); const was = m.at.value;
  m.onsubmit = async (e) => {
    e.preventDefault();
    try { await api('PATCH', `/api/scheduled/${x.id}`, { body: m.text.value, at: m.at.value !== was || x.error ? new Date(m.at.value).getTime() || 0 : undefined }); closeModal(); refreshLater(); toast('Saved'); }
    catch (err) { fail(err); }
  };
}
function sendLater(form) {
  const p = composerPayload(form); if (!p) return;
  const text = $('textarea', form).value;
  pickTime('🕒 Send later', 'Schedule', async (at) => {
    await api('POST', `/api/topics/${p.topicId}/schedule`, { ...p, topicId: undefined, at });
    if ($('textarea', form).value === text) clearComposer(form); // still what was scheduled
    refreshLater();
    toast(`Scheduled · ${whenLabel(at)}`, { action: 'View', onAction: () => { location.hash = '#/later'; } });
  });
}
function reminderDue(ev) {
  refreshLater();
  const m = ev.reminder.message, open = () => goMessage(m);
  toast(`⏰ ${authorName(m)}: ${plain(m.body).slice(0, 60) || 'Reminder'}`, { action: 'Open', onAction: open });
  if (notifyReady()) Promise.resolve().then(() => pushNotify({ title: `⏰ Reminder · #${m.topic_name}`, body: `${authorName(m)}: ${plain(m.body).slice(0, 160)}`, tag: `loft-remind-${ev.reminder.id}`, silent: false, onclick: open })).catch(() => {});
}

// ------------------------------------------------------------------ polls
function pollHtml(m) {
  const p = m.poll; if (!p) return '';
  const most = Math.max(0, ...p.options.map((o) => o.votes.length));
  return `<div class="poll ${p.closed ? 'closed' : ''}">${p.options.map((o, i) => {
    const mine = o.votes.some((v) => v.id === S.me.id), n = o.votes.length, pct = p.voters ? Math.round((n / p.voters) * 100) : 0;
    return `<button type="button" class="poll-opt ${mine ? 'mine' : ''} ${p.closed && n && n === most ? 'won' : ''}" ${p.closed ? 'disabled' : ''} data-action="poll-vote" data-id="${m.id}" data-i="${i}" aria-pressed="${mine}" title="${esc(o.votes.map((v) => v.name).join(', ') || 'No votes yet')}">
      <i class="poll-bar" style="width:${pct}%"></i><span class="poll-check ${p.multi ? 'sq' : ''}">${mine ? '✓' : ''}</span><span class="poll-text">${esc(o.text)}</span>
      <span class="poll-who">${o.votes.slice(0, 4).map((v) => avatar(v, 'xs')).join('')}</span><b class="poll-n">${n || ''}</b></button>`; }).join('')}
    <div class="poll-foot">${p.closed ? 'Poll ended · ' : ''}${p.voters ? `${p.voters} ${p.voters === 1 ? 'person' : 'people'} voted` : 'No votes yet'}${p.multi && !p.closed ? ' · pick as many as you like' : ''}</div></div>`;
}
function pollModal(form) {
  const thread = form.dataset.composer === 'thread', topicId = thread ? S.thread.root.topic_id : S.route.topicId, parent = thread ? S.thread.root.id : undefined;
  const draft = $('textarea', form).value.trim();
  const opt = (i) => `<input class="poll-in" maxlength="120" placeholder="Option ${i + 1}" aria-label="Option ${i + 1}">`;
  const m = openModal(`<h3>📊 New poll</h3>
    <label>Question<input name="question" maxlength="300" required placeholder="e.g. Ship on Friday?"></label>
    <div class="poll-ins">${opt(0)}${opt(1)}</div>
    <label class="check-row"><input type="checkbox" name="multi"> Allow more than one answer</label>
    <div class="actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Post poll</button></div>`, { form: true });
  if (draft && draft.length <= 300 && !draft.includes('\n')) m.question.value = draft;
  const used = m.question.value;
  $('.poll-ins', m).oninput = () => { // a fresh empty line appears as you fill the last one
    const all = $$('.poll-in', m); if (all[all.length - 1].value.trim() && all.length < 10) all[all.length - 1].insertAdjacentHTML('afterend', opt(all.length));
  };
  m.onsubmit = async (e) => {
    e.preventDefault();
    const options = $$('.poll-in', m).map((x) => x.value.trim()).filter(Boolean);
    if (options.length < 2) { const next = $$('.poll-in', m).find((x) => !x.value.trim()); return next.focus(); } // Return moves on until there are two
    const btn = $('button.primary', m); btn.disabled = true;
    try {
      await api('POST', `/api/topics/${topicId}/messages`, { body: m.question.value.trim(), parent_id: parent, poll: { options, multi: m.multi.checked } });
      if (used && $('textarea', form).value.trim() === used) clearComposer(form);
      closeModal();
    } catch (err) { btn.disabled = false; fail(err); }
  };
  (used ? $('.poll-in', m) : m.question).focus();
}

// ------------------------------------------------------------------ clicks
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action]'); if (!el) return;
  const id = Number(el.dataset.id);
  try {
    switch (el.dataset.action) {
      case 'remind': return pickTime('⏰ Remind me', 'Set reminder', async (at) => {
        await api('POST', '/api/reminders', { message_id: id, at }); refreshLater();
        toast(`Reminder set · ${whenLabel(at)}`, { action: 'View', onAction: () => { location.hash = '#/later'; } });
      });
      case 'later-done': await api('DELETE', `/api/reminders/${id}`); return refreshLater();
      case 'sched-send': el.disabled = true; try { await api('POST', `/api/scheduled/${id}/send`, {}); toast('Sent'); } finally { el.disabled = false; } return refreshLater();
      case 'sched-edit': return schedEditModal(S.later.scheduled.find((x) => x.id === id));
      case 'sched-delete': if (confirm('Delete this scheduled message?')) { await api('DELETE', `/api/scheduled/${id}`); refreshLater(); } return;
      case 'send-later': return sendLater(el.closest('form'));
      case 'poll-new': return pollModal(el.closest('form'));
      case 'poll-vote': { const { message } = await api('POST', `/api/messages/${id}/vote`, { option: Number(el.dataset.i) }); return handleEvent({ type: 'message.updated', message }); }
      case 'poll-close': { const { message } = await api('POST', `/api/messages/${id}/poll/close`, { closed: el.dataset.closed === '1' }); return handleEvent({ type: 'message.updated', message }); }
    }
  } catch (err) { fail(err); }
});
