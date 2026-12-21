'use strict';
// Loft calendar: month and week views. Drag across days (or hours) to create, drag an event
// to move it, drag its edge to make it longer. Click an event for details. Uses app.js globals.

const CAL = { HOUR_H: 48, SNAP: 15, LANE_H: 22, DAY_HEAD: 28 };
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad2 = (n) => String(n).padStart(2, '0');
const localDay = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const localTime = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const parseDay = (s) => new Date(s + 'T00:00:00');
const addDays = (s, n) => { const d = parseDay(s); d.setDate(d.getDate() + n); return localDay(d); };
const dayDiff = (a, b) => Math.round((parseDay(b) - parseDay(a)) / 864e5);
const startOfWeek = (d) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - x.getDay()); return x; };
const fmtDay = (s, o = { weekday: 'short', month: 'short', day: 'numeric' }) => parseDay(s).toLocaleDateString([], o);
const fmtT = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fmtTShort = (ms) => { const d = new Date(ms); return d.toLocaleTimeString([], d.getMinutes() ? { hour: 'numeric', minute: '2-digit' } : { hour: 'numeric' }).replace(/\s?([AP])M/i, (_, x) => x.toLowerCase()); };
const minutesOf = (ms) => { const d = new Date(ms); return d.getHours() * 60 + d.getMinutes(); };
const atMinutes = (day, min) => { const d = parseDay(day); d.setMinutes(min); return d.getTime(); };
const shiftDays = (ms, n) => { const d = new Date(ms); d.setDate(d.getDate() + n); return d.getTime(); };
const minLabel = (min) => { const d = new Date(2000, 0, 1, 0, min); return fmtT(d.getTime()); };
const today = () => localDay(new Date());

// Each event in local terms: first/last day it covers (inclusive) and its start/end instants.
function norm(e) {
  if (e.all_day) return { e, all: true, sDay: e.start_date, eDay: e.end_date, s: parseDay(e.start_date).getTime(), en: parseDay(addDays(e.end_date, 1)).getTime() };
  const s = Date.parse(e.start); const en = Date.parse(e.end);
  return { e, all: false, sDay: localDay(new Date(s)), eDay: localDay(new Date(Math.max(s, en - 1))), s, en };
}
const isBar = (n) => n.all || n.sDay !== n.eDay;
function evColor(e) {
  if (!e.topic_name) return 'var(--accent)';
  let h = 7; for (const ch of e.topic_name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h} 55% 47%)`;
}
const evWhen = (e) => {
  const n = norm(e);
  if (n.all) return n.sDay === n.eDay ? `${fmtDay(n.sDay, { weekday: 'long', month: 'long', day: 'numeric' })} · All day` : `${fmtDay(n.sDay)} – ${fmtDay(n.eDay)} · All day`;
  if (n.sDay === n.eDay) return `${fmtDay(n.sDay, { weekday: 'long', month: 'long', day: 'numeric' })} · ${fmtT(n.s)} – ${fmtT(n.en)}`;
  return `${fmtDay(n.sDay)}, ${fmtT(n.s)} – ${fmtDay(n.eDay)}, ${fmtT(n.en)}`;
};
// Kept for other parts of the app (thread/side lists).
const eventTimeLabel = (e) => e.all_day ? 'All day' : `${fmtT(Date.parse(e.start))}–${fmtT(Date.parse(e.end))}`;

// ------------------------------------------------------------------ loading
function calState() {
  if (!S.cal) {
    const n = new Date();
    S.cal = { view: localStorage.getItem('loft_cal_view') === 'week' ? 'week' : 'month', anchor: new Date(n.getFullYear(), n.getMonth(), n.getDate()), events: [], upcoming: [], drag: null };
  }
  return S.cal;
}
function monthWeeks() {
  const a = calState().anchor;
  const first = new Date(a.getFullYear(), a.getMonth(), 1); const last = new Date(a.getFullYear(), a.getMonth() + 1, 0);
  const weeks = [];
  for (let d = startOfWeek(first); d <= last; d.setDate(d.getDate() + 7)) weeks.push(Array.from({ length: 7 }, (_, i) => { const x = new Date(d); x.setDate(d.getDate() + i); return localDay(x); }));
  return weeks;
}
const weekDays = () => { const s = startOfWeek(calState().anchor); return Array.from({ length: 7 }, (_, i) => { const x = new Date(s); x.setDate(s.getDate() + i); return localDay(x); }); };
function visibleRange() {
  const days = calState().view === 'week' ? weekDays() : monthWeeks().flat();
  return { from: parseDay(days[0]), to: parseDay(addDays(days[days.length - 1], 1)), days };
}

async function loadCalendar() {
  calState();
  $('#main-body').innerHTML = `<div class="cal-wrap"><div class="cal-main" id="cal-main"><div class="empty">Loading…</div></div><aside class="cal-side" id="cal-side"></aside></div>`;
  await reloadCalendar.now();
}
const reloadCalendar = Object.assign(debounce(() => reloadCalendar.now().catch(fail), 150), {
  now: async () => {
    const c = calState(); const t = currentTopic(); const { from, to } = visibleRange();
    const tq = t ? `&topic=${t.id}` : '';
    const [range, upcoming] = await Promise.all([
      api('GET', `/api/calendar?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}${tq}`),
      api('GET', `/api/calendar?from=${encodeURIComponent(new Date().toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 14 * 864e5).toISOString())}${tq}`),
    ]);
    c.events = range.events; c.upcoming = upcoming.events;
    if (c.drag) c.pendingRender = true; else renderCalendar();
  },
});

// ------------------------------------------------------------------ rendering
function renderCalendar() {
  const box = $('#cal-main'); if (!box || S.route.tab !== 'calendar') return;
  const c = calState(); const t = currentTopic();
  const range = visibleRange();
  const title = c.view === 'month'
    ? c.anchor.toLocaleDateString([], { month: 'long', year: 'numeric' })
    : (() => { const d = range.days; const a = parseDay(d[0]); const b = parseDay(d[6]); return a.getMonth() === b.getMonth() ? `${a.toLocaleDateString([], { month: 'long' })} ${a.getDate()} – ${b.getDate()}, ${b.getFullYear()}` : `${a.toLocaleDateString([], { month: 'short', day: 'numeric' })} – ${b.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}`; })();
  const scroll = $('#cw-scroll') ? $('#cw-scroll').scrollTop : null;
  box.innerHTML = `
    <div class="cal-bar">
      <button class="btn sm" data-c="nav" data-d="0" title="Today (T)">Today</button>
      <div class="cal-arrows"><button class="icon-btn" data-c="nav" data-d="-1" title="Previous (←)">‹</button><button class="icon-btn" data-c="nav" data-d="1" title="Next (→)">›</button></div>
      <h3>${esc(title)}</h3>
      <span class="spacer"></span>
      <div class="seg"><button class="${c.view === 'month' ? 'on' : ''}" data-c="view" data-v="month" title="Month (M)">Month</button><button class="${c.view === 'week' ? 'on' : ''}" data-c="view" data-v="week" title="Week (W)">Week</button></div>
      <button class="icon-btn cal-ai" data-c="ai" title="Copy a prompt that asks Claude to schedule what was agreed in chat">✦</button>
      <button class="btn primary sm" data-c="new" title="New event (N)">＋ New event</button>
    </div>
    ${c.view === 'month' ? monthHtml(box) : weekHtml()}
    <div class="cal-hint">${matchMedia('(hover: none)').matches ? `Tap ${c.view === 'month' ? 'a day' : 'a time'} to add an event · tap an event to open it · press and hold an event to move it` : `Drag across ${c.view === 'month' ? 'days' : 'days or hours'} to add an event · drag an event to move it, or its edge to resize`}</div>`;
  $('#cal-side').hidden = c.view !== 'month';
  $('.cal-wrap').classList.toggle('week', c.view === 'week');
  if (c.view === 'week') {
    const sc = $('#cw-scroll');
    if (scroll != null) sc.scrollTop = scroll;
    else { const first = c.events.map(norm).filter((n) => !isBar(n) && range.days.includes(n.sDay)).map((n) => minutesOf(n.s)); sc.scrollTop = Math.max(0, (Math.min(8 * 60, ...first) - 30) / 60 * CAL.HOUR_H); }
  }
  renderSide(t);
  if (c.pop) positionPop();
}

// Events as drawn: apply the in-progress drag preview.
function drawnEvents() {
  const c = calState(); const list = c.events.map(norm);
  const p = c.drag && c.drag.preview;
  if (!p) return list;
  return list.map((n) => (n.e.id === p.id ? { ...norm({ ...n.e, ...p.fields }), ghost: true } : n));
}

function layoutWeekLanes(days, items) {
  const ws = days[0]; const we = days[days.length - 1];
  const segs = items.filter((n) => n.sDay <= we && n.eDay >= ws).map((n) => {
    const a = n.sDay < ws ? ws : n.sDay; const b = n.eDay > we ? we : n.eDay;
    return { n, col: dayDiff(ws, a), span: dayDiff(a, b) + 1, contL: n.sDay < ws, contR: n.eDay > we };
  });
  segs.sort((x, y) => (isBar(y.n) - isBar(x.n)) || (x.col - y.col) || (y.span - x.span) || (x.n.s - y.n.s) || (x.n.e.id - y.n.e.id));
  const lanes = [];
  for (const sg of segs) {
    let l = 0;
    for (;; l++) { lanes[l] = lanes[l] || Array(days.length).fill(false); if (!lanes[l].slice(sg.col, sg.col + sg.span).some(Boolean)) break; }
    for (let i = sg.col; i < sg.col + sg.span; i++) lanes[l][i] = true;
    sg.lane = l;
  }
  return { segs, laneCount: lanes.length };
}
function laneItemHtml(sg, ncols, top, { showTimeDot = true } = {}) {
  const { n } = sg; const e = n.e; const bar = isBar(n);
  const left = `calc(${sg.col} / ${ncols} * 100% + 3px)`; const width = `calc(${sg.span} / ${ncols} * 100% - 6px)`;
  const time = !n.all && (!bar || !sg.contL) ? `<span class="tm">${fmtTShort(n.s)}</span>` : '';
  const ai = e.via_ai ? '<span class="ai-mark" title="Added or changed by AI">✦</span>' : '';
  if (bar || !showTimeDot) {
    return `<div class="ev bar ${sg.contL ? 'cl' : ''} ${sg.contR ? 'cr' : ''} ${n.ghost ? 'ghost' : ''}" data-ev="${e.id}" style="left:${left};width:${width};top:${top}px;--ev:${evColor(e)}" title="${esc(e.title)} · ${esc(evWhen(e))}">${ai}${time}<span class="t">${esc(e.title)}</span>${sg.contR ? '' : '<span class="rs" title="Drag to change the end"></span>'}</div>`;
  }
  return `<div class="ev tdot ${n.ghost ? 'ghost' : ''}" data-ev="${e.id}" style="left:${left};width:${width};top:${top}px;--ev:${evColor(e)}" title="${esc(e.title)} · ${esc(evWhen(e))}"><i></i>${time}<span class="t">${esc(e.title)}</span>${ai}</div>`;
}

function selRange() {
  const d = calState().drag;
  if (!d || d.kind !== 'select') return null;
  return d.a <= d.b ? [d.a, d.b] : [d.b, d.a];
}

function monthHtml(box) {
  const c = calState(); const weeks = monthWeeks(); const t0 = today(); const mon = c.anchor.getMonth();
  const avail = Math.max(300, box.clientHeight - 90);
  const rowH = Math.max(104, Math.floor(avail / weeks.length));
  const visLanes = Math.max(1, Math.floor((rowH - CAL.DAY_HEAD - 20) / CAL.LANE_H));
  const items = drawnEvents(); const sel = selRange();
  return `<div class="cm" id="cal-month">
    <div class="cm-dow">${DOW.map((d) => `<div>${d}</div>`).join('')}</div>
    ${weeks.map((days) => {
      const { segs } = layoutWeekLanes(days, items);
      const hidden = Array(7).fill(0);
      for (const sg of segs) if (sg.lane >= visLanes) for (let i = sg.col; i < sg.col + sg.span; i++) hidden[i]++;
      return `<div class="cm-week" style="height:${rowH}px">
        ${days.map((d, i) => `<div class="cm-cell ${parseDay(d).getMonth() !== mon ? 'other' : ''} ${d === t0 ? 'today' : ''} ${sel && d >= sel[0] && d <= sel[1] ? 'sel' : ''}" data-day="${d}" style="left:calc(${i} / 7 * 100%)"><span class="cm-num" data-c="goweek" data-day="${d}" title="Open this week">${parseDay(d).getDate() === 1 ? parseDay(d).toLocaleDateString([], { month: 'short' }) + ' ' : ''}${parseDay(d).getDate()}</span></div>`).join('')}
        ${segs.filter((sg) => sg.lane < visLanes).map((sg) => laneItemHtml(sg, 7, CAL.DAY_HEAD + sg.lane * CAL.LANE_H)).join('')}
        ${hidden.map((h, i) => (h ? `<button class="cm-more" data-c="daylist" data-day="${days[i]}" style="left:calc(${i} / 7 * 100% + 4px);top:${CAL.DAY_HEAD + visLanes * CAL.LANE_H}px">+${h} more</button>` : '')).join('')}
      </div>`;
    }).join('')}
  </div>`;
}

function layoutDayCols(list) {
  list.sort((a, b) => a.s - b.s || b.en - a.en);
  let cluster = []; let end = -Infinity;
  const flush = () => {
    const cols = [];
    for (const it of cluster) { let k = 0; while (cols[k] != null && cols[k] > it.s) k++; cols[k] = it.en; it.k = k; }
    for (const it of cluster) it.nk = cols.length;
    cluster = [];
  };
  for (const it of list) { if (cluster.length && it.s >= end) { flush(); end = -Infinity; } cluster.push(it); end = Math.max(end, it.en); }
  if (cluster.length) flush();
  return list;
}

function weekHtml() {
  const c = calState(); const days = weekDays(); const t0 = today();
  const items = drawnEvents(); const sel = selRange(); const d = c.drag;
  const { segs, laneCount } = layoutWeekLanes(days, items.filter(isBar));
  const maxLanes = 4; const shown = Math.min(laneCount, maxLanes);
  const hidden = Array(7).fill(0);
  for (const sg of segs) if (sg.lane >= maxLanes) for (let i = sg.col; i < sg.col + sg.span; i++) hidden[i]++;
  const adH = Math.max(30, shown * CAL.LANE_H + (hidden.some(Boolean) ? 18 : 0) + 6);
  const nowMin = minutesOf(Date.now());
  const cols = days.map((day) => {
    const dayStart = parseDay(day).getTime(); const dayEnd = parseDay(addDays(day, 1)).getTime();
    const evs = layoutDayCols(items.filter((n) => !isBar(n) && n.s < dayEnd && n.en > dayStart).map((n) => ({ ...n, s: Math.max(n.s, dayStart), en: Math.min(Math.max(n.en, n.s + 15 * 6e4), dayEnd) })));
    const blocks = evs.map((it) => {
      const e = it.e; const top = (it.s - dayStart) / 36e5 * CAL.HOUR_H; const h = Math.max(20, (it.en - it.s) / 36e5 * CAL.HOUR_H - 2);
      const short = h < 38;
      return `<div class="ev blk ${it.ghost ? 'ghost' : ''} ${short ? 'short' : ''}" data-ev="${e.id}" style="top:${top}px;height:${h}px;left:calc(${it.k} / ${it.nk} * 100% + 2px);width:calc(${1 / it.nk} * 100% - 4px);--ev:${evColor(e)}" title="${esc(e.title)} · ${esc(evWhen(e))}">
        <div class="t">${e.via_ai ? '<span class="ai-mark">✦</span>' : ''}${esc(e.title)}${short ? ` <span class="tm">${fmtTShort(Date.parse(e.start))}</span>` : ''}</div>
        ${short ? '' : `<div class="tm">${fmtTShort(Date.parse(e.start))} – ${fmtTShort(Date.parse(e.end))}${e.location ? ' · ' + esc(e.location) : ''}</div>`}
        <span class="rs" title="Drag to change the end"></span></div>`;
    }).join('');
    let selBlk = '';
    if (d && d.kind === 'tsel' && d.day === day) {
      const a = Math.min(d.a, d.b); const b = Math.max(d.a, d.b, a + CAL.SNAP);
      selBlk = `<div class="ev blk sel" style="top:${a / 60 * CAL.HOUR_H}px;height:${(b - a) / 60 * CAL.HOUR_H - 2}px;left:2px;width:calc(100% - 4px)"><div class="tm">${minLabel(a)} – ${minLabel(b)}</div></div>`;
    }
    return `<div class="cw-col ${day === t0 ? 'today' : ''}" data-tday="${day}">${blocks}${selBlk}${day === t0 ? `<div class="now-line" style="top:${nowMin / 60 * CAL.HOUR_H}px"></div>` : ''}</div>`;
  }).join('');
  return `<div class="cw" id="cal-week">
    <div class="cw-head"><div class="cw-gutter"></div>${days.map((day) => `<div class="cw-dh ${day === t0 ? 'today' : ''}"><span class="dn">${DOW[parseDay(day).getDay()]}</span><span class="dd">${parseDay(day).getDate()}</span></div>`).join('')}</div>
    <div class="cw-allday"><div class="cw-gutter"><span>all-day</span></div>
      <div class="cw-ad" style="height:${adH}px">
        ${days.map((day, i) => `<div class="cm-cell ad ${sel && day >= sel[0] && day <= sel[1] ? 'sel' : ''}" data-day="${day}" style="left:calc(${i} / 7 * 100%)"></div>`).join('')}
        ${segs.filter((sg) => sg.lane < maxLanes).map((sg) => laneItemHtml(sg, 7, 3 + sg.lane * CAL.LANE_H)).join('')}
        ${hidden.map((h, i) => (h ? `<button class="cm-more" data-c="daylist" data-day="${days[i]}" style="left:calc(${i} / 7 * 100% + 4px);top:${3 + maxLanes * CAL.LANE_H}px">+${h} more</button>` : '')).join('')}
      </div>
    </div>
    <div class="cw-scroll" id="cw-scroll">
      <div class="cw-grid" style="height:${24 * CAL.HOUR_H}px">
        <div class="cw-gutter">${Array.from({ length: 24 }, (_, h) => `<div class="hr" style="top:${h * CAL.HOUR_H}px">${h ? minLabel(h * 60).replace(':00', '') : ''}</div>`).join('')}</div>
        <div class="cw-cols" style="--hour:${CAL.HOUR_H}px">${cols}</div>
      </div>
    </div>
  </div>`;
}

function renderSide(t) {
  const side = $('#cal-side'); if (!side) return;
  const c = calState(); let last = '';
  side.innerHTML = `<h4>Coming up${t ? ` in #${esc(t.name)}` : ''}</h4>` + (c.upcoming.length ? c.upcoming.map((e) => {
    const d = e.all_day ? e.start_date : localDay(new Date(e.start));
    const head = d !== last ? `<div class="cal-up-day">${d === today() ? 'Today' : d === addDays(today(), 1) ? 'Tomorrow' : fmtDay(d)}</div>` : '';
    last = d;
    return `${head}<button class="cal-up" data-c="open" data-id="${e.id}" style="--ev:${evColor(e)}"><span class="t">${esc(e.title)}${e.via_ai ? ' <span class="ai-badge">✦ AI</span>' : ''}</span>
      <span class="meta">${eventTimeLabel(e)}${e.location ? ' · ' + esc(e.location) : ''}${!t && e.topic_name ? ' · #' + esc(e.topic_name) : ''}</span>
      ${e.attendees.length ? `<span class="who">${e.attendees.map((a) => avatar(a, 'xs')).join('')}</span>` : ''}</button>`;
  }).join('') : '<p class="muted small">Nothing in the next two weeks. Drag across days on the calendar to add something.</p>');
}

// ------------------------------------------------------------------ popovers
function closePop(keepSel = false) {
  const c = calState();
  $$('.cal-pop').forEach((p) => p.remove());
  c.pop = null;
  if (!keepSel && c.drag && (c.drag.kind === 'select' || c.drag.kind === 'tsel')) { c.drag = null; renderCalendar(); }
}
function openPop(html, x, y, cls) {
  closePop(true);
  const el = document.createElement('div');
  el.className = `cal-pop ${cls}`; el.innerHTML = html;
  document.body.appendChild(el);
  calState().pop = { el, x, y };
  positionPop();
  return el;
}
function positionPop() {
  const p = calState().pop; if (!p || !p.el.isConnected) return;
  const r = p.el.getBoundingClientRect(); const pad = 12;
  let x = p.x + 14; let y = p.y - 20;
  if (x + r.width > innerWidth - pad) x = p.x - r.width - 14;
  x = Math.max(pad, Math.min(x, innerWidth - r.width - pad));
  y = Math.max(pad, Math.min(y, innerHeight - r.height - pad));
  p.el.style.left = `${x}px`; p.el.style.top = `${y}px`;
}

function quickCreate(sel, x, y) {
  const c = calState(); const t = currentTopic();
  const when = sel.allDay
    ? (sel.sDay === sel.eDay ? `${fmtDay(sel.sDay, { weekday: 'long', month: 'long', day: 'numeric' })}` : `${fmtDay(sel.sDay)} – ${fmtDay(sel.eDay)}`) + ' · All day'
    : `${fmtDay(sel.day, { weekday: 'long', month: 'long', day: 'numeric' })} · ${minLabel(sel.a)} – ${minLabel(sel.b)}`;
  const el = openPop(`<form class="qc">
      <input name="title" placeholder="Add a title" autocomplete="off" maxlength="200">
      <div class="qc-when">🗓 ${esc(when)}</div>
      <select name="topic"><option value="">No topic</option>${S.topics.filter((x) => !x.archived).map((x) => `<option value="${x.id}" ${t && x.id === t.id ? 'selected' : ''}>#${esc(x.name)}</option>`).join('')}</select>
      <div class="qc-actions"><button type="button" class="btn ghost sm" data-more>More options</button><button class="btn primary sm">Save</button></div>
    </form>`, x, y, 'qc-pop');
  const f = $('form', el);
  const payload = () => sel.allDay
    ? { title: f.title.value.trim() || 'Untitled', all_day: true, start: sel.sDay, end: sel.eDay, topic: f.topic.value || null, attendees: [S.me.id] }
    : { title: f.title.value.trim() || 'Untitled', all_day: false, start: new Date(atMinutes(sel.day, sel.a)).toISOString(), end: new Date(atMinutes(sel.day, sel.b)).toISOString(), topic: f.topic.value || null, attendees: [S.me.id] };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const body = payload();
    closePop();
    try {
      const { event } = await api('POST', '/api/calendar', body);
      if (!c.events.some((x) => x.id === event.id)) c.events.push(event);
      renderCalendar(); flashEvent(event.id); reloadCalendar();
    } catch (err) { fail(err); }
  };
  $('[data-more]', el).onclick = () => {
    const b = payload(); closePop();
    eventModal(null, { title: f.title.value.trim(), all_day: b.all_day, start: b.start, end: b.end, topic_id: b.topic ? Number(b.topic) : null });
  };
  f.title.focus();
}

function eventPop(e, x, y) {
  const loc = e.location ? (/^https?:\/\//i.test(e.location) ? `<a href="${esc(e.location)}" target="_blank" rel="noopener">${esc(e.location.replace(/^https?:\/\//, '').slice(0, 60))}</a>` : esc(e.location)) : '';
  const el = openPop(`
    <div class="ep-head"><span class="ep-sw" style="background:${evColor(e)}"></span>
      <div class="ep-main"><div class="ep-title">${esc(e.title)}</div><div class="ep-when">${esc(evWhen(e))}</div></div>
      <button class="icon-btn" data-x title="Close">✕</button></div>
    ${loc ? `<div class="ep-row"><span>📍</span><div>${loc}</div></div>` : ''}
    ${e.topic_name ? `<div class="ep-row"><span>#</span><div><a href="${topicHref({ name: e.topic_name }, 'calendar')}">${esc(e.topic_name)}</a></div></div>` : ''}
    ${e.attendees.length ? `<div class="ep-row"><span>👥</span><div class="ep-people">${e.attendees.map((a) => `<span>${avatar(a, 'xs')}${esc(a.name)}</span>`).join('')}</div></div>` : ''}
    ${e.description ? `<div class="ep-row"><span>≡</span><div class="ep-notes">${esc(e.description.slice(0, 600))}</div></div>` : ''}
    <div class="ep-meta">${e.via_ai ? '<span class="ai-badge">✦ AI</span> ' : ''}Added by ${esc(e.created_by || 'someone')}${e.updated_by && e.updated_by !== e.created_by ? ` · edited by ${esc(e.updated_by)}` : ''} · ${ago(e.updated_at)}</div>
    <div class="ep-actions"><button class="btn sm danger" data-del>Delete</button><span class="spacer"></span><button class="btn sm" data-dup title="Duplicate to the next day">Duplicate</button><button class="btn primary sm" data-edit>Edit</button></div>`, x, y, 'ep-pop');
  $('[data-x]', el).onclick = () => closePop();
  $('[data-edit]', el).onclick = () => { closePop(); eventModal(e); };
  $('[data-del]', el).onclick = () => { closePop(); deleteEvent(e); };
  $('[data-dup]', el).onclick = async () => {
    closePop();
    const n = norm(e);
    const body = { title: e.title, all_day: e.all_day, location: e.location, description: e.description, topic: e.topic_id || null, attendees: e.attendees.map((a) => a.id),
      start: e.all_day ? addDays(n.sDay, 1) : new Date(shiftDays(n.s, 1)).toISOString(), end: e.all_day ? addDays(n.eDay, 1) : new Date(shiftDays(n.en, 1)).toISOString() };
    try { const { event } = await api('POST', '/api/calendar', body); calState().events.push(event); renderCalendar(); flashEvent(event.id); toast('Duplicated to the next day'); } catch (err) { fail(err); }
  };
}

function dayListPop(day, x, y) {
  const list = calState().events.map(norm).filter((n) => n.sDay <= day && n.eDay >= day).sort((a, b) => (b.all - a.all) || a.s - b.s);
  const el = openPop(`<div class="ep-head"><div class="ep-main"><div class="ep-title">${esc(fmtDay(day, { weekday: 'long', month: 'long', day: 'numeric' }))}</div></div><button class="icon-btn" data-x>✕</button></div>
    <div class="dl">${list.map((n) => `<button class="dl-item" data-id="${n.e.id}" style="--ev:${evColor(n.e)}"><i></i><span class="tm">${n.all ? 'All day' : fmtTShort(n.s)}</span><span class="t">${esc(n.e.title)}</span></button>`).join('')}</div>
    <div class="ep-actions"><span class="spacer"></span><button class="btn sm" data-add>＋ Add event</button></div>`, x, y, 'ep-pop');
  $('[data-x]', el).onclick = () => closePop();
  $('[data-add]', el).onclick = () => { const r = el.getBoundingClientRect(); closePop(); quickCreate({ allDay: true, sDay: day, eDay: day }, r.left, r.top + 20); };
  for (const b of $$('.dl-item', el)) b.onclick = () => { const ev = findEvent(b.dataset.id); if (ev) eventPop(ev, x, y); };
}

function flashEvent(id) { requestAnimationFrame(() => $$(`[data-ev="${id}"]`).forEach((n) => n.classList.add('flash'))); }
function findEvent(id) { id = Number(id); const c = calState(); return c.events.find((e) => e.id === id) || c.upcoming.find((e) => e.id === id); }

async function deleteEvent(e) {
  const c = calState();
  c.events = c.events.filter((x) => x.id !== e.id); c.upcoming = c.upcoming.filter((x) => x.id !== e.id);
  renderCalendar();
  try {
    await api('DELETE', `/api/calendar/${e.id}`);
    toast(`Deleted “${e.title}”`, { action: 'Undo', onAction: async () => {
      const body = { title: e.title, all_day: e.all_day, location: e.location, description: e.description, topic: e.topic_id || null, attendees: e.attendees.map((a) => a.id), start: e.all_day ? e.start_date : e.start, end: e.all_day ? e.end_date : e.end };
      try { const { event } = await api('POST', '/api/calendar', body); c.events.push(event); renderCalendar(); flashEvent(event.id); reloadCalendar(); } catch (err) { fail(err); }
    } });
  } catch (err) { fail(err); reloadCalendar(); }
}

// Change an event's times right away, save, and offer Undo.
async function moveEvent(e, fields, label) {
  const c = calState(); const before = { start: e.all_day ? e.start_date : e.start, end: e.all_day ? e.end_date : e.end, all_day: e.all_day };
  Object.assign(e, fields.local);
  renderCalendar();
  try {
    const { event } = await api('PATCH', `/api/calendar/${e.id}`, fields.api);
    Object.assign(e, event); renderCalendar();
    toast(label, { action: 'Undo', onAction: async () => {
      try { const r = await api('PATCH', `/api/calendar/${e.id}`, before); Object.assign(e, r.event); renderCalendar(); flashEvent(e.id); } catch (err) { fail(err); }
    } });
  } catch (err) { fail(err); reloadCalendar.now(); }
  void c;
}
// Local + API fields for an event placed at new start/end (all-day: day strings; timed: ms).
function placement(e, s, en) {
  if (e.all_day) return { local: { start_date: s, end_date: en }, api: { start: s, end: en, all_day: true } };
  const si = new Date(s).toISOString(); const ei = new Date(en).toISOString();
  return { local: { start: si, end: ei }, api: { start: si, end: ei } };
}

// ------------------------------------------------------------------ full editor
function eventModal(ev = null, pre = {}) {
  const now = new Date(); now.setMinutes(0, 0, 0); now.setHours(now.getHours() + 1);
  const allDay = ev ? ev.all_day : pre.all_day != null ? pre.all_day : false;
  let sd, ed, st, et;
  if (ev) { const n = norm(ev); sd = n.sDay; ed = n.eDay; st = ev.all_day ? localTime(now) : localTime(new Date(n.s)); et = ev.all_day ? localTime(new Date(now.getTime() + 36e5)) : localTime(new Date(n.en)); }
  else if (pre.start) {
    if (pre.all_day) { sd = pre.start; ed = pre.end; st = localTime(now); et = localTime(new Date(now.getTime() + 36e5)); }
    else { const s = new Date(pre.start); const e2 = new Date(pre.end); sd = localDay(s); ed = localDay(e2); st = localTime(s); et = localTime(e2); }
  } else { sd = ed = localDay(now); st = localTime(now); et = localTime(new Date(now.getTime() + 36e5)); }
  const going = new Set(ev ? ev.attendees.map((a) => a.id) : [S.me.id]);
  const topicId = ev ? ev.topic_id : pre.topic_id !== undefined ? pre.topic_id : S.route.topicId;
  const m = openModal(`
    <h3>${ev ? 'Edit event' : 'New event'} ${ev && ev.via_ai ? '<span class="ai-badge" title="Created or last changed by an AI assistant">✦ AI</span>' : ''}</h3>
    <input name="title" class="em-title" maxlength="200" required placeholder="Add a title">
    <div class="em-when">
      <div class="row cal-when">
        <label>Starts<input type="date" name="sd" value="${sd}" required></label>
        <label class="timed">&nbsp;<input type="time" name="st" value="${st}" step="900"></label>
        <label>Ends<input type="date" name="ed" value="${ed}" required></label>
        <label class="timed">&nbsp;<input type="time" name="et" value="${et}" step="900"></label>
      </div>
      <label class="check"><input type="checkbox" name="allday" ${allDay ? 'checked' : ''}> All day</label>
    </div>
    <div class="row">
      <label style="flex:1">Location or link<input name="location" maxlength="300" placeholder="Zoom link, room, address…"></label>
      <label style="flex:1">Topic<select name="topic"><option value="">No topic</option>${S.topics.map((t) => `<option value="${t.id}" ${t.id === topicId ? 'selected' : ''}>#${esc(t.name)}</option>`).join('')}</select></label>
    </div>
    <div><div class="small" style="margin-bottom:6px;color:var(--muted);font-weight:500">Who's going</div><div class="cal-people">${S.users.map((u) => `<label class="person"><input type="checkbox" name="who" value="${u.id}" ${going.has(u.id) ? 'checked' : ''}>${avatar(u, 'xs')}${esc(u.name)}</label>`).join('')}</div></div>
    <label>Notes<textarea name="description" maxlength="5000" placeholder="Agenda, prep, links…"></textarea></label>
    ${ev ? `<div class="muted small">Added by ${esc(ev.created_by || 'someone')}${ev.updated_by && ev.updated_by !== ev.created_by ? ` · last edited by ${esc(ev.updated_by)}` : ''} · ${ago(ev.updated_at)}</div>` : ''}
    <div class="actions">${ev ? '<button type="button" class="btn danger left" data-del>Delete</button>' : ''}<button type="button" class="btn" data-close>Cancel</button><button class="btn primary">${ev ? 'Save' : 'Add event'}</button></div>`, { form: true });
  m.title.value = ev ? ev.title : pre.title || ''; m.location.value = ev ? ev.location : ''; m.description.value = ev ? ev.description : '';
  const sync = () => $$('.timed', m).forEach((el) => { el.hidden = m.allday.checked; });
  m.allday.onchange = sync; sync();
  // Keep the duration when the start moves, like other calendars do.
  let lastStart = new Date(`${m.sd.value}T${m.st.value || '00:00'}`).getTime();
  const keepDuration = () => {
    const ns = new Date(`${m.sd.value}T${m.st.value || '00:00'}`).getTime();
    const ne = new Date(`${m.ed.value}T${m.et.value || '00:00'}`).getTime();
    if (!Number.isNaN(ns) && !Number.isNaN(ne) && !Number.isNaN(lastStart)) { const n2 = new Date(ne + (ns - lastStart)); m.ed.value = localDay(n2); m.et.value = localTime(n2); }
    lastStart = ns;
  };
  m.sd.onchange = keepDuration; m.st.onchange = keepDuration;
  m.onsubmit = async (e) => {
    e.preventDefault();
    const all = m.allday.checked;
    const s = all ? m.sd.value : new Date(`${m.sd.value}T${m.st.value || '09:00'}`).toISOString();
    let en = all ? m.ed.value : new Date(`${m.ed.value}T${m.et.value || '10:00'}`).toISOString();
    if (all && en < s) en = s;
    if (!all && Date.parse(en) <= Date.parse(s)) return toast('The event has to end after it starts');
    const payload = { title: m.title.value, all_day: all, location: m.location.value, description: m.description.value, topic: m.topic.value || null, attendees: $$('input[name=who]:checked', m).map((x) => Number(x.value)), start: s, end: en };
    try {
      const r = ev ? await api('PATCH', `/api/calendar/${ev.id}`, payload) : await api('POST', '/api/calendar', payload);
      closeModal(); toast(ev ? 'Event saved' : 'Event added');
      const c = calState(); const i = c.events.findIndex((x) => x.id === r.event.id);
      if (i >= 0) c.events[i] = r.event; else c.events.push(r.event);
      renderCalendar(); flashEvent(r.event.id); reloadCalendar();
    } catch (err) { fail(err); }
  };
  const del = $('[data-del]', m);
  if (del) del.onclick = () => { closeModal(); deleteEvent(ev); };
  if (!ev) m.title.focus();
}

// ------------------------------------------------------------------ navigation
function calNav(d) {
  const c = calState(); const a = c.anchor;
  if (d === 0) { const n = new Date(); c.anchor = new Date(n.getFullYear(), n.getMonth(), n.getDate()); }
  else if (c.view === 'month') c.anchor = new Date(a.getFullYear(), a.getMonth() + d, 1);
  else c.anchor = new Date(a.getFullYear(), a.getMonth(), a.getDate() + 7 * d);
  closePop(); renderCalendar(); reloadCalendar.now().catch(fail);
}
function calView(v) {
  const c = calState(); if (c.view === v) return;
  if (v === 'week' && c.view === 'month') {
    const n = new Date();
    if (n.getMonth() !== c.anchor.getMonth() || n.getFullYear() !== c.anchor.getFullYear()) c.anchor = new Date(c.anchor.getFullYear(), c.anchor.getMonth(), 1);
    else c.anchor = new Date(n.getFullYear(), n.getMonth(), n.getDate());
  }
  c.view = v; localStorage.setItem('loft_cal_view', v);
  closePop(); renderCalendar(); reloadCalendar.now().catch(fail);
}

// ------------------------------------------------------------------ pointer: select, move, resize
const hit = (x, y, sel) => { for (const el of document.elementsFromPoint(x, y)) { const m = el.closest(sel); if (m) return m; } return null; };
const dayAt = (x, y) => { const el = hit(x, y, '[data-day]'); return el ? el.dataset.day : null; };
function timeAt(x, y, lockDay) {
  const col = lockDay ? $(`.cw-col[data-tday="${lockDay}"]`) : hit(x, y, '.cw-col');
  if (!col) return null;
  const r = col.getBoundingClientRect();
  const min = Math.round(((y - r.top) / CAL.HOUR_H * 60) / CAL.SNAP) * CAL.SNAP;
  return { day: col.dataset.tday, min: Math.max(0, Math.min(24 * 60, min)) };
}

// Touch: a tap adds an event (or opens one), scrolling just scrolls, and press-and-hold lifts an event to move it.
let tp = null;
const buzz = (k) => { if (window.haptic) window.haptic(k); };
function touchDown(e) {
  if (tp) clearTimeout(tp.timer);
  const evEl = e.target.closest('[data-ev]');
  tp = { x: e.clientX, y: e.clientY, t: Date.now(), evEl, armed: false, pid: e.pointerId };
  if (!evEl) return;
  tp.timer = setTimeout(() => {
    const ev = findEvent(evEl.dataset.ev); if (!tp || !ev) return;
    const c = calState(); const timed = !!evEl.closest('.cw-col');
    const p = timed ? timeAt(tp.x, tp.y) : null; if (timed && !p) return;
    tp.armed = true; buzz('medium');
    // The calendar redraws while you drag, which replaces the touched element; pin the finger to the page so events keep coming.
    try { document.documentElement.setPointerCapture(tp.pid); } catch {}
    c.drag = { kind: 'move', timed, id: ev.id, ev, x0: tp.x, y0: tp.y, moved: false, day0: timed ? p.day : dayAt(tp.x, tp.y), min0: timed ? p.min : 0 };
  }, 420);
}
function touchTap(t, e) {
  const c = calState();
  if (t.evEl) { const ev = findEvent(t.evEl.dataset.ev); if (ev) { buzz('light'); eventPop(ev, e.clientX, e.clientY); } return; }
  if (e.target.closest('.cw-col')) {
    const p = timeAt(e.clientX, e.clientY); if (!p) return;
    const a = Math.floor(Math.min(p.min, 24 * 60 - CAL.SNAP) / 30) * 30, b = Math.min(24 * 60, a + 60);
    c.drag = { kind: 'tsel', day: p.day, a, b, x0: e.clientX, y0: e.clientY, moved: false, finished: true };
    renderCalendar(); buzz('light'); return quickCreate({ allDay: false, day: p.day, a, b }, e.clientX, e.clientY);
  }
  const d = dayAt(e.clientX, e.clientY); if (!d) return;
  c.drag = { kind: 'select', a: d, b: d, x0: e.clientX, y0: e.clientY, moved: false, finished: true };
  renderCalendar(); buzz('light'); quickCreate({ allDay: true, sDay: d, eDay: d }, e.clientX, e.clientY);
}
document.addEventListener('touchmove', (e) => { if (tp && tp.armed) e.preventDefault(); }, { passive: false });
document.addEventListener('pointercancel', () => {
  if (tp) { clearTimeout(tp.timer); tp = null; }
  const c = S.cal; if (c && c.drag && !c.drag.finished && c.drag.kind === 'move') { c.drag = null; document.body.classList.remove('cal-dragging'); renderCalendar(); }
});

document.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || S.route.tab !== 'calendar') return;
  const c = calState();
  if (c.pop && !e.target.closest('.cal-pop')) { closePop(); if (!e.target.closest('#cal-main')) return; }
  if (!e.target.closest('#cal-month, #cal-week') || e.target.closest('[data-c], .cm-more')) return;
  if (e.pointerType === 'touch') return touchDown(e);
  const evEl = e.target.closest('[data-ev]');
  const inGrid = e.target.closest('.cw-col');
  if (evEl) {
    const ev = findEvent(evEl.dataset.ev); if (!ev) return;
    const resize = !!e.target.closest('.rs');
    const timed = !!inGrid;
    c.drag = { kind: resize ? 'resize' : 'move', timed, id: ev.id, ev, x0: e.clientX, y0: e.clientY, moved: false,
      day0: timed ? timeAt(e.clientX, e.clientY).day : dayAt(e.clientX, e.clientY), min0: timed ? timeAt(e.clientX, e.clientY).min : 0 };
  } else if (inGrid) {
    const p = timeAt(e.clientX, e.clientY); if (!p) return;
    const a = Math.min(p.min, 24 * 60 - CAL.SNAP) - (p.min % 30 === 0 ? 0 : 0);
    c.drag = { kind: 'tsel', day: p.day, a: Math.floor(a / 30) * 30, b: Math.floor(a / 30) * 30, x0: e.clientX, y0: e.clientY, moved: false };
    renderCalendar();
  } else {
    const d = dayAt(e.clientX, e.clientY); if (!d) return;
    c.drag = { kind: 'select', a: d, b: d, x0: e.clientX, y0: e.clientY, moved: false };
    renderCalendar();
  }
  e.preventDefault();
});

document.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch' && tp && !tp.armed) { if (Math.hypot(e.clientX - tp.x, e.clientY - tp.y) > 8) { clearTimeout(tp.timer); tp = null; } return; }
  const c = S.cal; const d = c && c.drag; if (!d || d.finished) return;
  if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 4) return;
  d.moved = true;
  document.body.classList.add('cal-dragging');
  if (d.kind === 'select') {
    const day = dayAt(e.clientX, e.clientY);
    if (day && day !== d.b) { d.b = day; renderCalendar(); }
  } else if (d.kind === 'tsel') {
    const p = timeAt(e.clientX, e.clientY, d.day);
    if (p && p.min !== d.b) { d.b = p.min; renderCalendar(); }
  } else {
    const n = norm(d.ev); let fields;
    if (d.timed) {
      const p = timeAt(e.clientX, e.clientY, d.kind === 'resize' ? d.day0 : null); if (!p) return;
      const dMin = p.min - d.min0; const dDay = dayDiff(d.day0, p.day);
      if (d.kind === 'move') { const s = shiftDays(n.s, dDay) + dMin * 6e4; fields = { start: new Date(s).toISOString(), end: new Date(s + (n.en - n.s)).toISOString() }; }
      else { const en = Math.max(n.s + CAL.SNAP * 6e4, n.en + dMin * 6e4); fields = { start: d.ev.start, end: new Date(en).toISOString() }; }
    } else {
      const day = dayAt(e.clientX, e.clientY); if (!day) return;
      const dd = dayDiff(d.day0, day);
      if (n.all) fields = d.kind === 'move' ? { start_date: addDays(n.sDay, dd), end_date: addDays(n.eDay, dd) } : { start_date: n.sDay, end_date: addDays(n.eDay, dd) < n.sDay ? n.sDay : addDays(n.eDay, dd) };
      else if (d.kind === 'move') fields = { start: new Date(shiftDays(n.s, dd)).toISOString(), end: new Date(shiftDays(n.en, dd)).toISOString() };
      else { const en = shiftDays(n.en, dd); fields = { start: d.ev.start, end: new Date(Math.max(en, n.s + CAL.SNAP * 6e4)).toISOString() }; }
    }
    const key = JSON.stringify(fields);
    if (!d.preview || d.previewKey !== key) { d.preview = { id: d.id, fields }; d.previewKey = key; renderCalendar(); }
  }
});

document.addEventListener('pointerup', (e) => {
  if (e.pointerType === 'touch' && tp) {
    const t = tp; tp = null; clearTimeout(t.timer);
    if (!t.armed) { if (Math.hypot(e.clientX - t.x, e.clientY - t.y) < 10 && Date.now() - t.t < 500 && S.route.tab === 'calendar') touchTap(t, e); return; }
  }
  const c = S.cal; const d = c && c.drag; if (!d || d.finished) return;
  // The highlighted selection stays while its popover is open, but this gesture is over. Without this,
  // clicking Save in the popover counted as a new drag, rebuilt the popover and lost the click.
  d.finished = true;
  document.body.classList.remove('cal-dragging');
  if (d.kind === 'select') {
    const [a, b] = d.a <= d.b ? [d.a, d.b] : [d.b, d.a];
    quickCreate({ allDay: true, sDay: a, eDay: b }, e.clientX, e.clientY);
  } else if (d.kind === 'tsel') {
    let a = Math.min(d.a, d.b); let b = Math.max(d.a, d.b);
    if (!d.moved || b - a < CAL.SNAP) b = Math.min(24 * 60, a + 60);
    d.a = a; d.b = b; renderCalendar();
    quickCreate({ allDay: false, day: d.day, a, b }, e.clientX, e.clientY);
  } else {
    c.drag = null;
    if (!d.moved || !d.preview) { if (c.pendingRender) { c.pendingRender = false; renderCalendar(); } return eventPop(d.ev, e.clientX, e.clientY); }
    const f = d.preview.fields; const ev = d.ev;
    const n2 = norm({ ...ev, ...f });
    const label = d.kind === 'resize' ? `Now ends ${n2.all ? fmtDay(n2.eDay) : `${fmtDay(n2.eDay)}, ${fmtT(n2.en)}`}` : `Moved to ${fmtDay(n2.sDay)}${n2.all ? '' : `, ${fmtT(n2.s)}`}`;
    moveEvent(ev, ev.all_day ? placement(ev, f.start_date, f.end_date) : placement(ev, Date.parse(f.start), Date.parse(f.end)), label);
    c.pendingRender = false;
  }
});

// ------------------------------------------------------------------ clicks & keys
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-c]'); if (!el) return;
  const a = el.dataset.c;
  if (a === 'nav') return calNav(Number(el.dataset.d));
  if (a === 'view') return calView(el.dataset.v);
  if (a === 'new') return eventModal();
  if (a === 'daylist') return dayListPop(el.dataset.day, e.clientX, e.clientY);
  if (a === 'goweek') { const c = calState(); c.anchor = parseDay(el.dataset.day); c.view = 'month'; return calView('week'); }
  if (a === 'open') { const ev = findEvent(el.dataset.id); if (ev) eventPop(ev, e.clientX, e.clientY); return; }
  if (a === 'ai') {
    const t = currentTopic();
    const p = `Using Loft, look at ${t ? `#${t.name}` : 'our team calendar'} for the next two weeks. Schedule anything we agreed in chat that isn't on the calendar yet, and flag clashes.`;
    navigator.clipboard.writeText(p).catch(() => {});
    toast('Prompt copied. Paste it into Claude.');
  }
});
document.addEventListener('keydown', (e) => {
  if (S.route.tab !== 'calendar' || !S.cal) return;
  if (e.key === 'Escape' && (S.cal.pop || S.cal.drag)) { S.cal.drag = null; closePop(); renderCalendar(); return; }
  if (e.target.closest('input, textarea, select, [contenteditable]') || $('#modal-root').innerHTML || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 't') calNav(0);
  else if (e.key === 'ArrowLeft' || k === 'j') calNav(-1);
  else if (e.key === 'ArrowRight' || k === 'k') calNav(1);
  else if (k === 'm') calView('month');
  else if (k === 'w') calView('week');
  else if (k === 'n') { e.preventDefault(); eventModal(); }
});
window.addEventListener('resize', debounce(() => { if (S.route && S.route.tab === 'calendar' && S.cal && !S.cal.drag) renderCalendar(); }, 120));
setInterval(() => { if (S.route && S.route.tab === 'calendar' && S.cal && S.cal.view === 'week' && !S.cal.drag) { const l = $('.now-line'); if (l) l.style.top = `${minutesOf(Date.now()) / 60 * CAL.HOUR_H}px`; } }, 60_000);
