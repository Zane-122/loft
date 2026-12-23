// "Talk" in a note, on the Mac: the page sends the microphone's sound, and a small helper (voice/loft-voice.swift) turns it into text
// with the speech recognition that is part of macOS 26 and later. The sound stays on this computer and is not saved.
const { app, ipcMain, powerSaveBlocker, systemPreferences } = require('electron');
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const helper = () => path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, 'build'), 'voice', 'loft-voice');
let talk = null; // { child, page, awake }: one talk at a time
let able = new Map(); // language -> can this Mac do it

function check(lang) {
  if (process.platform !== 'darwin' || !fs.existsSync(helper())) return Promise.resolve(false);
  if (!able.has(lang)) able.set(lang, new Promise((r) => execFile(helper(), ['check', '--lang', lang], { timeout: 15000 }, (e, out) => { let ok = false; try { ok = JSON.parse(out).ok === true; } catch {} if (!ok) able.delete(lang); r(ok); })));
  return able.get(lang);
}
function end(t, kill) {
  if (talk === t) talk = null;
  if (t.awake != null) { powerSaveBlocker.stop(t.awake); t.awake = null; }
  if (kill) t.child.kill(); else t.child.stdin.end();
}
async function start(page, { lang, words }) {
  lang = /^[a-zA-Z]{2,3}([-_][a-zA-Z0-9]{2,8})*$/.test(lang || '') ? lang : 'en-US';
  if (!(await check(lang))) return { ok: false, code: 'unsupported' };
  if (systemPreferences.getMediaAccessStatus('microphone') !== 'granted' && !(await systemPreferences.askForMediaAccess('microphone'))) return { ok: false, code: 'denied' };
  if (talk) { if (talk.page !== page) return { ok: false, error: 'Loft is already listening in another window.' }; end(talk, true); }
  if (page.isDestroyed()) return { ok: false };
  const list = (Array.isArray(words) ? words : []).filter((w) => typeof w === 'string').map((w) => w.slice(0, 60)).slice(0, 100);
  const child = spawn(helper(), ['listen', '--lang', lang, '--words', JSON.stringify(list)], { stdio: ['pipe', 'pipe', 'ignore'] });
  const t = talk = { child, page, awake: powerSaveBlocker.start('prevent-app-suspension') };
  const tell = (m) => { if (!page.isDestroyed() && !t.quiet) page.send('voice', m); };
  let rest = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => { const lines = (rest + d).split('\n'); rest = lines.pop(); for (const l of lines) try { const m = JSON.parse(l); if (m.t === 'end') t.told = true; tell(m); } catch {} });
  child.stdin.on('error', () => {}); // it stopped by itself: "close" tells the page
  child.on('error', () => { tell({ t: 'error', code: 'unsupported' }); });
  child.on('close', () => { if (!t.told) tell({ t: 'end' }); if (talk === t) end(t, true); });
  return { ok: true };
}
const listening = (page) => !!talk && talk.page === page;
function stopFor(page) { if (listening(page)) { talk.quiet = true; end(talk, true); } }

function setup(isLoftPage) {
  const from = (e) => isLoftPage(e.senderFrame ? e.senderFrame.url : '') && (!e.senderFrame.parent);
  ipcMain.handle('voice-start', (e, o) => (from(e) ? start(e.sender, o || {}) : { ok: false }));
  ipcMain.on('voice-audio', (e, pcm) => { if (listening(e.sender) && talk.child.stdin.writable) talk.child.stdin.write(Buffer.from(pcm)); });
  ipcMain.on('voice-stop', (e) => { if (listening(e.sender)) end(talk); });
  ipcMain.on('voice-kill', (e) => stopFor(e.sender));
  app.on('web-contents-created', (_e, page) => { // the page is reloaded or closed while it was listening
    page.on('did-start-navigation', (d) => { if (d.isMainFrame && !d.isSameDocument) stopFor(page); });
    page.on('render-process-gone', () => stopFor(page));
    page.on('destroyed', () => stopFor(page));
  });
  app.on('will-quit', () => { if (talk) end(talk, true); });
}
module.exports = { setup, listening };
