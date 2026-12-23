/* Pictures in chat, and the full-screen viewer. Uses app.js globals. */
// Room is kept for a picture before it loads, so the conversation doesn't jump. Older ones are measured once seen.
const picSizes = new Map();
function pictureHtml(f, many) {
  const [w, h] = f.w && f.h ? [f.w, f.h] : picSizes.get(f.id) || [];
  const maxW = many ? 200 : 380, maxH = many ? 160 : 300, scale = w ? Math.min(1, maxW / w, maxH / h) : 0;
  const box = w ? `width:${Math.max(48, Math.round(w * scale))}px;aspect-ratio:${w}/${h}` : `max-width:${maxW}px;max-height:${maxH}px`;
  return `<button type="button" class="pic" data-action="pic-open" data-file="${f.id}" title="${esc(f.filename)}" aria-label="Open ${esc(f.filename)}"><img src="${esc(f.url)}" alt="${esc(f.filename)}" data-pic="${f.id}" style="${box}"></button>`;
}
document.addEventListener('load', (e) => { const id = Number(e.target.dataset && e.target.dataset.pic); if (id && e.target.naturalWidth) picSizes.set(id, [e.target.naturalWidth, e.target.naturalHeight]); }, true);
document.addEventListener('error', (e) => { const el = e.target; if (el.dataset && el.dataset.pic) el.closest('.pic').classList.add('broken'); }, true);
// The size is read before uploading, so everyone gets the right space from the start.
async function pictureSize(file) {
  if (!/^image\//.test(file.type) || !window.createImageBitmap) return '';
  try { const b = await createImageBitmap(file); const s = `&w=${b.width}&h=${b.height}`; b.close(); return s; } catch { return ''; }
}

let PV = null; // the open viewer: { list, i, el }
function openPicture(fileId, from) {
  const inThread = !!from.closest('#thread-panel');
  const msgs = inThread && S.thread ? [S.thread.root, ...S.thread.replies] : from.closest('#pins') ? S.pins : S.messages;
  const list = msgs.flatMap((m) => (m.attachments || []).filter(isImage).map((f) => ({ f, m })));
  const i = list.findIndex((x) => x.f.id === fileId); if (i < 0) return;
  closePicture();
  if (document.activeElement) document.activeElement.blur();
  const el = document.createElement('div'); el.className = 'pic-view'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Picture');
  el.innerHTML = `<div class="pv-top"><div class="pv-info"></div>${IOS_APP ? '' : '<a class="pv-btn" data-dl title="Download" aria-label="Download">⬇</a>'}<button class="pv-btn" data-x title="Close (Esc)" aria-label="Close">✕</button></div>
    <div class="pv-stage"><img alt=""></div><button class="pv-btn pv-nav prev" aria-label="Previous picture">‹</button><button class="pv-btn pv-nav next" aria-label="Next picture">›</button>`;
  document.body.appendChild(el); PV = { list, i, el };
  $('[data-x]', el).onclick = closePicture; $('.prev', el).onclick = () => stepPicture(-1); $('.next', el).onclick = () => stepPicture(1);
  const stage = $('.pv-stage', el), img = $('img', stage);
  let swiped = 0;
  stage.onclick = (e) => {
    if (Date.now() - swiped < 400) return;
    if (e.target !== img) return closePicture();
    const r = img.getBoundingClientRect(), fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
    const big = el.classList.toggle('zoomed'); // zooms in on the spot you tapped
    if (big) { stage.scrollLeft = img.offsetWidth * fx - stage.clientWidth / 2; stage.scrollTop = img.offsetHeight * fy - stage.clientHeight / 2; }
  };
  // Touch: swipe sideways for the next one, down to close. Kept away from the page's own gestures.
  let t0 = null;
  el.addEventListener('touchstart', (e) => { e.stopPropagation(); t0 = e.touches.length === 1 && !el.classList.contains('zoomed') ? e.touches[0] : null; }, { passive: true });
  el.addEventListener('touchmove', (e) => { e.stopPropagation(); if (e.touches.length > 1) t0 = null; if (!el.classList.contains('zoomed') && e.touches.length === 1) e.preventDefault(); }, { passive: false });
  el.addEventListener('touchend', (e) => {
    e.stopPropagation(); if (!t0) return;
    const t = e.changedTouches[0], dx = t.clientX - t0.clientX, dy = t.clientY - t0.clientY; t0 = null;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 50) return;
    swiped = Date.now();
    if (Math.abs(dx) > Math.abs(dy)) stepPicture(dx < 0 ? 1 : -1); else if (dy > 0) closePicture();
  });
  paintPicture();
}
function paintPicture() {
  const { list, i, el } = PV, { f, m } = list[i], img = $('.pv-stage img', el);
  el.classList.remove('zoomed'); img.src = f.url; img.alt = f.filename;
  $('.pv-info', el).innerHTML = `<b>${esc(authorName(m))}</b><span>${dayLabel(m.created_at)}, ${timeLabel(m.created_at)}${list.length > 1 ? ` · ${i + 1} of ${list.length}` : ''}</span>`;
  const dl = $('[data-dl]', el); if (dl) dl.href = `${f.url}?download=1`;
  $('.prev', el).hidden = i === 0; $('.next', el).hidden = i === list.length - 1;
}
function stepPicture(d) { if (!PV || !PV.list[PV.i + d]) return; PV.i += d; paintPicture(); }
function closePicture() { if (PV) PV.el.remove(); PV = null; }
document.addEventListener('click', (e) => { const b = e.target.closest('[data-action="pic-open"]'); if (b) openPicture(Number(b.dataset.file), b); });
document.addEventListener('keydown', (e) => {
  if (!PV) return;
  if (e.key === 'Escape') closePicture(); else if (e.key === 'ArrowLeft') stepPicture(-1); else if (e.key === 'ArrowRight') stepPicture(1); else return;
  e.preventDefault(); e.stopImmediatePropagation();
}, true);
window.addEventListener('hashchange', closePicture);
