/* Living messages: small live cards an AI built, each in a sealed frame. Uses app.js globals.
   The frame can only send the few requests handled at the bottom; the server decides what is saved. */
const liveSizes = new Map(), liveLatest = new Map(); // card -> its height; message id -> newest saved values we were told about
const LIVE_TRY = 'loft_live_try';
const liveTries = (fn) => { let t = {}; try { t = JSON.parse(localStorage.getItem(LIVE_TRY)) || {}; } catch { /* first one */ } if (fn) { fn(t); localStorage.setItem(LIVE_TRY, JSON.stringify(t)); } return t; };
function liveHtml(m) {
  const l = m.live; if (!l) return '';
  const card = `${m.id}.${l.v}`;
  return `<div class="live" data-live="${card}" data-id="${m.id}" data-src="${esc(l.url)}?v=${l.v}" data-title="${esc(l.title)}"><div class="live-box" style="height:${l.height || liveSizes.get(card) || 180}px"></div></div>`;
}
// Puts new HTML in a message list without restarting the cards already running in it (moving a frame reloads it).
function drawList(box, html) {
  const t = document.createElement('template'); t.innerHTML = html;
  keepLive(box, t.content);
  for (const el of $$('.live:not([data-on])', box)) { el.dataset.on = ''; liveSeen.observe(el); }
  liveNext();
}
const liveIn = (n) => (n.nodeType !== 1 ? null : n.dataset.live || (n.querySelector('.live') || { dataset: {} }).dataset.live || null);
function keepLive(old, next) {
  const want = new Set([...next.childNodes].map(liveIn).filter(Boolean)), have = new Map();
  for (const n of [...old.childNodes]) { const k = liveIn(n); if (k && want.has(k) && !have.has(k)) have.set(k, n); else n.remove(); }
  let at = old.firstChild;
  for (const n of [...next.childNodes]) {
    const mine = have.get(liveIn(n));
    if (!mine || mine !== at) { old.insertBefore(n, at); continue; }
    if (!mine.dataset.live) {
      for (const a of [...mine.attributes]) if (!n.hasAttribute(a.name)) mine.removeAttribute(a.name);
      for (const a of n.attributes) mine.setAttribute(a.name, a.value);
      keepLive(mine, n);
    }
    at = mine.nextSibling;
  }
  while (at) { const n = at.nextSibling; at.remove(); at = n; }
}
// Cards start when they first come into view, one after another. If one locks up, we know which one it was: it is noted
// before it starts and crossed off once it runs, so it doesn't get to freeze Loft again next time.
const liveQueue = []; let liveNow = null, liveWait = false;
const liveSeen = new IntersectionObserver((all) => { for (const e of all) if (e.isIntersecting) { liveSeen.unobserve(e.target); liveQueue.push(e.target); } liveNext(); });
function liveNext() {
  if (liveWait) return;
  if (liveNow && !liveNow.f.isConnected) liveStarted(liveNow); // you left before it was ready
  let el; while (!liveNow && (el = liveQueue.shift())) if (el.isConnected) startLive(el);
}
function liveStarted(now) {
  if (liveNow !== now) return;
  liveNow = null; clearTimeout(now.timer); liveTries((t) => { delete t[now.card]; }); liveNext();
}
const liveHeldBack = (el) => { $('.live-box', el).innerHTML = '<div class="live-note"><span>This card didn’t finish opening.</span><button class="btn sm" data-action="live-open">Try it anyway</button></div>'; };
function startLive(el) {
  const card = el.dataset.live;
  const tried = liveTries()[card], opened = performance.timeOrigin; // closing Loft just as a card starts, and coming right back, is not a freeze
  if (tried && (tried > opened || opened - tried > 3000) && !el.anyway) return liveHeldBack(el);
  liveTries((t) => { t[card] = Date.now(); });
  const f = document.createElement('iframe'), now = liveNow = { card, f };
  f.setAttribute('sandbox', 'allow-scripts allow-forms'); f.title = el.dataset.title;
  f.src = `${el.dataset.src}#${encodeURIComponent(JSON.stringify({ me: S.me.id, theme: liveTheme() }))}`;
  $('.live-box', el).replaceChildren(f);
  now.watch = () => { clearTimeout(now.timer); now.timer = setTimeout(() => { if (liveNow === now) liveStuck(el); }, 8000); };
  now.watch();
}
// Where a frozen card doesn't freeze Loft itself, it does freeze the other cards, since they share one process. That process
// only ends some 10 seconds after its last card is taken out. Then the card gets a second go, alone, before it is blamed,
// and the others start again.
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
async function liveStuck(el) {
  const { f, card } = liveNow; liveNow = null; liveWait = true;
  const others = liveFrames().filter((o) => o !== f); for (const o of others) { o.answered = false; liveSend(o, { t: 'ping' }); }
  await pause(1500);
  const lost = others.filter((o) => !o.answered).map((o) => o.closest('.live')).filter(Boolean);
  const frozen = !others.length || lost.length > 0, retry = frozen && !el.again;
  if (!frozen || retry) liveTries((t) => { delete t[card]; }); // only slow, or not sure yet
  if (retry) { el.again = true; lost.unshift(el); } else liveHeldBack(el);
  for (const c of lost) $('.live-box', c).innerHTML = '<div class="live-note"><span>Starting again…</span></div>';
  if (frozen) await pause(11000);
  liveWait = false; liveQueue.unshift(...lost); liveNext();
}
const liveLeave = () => { if (liveNow) liveTries((t) => { delete t[liveNow.card]; }); }; // you left while a card was loading: not a freeze
addEventListener('pagehide', liveLeave);
document.addEventListener('visibilitychange', () => { if (document.hidden) liveLeave(); if (liveNow) liveNow.watch(); });
function liveTheme() {
  const css = getComputedStyle(document.documentElement), v = (n) => css.getPropertyValue(n).trim();
  const [r, g, b] = (v('--bg').match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i) || [0, 'ff', 'ff', 'ff']).slice(1).map((x) => parseInt(x, 16));
  return { dark: r * 0.3 + g * 0.59 + b * 0.11 < 128, vars: { bg: v('--bg'), soft: v('--bg-soft'), line: v('--line'), text: v('--text'), muted: v('--muted'), accent: v('--accent'), 'accent-soft': v('--accent-soft'), 'accent-text': v('--accent-text') } };
}
const liveFrames = (id) => $$(`.live${id ? `[data-id="${id}"]` : ''} iframe`);
const liveSend = (f, m) => f.contentWindow && f.contentWindow.postMessage({ loft: m }, '*'); // '*' because a sealed frame has no address of its own
new MutationObserver(() => { const theme = liveTheme(); for (const f of liveFrames()) liveSend(f, { t: 'theme', theme }); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
function liveChanged(ev) { liveLatest.set(ev.id, ev); for (const f of liveFrames(ev.id)) liveSend(f, { t: 'state', seq: ev.seq, state: ev.state, everyone: ev.everyone }); }
// After a dropped connection: ask again, since changes may have been missed.
function liveResync() { for (const id of new Set(liveFrames().map((f) => f.closest('.live').dataset.id))) api('GET', `/api/messages/${id}/live`).then(liveChanged).catch(() => {}); livePoke(); }

// The chat opened at one message (the "New" line, or a link to it): cards that fill in around it don't push it away,
// until you scroll yourself.
function holdAt(sel) { const list = $(sel) && $(sel).closest('.messages'); if (list) list.hold = { sel, until: Date.now() + 5000 }; }
const held = (list) => (list.hold && Date.now() < list.hold.until ? $(list.hold.sel) : null);
for (const ev of ['wheel', 'touchstart', 'pointerdown', 'keydown']) document.addEventListener(ev, () => { for (const l of $$('.messages')) l.hold = null; }, { capture: true, passive: true });

// Live Loft data for the cards that ask for it: only what everyone in the workspace can already see.
let liveData = null;
function getLiveData() {
  return liveData ||= (async () => {
    const day = 864e5, iso = (t) => new Date(t).toISOString();
    const [u, t, i, c] = await Promise.all([api('GET', '/api/users'), api('GET', '/api/topics'), api('GET', '/api/ideas'), api('GET', `/api/calendar?from=${iso(Date.now() - day)}&to=${iso(Date.now() + 60 * day)}`)]);
    return {
      people: u.users.map((p) => ({ id: p.id, name: p.name, color: p.color, online: u.online.includes(p.id), status: p.status ? `${p.status.emoji || ''} ${p.status.text || ''}`.trim() : '' })),
      topics: t.topics.filter((x) => !x.archived).map((x) => ({ name: x.name, messages: x.message_count, notes: x.note_count, openIdeas: x.open_ideas, lastActivity: x.last_activity })),
      ideas: i.ideas.map((x) => ({ id: x.id, title: x.title, status: x.status, topic: x.topic_name || null, assignees: (x.assignees || []).map((a) => a.name) })),
      events: c.events.map((x) => ({ id: x.id, title: x.title, start: x.start, end: x.end, allDay: !!x.all_day, topic: x.topic_name || null })),
    };
  })().catch((e) => { liveData = null; throw e; });
}
const giveLiveData = (f) => getLiveData().then((data) => liveSend(f, { t: 'data', data })).catch(() => {});
const livePoke = debounce(() => { liveData = null; for (const f of liveFrames()) if (f.wantsData) giveLiveData(f); }, 1500);

let loftPressed = 0;
for (const ev of ['pointerdown', 'pointerup', 'keydown']) document.addEventListener(ev, () => { loftPressed = Date.now(); }, true);
addEventListener('message', (e) => {
  const m = e.data && e.data.loft; if (!m || !e.source) return;
  const f = liveFrames().find((x) => x.contentWindow === e.source); if (!f) return;
  const el = f.closest('.live'), id = Number(el.dataset.id);
  const stay = () => { const list = el.closest('.messages'); if (!list) return; if (list.stick) stickToBottom(list, true); else if (held(list)) held(list).scrollIntoView({ block: 'center' }); }; // you stay where you were when a card grows
  switch (m.t) {
    case 'ready': { const now = liveNow; if (now && now.f === f) setTimeout(() => liveStarted(now), 150); const last = liveLatest.get(id); if (last && last.seq > m.seq) liveSend(f, { t: 'state', seq: last.seq, state: last.state, everyone: last.everyone }); break; }
    case 'pong': f.answered = true; break;
    case 'height': {
      const h = Math.min(640, Math.max(60, Number(m.h) || 0)) + 2; if (liveSizes.get(el.dataset.live) === h && f.parentElement.style.height === `${h}px`) break;
      const list = el.closest('.messages'), grew = h - f.parentElement.offsetHeight, above = list && !list.stick && !held(list) && el.getBoundingClientRect().top < list.getBoundingClientRect().top;
      liveSizes.set(el.dataset.live, h); f.parentElement.style.height = `${h}px`;
      if (above && !CSS.supports('overflow-anchor: auto')) list.scrollTop += grew; // reading older messages: what you are looking at stays put
      stay(); break;
    }
    case 'op': {
      const done = () => liveSend(f, { t: 'done' });
      f.recent = (f.recent || []).filter((t) => t > Date.now() - 2000); // a card stuck in a loop can't flood the server
      if (f.recent.length >= 30) { done(); break; }
      f.recent.push(Date.now());
      const o = m.op || {};
      f.queue = (f.queue || Promise.resolve()).then(() => api('POST', `/api/messages/${id}/live`, { do: o.do, key: o.key, value: o.value })).then(liveChanged).catch((err) => toast(err.message)).then(done);
      break;
    }
    case 'data': f.wantsData = true; giveLiveData(f); break;
    case 'link': {
      const href = loftPage(String(m.href)) || String(m.href);
      if (/^#\/(m\/\d+|t\/[^/]+|calendar|ideas|notes(\/\d+)?)$/.test(href)) { location.hash = href; break; }
      // Only right after a real press, and one inside this card: a press elsewhere in Loft doesn't count.
      if ((navigator.userActivation && !navigator.userActivation.isActive) || (document.activeElement !== f && Date.now() - loftPressed < 6000)) break;
      if (/^https?:\/\//i.test(href) && confirm(`Open this link?\n\n${href.slice(0, 300)}`)) window.open(href, '_blank', 'noopener');
      break;
    }
    case 'error':
      if (!$('.live-err', el)) { const p = document.createElement('div'); p.className = 'live-err'; p.textContent = `Something in this card isn’t working: ${String(m.text).slice(0, 200)}`; el.append(p); stay(); }
      break;
  }
});
document.addEventListener('click', (e) => { const b = e.target.closest('[data-action="live-open"]'); if (b) { e.stopPropagation(); const el = b.closest('.live'); el.anyway = true; liveQueue.unshift(el); liveNext(); } }, true);
