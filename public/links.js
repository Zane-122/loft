/* Links to this Loft: they open inside Loft, not in a new browser tab. And a link that was opened in a browser can carry on in the desktop app. */
(function () {
const APP_KEY = 'loft_open_links'; // what this browser should do with a link: "app", or "stay:<until when>"
const page = (hash) => hash.replace(/^#\/thread\//, '#/m/'); // the main window shows a thread next to its chat

// The part after the address ("#/m/123") when a link goes to a page in this Loft, else ''.
function loftPage(href) {
  try { const u = new URL(href, location.href); return u.origin === location.origin && u.pathname === '/' && !u.search && /^#\/./.test(u.hash) ? u.hash : ''; } catch { return ''; }
}
function loftGo(hash) {
  hash = page(hash);
  if ($('#modal-root').innerHTML) closeModal();
  if (innerWidth <= 720 && S.thread) closeThread(); // on a phone the thread covers the page you're going to
  if (location.hash === hash) onRoute().catch(fail); else location.hash = hash;
}
// A thread in its own window sends you to the main window.
function goInMain(hash) {
  try { if (!window.opener || window.opener.closed || !window.opener.loftGo) return false; window.opener.loftGo(hash); } catch { return false; }
  if (DESKTOP) DESKTOP.focus(); else window.opener.focus();
  return true;
}
document.addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('a[href]'); if (!a || e.defaultPrevented || e.button) return;
  const hash = loftPage(a.href); if (!hash) return;
  if (!DESKTOP && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return; // in a browser that still means a new tab
  if (document.body.classList.contains('thread-window')) {
    e.preventDefault(); if (!goInMain(hash)) window.open(`${location.origin}/${page(hash)}`, '_blank');
    return;
  }
  if (!a.target && !(DESKTOP && (e.metaKey || e.ctrlKey || e.shiftKey))) return; // Loft's own menus and lists already stay here
  e.preventDefault(); loftGo(hash);
});

// ---- from a browser to the desktop app
const computer = !DESKTOP && !IOS_APP && !/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) && !(/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1);
const opened = (performance.getEntriesByType('navigation')[0] || {}).type === 'navigate' && !window.opener ? loftPage(location.href) : '';
const link = computer && /\/(m|notes)\/\d+$/.test(opened) ? opened : ''; // a link someone shared: to a message or a note
let offered = false;
const choice = () => { const v = localStorage.getItem(APP_KEY) || ''; return v === 'app' ? 'app' : Number(v.split(':')[1]) > Date.now() ? 'stay' : ''; };
const bar = (text, buttons) => {
  let el = $('#app-link'); if (!el) { el = document.createElement('div'); el.id = 'app-link'; el.className = 'app-link'; document.body.prepend(el); }
  el.innerHTML = `<span>${text}</span>${buttons.map(([a, label, main]) => `<button type="button" class="btn sm ${main ? 'primary' : ''}" data-action="${a}">${label}</button>`).join('')}`;
};
// The browser asks before it opens an app, so this window loses focus. If it doesn't, there was no app to open.
function openInApp() {
  let left = !document.hasFocus();
  const gone = () => { left = true; }; window.addEventListener('blur', gone, { once: true });
  location.href = `loft://${location.host}/${link}`;
  setTimeout(() => {
    window.removeEventListener('blur', gone);
    if (left) { localStorage.setItem(APP_KEY, 'app'); bar('This link opens in the Loft app.', [['app-link-open', 'Open again'], ['app-link-stay', 'Stay in the browser']]); }
    else { localStorage.removeItem(APP_KEY); bar('That didn’t open anything. The Loft app may need an update first.', [['app-link-open', 'Try again'], ['app-link-stay', 'Stay in the browser']]); }
  }, 2500);
}
// Called once Loft knows who you are, or that you aren't signed in here.
async function offerApp() {
  if (DESKTOP) { if (S.me && DESKTOP.opensLinks) api('POST', '/api/me/app-links', {}).catch(() => {}); return; }
  if (!link || offered || choice() === 'stay') return;
  offered = true;
  if (choice() === 'app') return openInApp();
  if (S.me && !(await api('GET', '/api/me/app-links').catch(() => ({}))).on) return;
  bar(S.me ? 'Open this in the Loft app?' : 'Do you have the Loft app? You can open this link there.', [['app-link-open', 'Open in the app', true], ['app-link-stay', 'Stay here']]);
}
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action^="app-link-"]'); if (!el) return;
  if (el.dataset.action === 'app-link-open') return openInApp();
  localStorage.setItem(APP_KEY, `stay:${Date.now() + 7 * 864e5}`); $('#app-link').remove();
});
Object.assign(window, { loftPage, loftGo, offerApp });
})();
