// Idea map: the product in the middle, its parts around it and the ideas under each part. Only the AI changes the ideas
// (update_idea_map); people explore it and say what the product is. Loaded after app.js.
(() => {
'use strict';

const COLORS = ['#3e63dd', '#12a594', '#e54666', '#8e4ec6', '#f76b15', '#0090ff', '#46a758', '#d6409f'];
const LOOSE = '#8d8d86'; // ideas that have no part yet
const SHOWN = 6; // ideas per part before "more"
const M = { nodes: [], edges: [], product: null, unscanned: 0, last: null, run: null, sel: null, open: new Set(), fresh: new Set(), load: 0 };
const onMap = () => S.route.tab === 'map' && $('#map-wrap');
const byId = (id) => M.nodes.find((n) => n.id === id);
const linksOf = (id) => M.edges.filter((e) => e.a === id || e.b === id).map((e) => ({ e, o: byId(e.a === id ? e.b : e.a) })).filter((l) => l.o);
const heavy = (a, b) => b.weight - a.weight || a.id - b.id;

// ------------------------------------------------------------------ the map
// The parts in a steady order (oldest first), so a part keeps its place and color when the map changes.
function areas() {
  const by = new Map();
  for (const n of [...M.nodes].sort((a, b) => a.id - b.id)) { if (!by.has(n.area)) by.set(n.area, []); by.get(n.area).push(n); }
  return [...by].map(([name, list]) => ({ name, list: list.sort(heavy) })).sort((a, b) => !a.name - !b.name)
    .map((a, i) => ({ ...a, color: a.name ? COLORS[i % COLORS.length] : LOOSE }));
}
const colorOf = (n) => (areas().find((a) => a.name === n.area) || {}).color || LOOSE;
function areaHtml(a) {
  const all = M.open.has(a.name) || a.list.length <= SHOWN + 1, list = all ? a.list : a.list.slice(0, SHOWN);
  return `<section class="im-area" style="--c:${a.color}"><h3 class="im-part">${esc(a.name || 'Not sorted yet')}</h3><div class="im-items">${list.map((n) =>
    `<button class="im-item ${n.weight >= 4 ? 'big' : ''} ${M.fresh.has(n.id) ? 'fresh' : ''}" data-action="map-open" data-id="${n.id}">${esc(n.title)}</button>`).join('')}${
    all ? '' : `<button class="im-more" data-action="map-more" data-area="${esc(a.name)}">+${a.list.length - SHOWN} more</button>`}</div></section>`;
}
function coreHtml() {
  const p = M.product;
  return p ? `<button class="im-core" data-action="map-product" title="Change what you’re building"><b>${esc(p.name)}</b>${p.about ? `<span>${esc(p.about)}</span>` : ''}</button>`
    : '<button class="im-core unset" data-action="map-product"><b>What are you building?</b><span>Tell the map, and the ideas get sorted around it.</span></button>';
}
function render() {
  const box = $('#map'); if (!box) return;
  renderHeader();
  if (!M.nodes.length && !M.product) {
    box.className = 'im'; box.style.width = '';
    box.innerHTML = '<div class="empty"><h3>Nothing on the map yet</h3>It shows what you’re building, its main parts and the ideas that matter for each one. Your AI makes it from your chat, notes and ideas.<br><button class="btn primary" style="margin-top:14px" data-action="map-product">What are you building?</button></div>';
    return;
  }
  const list = areas(), w = $('#map-wrap').clientWidth, mode = w >= 980 && list.length > 1 ? 'two' : w >= 640 ? 'one' : 'list';
  // Two sides with about the same number of ideas on each, read top to bottom.
  const size = (a) => Math.min(a.list.length, M.open.has(a.name) ? 99 : SHOWN + 1) + 0.8, half = list.reduce((s, a) => s + size(a), 0) / 2;
  const right = [], left = []; let sum = 0;
  for (const a of list) { if (mode !== 'two' || !right.length || sum + size(a) / 2 <= half) right.push(a); else left.push(a); sum += size(a); }
  box.className = `im ${mode}`; box.style.width = '';
  box.innerHTML = `<svg class="im-lines" aria-hidden="true"></svg>${left.length ? `<div class="im-side left">${left.map(areaHtml).join('')}</div>` : ''}${coreHtml()}<div class="im-side right">${right.map(areaHtml).join('')}</div>`;
  const loose = list.find((a) => !a.name);
  $('#map-note').innerHTML = loose && !M.run ? `${loose.list.length === M.nodes.length ? 'These ideas are' : `${loose.list.length} idea${loose.list.length === 1 ? ' is' : 's are'}`} not sorted around your product yet. Press <b>Update with AI</b> to do that.`
    : M.last ? `<span title="${fullTime(M.last.at)}">Updated ${ago(M.last.at)} by ${esc(M.last.by)}${M.last.agent ? `’s ${esc(M.last.agent)}` : ''}</span>${M.unscanned ? ` · ${M.unscanned} new message${M.unscanned === 1 ? '' : 's'} since` : ''}` : '';
  mark();
}
// The lines are drawn from where the boxes ended up: the product to each part, each part to its ideas,
// and dashed ones from the chosen idea to those it is connected with in other parts.
function draw() {
  const box = $('#map'), svg = box && $('.im-lines', box); if (!svg) return;
  const o = box.getBoundingClientRect(), at = (el) => { const r = el.getBoundingClientRect(); return { l: r.left - o.left, r: r.right - o.left, t: r.top - o.top, y: r.top - o.top + r.height / 2 }; };
  const curve = (x1, y1, x2, y2) => { const m = (x1 + x2) / 2; return `M${x1} ${y1}C${m} ${y1} ${m} ${y2} ${x2} ${y2}`; };
  let d = '';
  if (!box.classList.contains('list')) {
    const c = at($('.im-core', box));
    for (const sec of $$('.im-area', box)) {
      const left = !!sec.closest('.left'), color = sec.style.getPropertyValue('--c'), p = at($('.im-part', sec));
      d += `<path d="${left ? curve(c.l, c.y, p.r, p.y) : curve(c.r, c.y, p.l, p.y)}" stroke="${color}" stroke-width="2.5"/>`;
      for (const el of $('.im-items', sec).children) { const i = at(el); d += `<path d="${left ? curve(p.l, p.y, i.r, i.y) : curve(p.r, p.y, i.l, i.y)}" stroke="${color}" stroke-width="1.5" opacity=".55"/>`; }
    }
    const from = M.sel && $(`.im-item[data-id="${M.sel}"]`, box);
    if (from) for (const { o: n } of linksOf(M.sel)) {
      const el = $(`.im-item[data-id="${n.id}"]`, box); if (!el || el.closest('.im-area') === from.closest('.im-area')) continue; // neighbors are already side by side
      const a = at(from), b = at(el), sideA = !!from.closest('.left'), sideB = !!el.closest('.left');
      // On the same side the line loops around the outer edge; across the map it leaves from the inner edges.
      const out = (sideA ? Math.min(a.l, b.l) : Math.max(a.r, b.r)) + (sideA ? -26 : 26);
      d += `<path class="link" d="${sideA === sideB ? `M${sideA ? a.l : a.r} ${a.y}C${out} ${a.y} ${out} ${b.y} ${sideA ? b.l : b.r} ${b.y}` : curve(sideA ? a.r : a.l, a.y, sideB ? b.r : b.l, b.y)}"/>`;
    }
  }
  svg.innerHTML = d;
}
function mark() {
  const box = $('#map'); if (!box) return;
  const near = new Set(M.sel ? linksOf(M.sel).map((l) => l.o.id) : []);
  box.classList.toggle('picked', !!M.sel);
  for (const el of $$('.im-item', box)) { const id = Number(el.dataset.id); el.classList.toggle('on', id === M.sel); el.classList.toggle('near', near.has(id)); }
  draw();
}

// ------------------------------------------------------------------ one idea
function pick(id) {
  const n = id ? byId(id) : null, wrap = $('#map-wrap'), box = $('#map'); if (!wrap || !box) return;
  if (n && !$(`.im-item[data-id="${id}"]`, box)) { M.open.add(n.area); render(); } // it was behind "more"
  M.sel = n ? n.id : null;
  // The map keeps its shape and moves over to make room for the panel.
  box.style.width = n && !box.classList.contains('list') ? `${wrap.clientWidth}px` : '';
  wrap.classList.toggle('panel-open', !!n);
  renderPanel(); mark();
  if (n) $(`.im-item[data-id="${id}"]`, box)?.scrollIntoView({ block: box.classList.contains('list') ? 'start' : 'nearest', inline: 'center', behavior: 'smooth' });
}
function renderPanel() {
  const p = $('#map-panel'), n = M.sel && byId(M.sel); if (!p) return;
  p.classList.toggle('open', !!n); p.inert = !n; if (!n) return;
  const links = linksOf(n.id);
  p.innerHTML = `<button class="icon-btn im-x" data-action="map-close" aria-label="Close">✕</button>
    <div class="im-tag" style="--c:${colorOf(n)}">${esc(n.area || 'Not sorted yet')}</div>
    <h3>${esc(n.title)}</h3>${n.summary ? `<p>${esc(n.summary)}</p>` : ''}
    ${n.idea_id ? `<a href="#/ideas">On the Ideas board${n.idea_status ? ` · ${esc(n.idea_status)}` : ''}</a>` : ''}
    ${links.length ? `<h4>Connected to</h4>${links.map(({ e, o }) => `<button class="im-link" style="--c:${colorOf(o)}" data-action="map-open" data-id="${o.id}">${esc(o.title)}${e.label ? `<small>${esc(e.label)}</small>` : ''}</button>`).join('')}` : ''}
    ${n.sources.length ? `<h4>From the chat</h4>${n.sources.map((s) => `<a class="im-src" href="#/m/${s.id}"><b>${esc(s.user)}</b> <small>${ago(s.created_at)}</small><span>${esc(shortText(plain(s.excerpt), 160))}</span></a>`).join('')}` : ''}`;
  p.scrollTop = 0;
}

// ------------------------------------------------------------------ loading and live updates
async function loadMap() {
  Object.assign(M, { sel: null, open: new Set(), fresh: new Set() });
  $('#main-body').innerHTML = '<div class="im-wrap" id="map-wrap"><div class="im-scroll"><div class="im" id="map"><div class="empty">Loading…</div></div><div class="im-note" id="map-note"></div></div><aside class="im-panel" id="map-panel" inert></aside></div>';
  const wrap = $('#map-wrap'); let w = wrap.clientWidth;
  new ResizeObserver(() => { if (wrap.clientWidth !== w && wrap.isConnected) { w = wrap.clientWidth; const id = M.sel; render(); if (id) pick(id); } }).observe(wrap);
  await refresh();
  // A map taller than the screen opens on the product, not on whatever is at the top.
  const box = $('#map.two, #map.one'), sc = $('.im-scroll'); if (box && sc) sc.scrollTop = box.offsetTop + (box.offsetHeight - sc.clientHeight) / 2;
}
async function refresh() {
  const turn = ++M.load, d = await api('GET', '/api/map');
  if (turn !== M.load || !onMap()) return;
  Object.assign(M, { nodes: d.nodes, edges: d.edges, product: d.product, unscanned: d.unscanned, last: d.last, run: d.run });
  const id = M.sel && byId(M.sel) ? M.sel : null;
  render(); if (id || M.sel) pick(id);
}
function mapEvent(ev) {
  if (!onMap()) return;
  if (ev.type === 'map.status') { M.run = ev.run; render(); return; }
  M.fresh = new Set((ev.nodes || []).map((n) => n.id));
  refresh().catch(() => {});
}

// ------------------------------------------------------------------ what you're building, and the AI button
function productModal(thenUpdate) {
  const p = M.product;
  const m = openModal(`<h3>What are you building?</h3><p class="muted" style="margin:0">The map is sorted around this, so your AI knows what belongs on it and what doesn’t.</p>
    <label>Name<input type="text" name="title" maxlength="60" required placeholder="e.g. Loft"></label>
    <label>What it is and who it’s for<textarea name="about" rows="3" maxlength="300" placeholder="e.g. A team chat where everyone’s own AI can help"></textarea></label>
    <p class="error"></p><div class="actions">${thenUpdate ? '<button type="button" class="btn ghost" data-skip>Let my AI work it out</button>' : ''}<button type="button" class="btn" data-close>Cancel</button><button class="btn primary">${thenUpdate ? 'Save and update' : 'Save'}</button></div>`, { form: true });
  const f = m.elements; f.title.value = p ? p.name : ''; f.about.value = p ? p.about : ''; f.title.focus();
  if (thenUpdate) $('[data-skip]', m).onclick = () => { closeModal(); mapUpdateAI(true); };
  m.onsubmit = async (e) => {
    e.preventDefault();
    try { M.product = (await api('PUT', '/api/map/product', { name: f.title.value, about: f.about.value })).product; } catch (err) { $('.error', m).textContent = err.message; return; }
    closeModal(); render(); if (thenUpdate) mapUpdateAI(true);
  };
}
async function mapUpdateAI(sure) {
  if (M.run) return;
  if (!M.product && !sure) return productModal(true);
  const agents = activeAgents();
  if (!DESKTOP || !agents.length) {
    const prompt = 'Update the Loft idea map';
    openModal(`<h3>Ask your AI to update the map</h3><p class="muted">Your own AI reads what’s new and keeps the map about your product.</p>
      <div class="how"><b>In Claude, ChatGPT or any app that has Loft connected</b><p>Say this:</p><div class="copybox"><code>${prompt}</code><button class="btn sm" data-action="copy-text" data-text="${prompt}">Copy</button></div></div>
      <div class="how"><b>In the Loft desktop app</b><p>Turn on your assistant under <a href="#" data-action="connect-ai">Connect AI</a>, then press <b>Update with AI</b> here, or type <code>@claude update the idea map</code> in any topic.</p></div>
      <div class="modal-actions"><button class="btn primary" data-close>Got it</button></div>`, { cls: 'map-ask' });
    return;
  }
  const id = agents.includes('claude') ? 'claude' : agents[0];
  M.run = { running: true, by: S.me.name, at: Date.now() }; render();
  let res;
  try {
    const { prompt } = await api('POST', '/api/map/status', { running: true });
    res = await DESKTOP.agentAsk({ agent: id, token: S.token, text: prompt, topic: 'idea map', messageId: 0, parentId: 0, author: S.me.name });
  } catch (e) { res = { ok: false, error: e.message }; }
  M.run = null; api('POST', '/api/map/status', { running: false }).catch(() => {});
  if (onMap()) await refresh().catch(() => {});
  if (!res.ok) return toast(`Couldn’t update the map: ${res.error}`, { ms: 12000 });
  toast(`✦ ${shortText(plain(res.text.replace(/\s*\[msgs? [\d, ]+\]/g, '')), 420) || 'The map is up to date'}`, { ms: 12000, ...(onMap() ? {} : { action: 'Show', onAction: () => { location.hash = '#/map'; } }) });
}
const mapHeader = () => `<button class="btn primary sm" style="margin-left:auto" data-action="map-update" ${M.run ? 'disabled' : ''}>${M.run ? 'Updating…' : '✦ Update with AI'}</button>`;

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) { if (M.sel && e.target.closest('.im-scroll')) pick(null); return; }
  const a = el.dataset.action;
  if (a === 'map-update') mapUpdateAI();
  else if (a === 'map-product') productModal(!M.nodes.length && !M.product);
  else if (a === 'map-open') pick(Number(el.dataset.id) === M.sel ? null : Number(el.dataset.id));
  else if (a === 'map-close') pick(null);
  else if (a === 'map-more') { M.open.add(el.dataset.area); render(); }
  else if (a === 'copy-text') { navigator.clipboard.writeText(el.dataset.text).then(() => { el.textContent = 'Copied'; }); }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && M.sel && onMap() && !$('.modal')) pick(null); });
window.loadMap = loadMap; window.mapEvent = mapEvent; window.mapHeader = mapHeader;
})();
