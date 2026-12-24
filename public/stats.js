/* Your stats (#/stats): top topics, activity, who you talk with and reactions. Only you see your own. Uses app.js globals. */
(() => {
'use strict';

const PERIODS = [[7, 'Last 7 days'], [30, 'Last 30 days'], [0, 'All time']];
const SHOWN = 5; // rows before "Show all"
const st = { days: 30, data: null, turn: 0 };
const many = (n, one, more = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : more}`;
const hourName = (h) => new Date(2024, 0, 1, h).toLocaleTimeString([], { hour: 'numeric' });
const day = (date, opts) => new Date(`${date}T12:00:00`).toLocaleDateString([], opts); // noon, so no timezone can move it to another day

async function loadStats() {
  st.data = null;
  $('#main-body').innerHTML = '<div class="board-bar" id="stats-bar"></div><div class="list-view" id="stats-view"><div class="empty">Loading…</div></div>';
  await show(st.days);
}
async function show(days) {
  st.days = days; const turn = ++st.turn, view = $('#stats-view');
  $('#stats-bar').innerHTML = `<div class="seg" role="group" aria-label="Period">${PERIODS.map(([d, label]) => `<button class="${d === days ? 'on' : ''}" aria-pressed="${d === days}" data-stats="${d}">${label}</button>`).join('')}</div>`;
  view.classList.add('wait'); // the old numbers stay, dimmed, until the new ones are here
  try {
    const data = await api('GET', `/api/me/stats?days=${days}&tz=${encodeURIComponent(myZone)}`);
    if (turn === st.turn && view.isConnected) { st.data = data; render(); }
  } finally { if (turn === st.turn) view.classList.remove('wait'); }
}

// ------------------------------------------------------------------ the pieces
const section = (title, sub, html) => `<section class="acct-sec"><div class="acct-head"><h3>${title}</h3><p>${sub}</p></div><div class="acct-body">${html}</div></section>`;
function rows(list) {
  const top = Math.max(...list.map((r) => r.count));
  return `<div class="st-rows">${list.map((r, i) => `<${r.href ? `a href="${esc(r.href)}"` : 'div'} class="st-row" ${i >= SHOWN ? 'hidden' : ''}><span class="st-name" title="${esc(r.name)}">${r.icon || ''}<span>${esc(r.name)}</span></span><span class="st-line"><i style="width:${(r.count / top) * 100}%"></i><b>${r.count.toLocaleString()}</b></span></${r.href ? 'a' : 'div'}>`).join('')}</div>${
    list.length > SHOWN ? `<div><button type="button" class="btn sm" data-stats="all">Show all ${list.length}</button></div>` : ''}`;
}
// Columns with one line of words above them: the busiest one, or the one you point at or tap.
function columns(id, cols, marks) {
  const top = Math.max(...cols.map((c) => c.count)), step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000].find((n) => n * 4 >= top) || top, max = Math.ceil(top / step) * step;
  const most = cols.reduce((a, c) => (c.count > a.count ? c : a), cols[0]);
  return `<div class="st-chart" id="${id}" data-note="${esc(most.note)}"><p class="st-note" aria-hidden="true">${esc(most.note)}</p>
    <div class="st-plot" role="img" aria-label="${esc(cols.filter((c) => c.count).map((c) => `${c.name}: ${c.count}`).join(', '))}"><span class="st-max">${max.toLocaleString()}</span><div class="st-cols" style="--n:${cols.length}">${cols.map((c) => `<span data-note="${esc(`${c.name} · ${many(c.count, 'message')}`)}"><i style="height:${(c.count / max) * 100}%"></i></span>`).join('')}</div></div>
    <div class="st-marks" style="--n:${cols.length}" aria-hidden="true">${marks.map(([i, label]) => `<span style="grid-column:${i + 1}" ${i === 0 && cols.length > 12 ? 'class="first"' : ''}>${esc(label)}</span>`).join('')}</div></div>`;
}
function activity(d) {
  const t = d.timeline, short = { month: 'short', day: 'numeric' }, thisYear = String(new Date().getFullYear());
  const name = (x) => d.unit === 'day' ? day(x.date, { weekday: 'short', ...short }) : d.unit === 'week' ? `Week of ${day(x.date, short)}` : day(x.date, { month: 'long', year: 'numeric' });
  const label = (x) => d.unit === 'month' ? day(x.date, { month: 'short', ...(x.date.startsWith(thisYear) ? {} : { year: '2-digit' }) }) : t.length <= 7 ? day(x.date, { weekday: 'short' }) : day(x.date, short);
  const each = Math.max(1, Math.ceil((t.length - 1) / 4)), at = t.length <= 7 ? t.map((_, i) => i) : [...Array(4)].map((_, i) => i * each).filter((i) => i < t.length - each / 2).concat(t.length - 1);
  return columns('st-days', t.map((x) => ({ name: name(x), count: x.count, note: `Busiest: ${name(x)} · ${many(x.count, 'message')}` })), at.map((i) => [i, label(t[i])]));
}
const clock = (d) => columns('st-hours', d.hours.map((count, h) => ({ name: hourName(h), count, note: `Mostly around ${hourName(h)}` })), [0, 6, 12, 18].map((h) => [h, hourName(h)]));

function render() {
  const d = st.data, c = d.counts, view = $('#stats-view'); if (!view) return;
  if (!Object.values(c).some(Boolean) && !d.people.length) {
    view.innerHTML = `<div class="empty"><h3>Nothing to count yet</h3>${d.days ? 'You haven’t written anything in this time. Try a longer one.' : 'Write your first message and your numbers show up here.'}</div>`; return;
  }
  const tiles = [['Messages', c.messages], ['Reactions you got', c.reactions], ['Messages from your AI', c.ai], ['Ideas added', c.ideas], ['Notes started', c.notes], ['Files shared', c.files]];
  const topics = d.topics.map((t) => ({ name: t.name, count: t.count, href: `#/t/${encodeURIComponent(t.name)}`, icon: '<span class="hash">#</span>' }));
  const people = d.people.map((p) => ({ name: p.name, count: p.count, href: dmHref(p.id), icon: avatar(S.users.find((u) => u.id === p.id) || p, 'sm') }));
  const active = d.days ? `You wrote on ${d.active_days} of the last ${d.days} days` : `You wrote on ${many(d.active_days, 'day')} since you joined`, best = d.best && d.best.message;
  view.innerHTML = `<div class="acct stats">
    <div class="st-tiles">${tiles.map(([label, n]) => `<div class="st-tile"><b>${n.toLocaleString()}</b><span>${label}</span></div>`).join('')}</div>
    ${topics.length || d.dms ? section('Top topics', 'Where you write most', rows(d.dms ? [...topics, { name: 'Direct messages', count: d.dms, icon: '<span class="hash">💬</span>' }].sort((a, b) => b.count - a.count) : topics)) : ''}
    ${c.messages ? section('Activity', active, activity(d)) : ''}
    ${c.messages ? section('Time of day', 'When you write', clock(d)) : ''}
    ${people.length ? section('People', 'Messages between you: direct, replies and mentions', rows(people)) : ''}
    ${d.emojis.length ? section('Reactions', 'What your messages got', `<div class="reactions">${d.emojis.slice(0, 12).map((e) => `<span class="reaction">${esc(e.emoji)}<span>${e.count.toLocaleString()}</span></span>`).join('')}</div>
      <a class="new-item st-best" href="#/m/${best.id}"><div><div class="new-head"><b>${d.best.count > 1 ? 'Most reactions' : 'Latest with a reaction'}</b><span class="muted">${esc(placeOf(best))} · ${ago(best.created_at)}</span></div><div class="new-body">${esc(plain(messageText(best)).slice(0, 220)) || (best.attachments.length ? `📎 ${esc(best.attachments[0].filename)}` : 'A message')}</div></div></a>`) : ''}
    <p class="acct-foot muted">Only you can see this page. Messages are the ones you typed yourself. Ideas, notes and files include the ones your AI made for you.</p></div>`;
}

// ------------------------------------------------------------------ pointing, tapping and the buttons
function point(e) {
  const on = e.target.closest('.st-cols > span');
  for (const chart of $$('.st-chart')) {
    const mine = on && chart.contains(on) ? on : null;
    for (const col of $$('.st-cols > .on', chart)) if (col !== mine) col.classList.remove('on');
    if (mine) mine.classList.add('on');
    $('.st-note', chart).textContent = (mine || chart).dataset.note;
  }
}
document.addEventListener('pointerover', (e) => { if (S.route.tab === 'stats') point(e); });
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-stats]'); if (!b) return;
  if (b.dataset.stats === 'all') { for (const r of $$('.st-row[hidden]', b.closest('.acct-body'))) r.hidden = false; b.parentElement.remove(); return; }
  show(Number(b.dataset.stats)).catch(fail);
});
window.loadStats = loadStats;
})();
