// Talk into a note: what you say is written down while you talk, then your own AI turns it into a tidy note.
// Who listens depends on the app: the Mac and iPhone apps use Apple's speech recognition on the device itself, a browser uses its own.
// Where neither works, the words come from the computer's dictation (or the keyboard) into a text box. No sound is ever saved.
(() => {
const ua = navigator.userAgent, iosApp = /LoftiOS\/(\d+\.\d+)/.exec(ua);
const onIos = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1), onAndroid = /Android/.test(ua);
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const inMain = () => !document.body.classList.contains('thread-window');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const lang = () => navigator.language || 'en-US';
const names = () => [...new Set([...S.users.map((u) => u.name), ...S.topics.map((t) => t.name)].filter(Boolean))].slice(0, 80); // so it hears your names right
const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}`; };
const QUIET = 10 * 60_000, SAVE = 4, TALK_MAX = 190_000;
let rec = null; // the talk going on in this window
S.talks = [];   // everything said into the open note

// ------------------------------------------------------------------ listening
// Each way of listening calls cb.ready, cb.live (words still being worked out), cb.final (words that are done), cb.level, cb.lost and
// cb.fail, and gives back { stop, kill }. stop() waits for the last words.
let app = null; // where messages from the Mac or iPhone app go
const fromApp = (m) => {
  if (!app || !m) return;
  if (m.t === 'ready') app.ready(); else if (m.t === 'prep') app.prep(m.p); else if (m.t === 'live') app.live(m.s); else if (m.t === 'final') app.final(m.s, m.n);
  else if (m.t === 'sync') { m.segs.forEach((s, i) => app && app.final(s, (m.from || 0) + i)); if (document.hidden && rec) saveWords(rec).catch(() => {}); } else if (m.t === 'level') app.level(m.v);
  else if (m.t === 'error') app.fail(m.code || 'other', m.m); else if (m.t === 'end') { app.over = true; const f = app.ended; if (f) f(); else app.lost(); }
};
if (DESKTOP && DESKTOP.onVoice) DESKTOP.onVoice(fromApp);
window.loftNativeVoice = fromApp;

async function macListen(cb) {
  const r = await DESKTOP.voiceStart({ lang: lang(), words: names() });
  if (!r.ok) throw Object.assign(new Error(r.error || ''), { code: r.code || 'other' });
  app = cb;
  let stream, ctx, node;
  const close = () => { if (stream) stream.getTracks().forEach((t) => { t.onended = null; t.stop(); }); if (ctx) ctx.close().catch(() => {}); };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true } });
    ctx = new AudioContext({ sampleRate: 16000 });
    await ctx.audioWorklet.addModule('/voice-worklet.js');
    node = new AudioWorkletNode(ctx, 'loft-voice');
    node.port.onmessage = (e) => { DESKTOP.voiceAudio(e.data.pcm); cb.level(e.data.level); };
    ctx.createMediaStreamSource(stream).connect(node); node.connect(ctx.destination); // it plays nothing, but only connected parts run
    stream.getAudioTracks()[0].onended = () => cb.lost();
  } catch (e) { close(); DESKTOP.voiceKill(); throw Object.assign(e, { code: e.name === 'NotFoundError' ? 'no-mic' : e.name === 'NotAllowedError' ? 'denied' : 'other' }); }
  return {
    stop: async () => { node.port.postMessage('last'); await wait(120); close(); const end = cb.over ? 0 : new Promise((res) => { cb.ended = res; }); DESKTOP.voiceStop(); await Promise.race([end, wait(8000)]); app = null; },
    kill: () => { close(); app = null; DESKTOP.voiceKill(); },
  };
}
async function phoneListen(cb) {
  const send = (s) => window.webkit.messageHandlers.loft.postMessage(s);
  app = cb; send(`voice-start:${JSON.stringify({ lang: lang(), words: names() })}`);
  return {
    stop: async () => { const end = cb.over ? 0 : new Promise((res) => { cb.ended = res; }); send('voice-stop'); await Promise.race([end, wait(8000)]); app = null; },
    kill: () => { app = null; send('voice-kill'); },
  };
}
// The browser's own speech recognition stops by itself after a pause or a minute or so. It is started again until you press Done.
function webListen(cb) {
  let on = true, live = '', r = null, bad = 0, ended = null;
  const go = () => {
    const seen = new Set();
    r = new SR(); r.continuous = !onAndroid; r.interimResults = true; r.lang = lang();
    r.onstart = () => cb.ready();
    r.onresult = (e) => {
      let l = '';
      for (let i = 0; i < e.results.length; i++) {
        if (!e.results[i].isFinal) l += e.results[i][0].transcript; else if (!seen.has(i)) { seen.add(i); cb.final(e.results[i][0].transcript); }
      }
      bad = 0; live = l; cb.live(l);
    };
    r.onerror = (e) => {
      const code = { 'not-allowed': 'denied', 'service-not-allowed': 'unsupported', 'language-not-supported': 'unsupported', 'audio-capture': 'no-mic' }[e.error];
      if (code) { on = false; cb.fail(code); } else if (e.error === 'network' && ++bad >= 5) { on = false; cb.fail('network'); }
    };
    r.onend = () => { if (live.trim()) cb.final(live); live = ''; if (on) setTimeout(() => on && go(), bad ? 1200 : 60); else if (ended) ended(); };
    r.start();
  };
  go();
  return {
    stop: () => new Promise((res) => { on = false; ended = res; try { r.stop(); } catch { res(); } setTimeout(res, 3000); }),
    kill: () => { on = false; r.onresult = null; r.onend = null; try { r.abort(); } catch {} },
  };
}
const canListen = () => (DESKTOP ? (DESKTOP.voiceStart ? 'mac' : 'type') : iosApp ? (Number(iosApp[1]) >= 1.3 ? 'phone' : 'type') : SR && window.isSecureContext ? 'web' : 'type');
const listen = (way, cb) => (way === 'mac' ? macListen(cb) : way === 'phone' ? phoneListen(cb) : webListen(cb));
const PROBLEM = {
  denied: () => (DESKTOP ? 'Loft can’t use the microphone. Turn it on in System Settings → Privacy & Security → Microphone, then try again.'
    : iosApp ? 'Loft can’t use the microphone. Turn it on in Settings → Loft, then try again.' : 'Your browser blocked the microphone. Allow it for this page, then try again.'),
  'no-mic': () => 'I can’t find a microphone. Plug one in, then try again.',
  network: () => 'The speech recognition can’t be reached. Check your connection, then try again.',
  other: (m) => m || 'Listening didn’t start. Try again.',
};
// Mac and iPhone apps from before Talk have no way to ask for the microphone, so say that instead of leaving people waiting for the question.
const tooOld = () => (DESKTOP && DESKTOP.platform === 'darwin' && !DESKTOP.voiceStart ? '<b>This version of the Loft app can’t use your microphone.</b> To talk right now, open Loft in Chrome or Safari. Or stay here: '
  : iosApp && Number(iosApp[1]) < 1.3 ? '<b>This version of the Loft app can’t use your microphone.</b> For now: ' : '');
const typeHelp = () => (DESKTOP && DESKTOP.platform === 'win32' || /Windows/.test(ua) ? 'Click in the box, press <kbd>Windows</kbd> + <kbd>H</kbd> and talk.'
  : onIos || onAndroid ? 'Tap the box, then the microphone on your keyboard, and talk.'
  : DESKTOP && DESKTOP.platform === 'darwin' ? 'Click in the box, choose <b>Edit → Start Dictation</b> at the top of the screen, and talk.' : 'Use your computer’s dictation, or type or paste what was said.');
const talkHelp = () => { const old = tooOld(), h = typeHelp(); return old ? old + h[0].toLowerCase() + h.slice(1) : h; };

// ------------------------------------------------------------------ one talk, from pressing Talk to Done
function heard(r, s) {
  const t = String(s).trim(); if (!t) return;
  r.said += (r.said ? (r.gap ? '\n\n' : ' ') : '') + t; r.gap = false;
}
function callbacks(r) {
  const mine = () => rec === r && !r.dead;
  return {
    ready() { if (!mine() || r.on) return; r.on = true; r.prep = null; r.t0 = r.t0 || Date.now(); r.word = Date.now(); paint(); },
    prep(p) { if (mine()) { r.prep = p; r.word = Date.now(); paint(); } },
    live(s) { if (!mine()) return; if (s.trim()) { if (!r.live && r.said && Date.now() - r.word > 3000) r.gap = true; r.word = Date.now(); } r.live = s; paintWords(); }, // a long pause starts a new paragraph
    final(s, n) { if (!mine()) return; if (n != null) { if (n < r.n) return; r.n = n + 1; } heard(r, s); r.live = ''; r.word = Date.now(); paintWords(); if (r.said.length > TALK_MAX) finishTalk('That’s as long as one recording can be, so I stopped listening.'); },
    level(v) { if (mine()) { const d = $('.talk .talk-dot'); if (d) d.style.setProperty('--lv', Math.min(1, v * 2.2).toFixed(2)); } },
    lost() { if (mine() && !r.ending) finishTalk('The microphone stopped, so I stopped listening.'); },
    fail(code, m) { if (!mine() || r.ending) return; r.engine = null; app = null; if (code === 'unsupported') r.type = true; else r.problem = (PROBLEM[code] || PROBLEM.other)(m); r.on = !!r.type; r.t0 = r.t0 || Date.now(); paint(); },
  };
}
async function startListening(r) {
  r.problem = null; r.on = false;
  const way = canListen(), cb = callbacks(r);
  if (way === 'type') { r.type = r.on = true; r.t0 = r.t0 || Date.now(); return; }
  try {
    const engine = await listen(way, cb);
    if (rec !== r || r.dead) return engine.kill(); // cancelled while it was starting
    if (!r.type && !r.problem) r.engine = engine;
  } catch (e) { cb.fail(e.code || 'other', e.message); }
}
async function startTalk(note) {
  if (rec) { if (S.note && S.note.id === rec.noteId) return; location.hash = `#/notes/${rec.noteId}`; return; }
  const r = rec = { noteId: note ? note.id : 0, title: note ? note.title : '', made: !note, id: 0, said: '', live: '', saved: 0, n: 0, t0: 0, word: Date.now(), ticks: 0 };
  const topic = currentTopic();
  startListening(r).then(paint); // first, while the browser still counts this as your click
  try {
    if (!note) {
      const d = new Date();
      const made = (await api('POST', '/api/notes', { title: `Voice note, ${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${timeLabel(d)}`, body: '', topic: topic ? topic.id : undefined })).note;
      r.noteId = made.id; r.title = made.title;
      if (S.route.tab === 'notes') upsert(S.notes, { ...made, excerpt: '' });
      location.hash = noteHref(made);
    }
    r.id = (await api('POST', `/api/notes/${r.noteId}/talks`, {})).talk.id;
  } catch (e) { if (rec === r) { r.dead = true; if (r.engine) r.engine.kill(); rec = null; paint(); } return fail(e); }
  if (rec !== r) return;
  keepOpen(r);
  r.timer = setInterval(() => tick(r), 1000);
  paint();
}
function tick(r) {
  if (rec !== r || r.ending) return;
  if (Date.now() - (r.tick || Date.now()) > 5000) r.word = Date.now(); // the page was asleep, not the person quiet
  r.tick = Date.now();
  const el = $('#talk-time') || $('#strip-time'); if (el && r.t0) el.textContent = clock(Date.now() - r.t0);
  paintHint();
  if (++r.ticks % SAVE === 0) saveWords(r).catch(() => {}); // offline: the next try sends everything
  if (!r.type && r.on && Date.now() - r.word > QUIET) finishTalk('Nobody talked for 10 minutes, so I stopped listening.');
}
const wordsBody = (r) => ({ seconds: r.t0 ? Math.round((Date.now() - r.t0) / 1000) : 0, ...(r.type ? { text: r.said } : { at: r.saved, add: r.said.slice(r.saved) }) });
async function saveWords(r, finish = false) {
  if (!r.id || (!finish && (r.saving || r.said.length === r.saved))) return;
  r.saving = true;
  try {
    for (let i = 0; i < 3; i++) {
      const body = wordsBody(r), upTo = r.said.length;
      try { await api(finish ? 'POST' : 'PATCH', `/api/talks/${r.id}${finish ? '/finish' : ''}`, body); r.saved = upTo; return true; } catch (e) {
        if (e.status === 409 && e.data && e.data.at != null) { r.saved = e.data.at; continue; } // the server has a little more or less than we thought
        if (e.status === 404) { // someone deleted the note: what was said goes into a new one
          const { note } = await api('POST', '/api/notes', { title: r.title || 'Voice note', body: '' });
          r.noteId = note.id; r.made = true; r.gone = false; r.saved = 0; r.id = (await api('POST', `/api/notes/${note.id}/talks`, {})).talk.id; paint(); continue;
        }
        throw e;
      }
    }
    return false;
  } finally { r.saving = false; }
}
async function finishTalk(why) {
  const r = rec; if (!r || r.ending) return;
  r.ending = 'last'; paint();
  if (r.engine) await r.engine.stop().catch(() => {});
  if (r.live.trim()) heard(r, r.live);
  r.live = ''; r.dead = true; clearInterval(r.timer);
  const empty = !r.said.trim();
  for (let first = true; ; first = false) {
    while (r.saving) await wait(100);
    try { if (await saveWords(r, true)) break; } catch (e) { console.error(e); if (e.status && e.status < 500 && e.status !== 409) { fail(e); break; } }
    if (first) { r.ending = 'offline'; paint(); }
    await wait(3000);
  }
  letGo(r); rec = null;
  if (empty) { await dropEmptyNote(r); toast('I didn’t hear anything, so nothing was saved.', { ms: 5000 }); }
  else if (typeof why === 'string') toast(why, { ms: 8000 });
  await refreshTalks(r.noteId); refreshLater();
}
async function cancelTalk() {
  const r = rec; if (!r || r.ending) return;
  if ((r.said + r.live).trim() && !confirm('Throw away what was said?')) return;
  if (rec !== r) return;
  r.dead = true; clearInterval(r.timer); if (r.engine) r.engine.kill();
  letGo(r); rec = null;
  if (r.id) await api('DELETE', `/api/talks/${r.id}`).catch(() => {});
  await dropEmptyNote(r); await refreshTalks(r.noteId);
}
// A note that was only made for this talk goes away again when nothing came of it.
async function dropEmptyNote(r) {
  if (!r.made || !r.noteId) return;
  if (S.note && S.note.id === r.noteId && S.noteDirty) return;
  try {
    const { note, talks } = await api('GET', `/api/notes/${r.noteId}`);
    if (note.body.trim() || talks.length || note.title !== r.title) return;
    if (S.note && S.note.id === r.noteId) S.note = null;
    S.notes = S.notes.filter((n) => n.id !== r.noteId);
    await api('DELETE', `/api/notes/${r.noteId}`);
    if (S.route.tab === 'notes' && S.route.noteId === r.noteId) { location.hash = S.route.topicId ? topicHref(topicById(S.route.topicId), 'notes') : '#/notes'; renderNotesList(); }
  } catch { /* already gone */ }
}
// Keeps the screen on and notes that a talk is going on here, so it can be finished if the app closes halfway.
function keepOpen(r) {
  localStorage.setItem('loft_talk', String(r.id));
  const awake = () => { if (rec === r && navigator.wakeLock && document.visibilityState === 'visible') navigator.wakeLock.request('screen').then((l) => { r.awake = l; if (rec !== r) l.release(); }).catch(() => {}); };
  awake(); r.awakeAgain = awake; document.addEventListener('visibilitychange', awake);
  if (navigator.locks) navigator.locks.request('loft-talk', { mode: 'shared' }, () => new Promise((res) => { r.unlock = res; if (rec !== r) res(); })).catch(() => {});
}
function letGo(r) {
  localStorage.removeItem('loft_talk'); document.removeEventListener('visibilitychange', r.awakeAgain);
  if (r.awake) r.awake.release().catch(() => {}); if (r.unlock) r.unlock();
}
window.addEventListener('pagehide', () => {
  const r = rec; if (!r || !r.id || r.ending) return;
  if (r.live.trim()) heard(r, r.live);
  const body = JSON.stringify({ ...wordsBody(r), leaving: true });
  fetch(`/api/talks/${r.id}/finish`, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${S.token}` }, body: body.length < 60_000 ? body : '{"leaving":true}' }).catch(() => {});
});
// The app closed while someone was talking: what was saved up to then still becomes a note.
async function rescueTalk() {
  const id = localStorage.getItem('loft_talk');
  if (!id || rec || !navigator.locks) return;
  await navigator.locks.request('loft-talk', { ifAvailable: true }, async (free) => {
    if (!free || rec) return; // another window is listening right now
    localStorage.removeItem('loft_talk');
    await api('POST', `/api/talks/${id}/finish`, { leaving: true }).catch(() => {});
  });
}

// ------------------------------------------------------------------ your own AI organizes it (desktop app)
let organizing = false;
const myAgent = () => { const a = activeAgents(); return a.includes('claude') ? 'claude' : a[0]; };
async function runTalks() {
  if (organizing || !canRunPlans() || !S.me) return;
  organizing = true;
  try {
    if ((S.later.talks || []).length && !S.agents) await refreshAgents();
    for (const t of S.later.talks || []) {
      const agent = myAgent(); if (!agent) break;
      const c = await api('POST', `/api/talks/${t.id}/claim`, {});
      if (!c.claimed) continue; // another computer has it
      let res;
      for (let i = 0; i < 12; i++) { // the app works on two things at a time, so wait for a free place
        try { res = await DESKTOP.agentAsk({ agent, token: c.key, text: c.prompt, topic: 'notes', messageId: 0, parentId: 0, author: S.me.name }); } catch (e) { res = { ok: false, error: e.message }; }
        if (res.ok || !/^Already working on two/.test(res.error)) break;
        await wait(8000);
      }
      await api('POST', `/api/talks/${t.id}/done`, { key: c.key, ...(res.ok ? { text: plain(res.text || '') } : { error: res.error }) });
    }
  } catch (e) { console.error(e); } finally { organizing = false; }
}
setInterval(() => { if ((S.later.talks || []).length) runTalks(); }, 20_000); // in case an assistant was only just turned on

// ------------------------------------------------------------------ on the page
const here = (noteId) => S.route.tab === 'notes' && S.note && S.note.id === noteId;
const spoken = (t) => `${esc(t.by)} · ${dayLabel(t.created_at)}, ${timeLabel(t.created_at)} · ${Math.max(1, Math.round(t.seconds / 60))} min`;
const hintFor = (r) => (r.ending === 'offline' ? 'Can’t reach Loft. Your words are safe here, trying again…' : r.ending ? 'Finishing the last words…' : r.prep != null ? `Getting ready, only the first time… ${Math.round(r.prep * 100)}%` : !r.on ? 'Starting…'
  : r.said || r.live ? '' : Date.now() - r.word > 9000 ? 'I can’t hear you yet. Is the right microphone on?' : 'Listening. Just talk.');
function liveCard(r) {
  const buttons = `<span class="spacer"></span><button class="btn sm ghost" data-action="talk-cancel" ${r.ending ? 'disabled' : ''}>Cancel</button>`;
  if (r.problem) return `<div class="talk stuck"><div class="talk-bar"><b>${esc(r.problem)}</b></div><div class="talk-bar">${r.said ? '<button class="btn sm primary" data-action="talk-done">Keep what I said</button>' : ''}<button class="btn sm ${r.said ? '' : 'primary'}" data-action="talk-retry">Try again</button><button class="btn sm" data-action="talk-type">Type it instead</button>${buttons}</div></div>`;
  return `<div class="talk on ${r.ending ? 'ending' : ''}"><div class="talk-bar">${r.type ? '<b>Dictate or type</b>' : `<span class="talk-dot"></span><b id="talk-time">${r.t0 ? clock(Date.now() - r.t0) : '0:00'}</b>`}<span class="muted" id="talk-hint"></span>${buttons}<button class="btn sm primary" data-action="talk-done" ${r.ending || !r.on ? 'disabled' : ''}>Done</button></div>
    ${r.type ? `<p class="talk-help">${talkHelp()} Press <b>Done</b> when you’re finished.</p><textarea data-talk-type placeholder="Your words show up here" ${r.ending ? 'disabled' : ''}></textarea>` : '<div class="talk-words" id="talk-words"><span></span><span class="live"></span></div>'}</div>`;
}
function otherCard(t) {
  const mine = t.ai_user === S.me.id, ai = mine ? `Your ${DESKTOP && myAgent() ? agentLabel(myAgent()) : 'AI'}` : `${esc(t.ai_by)}’s AI`;
  const words = `<div class="talk-words">${esc(t.text || '')}</div>`;
  if (t.state === 'talking') return `<div class="talk on"><div class="talk-bar"><span class="talk-dot"></span><b>${t.user_id === S.me.id ? 'You’re talking on another device' : `${esc(t.by)} is talking`}</b></div>${words}</div>`;
  if (t.state === 'working') return `<div class="talk busy"><div class="talk-bar"><span class="talk-spark">✦</span><b>${ai} is organizing this…</b></div>${words}</div>`;
  if (t.state === 'waiting') {
    const off = mine && DESKTOP && S.agents && !myAgent();
    return `<div class="talk"><div class="talk-bar"><span class="talk-spark">✦</span><b>${!mine ? `Waiting for ${ai}` : off ? 'Turn on your AI and it organizes this' : DESKTOP ? `${ai} is about to organize this…` : 'Saved. Your AI organizes this when the Loft app is open on your computer'}</b>${off ? '<span class="spacer"></span><button class="btn sm primary" data-action="connect-ai">Connect AI</button>' : ''}</div>
      ${mine && !(DESKTOP && myAgent()) ? `<p class="talk-help">Or tell any AI that has Loft connected: “Organize note ${t.note_id}”.</p>` : ''}${words}</div>`;
  }
  return `<div class="talk ${t.error ? 'stuck' : ''}"><div class="talk-bar"><b>${t.error ? `This isn’t in the note yet. ${esc(t.error)}` : 'What was said here isn’t in the note'}</b></div><div class="talk-bar"><button class="btn sm primary" data-action="talk-organize" data-id="${t.id}">✦ Organize</button><span class="spacer"></span><button class="btn sm ghost danger" data-action="talk-delete" data-id="${t.id}">Delete what was said</button></div>${words}</div>`;
}
function saidBlock(t) {
  return `<details class="said" data-talk="${t.id}"><summary>What was said <span class="muted">${spoken(t)}</span></summary><div class="said-words">${esc(t.text)}</div><button class="btn ghost sm danger" data-action="talk-delete" data-id="${t.id}">Delete what was said</button></details>`;
}
let drawn = '';
function paint() {
  const top = $('#note-talk'), bottom = $('#note-said'), n = S.note, r = rec, live = r && here(r.noteId), coming = r && !r.gone && S.route.tab === 'notes' && S.route.noteId === r.noteId;
  $$('[data-action="talk-here"], [data-action="talk-new"]').forEach((b) => { b.disabled = !!r; });
  strip(r && !live && !coming ? r : null);
  if (!top || !n) return;
  const others = S.talks.filter((t) => t.note_id === n.id && !(r && t.id === r.id)), undo = others.find((t) => t.undo && t.undo === n.version && Date.now() - t.updated_at < 3_600_000);
  const key = JSON.stringify([n.id, live && [r.problem, r.type, r.ending, r.on, r.prep != null, !!r.said], others.map((t) => [t.id, t.state, t.error]), undo && undo.id, DESKTOP && S.agents && myAgent()]);
  if (key !== drawn || !top.dataset.on) {
    const typed = $('[data-talk-type]', top), had = typed && { v: typed.value, a: typed.selectionStart, f: document.activeElement === typed };
    const open = new Set($$('.said[open]').map((d) => d.dataset.talk));
    drawn = key; top.dataset.on = '1';
    top.innerHTML = (live ? liveCard(r) : '') + others.filter((t) => t.state !== 'done').map(otherCard).join('')
      + (undo ? `<div class="talk-undo"><span>✦ What was said is worked into this note.</span><button class="btn sm" data-action="talk-undo" data-id="${undo.id}">Undo</button></div>` : '');
    bottom.innerHTML = others.filter((t) => t.state === 'done' && t.text).map(saidBlock).join('');
    $$('.said', bottom).forEach((d) => { d.open = open.has(d.dataset.talk); });
    const box = $('[data-talk-type]', top);
    if (box) { box.value = had ? had.v : r.said; if (!had || had.f) { box.focus(); if (had) box.setSelectionRange(had.a, had.a); } }
    $$('.talk-words', top).forEach((w) => { w.scrollTop = w.scrollHeight; });
  }
  if (live) paintWords(); else for (const t of others) if (t.state === 'talking') { const w = $('.talk.on .talk-words', top); if (w && w.textContent !== t.text) { w.textContent = t.text; w.scrollTop = w.scrollHeight; } }
  paintHint();
}
function paintHint() { const h = $('#talk-hint'); if (h && rec) { const t = rec.type && !rec.ending ? '' : hintFor(rec); if (h.textContent !== t) h.textContent = t; } }
function paintWords() {
  const w = $('#talk-words'), r = rec; if (!w || !r) return;
  const [a, b] = w.children, follow = w.scrollHeight - w.scrollTop - w.clientHeight < 60;
  if (a.textContent !== r.said) a.textContent = r.said;
  const l = r.live.trim() ? `${r.said ? (r.gap ? '\n\n' : ' ') : ''}${r.live.trim()}` : ''; if (b.textContent !== l) b.textContent = l;
  if (follow) w.scrollTop = w.scrollHeight;
  paintHint();
}
// While you look at something else, a thin bar shows that Loft is still listening.
function strip(r) {
  let el = $('#talk-strip');
  if (!r || !r.noteId) { if (el) el.remove(); return; }
  if (!el) { el = document.createElement('div'); el.id = 'talk-strip'; el.className = 'talk-strip'; $('#main-body').before(el); }
  el.innerHTML = `${r.type ? '' : `<span class="talk-dot"></span><b id="strip-time">${r.t0 ? clock(Date.now() - r.t0) : '0:00'}</b>`}<a ${r.gone ? '' : `href="#/notes/${r.noteId}"`}>${r.problem ? 'Listening stopped' : r.ending ? 'Finishing' : r.type ? 'Not finished yet' : 'Listening'} · ${esc(r.title)}</a><span class="spacer"></span><button class="btn sm primary" data-action="talk-done" ${r.ending ? 'disabled' : ''}>Done</button>`;
}
async function refreshTalks(noteId) {
  if (here(noteId)) { try { const d = await api('GET', `/api/notes/${noteId}`); if (here(noteId)) S.talks = d.talks; } catch { /* the note is gone */ } }
  paint();
}
function noteOpened(talks) { S.talks = talks || []; drawn = ''; }
async function talkEvent(ev) {
  const t = ev.talk;
  if (ev.deleted) { if (rec && rec.noteId === ev.deleted) { rec.gone = true; paint(); } return; } // the note is gone, but you're still talking: the words get a new one
  if (!t) { if (S.talks.some((x) => x.id === ev.gone)) { S.talks = S.talks.filter((x) => x.id !== ev.gone); paint(); } return; }
  const news = t.ai_user === S.me.id && inMain() && !here(t.note_id), open = () => { if (t.state === 'done') S.noteMode = 'preview'; location.hash = `#/notes/${t.note_id}`; };
  if (news && t.state === 'done' && ev.title) toast(`✦ Your note is ready: ${ev.title}`, { action: 'Open', ms: 10000, onAction: open });
  if (news && t.state === 'kept' && t.error) toast(`✦ Your note isn’t organized yet. ${t.error}`, { action: 'Open', ms: 10000, onAction: open });
  if (!here(t.note_id) || (rec && rec.id === t.id && t.state === 'talking')) return;
  const old = S.talks.find((x) => x.id === t.id);
  if (!old || ev.reload || (ev.add != null ? old.text.length !== ev.at : old.text.length !== t.length)) return refreshTalks(t.note_id);
  Object.assign(old, t, { text: old.text + (ev.add || '') });
  if (t.state === 'done' && ev.title && !S.noteDirty) { S.noteMode = 'preview'; renderNoteEditor(); } else paint();
}

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action]'); if (!el) return;
  const a = el.dataset.action; if (!a.startsWith('talk-')) return;
  e.preventDefault();
  const id = el.dataset.id;
  try {
    if (a === 'talk-new') startTalk(null);
    else if (a === 'talk-here') { if (S.note) startTalk(S.note); }
    else if (a === 'talk-done') finishTalk();
    else if (a === 'talk-cancel') cancelTalk();
    else if (a === 'talk-retry') { const r = rec; if (r) { startListening(r).then(paint); paint(); } }
    else if (a === 'talk-type') { const r = rec; if (r) { r.problem = null; r.type = r.on = true; paint(); } }
    else if (a === 'talk-organize') { el.disabled = true; if (S.noteDirty) await saveNote(); await api('POST', `/api/talks/${id}/organize`, {}); }
    else if (a === 'talk-undo') { await api('POST', `/api/talks/${id}/undo`, {}); toast('Undone. What was said is still here.'); }
    else if (a === 'talk-delete' && confirm('Delete what was said? The note itself stays.')) await api('DELETE', `/api/talks/${id}`);
  } catch (err) { el.disabled = false; fail(err); }
});
document.addEventListener('input', (e) => { if (rec && !rec.ending && e.target.matches('[data-talk-type]')) rec.said = e.target.value; });
Object.assign(window, { talkPaint: paint, talkEvent, runTalks, noteOpened, rescueTalk });
})();
