/* The account page: profile, status, notifications, look, connected AIs and sign-in. Uses app.js globals. */
let ACCT = null;
async function loadAccount() {
  $('#main-body').innerHTML = '<div class="list-view" id="account-view"><div class="empty">Loading…</div></div>';
  const [info] = await Promise.all([api('GET', '/api/me/account'), refreshAiStatus()]);
  if (S.route.tab !== 'account') return;
  ACCT = info; S.me = info.user;
  const sec = (title, sub, html) => `<section class="acct-sec"><div class="acct-head"><h3>${title}</h3>${sub ? `<p>${sub}</p>` : ''}</div><div class="acct-body">${html}</div></section>`;
  const on = notifyReady() || IOS_APP;
  $('#account-view').innerHTML = `<div class="acct">
    ${sec('Profile', 'What your teammates see', '<div id="acct-profile"></div>')}
    ${sec('Notifications', IOS_APP ? 'On this iPhone' : 'On this device', `<div class="acct-row"><span>${IOS_APP ? 'Mentions and replies in your threads' : on ? '<b>On</b>' : window.Notification && Notification.permission === 'denied' ? '<b>Blocked</b> on this device' : '<b>Off</b>'}<small class="muted">To pause them for a while, set a status</small></span><button type="button" class="btn sm" data-action="notify-open">${on ? 'Details and test' : window.Notification && Notification.permission === 'default' ? 'Turn on' : 'How to fix'}</button></div>`)}
    ${sec('Appearance', 'Saved on this device', themeGrid())}
    ${sec('Connected AI', 'Apps that can work in Loft as you', `${aiStatusHtml()}<div><button type="button" class="btn sm" data-action="connect-ai">✦ Connect an AI</button></div>`)}
    ${sec('Sign-in', 'Your key is your password', `
      <p class="acct-note">Use this key to sign in on another device. <b>Save it somewhere safe</b>, like a password manager: without it you can’t sign back in. Don’t share it.</p>
      <div class="row"><span class="secret" id="acct-key">••••••••••••••••••••••••</span><button type="button" class="btn sm" data-acct="show-key">Show</button><button type="button" class="btn sm" data-acct="copy-key">Copy</button></div>
      <div class="acct-row"><span>Make a new key<small class="muted">Signs out your other devices and disconnects your AIs</small></span><button type="button" class="btn sm" data-acct="new-key">New key…</button></div>
      <div class="acct-row"><span>Sign out<small class="muted">Only on this device</small></span><button type="button" class="btn sm" data-action="logout">Sign out…</button></div>`)}
    ${info.owner ? sec('Workspace', 'You created this workspace', '<div class="acct-row"><span>Wipe all content<small class="muted">Deletes everything everyone has written</small></span><button type="button" class="btn sm acct-danger" data-action="clear-all-open">Wipe…</button></div>') : ''}
    <p class="acct-foot muted">Joined ${esc(S.config.workspace)} on ${new Date(info.joined_at).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' })}</p></div>`;
  renderAccountProfile();
}
// Redrawn whenever your profile changes, here or on another device. A half-typed name is kept.
function renderAccountProfile() {
  const box = $('#acct-profile'); if (!box || !ACCT) return;
  const old = $('input[name=name]', box), typed = old && old.value !== old.defaultValue ? old.value : null, focused = old && document.activeElement === old;
  const st = statusFor(S.me.id);
  box.innerHTML = `<div class="acct-top"><button type="button" class="acct-photo" data-acct="photo" aria-label="Change photo">${avatar(S.me, 'xl')}</button>
      <div class="acct-photo-btns"><button type="button" class="btn sm" data-acct="photo">${S.me.photo ? 'Change photo' : 'Add a photo'}</button>${S.me.photo ? '<button type="button" class="btn sm" data-acct="photo-remove">Remove</button>' : ''}</div></div>
    ${S.me.photo ? '' : `<div class="acct-colors" role="group" aria-label="Your colour">${ACCT.colors.map((c, i) => `<button type="button" data-acct="color" data-c="${c}" class="${c === S.me.color ? 'on' : ''}" style="background:${c}" aria-label="Colour ${i + 1}" aria-pressed="${c === S.me.color}"></button>`).join('')}</div>`}
    <form class="acct-name"><label>Name<div class="row"><input name="name" maxlength="32" required autocomplete="off" value="${esc(S.me.name)}"><button class="btn primary sm" hidden>Save</button></div></label></form>
    <div class="acct-row"><span>${st ? esc(statusLine(st)) : 'No status'}<small class="muted">${st ? esc(statusTitle(st).slice(statusLine(st).length).replace(/^ · /, '') || 'Until you clear it') : 'Tell people you’re busy, and pause notifications'}</small></span><button type="button" class="btn sm" data-action="status-open">${st ? 'Change' : 'Set a status'}</button></div>`;
  const form = $('form', box), input = form.name && form.elements.name, saveBtn = $('button', form);
  if (typed != null) { input.value = typed; if (focused) input.focus(); }
  const paint = () => { saveBtn.hidden = input.value.trim() === S.me.name || !input.value.trim(); };
  input.oninput = paint; paint();
  form.onsubmit = async (e) => {
    e.preventDefault(); const name = input.value.trim(); if (!name || name === S.me.name) return;
    try { const { user } = await api('PATCH', '/api/me', { name }); input.value = input.defaultValue; input.blur(); handleEvent({ type: 'user.updated', user }); toast(`You’re now ${user.name}`); } catch (err) { fail(err); }
  };
}

// The picture is cropped to a small square here, so uploads are quick and camera details (like location) are left behind.
async function squarePhoto(file) {
  const img = await createImageBitmap(file), side = Math.min(img.width, img.height), c = document.createElement('canvas');
  c.width = c.height = 320; const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, 320, 320); g.imageSmoothingQuality = 'high';
  g.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 320, 320); img.close();
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('empty'))), 'image/jpeg', 0.88));
}
async function setPhoto(file) {
  let blob; try { blob = await squarePhoto(file); } catch { return toast('That file can’t be used as a photo. Try a JPEG or PNG.'); }
  const res = await fetch('/api/me/photo', { method: 'PUT', headers: { Authorization: `Bearer ${S.token}`, 'Content-Type': 'image/jpeg' }, body: blob });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return toast(data.error || 'Could not save the photo');
  handleEvent({ type: 'user.updated', user: data.user }); toast('Photo updated');
}
function pickPhoto() {
  // Kept in the page while the picker is open: iOS forgets a loose one, and the chosen photo with it.
  let i = $('#acct-file');
  if (!i) { i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*'; i.id = 'acct-file'; i.hidden = true; document.body.appendChild(i); }
  i.value = ''; i.onchange = () => { if (i.files[0]) setPhoto(i.files[0]).catch(fail); };
  i.click();
}

const copyKey = () => navigator.clipboard.writeText(S.token).then(() => toast('Key copied. Keep it somewhere safe.'), () => toast('Could not copy. Use Show and copy it by hand.'));
function newKeyModal() {
  const m = openModal(`<h3>Make a new key?</h3>
    <p style="line-height:1.5;margin:0">Do this if someone may have seen your key, or you lost a device. Your old key stops working right away:</p>
    <ul class="acct-list"><li>your other devices are signed out</li><li>your connected AIs stop working until you connect them again</li><li>this device stays signed in</li></ul>
    <div class="actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Make a new key</button></div>`, { form: true });
  m.onsubmit = async (e) => {
    e.preventDefault(); const go = $('button.primary', m); if (go.disabled) return; go.disabled = true;
    const key = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('loft_token_next', key); // saved first: see findKey
    try { await api('POST', '/api/me/key', { key }); } catch (err) {
      if (err.status) { localStorage.removeItem('loft_token_next'); go.disabled = false; return fail(err); }
      closeModal(); toast('Lost the connection. Checking…'); return checkKey(); // it may have worked
    }
    S.token = key; localStorage.setItem('loft_token', key); localStorage.removeItem('loft_token_next');
    connectEvents(true);
    if (S.pushToken) api('POST', '/api/push/register', { token: S.pushToken, env: S.pushEnv }).catch(() => {});
    const d = openModal(`<h3>Your new key is ready</h3><p style="line-height:1.5;margin:0">Save it now, then use it to sign in on your other devices.</p>
      <div class="row"><span class="secret" style="white-space:normal;overflow-wrap:anywhere">${key}</span><button type="button" class="btn sm" data-acct="copy-key">Copy</button></div>
      <div class="actions"><button type="button" class="btn primary" data-close>Done</button></div>`);
    return d;
  };
}
function signOutModal() {
  const m = openModal(`<h3>Sign out on this device?</h3>
    <p style="line-height:1.5;margin:0">You need your sign-in key to come back as <b>${esc(S.me.name)}</b>. Without it, this account can’t be opened again.</p>
    <div><button type="button" class="btn" data-acct="copy-key">Copy my key</button></div>
    <div class="actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Sign out</button></div>`, { form: true });
  m.onsubmit = async (e) => {
    e.preventDefault();
    if (S.pushToken) await api('POST', '/api/push/unregister', { token: S.pushToken }).catch(() => {});
    localStorage.removeItem('loft_token'); localStorage.removeItem('loft_token_next'); location.reload();
  };
}
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-acct]'); if (!el) return;
  try {
    switch (el.dataset.acct) {
      case 'photo': return pickPhoto();
      case 'photo-remove': return handleEvent({ type: 'user.updated', user: (await api('DELETE', '/api/me/photo')).user });
      case 'color': return handleEvent({ type: 'user.updated', user: (await api('PATCH', '/api/me', { color: el.dataset.c })).user });
      case 'show-key': { const k = $('#acct-key'), shown = k.textContent === S.token; k.textContent = shown ? '•'.repeat(24) : S.token; k.classList.toggle('shown', !shown); el.textContent = shown ? 'Show' : 'Hide'; return; }
      case 'copy-key': return copyKey();
      case 'new-key': return newKeyModal();
    }
  } catch (err) { fail(err); }
});
