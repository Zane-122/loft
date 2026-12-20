// Idea map: a read-only force graph on a canvas. Only the AI changes it (update_idea_map); people explore it.
// Nodes = ideas (size = weight), edges = relations (thickness = weight). Loaded after app.js.
(() => {
'use strict';

const PALETTE = ['#8b9bff', '#ff7eb6', '#3ed6c0', '#ffb347', '#b79cff', '#52c7ff', '#a3e635', '#ff8a65'];
const NO_TOPIC = '#9aa3b8';
const M = { nodes: [], edges: [], by: new Map(), cam: { x: 0, y: 0, k: 1, tx: 0, ty: 0, tk: 1 }, alpha: 1, hover: null, sel: null, q: '', topic: null, minW: 1, userMoved: false, live: 0, run: null, last: null, unscanned: 0, raf: 0, w: 0, h: 0, dpr: 1, t0: 0 };

const hex = (c) => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
const rgba = (c, a) => { const [r, g, b] = hex(c); return `rgba(${r},${g},${b},${a})`; };
const mix = (c, to, t) => { const a = hex(c); const b = hex(to); return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(',')})`; };
const ease = { out: (t) => 1 - Math.pow(1 - t, 3), back: (t) => { const c = 1.9; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); } };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function topicColor(id) {
  if (!id) return NO_TOPIC;
  const ids = [...new Set(M.nodes.map((n) => n.d.topic_id).filter(Boolean))].sort((a, b) => a - b);
  const i = ids.indexOf(id); return PALETTE[(i < 0 ? 0 : i) % PALETTE.length];
}
const mapAgentName = () => `${S.me.name}'s ${(S.agents && (activeAgents()[0] ? agentLabel(activeAgents()[0]) : 'Claude')) || 'Claude'}`;

// ------------------------------------------------------------------ model
function seedPos(id, i) { const a = i * 2.39996 + id * 0.7; const r = 46 * Math.sqrt(i + 1); return { x: Math.cos(a) * r, y: Math.sin(a) * r }; }
function addNode(d, { spawn = false, delay = 0 } = {}) {
  let n = M.by.get(d.id);
  if (n) { const wChanged = n.d.weight !== d.weight; n.d = d; n.pulse = performance.now(); if (wChanged) n.r0 = n.r; return n; }
  const p = seedPos(d.id, M.nodes.length);
  n = { id: d.id, d, x: p.x, y: p.y, vx: 0, vy: 0, r: 0, rr: 0, deg: 0, dim: 1, born: performance.now() + delay, pulse: 0, fixed: false, color: NO_TOPIC };
  M.nodes.push(n); M.by.set(d.id, n);
  if (spawn) n.spawn = true;
  return n;
}
function addEdge(d) {
  let e = M.edges.find((x) => x.id === d.id);
  if (e) { e.d = d; e.pulse = performance.now(); return e; }
  const a = M.by.get(d.a); const b = M.by.get(d.b); if (!a || !b) return null;
  e = { id: d.id, d, a, b, dim: 0, born: performance.now() + 150, pulse: performance.now(), phase: Math.random() };
  M.edges.push(e); return e;
}
function recompute() {
  for (const n of M.nodes) n.deg = 0;
  for (const e of M.edges) { e.a.deg++; e.b.deg++; }
  for (const n of M.nodes) { n.r = 10 + n.d.weight * 3.4 + Math.sqrt(n.deg) * 1.8; n.color = topicColor(n.d.topic_id); }
}
function placeSpawns() {
  for (const n of M.nodes) {
    if (!n.spawn) continue; n.spawn = false;
    const nb = M.edges.filter((e) => e.a === n || e.b === n).map((e) => (e.a === n ? e.b : e.a)).filter((o) => !o.spawn);
    if (nb.length) { const cx = nb.reduce((s, o) => s + o.x, 0) / nb.length; const cy = nb.reduce((s, o) => s + o.y, 0) / nb.length; const a = Math.random() * 6.28; n.x = cx + Math.cos(a) * 70; n.y = cy + Math.sin(a) * 70; }
    else { const a = Math.random() * 6.28; n.x = Math.cos(a) * 260; n.y = Math.sin(a) * 260; }
  }
}

// ------------------------------------------------------------------ physics
function step() {
  const ns = M.nodes; const a = M.alpha;
  const cent = new Map();
  for (const n of ns) if (n.d.topic_id) { const c = cent.get(n.d.topic_id) || { x: 0, y: 0, c: 0 }; c.x += n.x; c.y += n.y; c.c++; cent.set(n.d.topic_id, c); }
  for (let i = 0; i < ns.length; i++) {
    const A = ns[i];
    for (let j = i + 1; j < ns.length; j++) {
      const B = ns[j]; let dx = B.x - A.x; let dy = B.y - A.y; let d2 = dx * dx + dy * dy;
      if (d2 < 0.01) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; d2 = 0.5; }
      const d = Math.sqrt(d2); const f = (46000 * Math.min(1, a + 0.2)) / d2; const min = A.r + B.r + 58;
      let fx = (dx / d) * f; let fy = (dy / d) * f;
      if (d < min) { const push = (min - d) * 0.06; fx += (dx / d) * push; fy += (dy / d) * push; }
      A.vx -= fx; A.vy -= fy; B.vx += fx; B.vy += fy;
    }
  }
  for (const e of M.edges) {
    const dx = e.b.x - e.a.x; const dy = e.b.y - e.a.y; const d = Math.sqrt(dx * dx + dy * dy) || 1;
    const w = e.d.weight; const L = 215 - w * 21 + e.a.r + e.b.r; const k = 0.006 + w * 0.0034;
    const f = (d - L) * k; const fx = (dx / d) * f; const fy = (dy / d) * f;
    e.a.vx += fx; e.a.vy += fy; e.b.vx -= fx; e.b.vy -= fy;
  }
  for (const n of ns) {
    const c = n.d.topic_id && cent.get(n.d.topic_id);
    if (c && c.c > 1) { n.vx += (c.x / c.c - n.x) * 0.0012; n.vy += (c.y / c.c - n.y) * 0.0012; }
    n.vx -= n.x * 0.0011; n.vy -= n.y * 0.0011;
    if (n.fixed) { n.vx = n.vy = 0; continue; }
    n.vx *= 0.8; n.vy *= 0.8;
    n.x += n.vx; n.y += n.vy;
  }
  M.alpha = Math.max(0.0, a * 0.992);
}

// ------------------------------------------------------------------ camera
function fitTarget(pad = 70) {
  if (!M.nodes.length) return { tx: M.w / 2, ty: M.h / 2, tk: 1 };
  let x0 = 1e9; let y0 = 1e9; let x1 = -1e9; let y1 = -1e9;
  for (const n of M.nodes) { x0 = Math.min(x0, n.x - n.r - 30); x1 = Math.max(x1, n.x + n.r + 30); y0 = Math.min(y0, n.y - n.r - 20); y1 = Math.max(y1, n.y + n.r + 44); }
  const mob = M.w < 720; const free = M.w - (M.sel && !mob ? 340 : 0); const fh = M.h - (mob ? (M.sel ? M.h * 0.55 : 150) : 130);
  const k = clamp(Math.min((free - pad) / (x1 - x0), (fh - pad) / (y1 - y0)), 0.25, 1.35);
  return { tk: k, tx: free / 2 - ((x0 + x1) / 2) * k, ty: 70 + fh / 2 - ((y0 + y1) / 2) * k };
}
function fit(user) { const f = fitTarget(); Object.assign(M.cam, f); if (user) M.userMoved = false; }
function focusOn(n) {
  const k = Math.max(M.cam.tk, 0.95); const mob = M.w < 720; const free = M.w - (mob ? 0 : 340);
  M.cam.tk = k; M.cam.tx = free / 2 - n.x * k; M.cam.ty = (mob ? M.h * 0.27 : M.h / 2) - n.y * k; M.userMoved = true;
}
const toWorld = (px, py) => ({ x: (px - M.cam.x) / M.cam.k, y: (py - M.cam.y) / M.cam.k });
function zoomAt(px, py, factor) {
  const c = M.cam; const nk = clamp(c.tk * factor, 0.2, 3.2); const wx = (px - c.tx) / c.tk; const wy = (py - c.ty) / c.tk;
  c.tk = nk; c.tx = px - wx * nk; c.ty = py - wy * nk; M.userMoved = true;
}

// ------------------------------------------------------------------ drawing
function focusSet() {
  const f = M.hover || M.sel; if (!f) return null;
  const s = new Set([f.id]); for (const e of M.edges) { if (e.a === f) s.add(e.b.id); else if (e.b === f) s.add(e.a.id); } return s;
}
function edgeGeom(e) {
  const ax = e.a.x; const ay = e.a.y; const bx = e.b.x; const by = e.b.y; const dx = bx - ax; const dy = by - ay; const d = Math.hypot(dx, dy) || 1;
  const bend = ((e.id % 2) ? 1 : -1) * d * 0.1; const cx = (ax + bx) / 2 - (dy / d) * bend; const cy = (ay + by) / 2 + (dx / d) * bend;
  return { ax, ay, bx, by, cx, cy };
}
const qpt = (g, t) => { const u = 1 - t; return { x: u * u * g.ax + 2 * u * t * g.cx + t * t * g.bx, y: u * u * g.ay + 2 * u * t * g.cy + t * t * g.by }; };

function draw(now, dt) {
  const cv = M.cv; const ctx = M.ctx; const { dpr, w, h } = M; const c = M.cam;
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.setTransform(dpr * c.k, 0, 0, dpr * c.k, dpr * c.x, dpr * c.y);
  // dotted grid that follows the camera
  const step0 = c.k < 0.45 ? 160 : c.k < 0.9 ? 80 : 40; const wx0 = -c.x / c.k; const wy0 = -c.y / c.k; const wx1 = wx0 + w / c.k; const wy1 = wy0 + h / c.k;
  ctx.fillStyle = 'rgba(160,170,255,.16)';
  for (let x = Math.floor(wx0 / step0) * step0; x < wx1; x += step0) for (let y = Math.floor(wy0 / step0) * step0; y < wy1; y += step0) { ctx.beginPath(); ctx.arc(x, y, 1.1 / Math.max(c.k, .5), 0, 6.283); ctx.fill(); }

  const fs = focusSet(); const f = M.hover || M.sel; const q = M.q.trim().toLowerCase();
  const nodeTarget = (n) => {
    let t = 1;
    if (M.topic && n.d.topic_id !== M.topic) t = Math.min(t, 0.16);
    if (fs && !fs.has(n.id)) t = Math.min(t, 0.17);
    if (q && !(n.d.title.toLowerCase().includes(q) || (n.d.summary || '').toLowerCase().includes(q))) t = Math.min(t, 0.14);
    return t;
  };
  const kd = 1 - Math.exp(-dt * 9);
  for (const n of M.nodes) n.dim += (nodeTarget(n) - n.dim) * kd;

  // edges
  for (const e of M.edges) {
    const w = e.d.weight; const incident = f && (e.a === f || e.b === f);
    let t = M.minW > w ? 0 : (f ? (incident ? 1 : 0.05) : 0.38 + w * 0.1);
    t *= Math.min(e.a.dim, e.b.dim) < 0.5 && !incident ? 0.35 : 1;
    e.dim += (t - e.dim) * kd; if (e.dim < 0.012) continue;
    const age = clamp((now - e.born) / 700, 0, 1); if (age <= 0) continue;
    const g = edgeGeom(e); const ga = ease.out(age);
    const ex = g.ax + (g.bx - g.ax) * ga; const ey = g.ay + (g.by - g.ay) * ga;
    const grad = ctx.createLinearGradient(g.ax, g.ay, g.bx, g.by); grad.addColorStop(0, rgba(e.a.color, 1)); grad.addColorStop(1, rgba(e.b.color, 1));
    ctx.lineCap = 'round';
    ctx.globalAlpha = e.dim * (incident ? 0.28 : 0.1) * Math.min(e.a.dim, e.b.dim); ctx.strokeStyle = grad; ctx.lineWidth = 3 + w * 2.4;
    ctx.beginPath(); ctx.moveTo(g.ax, g.ay); ctx.quadraticCurveTo(g.cx, g.cy, ex, ey); ctx.stroke();
    ctx.globalAlpha = e.dim * Math.min(1, 0.4 + Math.min(e.a.dim, e.b.dim)); ctx.lineWidth = 0.7 + w * 0.62; ctx.strokeStyle = grad;
    ctx.beginPath(); ctx.moveTo(g.ax, g.ay); ctx.quadraticCurveTo(g.cx, g.cy, ex, ey); ctx.stroke();
    // flowing light on strong or focused links
    if (age === 1 && (w >= 4 || incident) && e.dim > 0.3) {
      const tt = ((now / 1000) * (0.1 + w * 0.045) + e.phase) % 1; const p = qpt(g, tt);
      ctx.globalAlpha = e.dim * 0.95; ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(p.x, p.y, 1.5 + w * 0.34, 0, 6.283); ctx.fill();
      ctx.globalAlpha = e.dim * 0.35; ctx.fillStyle = rgba(e.a.color, 1); ctx.beginPath(); ctx.arc(p.x, p.y, 4 + w * 0.7, 0, 6.283); ctx.fill();
    }
  }
  ctx.globalAlpha = 1;

  // nodes
  const order = [...M.nodes].sort((a, b) => (a === f) - (b === f) || a.r - b.r);
  const lf = 13 / Math.pow(clamp(c.k, 0.5, 1.6), 0.85);
  for (const n of order) {
    const age = clamp((now - n.born) / 800, 0, 1);
    if (age <= 0) { n.rr = 0; continue; }
    const grow = ease.back(age); const breathe = 1 + Math.sin(now / 1000 * 1.3 + n.id) * 0.022;
    const hov = n === M.hover ? 1.09 : n === M.sel ? 1.05 : 1;
    n.rr += (n.r * grow * breathe * hov - n.rr) * (1 - Math.exp(-dt * 14));
    const r = Math.max(0.01, n.rr); const al = n.dim; const col = n.color;
    // glow
    const gl = ctx.createRadialGradient(n.x, n.y, r * 0.6, n.x, n.y, r * 2.7);
    gl.addColorStop(0, rgba(col, 0.42 * al)); gl.addColorStop(1, rgba(col, 0));
    ctx.fillStyle = gl; ctx.beginPath(); ctx.arc(n.x, n.y, r * 2.7, 0, 6.283); ctx.fill();
    // ripple on birth / update
    const since = (now - Math.max(n.pulse || 0, n.born + 600)) / 1300;
    if (since >= 0 && since < 1) { ctx.globalAlpha = (1 - since) * 0.75 * al; ctx.strokeStyle = col; ctx.lineWidth = 2.2 * (1 - since) + 0.5; ctx.beginPath(); ctx.arc(n.x, n.y, r + since * r * 2.2, 0, 6.283); ctx.stroke(); ctx.globalAlpha = 1; }
    // body
    ctx.globalAlpha = al;
    const bg = ctx.createRadialGradient(n.x - r * 0.35, n.y - r * 0.4, r * 0.1, n.x, n.y, r);
    bg.addColorStop(0, mix(col, '#ffffff', 0.55)); bg.addColorStop(0.55, col); bg.addColorStop(1, mix(col, '#10112a', 0.45));
    ctx.fillStyle = bg; ctx.beginPath(); ctx.arc(n.x, n.y, r, 0, 6.283); ctx.fill();
    ctx.lineWidth = 1.2; ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.stroke();
    if (n === M.sel) { ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.beginPath(); ctx.arc(n.x, n.y, r + 5 + Math.sin(now / 380) * 1.2, 0, 6.283); ctx.stroke(); }
    if (n.d.idea_id) { ctx.fillStyle = 'rgba(255,255,255,.92)'; ctx.font = `700 ${Math.max(9, r * 0.8)}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('✓', n.x, n.y + 0.5); }
    // label
    const showLabel = M.nodes.length <= 40 || n.d.weight >= 3 || c.k > 0.62 || n === f || (fs && fs.has(n.id));
    if (showLabel && age > 0.5) {
      const txt = n.d.title; const size = lf + n.d.weight * 0.35 * (n === f ? 1.1 : 1);
      ctx.font = `${n === f ? 700 : 600} ${size}px ui-sans-serif, -apple-system, "Segoe UI", Inter, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      const lines = txt.length > 20 && txt.includes(' ') ? splitTitle(txt) : [txt];
      lines.forEach((ln, i) => {
        const y = n.y + r + 5 + i * size * 1.18;
        ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(14,15,36,.88)'; ctx.lineJoin = 'round'; ctx.strokeText(ln, n.x, y);
        ctx.fillStyle = '#eceeff'; ctx.fillText(ln, n.x, y);
      });
    }
    ctx.globalAlpha = 1;
  }
  // edge label for the focused node's links
  if (f) for (const e of M.edges) {
    if ((e.a !== f && e.b !== f) || e.dim < 0.5 || M.minW > e.d.weight || !e.d.label) continue;
    const g = edgeGeom(e); const p = qpt(g, 0.5); const size = 11 / clamp(c.k, 0.6, 1.4);
    ctx.font = `600 ${size}px ui-sans-serif, -apple-system, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const label = `${e.d.label}  ${'●'.repeat(e.d.weight)}`; const tw = ctx.measureText(label).width + 14; const th = size + 9;
    ctx.globalAlpha = Math.min(1, e.dim);
    ctx.fillStyle = 'rgba(18,19,44,.9)'; ctx.strokeStyle = 'rgba(255,255,255,.22)'; ctx.lineWidth = 1;
    roundRect(ctx, p.x - tw / 2, p.y - th / 2, tw, th, th / 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#dfe3ff'; ctx.fillText(label, p.x, p.y + 0.5); ctx.globalAlpha = 1;
  }
}
function roundRect(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
function splitTitle(t) {
  const mid = t.length / 2; let best = -1;
  for (let i = 0; i < t.length; i++) if (t[i] === ' ' && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
  return best < 0 ? [t] : [t.slice(0, best), t.slice(best + 1)];
}

function frame(ts) {
  if (!M.cv || !document.body.contains(M.cv)) { M.raf = 0; return; }
  M.raf = requestAnimationFrame(frame);
  const now = performance.now(); const dt = Math.min(0.05, (now - (M.last_t || now)) / 1000); M.last_t = now;
  M.acc = (M.acc || 0) + dt; let steps = 0;
  while (M.acc >= 1 / 60 && steps < 3) { step(); M.acc -= 1 / 60; steps++; }
  if (M.alpha < 0.012 && !M.drag) M.alpha = 0.012; // keep the graph gently alive
  if (!M.userMoved && now < M.fitUntil && (M.frameN = (M.frameN || 0) + 1) % 4 === 0) Object.assign(M.cam, { ...M.cam, ...(({ tx, ty, tk }) => ({ tx, ty, tk }))(fitTarget()) });
  const c = M.cam; const kc = 1 - Math.exp(-dt * 7.5);
  c.x += (c.tx - c.x) * kc; c.y += (c.ty - c.y) * kc; c.k += (c.tk - c.k) * kc;
  draw(now, dt);
  if (M.live && now > M.live) { M.live = 0; renderMapTop(); }
}

// ------------------------------------------------------------------ interaction
function nodeAt(px, py) {
  const p = toWorld(px, py);
  for (let i = M.nodes.length - 1; i >= 0; i--) { const n = M.nodes[i]; if (n.rr > 3 && Math.hypot(p.x - n.x, p.y - n.y) <= n.rr + 5 / M.cam.k) return n; }
  return null;
}
function bindCanvas(cv) {
  const pos = (e) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const ptrs = new Map(); let pinch = null;
  cv.addEventListener('pointerdown', (e) => {
    const p = pos(e); ptrs.set(e.pointerId, p);
    if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1 }; if (M.drag && M.drag.node) M.drag.node.fixed = false; M.drag = null; return; }
    const n = nodeAt(p.x, p.y); try { cv.setPointerCapture(e.pointerId); } catch {}
    M.drag = { node: n, sx: p.x, sy: p.y, lx: p.x, ly: p.y, moved: false, camx: M.cam.tx, camy: M.cam.ty };
    if (n) { n.fixed = true; }
  });
  cv.addEventListener('pointermove', (e) => {
    const p = pos(e); if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, p);
    if (pinch && ptrs.size === 2) { const [a, b] = [...ptrs.values()]; const nd = Math.hypot(a.x - b.x, a.y - b.y) || 1; zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, nd / pinch.d); pinch.d = nd; return; }
    const d = M.drag;
    if (d) {
      if (!d.moved && Math.hypot(p.x - d.sx, p.y - d.sy) > 4) d.moved = true;
      if (d.moved) {
        if (d.node) { const w = toWorld(p.x, p.y); d.node.x = w.x; d.node.y = w.y; M.alpha = Math.max(M.alpha, 0.35); }
        else { M.cam.x += p.x - d.lx; M.cam.y += p.y - d.ly; M.cam.tx = M.cam.x; M.cam.ty = M.cam.y; M.userMoved = true; cv.style.cursor = 'grabbing'; }
      }
      d.lx = p.x; d.ly = p.y; return;
    }
    const n = nodeAt(p.x, p.y); if (n !== M.hover) { M.hover = n; cv.style.cursor = n ? 'pointer' : 'grab'; }
  });
  const up = (e) => {
    ptrs.delete(e.pointerId); if (pinch) { if (ptrs.size < 2) pinch = null; return; }
    const d = M.drag; if (!d) return; M.drag = null; cv.style.cursor = M.hover ? 'pointer' : 'grab';
    if (d.node) { d.node.fixed = false; if (!d.moved) selectNode(d.node); }
    else if (!d.moved) selectNode(null);
  };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  cv.addEventListener('pointerleave', () => { if (!M.drag) M.hover = null; });
  cv.addEventListener('wheel', (e) => { e.preventDefault(); const p = pos(e); zoomAt(p.x, p.y, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016))); }, { passive: false });
  cv.addEventListener('dblclick', (e) => { const p = pos(e); if (nodeAt(p.x, p.y)) return; fit(true); });
}
function selectNode(n) {
  M.sel = n; renderMapPanel();
  if (n) focusOn(n); else if (!M.userMoved) Object.assign(M.cam, fitTarget());
}

// ------------------------------------------------------------------ DOM
const dots = (n) => '●'.repeat(n) + '<i>' + '●'.repeat(5 - n) + '</i>';
function renderMapTop() {
  const box = $('#map-top'); if (!box) return;
  const topics = [...new Set(M.nodes.map((n) => n.d.topic_id).filter(Boolean))].map((id) => ({ id, name: (S.topics.find((t) => t.id === id) || {}).name || '?' }));
  const running = M.run || M.live;
  const who = M.run ? (M.run.by === S.me.name ? 'You are' : `${esc(M.run.by)} is`) : '';
  box.innerHTML = `
    <div class="map-chips">${M.nodes.length ? `<button class="map-chip ${M.topic ? '' : 'on'}" data-action="map-topic" data-id="">All</button>${topics.map((t) => `<button class="map-chip ${M.topic === t.id ? 'on' : ''}" data-action="map-topic" data-id="${t.id}"><i style="background:${topicColor(t.id)}"></i>${esc(t.name)}</button>`).join('')}${M.nodes.some((n) => !n.d.topic_id) ? '' : ''}` : ''}</div>
    <span class="spacer"></span>
    ${M.nodes.length ? `<label class="map-search"><span>⌕</span><input id="map-q" placeholder="Find an idea" value="${esc(M.q)}" autocomplete="off"></label>` : ''}
    <button class="map-update ${running ? 'busy' : ''}" data-action="map-update" ${M.run ? 'disabled' : ''}>
      <span class="spark">✦</span><span class="lbl">${M.run ? `${who} updating the map…` : M.live ? 'AI is updating…' : 'Update with AI'}</span>
      ${!running && M.unscanned ? `<span class="pill" title="${M.unscanned} message${M.unscanned === 1 ? '' : 's'} the map hasn't looked at yet">${M.unscanned > 99 ? '99+' : M.unscanned} new</span>` : ''}
    </button>`;
  const q = $('#map-q'); if (q) q.oninput = () => { M.q = q.value; const m = M.nodes.filter((n) => M.q && n.d.title.toLowerCase().includes(M.q.toLowerCase())); if (m.length === 1) { M.hover = null; focusOn(m[0]); } };
  const foot = $('#map-foot');
  if (foot) foot.innerHTML = `<span><b>${M.nodes.length}</b> idea${M.nodes.length === 1 ? '' : 's'} · <b>${M.edges.length}</b> connection${M.edges.length === 1 ? '' : 's'}</span>
    <label class="map-strength" title="Hide weaker connections"><span>Link strength</span><input type="range" min="1" max="5" value="${M.minW}" id="map-minw"><b>${M.minW === 1 ? 'all' : M.minW + '+'}</b></label>
    ${M.last ? `<span class="muted-l" title="${fullTime(M.last.at)}">Updated ${ago(M.last.at)} by ${esc(M.last.by)}${M.last.agent ? `’s ${esc(M.last.agent)}` : ''}</span>` : '<span class="muted-l">Not updated yet</span>'}`;
  const r = $('#map-minw'); if (r) r.oninput = () => { M.minW = Number(r.value); r.nextElementSibling.textContent = M.minW === 1 ? 'all' : M.minW + '+'; };
}
function renderMapPanel() {
  const p = $('#map-panel'); if (!p) return;
  const n = M.sel;
  p.classList.toggle('open', !!n);
  if (!n) return;
  const d = n.d; const col = n.color;
  const links = M.edges.filter((e) => e.a === n || e.b === n).map((e) => ({ e, o: e.a === n ? e.b : e.a })).sort((x, y) => y.e.d.weight - x.e.d.weight);
  const topic = d.topic_id ? (S.topics.find((t) => t.id === d.topic_id) || {}).name : '';
  p.innerHTML = `
    <button class="map-x" data-action="map-close" title="Close">✕</button>
    <div class="mp-kicker">${topic ? `<span class="map-chip on small"><i style="background:${col}"></i>#${esc(topic)}</span>` : '<span class="map-chip on small">No topic</span>'}<span class="mp-weight" title="Importance ${d.weight} of 5">${dots(d.weight)}</span></div>
    <h3>${esc(d.title)}</h3>
    ${d.summary ? `<p class="mp-sum">${esc(d.summary)}</p>` : ''}
    ${d.idea_id ? `<a class="mp-board" href="#/ideas">✓ On the Ideas board${d.idea_status ? ` · ${esc(d.idea_status)}` : ''}</a>` : ''}
    <div class="mp-sec">Connected ideas <b>${links.length}</b></div>
    <div class="mp-links">${links.map(({ e, o }) => `<button class="mp-link" data-action="map-go" data-id="${o.id}"><i style="background:${o.color}"></i><span class="t">${esc(o.d.title)}${e.d.label ? `<small>${esc(e.d.label)}</small>` : ''}</span><span class="bar"><s style="width:${e.d.weight * 20}%;background:${o.color}"></s></span></button>`).join('') || '<div class="mp-none">Nothing linked yet.</div>'}</div>
    ${d.sources.length ? `<div class="mp-sec">From the conversation <b>${d.sources.length}</b></div><div class="mp-src">${d.sources.map((s) => `<a href="#/m/${s.id}"><b>${esc(s.user)}</b> <span>${ago(s.created_at)}</span><em>${esc(s.excerpt)}</em></a>`).join('')}</div>` : ''}
    <div class="mp-foot">✦ Added by ${d.by ? `${esc(d.by)}’s ${esc(d.agent || 'AI')}` : 'AI'} · updated ${ago(d.updated_at)}</div>`;
}
function renderMapEmpty() {
  const e = $('#map-empty'); if (!e) return; e.hidden = M.nodes.length > 0;
}
function mapResult(html) {
  const b = $('#map-result'); if (!b) return;
  b.innerHTML = `<div class="mr-in"><span class="spark">✦</span><div>${html}</div><button data-action="map-result-close" title="Dismiss">✕</button></div>`; b.classList.add('show');
  clearTimeout(M.resT); M.resT = setTimeout(() => b.classList.remove('show'), 16000);
}

async function loadMap() {
  Object.assign(M, { nodes: [], edges: [], by: new Map(), sel: null, hover: null, q: '', topic: null, alpha: 1, userMoved: false, drag: null, live: 0 });
  Object.assign(M.cam, { x: 0, y: 0, k: 1, tx: 0, ty: 0, tk: 1 });
  $('#main-body').innerHTML = `<div class="map-wrap" id="map-wrap">
    <canvas id="map-canvas"></canvas>
    <div class="map-top" id="map-top"></div>
    <div class="map-zoom"><button data-action="map-zoom" data-f="1.3" title="Zoom in">＋</button><button data-action="map-zoom" data-f="0.77" title="Zoom out">－</button><button data-action="map-fit" title="Fit everything">⤢</button></div>
    <div class="map-foot" id="map-foot"></div>
    <aside class="map-panel" id="map-panel"></aside>
    <div class="map-result" id="map-result"></div>
    <div class="map-empty" id="map-empty" hidden><div class="me-orb"><i></i><i></i><i></i></div><h3>Your idea map is empty</h3><p>It grows from your team’s conversations. Press <b>Update with AI</b> and your agent reads the chat nobody has mined yet, plants the ideas, and connects the ones that belong together.</p><button class="btn primary" data-action="map-update">✦ Update with AI</button><small>People can’t edit the map by hand — only the AI can.</small></div>
  </div>`;
  const wrap = $('#map-wrap'); const cv = $('#map-canvas'); M.cv = cv; M.ctx = cv.getContext('2d');
  const size = () => { M.dpr = Math.min(2, window.devicePixelRatio || 1); M.w = wrap.clientWidth; M.h = wrap.clientHeight; cv.width = M.w * M.dpr; cv.height = M.h * M.dpr; cv.style.width = M.w + 'px'; cv.style.height = M.h + 'px'; };
  size(); new ResizeObserver(() => { size(); }).observe(wrap);
  bindCanvas(cv); cv.style.cursor = 'grab';
  const data = await api('GET', '/api/map');
  if (!document.body.contains(cv)) return;
  const t0 = performance.now();
  data.nodes.forEach((d, i) => addNode(d, { delay: i * 55 }));
  for (const e of data.edges) addEdge(e);
  M.unscanned = data.unscanned; M.last = data.last; M.run = data.run;
  recompute();
  M.nodes.forEach((n, i) => { n.born = t0 + 120 + i * 55; });
  for (const e of M.edges) e.born = t0 + 600 + Math.min(900, M.nodes.length * 30);
  for (let i = 0; i < 420; i++) step(); // lay the graph out before it appears
  M.alpha = 0.18;
  fit(true); Object.assign(M.cam, { x: M.cam.tx, y: M.cam.ty, k: M.cam.tk * 0.82 });
  M.fitUntil = performance.now() + 3200;
  renderMapTop(); renderMapPanel(); renderMapEmpty();
  if (!M.raf) M.raf = requestAnimationFrame(frame);
}

// ------------------------------------------------------------------ live updates and the AI button
function mapEvent(ev) {
  if (!M.cv || !document.body.contains(M.cv)) return;
  if (ev.type === 'map.status') { M.run = ev.run; renderMapTop(); return; }
  if (ev.type !== 'map.changed') return;
  const gone = new Set(ev.removed_nodes || []);
  if (gone.size) { M.nodes = M.nodes.filter((n) => !gone.has(n.id)); for (const id of gone) M.by.delete(id); M.edges = M.edges.filter((e) => !gone.has(e.a.id) && !gone.has(e.b.id)); if (M.sel && gone.has(M.sel.id)) M.sel = null; if (M.hover && gone.has(M.hover.id)) M.hover = null; }
  const ge = new Set(ev.removed_edges || []); if (ge.size) M.edges = M.edges.filter((e) => !ge.has(e.id));
  let delay = 0; const fresh = [];
  for (const d of ev.nodes || []) { const had = M.by.has(d.id); const n = addNode(d, { spawn: !had, delay }); if (!had) { delay += 160; n.born = performance.now() + delay; fresh.push(n); } }
  recompute(); placeSpawns();
  for (const d of ev.edges || []) addEdge(d);
  recompute();
  M.alpha = Math.max(M.alpha, 0.55);
  M.unscanned = ev.unscanned; M.last = ev.last; M.live = performance.now() + 6000;
  M.fitUntil = performance.now() + 2600;
  renderMapTop(); renderMapPanel(); renderMapEmpty();
}
async function mapUpdateAI() {
  if (M.run) return;
  const agents = typeof activeAgents === 'function' ? activeAgents() : [];
  if (DESKTOP && agents.length) {
    const id = agents.includes('claude') ? 'claude' : agents[0];
    M.run = { running: true, by: S.me.name, at: Date.now() }; renderMapTop();
    api('POST', '/api/map/status', { running: true }).catch(() => {});
    let res; const before = { n: M.nodes.length, e: M.edges.length };
    try { res = await DESKTOP.agentAsk({ agent: id, token: S.token, task: 'map', text: '', topic: 'idea map', messageId: 0, parentId: 0, author: S.me.name }); }
    catch (e) { res = { ok: false, error: e.message }; }
    M.run = null; api('POST', '/api/map/status', { running: false }).catch(() => {}); renderMapTop();
    if (!res.ok) return mapResult(`<b>Couldn’t update the map.</b><br>${esc(res.error)}`);
    const dn = M.nodes.length - before.n; const de = M.edges.length - before.e;
    mapResult(`<b>${esc(S.me.name)}’s ${esc(agentLabel(id))}</b> · ${dn > 0 ? `${dn} new idea${dn === 1 ? '' : 's'}` : 'no new ideas'}${de > 0 ? `, ${de} new connection${de === 1 ? '' : 's'}` : ''}<br><span>${esc(res.text).slice(0, 600).replace(/\n+/g, '<br>')}</span>`);
    return;
  }
  const prompt = 'Update the Loft idea map';
  const m = openModal(`<h3>Ask your AI to update the map</h3>
    <p class="muted">Nobody edits this map by hand. Your own AI reads the messages the map hasn’t used yet, adds the ideas and draws the connections.</p>
    <div class="how"><b>In Claude, ChatGPT or any app that has Loft connected</b><p>Say this:</p><div class="copybox"><code>${prompt}</code><button class="btn sm" data-action="copy-text" data-text="${prompt}">Copy</button></div></div>
    <div class="how"><b>In the Loft desktop app</b><p>Turn on your assistant under <a href="#" data-action="connect-ai">Connect AI</a>, then press <b>Update with AI</b> here, or type <code>@claude update the idea map</code> in any topic.</p></div>
    <div class="modal-actions"><button class="btn primary" data-close>Got it</button></div>`);
  m.classList.add('map-ask');
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]'); if (!el) return;
  const a = el.dataset.action;
  if (a === 'map-update') mapUpdateAI();
  else if (a === 'map-topic') { M.topic = el.dataset.id ? Number(el.dataset.id) : null; renderMapTop(); }
  else if (a === 'map-close') selectNode(null);
  else if (a === 'map-go') { const n = M.by.get(Number(el.dataset.id)); if (n) { M.sel = n; renderMapPanel(); focusOn(n); } }
  else if (a === 'map-zoom') zoomAt(M.w / 2, M.h / 2, Number(el.dataset.f));
  else if (a === 'map-fit') fit(true);
  else if (a === 'map-result-close') $('#map-result').classList.remove('show');
  else if (a === 'copy-text') { navigator.clipboard.writeText(el.dataset.text).then(() => { el.textContent = 'Copied'; }); }
});
document.addEventListener('keydown', (e) => {
  if (S.route.tab !== 'map' || /INPUT|TEXTAREA/.test(document.activeElement.tagName) || e.metaKey || e.ctrlKey) return;
  if (e.key === 'Escape') selectNode(null); else if (e.key === 'f' || e.key === 'F') fit(true);
  else if (e.key === '+' || e.key === '=') zoomAt(M.w / 2, M.h / 2, 1.3); else if (e.key === '-') zoomAt(M.w / 2, M.h / 2, 0.77);
});
window.loadMap = loadMap; window.mapEvent = mapEvent;
})();
