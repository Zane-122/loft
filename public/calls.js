/* Calls: talk in a topic or a direct message, and share your screen from a computer. The sound and the screen go straight from device
   to device (WebRTC); the server only says who is in and passes on the notes two devices need to find each other. There is no video
   calling: the camera is never asked for. Uses app.js globals. */
(() => {
const ua = navigator.userAgent, iosApp = /LoftiOS\/(\d+\.\d+)/.exec(ua);
const onPhone = /iPhone|iPad|iPod|Android/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
const devices = navigator.mediaDevices;
const canShare = !onPhone && !!(devices && devices.getDisplayMedia) && (!DESKTOP || !!DESKTOP.callStart);
const inMain = () => !document.body.classList.contains('thread-window');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const randomId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
const person = (id) => S.users.find((u) => u.id === id) || { id, name: 'Someone', color: '#999' };
const placeName = (topicId) => { const d = dmOf(topicId), t = topicById(topicId); return d ? dmName(d) : t ? `#${t.name}` : 'Call'; };
const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}`; };

const svg = (d) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  phone: svg('<path d="M6.6 3.5 9 4l1.2 4-2 1.6a13 13 0 0 0 6.2 6.2l1.6-2 4 1.2.5 2.4a2 2 0 0 1-2 2.6A16 16 0 0 1 4 5.5a2 2 0 0 1 2.6-2z"/>'),
  mic: svg('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/>'),
  off: svg('<path d="M9 9v2a3 3 0 0 0 4.6 2.5M15 10V6a3 3 0 0 0-5.7-1.3M5.5 11.5a6.5 6.5 0 0 0 10.2 5.3M18.5 11.5a6.4 6.4 0 0 1-.7 2.9M12 18v3M4 4l16 16"/>'),
  screen: svg('<rect x="3" y="4" width="18" height="12.5" rx="2"/><path d="M9 20.5h6M12 13V8M9.5 10 12 7.5 14.5 10"/>'),
  big: svg('<path d="M14 4h6v6M10 20H4v-6M20 4l-6.5 6.5M4 20l6.5-6.5"/>'),
};

const calls = new Map(); // topic id -> the call going on there
let my = null;           // the call this window is in: { topicId, peer, on, links: Map(device -> link), stream, muted, share, ... }
const rung = new Set();  // calls already announced, so nothing is announced twice

// ------------------------------------------------------------------ one line to one other device
// The device with the smaller id starts. When something breaks it starts again from nothing, with a new number (s) so that late notes
// from the attempt before are ignored. Inside one attempt either side may change things (a shared screen), see "perfect negotiation".
function open(link, s) {
  shut(link);
  const pc = new RTCPeerConnection({ iceServers: my.ice, bundlePolicy: 'max-bundle' });
  Object.assign(link, { pc, s, born: Date.now(), making: false, ignore: false, sender: null, since: Date.now() });
  const live = () => my && link.pc === pc;
  pc.onicecandidate = (e) => { if (live() && e.candidate) tell(link, { c: e.candidate.toJSON() }); };
  pc.onnegotiationneeded = async () => {
    try { link.making = true; await pc.setLocalDescription(); if (live()) tell(link, { d: pc.localDescription }); } catch (e) { if (live()) console.error('[call]', e); } finally { link.making = false; }
  };
  pc.ontrack = ({ track }) => {
    if (!live()) return;
    if (track.kind === 'audio') { link.audio.srcObject = new MediaStream([track]); play(link); } else { link.screen = new MediaStream([track]); paintStage(); }
  };
  pc.onconnectionstatechange = () => {
    if (!live()) return;
    if (pc.connectionState === 'connected') { link.since = 0; link.tries = 0; link.ok = true; my.t0 = my.t0 || Date.now(); if (link.sender) tune(link.sender); }
    else { link.ok = false; if (!link.since) link.since = Date.now(); if (pc.connectionState === 'failed') again(link); }
    paintBar();
  };
  for (const t of my.stream.getTracks()) pc.addTrack(t, my.stream);
  if (my.share) showTo(link);
}
function shut(link) {
  if (link.pc) { link.pc.onicecandidate = link.pc.onnegotiationneeded = link.pc.ontrack = link.pc.onconnectionstatechange = null; link.pc.close(); }
  link.pc = null; link.ok = false; link.screen = null; link.sender = null;
}
function again(link) {
  link.since = Date.now(); link.tries++;
  if (link.first) open(link, randomId().slice(0, 8)); else tell(link, { again: true });
}
// Notes go out one bunch at a time, so they arrive in order.
function tell(link, note) { link.out.push({ s: link.s, ...note }); post(link); }
async function post(link) {
  if (link.posting) return;
  link.posting = true;
  while (my && my.links.get(link.peer) === link && link.out.length) {
    const data = link.out.splice(0);
    try { const r = await api('POST', '/api/calls/signal', { peer: my.peer, to: link.peer, data }); if (!r.heard) { link.out.unshift(...data); await wait(800); } }
    catch (e) { if (e.status) break; link.out.unshift(...data); await wait(1500); } // no network: try again. They are gone: never mind
  }
  link.posting = false;
}
async function hear(link, n) {
  if (n.again) { if (link.first && (!link.pc || link.pc.signalingState !== 'stable' || Date.now() - link.born > 3000)) again(link); return; }
  if (n.d && n.d.type === 'offer' && !link.first && n.s !== link.s) open(link, n.s);
  const pc = link.pc;
  if (!pc || n.s !== link.s) return;
  if (n.d) {
    const clash = n.d.type === 'offer' && (link.making || pc.signalingState !== 'stable');
    link.ignore = link.first && clash; if (link.ignore) return;
    await pc.setRemoteDescription(n.d);
    if (n.d.type === 'offer') { await pc.setLocalDescription(); tell(link, { d: pc.localDescription }); }
  } else if (n.c) { try { await pc.addIceCandidate(n.c); } catch (e) { if (!link.ignore) throw e; } }
}
function signal(ev) {
  if (!my || ev.to !== my.peer) return;
  if (!my.on) return void my.early.push(ev);
  const link = my.links.get(ev.from); if (!link) return;
  for (const n of ev.data) link.hearing = link.hearing.then(() => my && my.links.get(link.peer) === link && hear(link, n)).catch((e) => console.error('[call]', e));
}
function play(link) { link.audio.play().then(() => { if (my && my.silent) { my.silent = false; paintBar(); } }, (e) => { if (my && e.name === 'NotAllowedError') { my.silent = true; paintBar(); } }); }

// Lines to everyone who is in, and to nobody else.
function sync() {
  const call = my && calls.get(my.topicId); if (!my || !my.on || !call) return;
  const there = new Map(call.people.filter((p) => p.peer !== my.peer).map((p) => [p.peer, p]));
  for (const [peer, link] of my.links) {
    if (there.has(peer)) { link.gone = 0; continue; }
    // Not on the list but still on the line: the server may have just started again, so give them a moment to come back.
    link.gone = link.gone || Date.now();
    if (!link.ok || Date.now() - link.gone > 15_000) { shut(link); link.audio.remove(); my.links.delete(peer); }
  }
  for (const [peer, p] of there) {
    if (my.links.has(peer)) continue;
    const link = { peer, user: p.user_id, first: my.peer < peer, out: [], hearing: Promise.resolve(), tries: 0, since: Date.now(), audio: document.createElement('audio') };
    link.audio.autoplay = true; link.audio.setAttribute('playsinline', ''); link.audio.hidden = true; document.body.append(link.audio);
    my.links.set(peer, link);
    if (link.first) open(link, randomId().slice(0, 8));
  }
}

// ------------------------------------------------------------------ joining and leaving
const WHY = {
  denied: () => (DESKTOP ? `Loft can’t use the microphone. Turn it on in ${DESKTOP.platform === 'darwin' ? 'System Settings → Privacy & Security → Microphone' : 'Settings → Privacy & security → Microphone'}, then try again.`
    : iosApp ? 'Loft can’t use the microphone. Turn it on in Settings → Loft, then try again.' : 'Your browser blocked the microphone. Allow it for this page, then try again.'),
  'no-mic': () => 'I can’t find a microphone. Plug one in, then try again.',
  busy: () => 'Another app is using the microphone. Close it, then try again.',
};
const explain = (title, text) => void openModal(`<h3>${title}</h3><p class="call-why">${text}</p><div class="actions"><button type="button" class="btn primary" data-close>OK</button></div>`);
async function openMic() {
  if (DESKTOP) { const r = await DESKTOP.callStart(); if (!r.ok) throw Object.assign(new Error(), { why: 'denied' }); }
  try { return await devices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
  catch (e) { throw Object.assign(e, { why: { NotAllowedError: 'denied', SecurityError: 'denied', NotFoundError: 'no-mic', OverconstrainedError: 'no-mic', NotReadableError: 'busy' }[e.name] }); }
}
async function join(topicId) {
  if (my && my.topicId === topicId) return;
  if ((DESKTOP && !DESKTOP.callStart) || (iosApp && Number(iosApp[1]) < 1.3)) return explain('Update Loft to make calls', `This version of the Loft app can’t make calls yet. Update the app, or open Loft in ${onPhone ? 'Safari' : 'your browser'} for now.`);
  if (!devices || !devices.getUserMedia || !window.RTCPeerConnection) return explain('Calls don’t work here', window.isSecureContext ? 'This browser can’t make calls. Try Chrome, Safari, Edge or Firefox.' : 'Calls only work when Loft’s address starts with https.');
  leave();
  const me = my = { topicId, peer: randomId(), on: false, links: new Map(), early: [], muted: false, share: null, big: false, t0: 0 };
  hush(); paintBar(); marks();
  try {
    me.stream = await openMic(); if (my !== me) return void stopAll(me);
    const track = me.stream.getAudioTracks()[0];
    track.enabled = !me.muted; track.onended = () => { if (my === me) { leave(); toast('The microphone stopped, so you left the call'); } };
    listenToMe(me);
    await enter(me);
  } catch (e) {
    if (my === me) leave(); else stopAll(me);
    if (e.why && WHY[e.why]) explain('No microphone', WHY[e.why]()); else fail(e);
  }
}
async function enter(me, back = false) {
  const r = await api('POST', '/api/calls/join', { topic: String(me.topicId), peer: me.peer, muted: me.muted, back });
  if (my !== me) { api('POST', '/api/calls/leave', { peer: me.peer }).catch(() => {}); return; } // hung up in the meantime
  me.ice = r.ice; me.relay = r.relay; me.on = true; if (!dmOf(me.topicId)) me.t0 = Date.now() - r.call.age;
  calls.set(me.topicId, r.call); sync();
  for (const ev of me.early.splice(0)) signal(ev);
  paintBar(); marks();
}
function stopAll(m) {
  if (m.stream) for (const t of m.stream.getTracks()) { t.onended = null; t.stop(); }
  if (m.share) for (const t of m.share.getTracks()) { t.onended = null; t.stop(); }
  if (m.ears) m.ears.close().catch(() => {});
  for (const l of m.links.values()) { shut(l); l.audio.remove(); }
  if (DESKTOP && DESKTOP.callEnd && (!my || my === m)) DESKTOP.callEnd();
}
function leave(tellServer = true) {
  const m = my; if (!m) return;
  my = null; stopAll(m);
  if (tellServer) fetch('/api/calls/leave', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${S.token}`, 'X-Loft-Session': SESSION }, body: JSON.stringify({ peer: m.peer }) }).catch(() => {});
  paintBar(); marks();
}
const moved = () => { leave(false); toast('Your call moved to your other device'); };
let hailing = null;
async function hello() { // tells the server this device is still here, and what it does; one at a time, so the last word is the right one
  while (hailing) await hailing.catch(() => {});
  try { await (hailing = say()); } finally { hailing = null; }
}
async function say() {
  const me = my; if (!me || !me.on) return;
  try { const { call } = await api('POST', '/api/calls/hello', { peer: me.peer, muted: me.muted, sharing: !!me.share }); if (my === me) changed({ topic_id: me.topicId, call }); }
  catch (e) {
    if (my !== me) return;
    if (e.status === 410) return moved();
    if (e.status === 404) await enter(me, true).catch((err) => { if (my !== me || !err.status) return; if (err.status === 410) moved(); else { leave(); fail(err); } }); // the server started again, or lost sight of this device
    else if (e.status === 401) leave(); else if (e.status) throw e;
  }
}
setInterval(() => hello().catch(() => {}), 10_000);
setInterval(() => { // a line that doesn't come up, or went down
  if (!my || !my.on) return;
  const b = $('#call-bar b'); if (b && b.textContent !== placeName(my.topicId)) paintBar();
  sync();
  for (const l of my.links.values()) if (!l.gone && l.since && Date.now() - l.since > Math.min(10_000 + l.tries * 5000, 30_000)) { again(l); paintBar(); }
}, 2000);
addEventListener('pagehide', () => leave());

// ------------------------------------------------------------------ mute and share
function mute() { if (!my) return; my.muted = !my.muted; if (my.stream) my.stream.getAudioTracks()[0].enabled = !my.muted; paintBar(); hello().catch(fail); }
const BLOCKED = () => `Turn on ${DESKTOP ? 'Loft' : 'your browser'} in System Settings → Privacy &amp; Security → Screen &amp; System Audio Recording, then open it again.`;
async function share() {
  const me = my; if (!me || !me.on) return;
  if (me.share) return stopShare();
  let st;
  try { st = await devices.getDisplayMedia({ video: { width: { max: 2560 }, height: { max: 1600 }, frameRate: { ideal: 15, max: 30 } }, audio: false }); }
  catch (e) {
    if (DESKTOP) return void ($('#modal-root').firstChild || toast('Nothing was shared')); // cancelled, or already explained
    if (e.name === 'NotAllowedError' && !/system/i.test(e.message)) return; // changed their mind
    return explain('Can’t share your screen', /Mac/.test(ua) ? BLOCKED() : 'Loft couldn’t get a picture of your screen. Try again.');
  }
  const track = st.getVideoTracks()[0];
  if (my !== me) return void track.stop();
  track.contentHint = 'detail'; me.share = st; track.onended = () => { if (my === me && me.share === st) stopShare(); };
  try { await hello(); } catch (e) { track.stop(); me.share = null; paintBar(); return fail(e); }
  if (my !== me || me.share !== st) return;
  for (const l of me.links.values()) if (l.pc) showTo(l);
  paintBar();
}
function showTo(link) { link.sender = link.pc.addTrack(my.share.getVideoTracks()[0], my.share); tune(link.sender); }
function tune(sender) { // sharp text matters more than smooth movement, and it has to fit through a home connection once per person
  try { const p = sender.getParameters(); if (!p.encodings || !p.encodings.length) return; p.encodings[0].maxBitrate = 2_500_000; p.degradationPreference = 'maintain-resolution'; sender.setParameters(p).catch(() => {}); } catch {}
}
function stopShare() {
  const st = my && my.share; if (!st) return;
  my.share = null; for (const t of st.getTracks()) { t.onended = null; t.stop(); }
  for (const l of my.links.values()) if (l.pc && l.sender) { try { l.pc.removeTrack(l.sender); } catch {} l.sender = null; }
  paintBar(); hello().catch(fail);
}

// The desktop app sends small pictures of what can be shared, unless the computer has a picker of its own.
if (DESKTOP && DESKTOP.onCallPick) DESKTOP.onCallPick((list) => {
  if (!list.length) { DESKTOP.callPicked(null); return explain('Can’t share your screen', DESKTOP.platform === 'darwin' ? BLOCKED() : 'Loft couldn’t get a picture of your screen. Try again.'); }
  const group = (title, l) => (l.length ? `<div class="theme-kind">${title}</div><div class="pick-grid">${l.map((s) => `<button type="button" data-pick="${esc(s.id)}"><img src="${esc(s.picture)}" alt=""><span>${esc(s.name)}</span></button>`).join('')}</div>` : '');
  const m = openModal(`<h3>Share your screen</h3>${group('Whole screen', list.filter((s) => s.screen))}${group('One window', list.filter((s) => !s.screen))}<div class="actions"><button type="button" class="btn" data-close>Cancel</button></div>`, { cls: 'wide' });
  let picked = null;
  for (const b of $$('[data-pick]', m)) b.onclick = () => { picked = b.dataset.pick; closeModal(); };
  const gone = new MutationObserver(() => { if (!m.isConnected) { gone.disconnect(); DESKTOP.callPicked(picked); } });
  gone.observe($('#modal-root'), { childList: true });
});

// ------------------------------------------------------------------ who is talking
function listenToMe(m) {
  try { const ctx = m.ears = new AudioContext(), a = m.level = ctx.createAnalyser(); a.fftSize = 512; ctx.createMediaStreamSource(m.stream).connect(a); } catch { m.ears = null; }
}
const buf = new Float32Array(512);
function loud(peer) {
  if (peer === my.peer) { if (my.muted || !my.level) return false; my.level.getFloatTimeDomainData(buf); let s = 0; for (const v of buf) s += v * v; return Math.sqrt(s / buf.length) > 0.012; }
  const l = my.links.get(peer); if (!l || !l.ok) return false;
  try { return l.pc.getReceivers().some((r) => r.track.kind === 'audio' && r.getSynchronizationSources().some((x) => (x.audioLevel || 0) > 0.012)); } catch { return false; }
}
const heardAt = new Map();
setInterval(() => {
  if (!my || document.hidden) return;
  const now = Date.now();
  for (const el of $$('#call-bar .call-who')) { if (loud(el.dataset.peer)) heardAt.set(el.dataset.peer, now); el.classList.toggle('talking', now - (heardAt.get(el.dataset.peer) || 0) < 350); }
  const t = $('#call-bar .call-time'); if (t) { const s = state(); if (t.textContent !== s) t.textContent = s; }
}, 150);

// ------------------------------------------------------------------ on the screen
function state() {
  if (!my.on) return 'Connecting…';
  const c = calls.get(my.topicId), n = c ? c.people.length : 1, dm = dmOf(my.topicId);
  if (n < 2) return !dm ? 'Only you so far' : c && c.declined ? `${dmName(dm)} can’t talk now` : c && c.ring ? 'Calling…' : c && c.answered ? `${dmName(dm)} left` : 'No answer';
  const lost = [...my.links.values()].filter((l) => !l.ok && !l.gone);
  if (lost.length) return lost.some((l) => l.tries > 2) ? `Can’t reach ${lost.map((l) => person(l.user).name).join(', ')}` : 'Connecting…';
  return clock(Date.now() - my.t0);
}
function paintBar() {
  const bar = $('#call-bar'); if (!bar) return;
  document.body.classList.toggle('in-call', !!my);
  if (!my) { bar.hidden = true; bar.innerHTML = ''; paintStage(); return; }
  const c = calls.get(my.topicId), t = topicById(my.topicId), people = c && my.on ? c.people : [{ peer: my.peer, user_id: S.me.id }], other = people.find((p) => p.sharing && p.peer !== my.peer);
  const btn = (action, icon, word, title, cls = '', more = '') => `<button type="button" class="btn sm ${cls}" data-action="${action}" title="${title}" aria-label="${title}" ${more}>${icon}<span>${word}</span></button>`;
  const focus = document.activeElement && bar.contains(document.activeElement) && document.activeElement.dataset.action;
  bar.innerHTML = `<span class="call-live">${ICON.phone}</span><a class="call-place" href="${t ? topicHref(t) : '#/'}"><b>${esc(placeName(my.topicId))}</b><span class="call-time">${esc(state())}</span></a>
    <span class="call-people">${people.map((p) => { const muted = p.peer === my.peer ? my.muted : p.muted, l = my.links.get(p.peer); return `<span class="call-who ${l && !l.ok ? 'away' : ''}" data-peer="${esc(p.peer)}" title="${esc(person(p.user_id).name)}${muted ? ' (muted)' : ''}">${avatar(person(p.user_id), 'xs')}${muted ? `<i>${ICON.off}</i>` : ''}</span>`; }).join('')}</span>
    <span class="call-buttons">${my.silent ? btn('call-sound', '🔊', 'Turn on sound', 'Turn on the sound', 'primary') : ''}
    ${btn('call-mute', my.muted ? ICON.off : ICON.mic, my.muted ? 'Unmute' : 'Mute', my.muted ? 'Unmute' : 'Mute', my.muted ? 'muted' : '', `aria-pressed="${my.muted}"`)}
    ${canShare && my.on ? btn('call-share', ICON.screen, my.share ? 'Stop sharing' : 'Share screen', my.share ? 'Stop sharing your screen' : other ? `${esc(person(other.user_id).name)} is sharing their screen` : 'Share your screen', my.share ? 'sharing' : '', other && !my.share ? 'disabled' : '') : ''}
    ${btn('call-leave', ICON.phone, 'Leave', 'Leave the call', 'leave')}</span>`;
  bar.hidden = false; if (focus) { const b = $(`[data-action="${focus}"]`, bar); if (b) b.focus(); }
  paintStage();
}
// The screen someone shares, above the chat. It stays while you look around, and can fill the window.
function paintStage() {
  const box = $('#call-stage'); if (!box) return;
  const c = my && calls.get(my.topicId), p = c && my.on && c.people.find((x) => x.sharing && x.peer !== my.peer), link = p && my.links.get(p.peer);
  if (!p) { if (my) my.big = false; box.hidden = true; box.classList.remove('big'); box.innerHTML = ''; return; }
  if (box.dataset.peer !== p.peer || !box.firstChild) {
    box.dataset.peer = p.peer;
    box.innerHTML = `<video autoplay playsinline muted></video><p class="call-wait">Waiting for the picture…</p><div class="call-cap"><span>${esc(person(p.user_id).name)} is sharing their screen</span><button type="button" class="btn sm" data-action="call-big"></button></div>`;
    const v = $('video', box); v.onplaying = () => box.classList.add('on'); v.ondblclick = big;
  }
  const v = $('video', box), stream = (link && link.screen) || null;
  if (v.srcObject !== stream) { box.classList.remove('on'); v.srcObject = stream; if (stream) v.play().catch(() => {}); }
  box.classList.toggle('big', my.big); $('[data-action="call-big"]', box).innerHTML = my.big ? '<span>Make smaller</span>' : `${ICON.big}<span>Make bigger</span>`; box.hidden = false;
}
function big() { if (my) { my.big = !my.big; paintStage(); } }

// The button at the top of a topic or a direct message, and the small sign next to its name in the sidebar.
function button(t) {
  if (!t || t.archived || t.agent || (my && my.topicId === t.id)) return '';
  const c = calls.get(t.id);
  return c ? `<button class="btn sm call-btn live" data-action="call" data-id="${t.id}" title="Join the call: ${esc(c.people.map((p) => person(p.user_id).name).join(', '))}">${ICON.phone}<span>Join · ${c.people.length}</span></button>`
    : `<button class="btn ghost sm call-btn" data-action="call" data-id="${t.id}" title="Start a call" aria-label="Start a call">${ICON.phone}<span class="call-word">Call</span></button>`;
}
const mark = (topicId) => { const c = calls.get(topicId); return c ? `<span class="call-mark" title="In a call: ${esc(c.people.map((p) => person(p.user_id).name).join(', '))}">${ICON.phone}${c.people.length}</span>` : ''; };
function marks() { if (!S.route) return; renderSidebar(); renderTeam(); if (!dmOf(S.route.topicId)) renderHeader(); }

// ------------------------------------------------------------------ being called
let ringing = null; // { topicId, stop }
function tone(ctx, at, hz, len, vol) { const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = hz; g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(vol, at + 0.02); g.gain.exponentialRampToValueAtTime(0.001, at + len); o.connect(g).connect(ctx.destination); o.start(at); o.stop(at + len); }
function chime() { if (my && my.ears) try { tone(my.ears, my.ears.currentTime, 660, 0.12, 0.05); tone(my.ears, my.ears.currentTime + 0.1, 880, 0.18, 0.05); } catch {} }
function ring(call) {
  hush();
  const from = person(call.started_by), box = $('#call-ring'), quiet = isQuiet();
  box.innerHTML = `${avatar(from, '')}<span class="ring-text"><b>${esc(from.name)}</b><small>is calling you</small></span><button type="button" class="btn" data-action="call-no" data-id="${call.topic_id}">Not now</button><button type="button" class="btn answer" data-action="call" data-id="${call.topic_id}">${ICON.phone}Answer</button>`;
  box.hidden = false;
  let ctx = null, timer = null;
  if (!quiet) {
    try { ctx = new AudioContext(); const once = () => { if (ctx.state === 'running') for (const [d, hz] of [[0, 587], [0.18, 740], [0.36, 880], [0.9, 587], [1.08, 740], [1.26, 880]]) tone(ctx, ctx.currentTime + d, hz, 0.3, 0.09); }; once(); timer = setInterval(once, 3000); } catch {}
    if (notifyReady() && !(document.visibilityState === 'visible' && document.hasFocus())) Promise.resolve().then(() => pushNotify({ title: from.name, body: '📞 Is calling you in Loft', tag: `call-${call.topic_id}-${call.started_at}`, silent: false, onclick: () => {} })).catch(() => {});
    if (DESKTOP) DESKTOP.attention();
    if (window.haptic) window.haptic('medium');
  }
  const over = setTimeout(hush, 60_000); // in case the news that it stopped gets lost
  ringing = { topicId: call.topic_id, stop: () => { clearInterval(timer); clearTimeout(over); if (ctx) ctx.close().catch(() => {}); } };
}
function hush(topicId = null) { if (!ringing || (topicId != null && ringing.topicId !== topicId)) return; ringing.stop(); ringing = null; const b = $('#call-ring'); b.hidden = true; b.innerHTML = ''; }

// ------------------------------------------------------------------ news from the server
function changed({ topic_id: id, call }) {
  if (!inMain()) return;
  const old = calls.get(id); if (call) calls.set(id, call); else calls.delete(id);
  const key = call && `${id}:${call.started_at}`;
  if (my && my.topicId === id && my.on) {
    if (call && call.left && dmOf(id) && call.people.length === 1 && call.people[0].peer === my.peer) { leave(); toast('Call ended'); } // the other one hung up
    else if (!call || !call.people.some((p) => p.peer === my.peer)) hello().catch(() => {}); // it lost sight of this device: come back
    else { if (old && call.people.some((p) => p.peer !== my.peer && !old.people.some((x) => x.peer === p.peer))) chime(); sync(); }
    paintBar();
  }
  const forMe = call && call.ring && call.ring.user_id === S.me.id && !(my && my.topicId === id);
  if (forMe) { if (!rung.has(key)) { rung.add(key); ring(call); } } else hush(id);
  if (call && !old && !dmOf(id) && topicById(id) && call.started_by !== S.me.id && call.people.length === 1 && !rung.has(key) && !my && !isQuiet()) {
    rung.add(key); toast(`${person(call.started_by).name} started a call in ${placeName(id)}`, { action: 'Join', ms: 9000, onAction: () => join(id) });
  }
  if (JSON.stringify(old && old.people) !== JSON.stringify(call && call.people)) marks();
}
async function load() { // on opening Loft and after a lost connection
  if (!inMain()) return;
  try {
    const list = (await api('GET', '/api/calls')).calls;
    for (const id of [...calls.keys()]) if (!list.some((c) => c.topic_id === id)) changed({ topic_id: id, call: null });
    for (const c of list) { if (!topicById(c.topic_id)) refreshTopics(); if (!dmOf(c.topic_id)) rung.add(`${c.topic_id}:${c.started_at}`); changed({ topic_id: c.topic_id, call: c }); }
  } catch (e) { console.error('Could not load calls', e); }
}
function event(ev) {
  if (ev.type === 'call.changed') changed(ev);
  else if (ev.type === 'call.signal') signal(ev);
  else if (ev.type === 'call.moved' && my && ev.peer === my.peer) moved();
}
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action]'); if (!el) return;
  try {
    switch (el.dataset.action) {
      case 'call': return await join(Number(el.dataset.id));
      case 'call-no': hush(); return void await api('POST', '/api/calls/decline', { topic: el.dataset.id });
      case 'call-mute': return mute();
      case 'call-share': return await share();
      case 'call-leave': return leave();
      case 'call-big': return big();
      case 'call-sound': return void (my && [...my.links.values()].forEach(play));
    }
  } catch (err) { fail(err); }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && my && my.big && !$('#modal-root').firstChild) { e.stopPropagation(); big(); } }, true);
window.loftCalls = { button, mark, load, event };
})();
