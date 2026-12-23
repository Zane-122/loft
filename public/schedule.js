/* Plans: things that happen by themselves, once or again and again. They live on the Planned page (later.js).
   The server sends reminders and messages on time. A task for your own AI runs in the desktop app, so it can be late:
   it starts at its time or as soon as the computer is on after that. Uses app.js globals. */

const PLAN_TYPES = { ask: ['✦', 'Ask Claude'], post: ['💬', 'Message'], remind: ['⏰', 'Reminder'] };
const planName = (x) => (x.kind === 'ask' ? `Ask ${agentLabel(x.agent)}` : PLAN_TYPES[x.kind][1]);
const myZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const dayName = (d, weekday = 'short') => new Date(2024, 0, 7 + Number(d)).toLocaleDateString([], { weekday }); // 7 Jan 2024 was a Sunday
function planWhen(x) {
  const [h, mi] = x.time.split(':'), at = `${x.kind === 'ask' ? 'after' : 'at'} ${timeLabel(new Date(2024, 0, 7, h, mi))}${x.tz === myZone ? '' : ` (${x.tz.split('/').pop().replace(/_/g, ' ')} time)`}`;
  if (x.repeat === 'once') return 'Once';
  if (x.repeat === 'month') return `Every month on day ${x.dom} ${at}`;
  const days = x.days === '0123456' ? 'day' : x.days === '12345' ? 'weekday' : x.days.length === 1 ? dayName(x.days, 'long') : [...x.days].map((d) => dayName(d)).join(', ');
  return `Every ${days} ${at}`;
}
const shortText = (s, n) => { const line = s.trim().split('\n')[0]; return line.length > n ? `${line.slice(0, n).replace(/\s+\S*$/, '')}…` : line; };
const planNext = (x) => (x.kind === 'ask' ? `${whenDay(x.next_at)}, any time after ${timeLabel(x.next_at)}` : whenLabel(x.next_at));
const planAlerts = () => S.later.schedules.filter((x) => x.ready_at || x.error).length;

// ------------------------------------------------------------------ on the Scheduled page
function planReadyHtml(x) {
  const ask = x.kind === 'ask';
  return `<div class="new-item later-item sched due"><div class="new-main">
    <div class="new-head"><b>${PLAN_TYPES[x.kind][0]} ${ask ? esc(shortText(x.text, 90)) : 'Reminder'}</b><span class="muted">${ago(x.ready_at)}</span></div>
    <div class="${ask ? 'body plan-result' : 'new-body'}">${ask ? md(x.result || '') : esc(x.text)}</div>
    <div class="later-actions"><button class="btn sm" data-action="plan-seen" data-id="${x.id}">✓ Done</button></div>
  </div></div>`;
}
function planState(x) {
  const who = esc(agentLabel(x.agent));
  if (x.running) return `<div class="plan-state"><span class="dots ai"><i></i><i></i><i></i></span> ${who} is working on it</div>`;
  if (x.error) return `<div class="later-error">Last time failed: ${esc(x.error)}</div>`;
  if (!x.waiting) return '';
  if (canRunPlans() && S.agents && !activeAgents().includes(x.agent)) return `<div class="plan-state">Waiting since ${whenLabel(x.waiting)}. <button class="link-btn" data-action="connect-ai">Turn on @${x.agent}</button> on this computer to run it.</div>`;
  return `<div class="plan-state">Waiting since ${whenLabel(x.waiting)}. Starts when Loft is open on your computer.</div>`;
}
function planHtml(x) {
  const where = x.kind === 'ask' ? (x.topic_name ? ` · answer in #${esc(x.topic_name)}` : ' · answer just for you') : x.topic_name ? ` to #${esc(x.topic_name)}` : '';
  const when = x.repeat === 'once' ? (x.next_at ? planNext(x) : 'Once') : `${planWhen(x)}${x.next_at ? ` · next: ${x.kind === 'ask' ? whenDay(x.next_at) : whenLabel(x.next_at)}` : ''}`;
  const b = (action, label, cls = 'ghost') => `<button class="btn sm ${cls}" data-action="${action}" data-id="${x.id}">${label}</button>`;
  return `<div class="new-item later-item sched ${x.error ? 'failed' : ''} ${x.paused ? 'paused' : ''}"><div class="new-main">
    <div class="new-head"><b>${PLAN_TYPES[x.kind][0]} ${esc(planName(x))}${where}</b><span class="muted">${x.repeat === 'once' ? '🕒' : '🔁'} ${esc(when)}${x.made_by ? ' · ✦ via AI' : ''}</span></div>
    <div class="new-body">${esc(x.kind === 'post' ? plain(x.text) : x.text).slice(0, 400)}</div>
    ${planState(x)}
    <div class="later-actions">${x.kind === 'remind' || x.waiting ? '' : b('plan-run', x.kind === 'ask' ? 'Run now' : 'Send now', '')}${b('plan-edit', 'Edit')}${x.repeat === 'once' ? '' : b('plan-pause', x.paused ? 'Resume' : 'Pause')}${b('plan-delete', 'Delete', 'ghost danger')}</div>
  </div></div>`;
}

// ------------------------------------------------------------------ adding and editing
function planModal(x = null) {
  const tom = new Date(hourOn(1, 9)), pad = (n) => String(n).padStart(2, '0'), day = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const v = x || { kind: 'ask', text: '', repeat: 'once', date: day(tom), time: '09:00', days: '', dom: tom.getDate(), agent: activeAgents()[0] || 'claude' };
  const often = v.repeat !== 'days' ? v.repeat : v.days === '0123456' ? 'daily' : v.days === '12345' ? 'weekdays' : 'weekly';
  const opt = (list, cur) => list.map(([k, l]) => `<option value="${k}" ${String(k) === String(cur) ? 'selected' : ''}>${l}</option>`).join('');
  const both = activeAgents().length > 1, week = [1, 2, 3, 4, 5, 6, 0], topics = S.topics.filter((t) => !t.archived || t.id === v.topic_id);
  let kind = v.kind, filled = false; const days = new Set(often === 'weekly' ? v.days : String(tom.getDay()));
  const m = openModal(`<h3>${x ? 'Edit plan' : 'Plan something'}</h3>
    <div class="seg plan-kinds" role="group" aria-label="What should happen">${Object.entries(PLAN_TYPES).map(([k, [icon, l]]) => `<button type="button" data-kind="${k}">${icon} ${k === 'ask' ? esc(planName({ kind: 'ask', agent: v.agent })) : l}</button>`).join('')}</div>
    <textarea name="text" maxlength="4000" required aria-label="What to do"></textarea>
    <label class="plan-topic"><span></span><select name="topic"><option value="">Just me</option>${opt(topics.map((t) => [t.id, `#${esc(t.name)}`]), v.topic_id)}</select></label>
    ${both ? `<label class="plan-agent">Which AI<select name="agent">${opt(activeAgents().map((id) => [id, esc(agentLabel(id))]), v.agent)}</select></label>` : ''}
    <div class="plan-when">
      <label>How often<select name="often">${opt([['once', 'Just once'], ['daily', 'Every day'], ['weekdays', 'Every weekday'], ['weekly', 'Every week'], ['month', 'Every month']], often)}</select></label>
      <label data-for="once">Day<input type="date" name="date" value="${v.date || day(tom)}"></label>
      <label data-for="month">Day of the month<select name="dom">${opt(Array.from({ length: 31 }, (_, i) => [i + 1, i + 1]), v.dom || tom.getDate())}</select></label>
      <label><span class="plan-time"></span><input type="time" name="time" value="${v.time}" required></label>
    </div>
    <div class="seg plan-days" data-for="weekly" role="group" aria-label="Which days">${week.map((d) => `<button type="button" data-day="${d}" aria-label="${dayName(d, 'long')}">${dayName(d)}</button>`).join('')}</div>
    <p class="muted small plan-note"></p>
    <div class="actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">${x ? 'Save' : 'Plan it'}</button></div>`, { form: true, cls: 'plan-modal' });
  m.text.value = v.text;
  const sync = () => {
    for (const b of $$('[data-kind]', m)) { b.classList.toggle('on', b.dataset.kind === kind); b.setAttribute('aria-pressed', b.dataset.kind === kind); }
    for (const b of $$('[data-day]', m)) { b.classList.toggle('on', days.has(b.dataset.day)); b.setAttribute('aria-pressed', days.has(b.dataset.day)); }
    for (const el of $$('[data-for]', m)) el.hidden = el.dataset.for !== m.often.value;
    m.text.placeholder = { ask: 'e.g. Sum up what happened in #product this week', post: 'e.g. Standup time! What are you working on today?', remind: 'e.g. Send the invoice' }[kind];
    $('.plan-time', m).textContent = kind === 'ask' ? 'Any time after' : 'Time';
    $('.plan-topic', m).hidden = kind === 'remind'; $('.plan-topic span', m).textContent = kind === 'post' ? 'Post in' : 'Show the answer to';
    if (both) { $('.plan-agent', m).hidden = kind !== 'ask'; $('[data-kind="ask"]', m).textContent = `✦ ${planName({ kind: 'ask', agent: m.agent.value })}`; m.agent.onchange = sync; }
    m.topic.options[0].disabled = kind === 'post';
    // A message needs a topic, so one is filled in. Going back to a task undoes that, or a private answer would go to everyone.
    if (kind === 'post' && !m.topic.value && m.topic.options[1]) { m.topic.selectedIndex = 1; filled = true; } else if (kind !== 'post' && filled) { m.topic.value = ''; filled = false; }
    const note = [x && x.tz !== myZone ? `Times are in ${x.tz.replace(/_/g, ' ')}.` : '', kind === 'ask' ? '💻 Needs your computer on with Loft open. If it’s off at that time, this runs once when you’re back.' : `✓ ${kind === 'post' ? 'Goes out' : 'Reminds only you,'} on time, even if your computer is off.`].filter(Boolean).join(' ');
    $('.plan-note', m).textContent = note; $('.plan-note', m).hidden = !note;
  };
  m.onclick = (e) => {
    const b = e.target.closest('[data-kind], [data-day]'); if (!b) return;
    if (b.dataset.kind) kind = b.dataset.kind; else if (days.has(b.dataset.day)) days.delete(b.dataset.day); else days.add(b.dataset.day);
    sync();
  };
  m.topic.onchange = () => { filled = false; }; m.often.onchange = sync; sync(); if (!('ontouchstart' in window)) m.text.focus();
  m.onsubmit = async (e) => {
    e.preventDefault();
    const often = m.often.value, repeat = often === 'once' || often === 'month' ? often : 'days';
    const body = { kind, text: m.text.value, agent: both ? m.agent.value : v.agent || activeAgents()[0] || undefined, topic: kind === 'remind' ? null : m.topic.value || null, repeat, time: m.time.value, tz: x ? x.tz : myZone,
      date: repeat === 'once' ? m.date.value : undefined, dom: repeat === 'month' ? Number(m.dom.value) : undefined, days: often === 'daily' ? '0123456' : often === 'weekdays' ? '12345' : often === 'weekly' ? [...days].join('') : undefined };
    const btn = $('button.primary', m); btn.disabled = true;
    try {
      const { schedule: s } = await api(x ? 'PATCH' : 'POST', `/api/schedules${x ? `/${x.id}` : ''}`, body);
      closeModal(); refreshLater(); toast(s.next_at ? `Planned · ${planNext(s)}` : 'Saved');
    } catch (err) { btn.disabled = false; fail(err); }
  };
}

// ------------------------------------------------------------------ running tasks for your own AI (desktop app)
const canRunPlans = () => !!(DESKTOP && DESKTOP.agentAsk) && !document.body.classList.contains('thread-window');
let planRunning = false;
async function runPlans() {
  if (planRunning || !canRunPlans() || !S.me) return;
  const due = S.later.schedules.filter((x) => x.kind === 'ask' && x.waiting && !x.running);
  if (!due.length) return;
  planRunning = true;
  try {
    if (!S.agents) await refreshAgents();
    for (const x of due) if (activeAgents().includes(x.agent)) await runPlan(x);
  } catch (e) { console.error(e); } finally { planRunning = false; }
}
// It may be running hours late, and a "good morning" at 5 PM would be silly.
const planLate = (x) => (x.waiting && Date.now() - x.waiting > 15 * 60_000 ? ` It was due ${whenLabel(x.waiting)}, but Loft was not open on their computer, so you are doing it late. It is now ${whenLabel(Date.now())}. Make what you write fit the time it is now, and cover everything up to now.` : '');
const planPrompt = (x) => `This is a planned task in Loft, not a message someone just wrote. ${S.me.name} set it up earlier so that you do it now (${planWhen(x).toLowerCase()}).${planLate(x)} They are not here, so do not ask questions; decide sensible details yourself.
Your final reply is ${x.topic_name ? `posted as a new message in #${x.topic_name} for the whole team, so write it for them` : `shown only to ${S.me.name}, not posted`}. Never call post_message for it. If this is a repeating task, write it fresh each time and leave earlier answers alone, unless the task says to keep one thing up to date.
If there is truly nothing worth saying, reply with just [[no-reply]].

The task:
${x.text.replace(agentRe(x.agent), '$1').trim() || x.text}`;
async function runPlan(x) {
  const c = await api('POST', `/api/schedules/${x.id}/claim`, {});
  if (!c.claimed) return; // another window or computer has it
  x = c.schedule;
  let res;
  for (let i = 0; i < 12; i++) { // the app works on two things at a time, so wait for a free place
    try { res = await DESKTOP.agentAsk({ agent: x.agent, token: c.key, text: planPrompt(x), topic: x.topic_name || 'planned', messageId: 0, parentId: 0, author: S.me.name }); }
    catch (e) { res = { ok: false, error: e.message }; }
    if (res.ok || !/^Already working on two/.test(res.error)) break;
    await new Promise((r) => setTimeout(r, 20_000));
  }
  const r = await api('POST', `/api/schedules/${x.id}/done`, { key: c.key, ...(res.ok ? { text: res.silent ? '' : res.text } : { error: res.error }) });
  if (r.message) toast(`✦ ${agentLabel(x.agent)} finished a planned task`, { action: 'Show', onAction: () => { location.hash = `#/m/${r.message.id}`; } });
  else if (!res.ok) toast(`✦ A planned task didn’t work: ${res.error}`, { action: 'View', onAction: () => { location.hash = '#/later'; } });
}
setInterval(runPlans, 60_000); // in case an assistant was only just turned on

function planDue(ev) {
  if (document.body.classList.contains('thread-window')) return;
  const open = () => { location.hash = '#/later'; };
  toast(`${ev.title}: ${plain(ev.body).slice(0, 70)}`, { action: 'Open', onAction: open });
  if (notifyReady()) Promise.resolve().then(() => pushNotify({ title: ev.title, body: plain(ev.body).slice(0, 160), tag: `loft-plan-${ev.id}`, silent: false, onclick: open })).catch(() => {});
}
function planByAi(ev) {
  if (document.body.classList.contains('thread-window')) return;
  toast(`✦ Your AI ${ev.what} a plan: ${shortText(plain(ev.text), 50)}`, { action: 'View', onAction: () => { location.hash = '#/later'; } });
}

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action^="plan-"]'); if (!el) return;
  const id = Number(el.dataset.id), x = S.later.schedules.find((s) => s.id === id);
  try {
    switch (el.dataset.action) {
      case 'plan-new': if (DESKTOP && !S.agents) await refreshAgents(); return planModal();
      case 'plan-edit': return x && planModal(x);
      case 'plan-seen': await api('POST', `/api/schedules/${id}/seen`, {}); return refreshLater();
      case 'plan-pause': await api('PATCH', `/api/schedules/${id}`, { paused: !x.paused }); return refreshLater();
      case 'plan-delete': if (confirm('Delete this plan?')) { await api('DELETE', `/api/schedules/${id}`); refreshLater(); } return;
      case 'plan-run':
        el.disabled = true;
        try { await api('POST', `/api/schedules/${id}/run`, {}); toast(x.kind === 'post' ? 'Sent' : canRunPlans() ? 'Starting' : 'It starts when Loft is open on your computer'); } finally { el.disabled = false; }
        return refreshLater();
    }
  } catch (err) { fail(err); }
});
