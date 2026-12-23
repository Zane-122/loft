// Living messages: small live things an AI builds inside a chat message.
// The AI's code runs in a sealed frame on each person's screen: no internet, no sign-in key, no access to the rest of
// Loft. It gets one object, `loft`, to share what people enter and to read a little live team data.
import vm from 'node:vm';

export const LIVE_CSP = "sandbox allow-scripts allow-forms; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";
export const LIVE_MAX = 100_000;

// One change to a card's saved values. Used by the server, and copied into the frame so a click shows at once.
export function applyOp(state, mine, op) {
  const box = op.do === 'mine' ? mine : state, old = box[op.key];
  if (op.do === 'add') box[op.key] = (typeof old === 'number' ? old : 0) + op.value;
  else if (op.do === 'push') box[op.key] = (Array.isArray(old) ? old : []).concat([op.value]).slice(-500);
  else if (op.value == null) delete box[op.key];
  else box[op.key] = op.value;
}

// The AI never sees its card run, so catch what would not work and say how to fix it. Returns a reason, or null if fine.
export function liveProblem(html) {
  if (/<(iframe|object|embed|base|meta\s+http-equiv)\b/i.test(html)) return 'A card cannot contain iframe, object, embed, base or meta http-equiv tags.';
  if (/<script\b[^>]*\bsrc\s*=/i.test(html)) return 'Scripts cannot be loaded from outside. Write all the code inside the card, without libraries.';
  if (/<(?:img|link|video|audio|source|image)\b[^>]*\b(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\//i.test(html) || /(?:@import\s+(?:url\()?|url\()\s*["']?\s*(?:https?:)?\/\//i.test(html)) return 'Cards have no internet, so pictures, fonts and styles from the web will not load. Use inline SVG, emoji, CSS or data: images.';
  let code = '';
  for (const [, attrs, js] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const type = (attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i) || [])[1] || '';
    if (type && !/^(module|text\/javascript|application\/javascript)$/i.test(type)) continue;
    code += js + '\n';
    if (/^module$/i.test(type)) { if (/^\s*import\b/m.test(js)) return 'Imports do not work in a card. Write all the code inside it.'; continue; }
    try { new vm.Script(js, { filename: 'card.js' }); } catch (e) { // only read, never run
      const line = (String(e.stack).match(/card\.js:(\d+)/) || [])[1];
      return `The script has a mistake${line ? ` on line ${line} of that script` : ''}: ${e.message}`;
    }
  }
  if (/<script\b/i.test(html) && !/<\/script\s*>/i.test(html)) return 'A <script> tag is never closed.';
  if (/\b(localStorage|sessionStorage|indexedDB)\b|\bdocument\.cookie\b/.test(code)) return 'Browser storage does not work in a card. Save with loft.set(key, value), or loft.setMine(key, value) for one person.';
  if (/\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b|\bsendBeacon\b/.test(code)) return 'Cards have no internet. Put the data in the card, or use loft.onData(fn) for live Loft data.';
  const pop = (code.match(/(?<![\w.$])(alert|confirm|prompt)\s*\((?![^()]*\)\s*\{)/) || [])[1];
  if (pop && !new RegExp(`(function\\s+${pop}\\b|\\b${pop}\\s*=)`).test(code)) return `${pop}() does not work in a card. Show it on the card instead.`;
  return null;
}

// Runs inside the frame, before the card's own code.
function frameMain(boot, applyOp) {
  let init = {}; try { init = JSON.parse(decodeURIComponent(location.hash.slice(1))); } catch { /* opened on its own */ }
  const root = document.documentElement, say = (m) => parent.postMessage({ loft: m }, '*');
  const copy = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
  const changes = [], feeds = []; let data = null, sent = 0, waiting = 0, used = false, truth = { seq: boot.seq, state: boot.state, everyone: boot.everyone };
  const problem = (e) => say({ t: 'error', text: String((e && e.message) || e).slice(0, 200) });
  const run = (fns, v) => { for (const f of fns) try { f(v); } catch (e) { problem(e); } };
  const loft = window.loft = {
    title: boot.title, people: boot.people, me: boot.people.find((p) => p.id === init.me) || { id: 0, name: 'Someone', color: '#8d8d86' },
    set: (key, value) => op('set', key, value), add: (key, n = 1) => op('add', key, n), push: (key, item) => op('push', key, item), setMine: (key, value) => op('mine', key, value),
    onChange(fn) { changes.push(fn); run([fn]); }, onData(fn) { feeds.push(fn); if (data) run([fn], data); else say({ t: 'data' }); },
  };
  const use = (s) => { // what the card sees; true when something is different
    const was = JSON.stringify([loft.state, loft.everyone]);
    loft.state = copy(s.state); loft.everyone = copy(s.everyone); loft.mine = (loft.everyone.find((p) => p.id === loft.me.id) || { mine: {} }).mine;
    return JSON.stringify([loft.state, loft.everyone]) !== was;
  };
  // Nothing is saved for someone who only looked at the card: they have to press or type something first.
  function op(kind, key, value) {
    if (!used) { console.warn('loft: ignored, this person has not used the card yet'); return false; }
    const o = { do: kind, key: String(key), value: copy(value) };
    if (kind === 'mine' && !loft.everyone.some((p) => p.id === loft.me.id)) loft.everyone.push({ ...loft.me, mine: loft.mine });
    applyOp(loft.state, loft.mine, o); waiting++; say({ t: 'op', n: ++sent, op: o });
    Promise.resolve().then(() => run(changes)); return true;
  }
  const theme = (t) => { if (!t) return; for (const k in t.vars) root.style.setProperty(`--${k}`, t.vars[k]); root.style.colorScheme = loft.theme = t.dark ? 'dark' : 'light'; };
  use(truth); theme(init.theme);
  addEventListener('message', (e) => {
    const m = e.source === parent && e.data && e.data.loft; if (!m) return;
    if (m.t === 'ping') say({ t: 'pong' });
    if (m.t === 'theme') { theme(m.theme); run(changes); }
    if (m.t === 'data') { data = m.data; run(feeds, data); }
    if (m.t === 'state' && m.seq >= truth.seq) truth = m;
    if (m.t === 'done') waiting = Math.max(0, waiting - 1);
    if ((m.t === 'state' || m.t === 'done') && !waiting && use(truth)) run(changes); // your own clicks still on their way are not undone
  });
  addEventListener('error', (e) => problem(e.error || e.message)); addEventListener('unhandledrejection', (e) => problem(e.reason));
  for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, (e) => { if (e.isTrusted) used = true; }, true);
  const focus = HTMLElement.prototype.focus; HTMLElement.prototype.focus = function (...a) { if (used) focus.apply(this, a); }; // never pull the cursor out of the message box
  for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport']) try { delete window[k]; } catch { /* not there */ }
  addEventListener('submit', (e) => e.preventDefault());
  addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href]'), href = a && a.getAttribute('href'); if (!a) return;
    if (href[0] !== '#' || href[1] === '/') { e.preventDefault(); if (e.isTrusted) say({ t: 'link', href }); }
  });
  if (!boot.height) new ResizeObserver(() => say({ t: 'height', h: Math.ceil(root.getBoundingClientRect().height) })).observe(root);
  addEventListener('load', () => say({ t: 'ready', seq: boot.seq }));
}

const BASE_CSS = `:root{--bg:#fff;--soft:#f7f7f8;--line:#e6e6ea;--text:#1c1c21;--muted:#6e6e78;--accent:#5b5bd6;--accent-soft:#eeeefc;--accent-text:#4545b8;--good:#2e9e68;--bad:#e5484d}
*{box-sizing:border-box}html{background:var(--bg);color:var(--text);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif;accent-color:var(--accent);-webkit-text-size-adjust:100%}
body{margin:0;padding:14px;overflow-wrap:anywhere}h1,h2,h3,h4{margin:0 0 8px;line-height:1.25}h1{font-size:19px}h2{font-size:16px}h3,h4{font-size:14px}p{margin:0 0 8px}a{color:var(--accent)}small{color:var(--muted)}
button{font:inherit;font-weight:550;color:var(--text);background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:6px 12px;cursor:pointer;touch-action:manipulation}button:hover{background:var(--soft)}button:disabled{opacity:.5;cursor:default}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff}button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
input:not([type=checkbox],[type=radio],[type=range],[type=color]),select,textarea{font:inherit;color:var(--text);background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:6px 10px;max-width:100%}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line)}canvas,svg,img{max-width:100%}@media (hover:none){input,select,textarea{font-size:16px!important}button{min-height:36px}}`;

const json = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '');
// `boot` holds the title, people and saved values; `html` is the card itself.
export const framePage = (boot, html) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Living message</title><style>${BASE_CSS}</style><script>(${frameMain})(${json(boot)},${applyOp})</script></head><body>${html}</body></html>`;
