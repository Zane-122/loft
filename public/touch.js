// Touch gestures for phones and tablets (loaded after app.js, uses its globals).
//   • swipe in from the left edge  → open the menu (the drawer follows your finger); swipe it back to close
//   • swipe a message left         → reply in a thread
//   • swipe a thread to the right  → close it
//   • press and hold a message     → actions sheet (react, reply, copy, pin…)
//   • drag a bottom sheet down     → close it
// A small tick (haptic) confirms each one in the iPhone app; elsewhere it uses vibration where the browser has it.
(function () {
  if (!('ontouchstart' in window) && !(navigator.maxTouchPoints > 0)) return;
  const phone = () => innerWidth <= 720;
  const app = () => document.getElementById('app');

  // ---- haptics
  window.haptic = function (kind) {
    try {
      const h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.loft;
      if (h) h.postMessage('haptic-' + (kind || 'light'));
      else if (navigator.vibrate) navigator.vibrate(kind === 'medium' ? 18 : kind === 'success' ? [8, 40, 8] : 8);
    } catch {}
  };

  // ---- one controller for all single-finger gestures
  let g = null; // current gesture
  let swallowClickUntil = 0;
  const INTERACTIVE = 'a, button, input, textarea, select, [contenteditable], .att, pre, .reaction, .edit-box, video, audio';

  function start(e) {
    if (e.touches.length !== 1) { cancelGesture(); return; }
    const t = e.touches[0], el = e.target;
    g = { x: t.clientX, y: t.clientY, t: Date.now(), dx: 0, dy: 0, lock: null, kind: null, el };

    const sidebar = document.querySelector('.sidebar');
    if (phone() && app() && !el.closest('.modal-backdrop')) {
      const open = app().classList.contains('drawer');
      if (!open && g.x <= 26) { g.kind = 'drawer-open'; g.w = sidebar.offsetWidth; }
      else if (open && (el.closest('.sidebar') || el.closest('.side-backdrop'))) { g.kind = 'drawer-close'; g.w = sidebar.offsetWidth; }
    }
    if (!g.kind && phone() && el.closest('.modal') && document.querySelector('.modal-backdrop')) {
      const modal = el.closest('.modal');
      if (modal.scrollTop <= 0 && !el.closest('input, textarea, select, [contenteditable]')) { g.kind = 'sheet'; g.modal = modal; }
    }
    if (!g.kind && phone() && el.closest('#thread-panel') && !document.getElementById('thread-panel').hidden && !document.body.classList.contains('thread-window')) {
      g.panel = document.getElementById('thread-panel'); g.kind = 'thread-close';
    }
    const chip = el.closest('.reaction[data-emoji]');
    if (chip && chip.dataset.id && typeof whoReacted === 'function') {
      g.chip = chip;
      g.press = setTimeout(() => {
        if (!g) return; g.pressed = true; g.kind = null; window.haptic('medium');
        try { getSelection().removeAllRanges(); } catch {}
        whoReacted(+chip.dataset.id, chip.dataset.emoji);
        const bd = document.querySelector('.modal-backdrop'); if (bd) bd.classList.add('arming');
      }, 380);
      return;
    }
    const msg = el.closest('.msg');
    if (msg && !msg.classList.contains('claude-typing') && !el.closest('.msg-actions, .edit-box, textarea, input')) {
      g.msg = msg;
      if (!el.closest(INTERACTIVE)) {
        g.press = setTimeout(() => longPress(), 430);
      }
      if (!g.kind && !msg.closest('#thread-panel') && msg.dataset.id && !msg.classList.contains('pending') && !S.picking && !el.closest(INTERACTIVE)) g.kind = 'msg-swipe';
    }
  }

  function longPress() {
    if (!g || g.lock || !g.msg || S.picking) return;
    const id = +g.msg.dataset.id; if (!id || typeof msgMenu !== 'function') return;
    g.pressed = true; g.kind = null;
    window.haptic('medium');
    swallowClickUntil = Date.now() + 700;
    try { getSelection().removeAllRanges(); } catch {}
    msgMenu(g.msg, id);
    const sheet = document.querySelector('.msg-menu.sheet'); if (sheet) sheet.classList.add('arming');
  }

  function move(e) {
    if (!g || e.touches.length !== 1) return;
    const t = e.touches[0];
    g.dx = t.clientX - g.x; g.dy = t.clientY - g.y;
    const adx = Math.abs(g.dx), ady = Math.abs(g.dy);
    if (g.press && (adx > 9 || ady > 9)) { clearTimeout(g.press); g.press = null; }
    // Dragging the conversation down hides the keyboard, like Messages does.
    if (g.dy > 26 && ady > adx && g.el.closest && g.el.closest('.messages') && /^(TEXTAREA|INPUT)$/.test((document.activeElement || {}).tagName || '')) document.activeElement.blur();
    if (g.pressed) return;
    if (!g.lock && (adx > 9 || ady > 9)) g.lock = adx > ady * 1.2 ? 'x' : 'y';
    if (!g.kind) return;

    if (g.kind === 'sheet') {
      if (g.lock !== 'y' || g.dy <= 0) { if (g.lock === 'x' || g.dy < 0) g.kind = null; return; }
      e.preventDefault();
      g.modal.style.transition = 'none'; g.modal.style.transform = `translateY(${g.dy}px)`;
      const bd = g.modal.closest('.modal-backdrop'); if (bd) bd.style.opacity = String(Math.max(.2, 1 - g.dy / 500));
      return;
    }
    if (g.lock !== 'x') { if (g.lock === 'y') g.kind = null; return; }

    if (g.kind === 'drawer-open' || g.kind === 'drawer-close') {
      const side = document.querySelector('.sidebar'), bd = document.querySelector('.side-backdrop');
      const base = g.kind === 'drawer-open' ? 0 : g.w;
      const shown = Math.max(0, Math.min(g.w, base + g.dx));
      if (g.kind === 'drawer-open' && g.dx < 0) return;
      e.preventDefault();
      app().classList.add('dragging');
      side.style.transform = `translateX(${shown - g.w}px)`;
      bd.style.opacity = String(shown / g.w); bd.style.pointerEvents = 'none';
      g.shown = shown; return;
    }
    if (g.kind === 'thread-close') {
      if (g.dx <= 0) { if (g.dx < -9) g.kind = g.msg && !g.msg.closest('#thread-panel') ? 'msg-swipe' : null; return; }
      e.preventDefault();
      g.panel.style.transition = 'none'; g.panel.style.transform = `translateX(${g.dx}px)`; return;
    }
    if (g.kind === 'msg-swipe') {
      if (g.dx > 0) { g.kind = null; return; }
      e.preventDefault();
      const pull = Math.max(g.dx * 0.7, -92);
      g.msg.style.transition = 'none'; g.msg.style.transform = `translateX(${pull}px)`;
      let hint = g.msg.querySelector(':scope > .swipe-hint');
      if (!hint) { hint = document.createElement('div'); hint.className = 'swipe-hint'; hint.textContent = '↩︎'; g.msg.appendChild(hint); }
      const p = Math.min(1, -g.dx / 70);
      hint.style.opacity = String(p); hint.style.transform = `translate(${(1 - p) * 14}px, -50%) scale(${.6 + .4 * p})`;
      const armed = -g.dx >= 70;
      if (armed !== !!g.armed) { g.armed = armed; hint.classList.toggle('armed', armed); if (armed) window.haptic('light'); }
    }
  }

  function end(e) {
    if (!g) return;
    const x = g; g = null;
    if (x.press) clearTimeout(x.press);
    if (x.pressed) {
      e.preventDefault();
      swallowClickUntil = Date.now() + 700;
      // the sheet ignores touches until the finger that opened it has left the screen
      setTimeout(() => document.querySelectorAll('.msg-menu.arming, .modal-backdrop.arming').forEach((n) => n.classList.remove('arming')), 250);
      return;
    }
    const fast = Math.abs(x.dx) / Math.max(1, Date.now() - x.t) > 0.5;

    if (x.kind === 'sheet' && x.lock === 'y' && x.dy > 0) {
      const bd = x.modal.closest('.modal-backdrop');
      if (x.dy > 110 || (fast || x.dy / Math.max(1, Date.now() - x.t) > .6) && x.dy > 40) { window.haptic('light'); closeModal(); }
      else { x.modal.style.transition = 'transform .2s'; x.modal.style.transform = ''; if (bd) bd.style.opacity = ''; setTimeout(() => { x.modal.style.transition = ''; }, 220); }
      return;
    }
    if ((x.kind === 'drawer-open' || x.kind === 'drawer-close') && x.shown != null) {
      const side = document.querySelector('.sidebar'), bd = document.querySelector('.side-backdrop');
      const open = x.kind === 'drawer-open' ? (x.shown > x.w * 0.4 || x.dx > 40 && fast) : !(x.shown < x.w * 0.6 || x.dx < -40 && fast);
      app().classList.remove('dragging'); side.style.transform = ''; bd.style.opacity = ''; bd.style.pointerEvents = '';
      app().classList.toggle('drawer', open);
      if (open !== (x.kind === 'drawer-close')) window.haptic('light');
      swallowClickUntil = Date.now() + 400; return;
    }
    if (x.kind === 'thread-close' && x.lock === 'x' && x.dx > 0) {
      const p = x.panel;
      if (x.dx > 90 || x.dx > 30 && fast) {
        window.haptic('light'); p.style.transition = 'transform .2s'; p.style.transform = 'translateX(100%)';
        setTimeout(() => { closeThread(); p.style.transition = ''; p.style.transform = ''; }, 200);
      } else { p.style.transition = 'transform .2s'; p.style.transform = ''; setTimeout(() => { p.style.transition = ''; }, 220); }
      swallowClickUntil = Date.now() + 400; return;
    }
    if (x.msg && x.kind === 'msg-swipe') {
      const m = x.msg, hint = m.querySelector(':scope > .swipe-hint');
      m.style.transition = 'transform .2s'; m.style.transform = '';
      if (hint) { hint.style.opacity = '0'; setTimeout(() => hint.remove(), 220); }
      setTimeout(() => { m.style.transition = ''; }, 220);
      if (x.lock === 'x' && -x.dx >= 70) { swallowClickUntil = Date.now() + 400; if (typeof openThread === 'function') openThread(+m.dataset.id); }
    }
  }

  function cancelGesture() {
    if (!g) return;
    const x = g; g = null;
    if (x.press) clearTimeout(x.press);
    app() && app().classList.remove('dragging');
    for (const el of [document.querySelector('.sidebar'), x.panel, x.modal, x.msg]) if (el) { el.style.transform = ''; el.style.transition = ''; }
    const bd = document.querySelector('.side-backdrop'); if (bd) { bd.style.opacity = ''; bd.style.pointerEvents = ''; }
    const hint = x.msg && x.msg.querySelector(':scope > .swipe-hint'); if (hint) hint.remove();
  }

  document.addEventListener('touchstart', start, { passive: true });
  document.addEventListener('touchmove', move, { passive: false });
  document.addEventListener('touchend', end, { passive: false });
  document.addEventListener('touchcancel', cancelGesture, { passive: true });

  // A press-and-hold or a swipe must not also count as a tap on whatever is under the finger afterwards.
  document.addEventListener('click', (e) => {
    if (Date.now() < swallowClickUntil) { e.stopImmediatePropagation(); e.preventDefault(); }
  }, true);
  // While the actions sheet is open, a tap outside only closes it (it must not also open whatever is underneath).
  document.addEventListener('click', (e) => {
    const sheet = document.querySelector('.msg-menu.sheet');
    if (sheet && Date.now() >= swallowClickUntil && !sheet.contains(e.target)) {
      e.stopPropagation(); e.preventDefault();
      sheet.remove(); document.querySelectorAll('.msg.menu-open').forEach((x) => x.classList.remove('menu-open'));
    }
  }, true);
  document.addEventListener('contextmenu', (e) => { if (e.target.closest && e.target.closest('.msg')) e.preventDefault(); });

  // ---- feedback on taps
  document.addEventListener('click', (e) => {
    if (Date.now() < swallowClickUntil) return;
    const t = e.target.closest && e.target.closest('.tb, .topic-link, .side-link, .tab, .reaction, .mm-react button, .send-btn, .btn.primary, .cal-bar button, [data-c="nav"]');
    if (t) window.haptic(t.matches('.tb, .topic-link, .side-link, .tab') ? 'select' : 'light');
  });
  document.addEventListener('submit', (e) => { if (e.target.matches && e.target.matches('form.composer')) window.haptic('success'); }, true);

  // ---- keyboard: the tab bar steps aside while typing, and the page snaps back when the keyboard goes
  const isField = (el) => el && /^(TEXTAREA|INPUT)$/.test(el.tagName);
  document.addEventListener('focusin', (e) => { if (phone() && isField(e.target)) document.body.classList.add('typing'); });
  // A field that disappears while focused (signing in, changing topic) never reports focusout, so check now and then.
  setInterval(() => { if (document.body.classList.contains('typing') && !isField(document.activeElement)) document.body.classList.remove('typing'); }, 700);
  document.addEventListener('focusout', () => {
    setTimeout(() => {
      if (isField(document.activeElement)) return;
      document.body.classList.remove('typing'); window.scrollTo(0, 0); document.documentElement.scrollTop = 0;
    }, 60);
  });
  if (window.visualViewport) {
    let lastH = visualViewport.height;
    const pin = () => {
      const v = visualViewport;
      // The keyboard's own "done" button hides it but leaves the field focused; iOS then ignores the next tap on it. Let go of it.
      if (phone() && v.height - lastH > 80 && isField(document.activeElement)) document.activeElement.blur();
      lastH = v.height;
      if (!isField(document.activeElement)) window.scrollTo(0, 0);
    };
    visualViewport.addEventListener('resize', pin);
    visualViewport.addEventListener('scroll', pin);
    document.addEventListener('focusin', () => setTimeout(pin, 120));
  }

  // ---- message box: tapping anywhere on the rounded bar focuses it, and its buttons never steal focus
  // (a blur on the first tap hid the tools row and moved the page, so the tap on @ / attach / urgent landed on nothing)
  document.addEventListener('mousedown', (e) => {
    if (e.target.closest && e.target.closest('.composer-bar button, .composer-bar .cbtn')) e.preventDefault();
  });
  document.addEventListener('click', (e) => {
    if (Date.now() < swallowClickUntil) return;
    const box = e.target.closest && e.target.closest('.composer-box');
    if (!box || e.target.closest('button, a, input, textarea, .pending-atts')) return;
    const ta = box.querySelector('textarea'); if (ta) ta.focus();
  });
})();
