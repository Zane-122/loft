// Calls: the microphone while you are in one, and choosing a screen or window to share. Never the camera, and nothing outside a call.
const { app, desktopCapturer, ipcMain, powerSaveBlocker, systemPreferences, webContents } = require('electron');

let now = null;  // { page, awake }: the page that is in a call
let pick = null; // { page, done }: someone is choosing what to share

const on = (page) => !!now && now.page === page;
function end(page) {
  if (pick && pick.page === page) pick.done(null);
  if (!on(page)) return;
  powerSaveBlocker.stop(now.awake); now = null;
}
async function start(page) {
  if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('microphone') !== 'granted' && !(await systemPreferences.askForMediaAccess('microphone'))) return { ok: false };
  if (page.isDestroyed()) return { ok: false };
  if (now) end(now.page);
  now = { page, awake: powerSaveBlocker.start('prevent-app-suspension') };
  return { ok: true };
}
// Newer Macs show their own picker for this and never get here. Everywhere else the page shows small pictures to choose from.
async function choose(page) {
  if (pick) pick.done(null);
  let sources = [];
  try { sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 360, height: 225 } }); } catch (e) { console.error('[calls]', e.message); }
  if (!on(page)) return null;
  const id = await new Promise((done) => {
    pick = { page, done };
    page.send('call-pick', sources.filter((s) => !s.thumbnail.isEmpty()).map((s) => ({ id: s.id, name: s.name, screen: s.id.startsWith('screen:'), picture: s.thumbnail.toDataURL() })));
  });
  pick = null;
  return sources.find((s) => s.id === id) || null;
}

function setup(isLoftPage, session) {
  const from = (e) => !!e.senderFrame && !e.senderFrame.parent && isLoftPage(e.senderFrame.url);
  ipcMain.handle('call-start', (e) => (from(e) ? start(e.sender) : { ok: false }));
  ipcMain.on('call-end', (e) => end(e.sender));
  ipcMain.on('call-picked', (e, id) => { if (pick && pick.page === e.sender) pick.done(typeof id === 'string' ? id : null); });
  session.setDisplayMediaRequestHandler(async (request, answer) => {
    const frame = request.frame, page = frame && !frame.parent && isLoftPage(frame.url) ? webContents.fromFrame(frame) : null;
    const source = page && on(page) ? await choose(page) : null;
    try { answer(source ? { video: source } : null); } catch { /* nothing chosen: the page hears "not allowed" */ }
  }, { useSystemPicker: true });
  app.on('web-contents-created', (_e, page) => { // the page is reloaded or closed during a call
    page.on('did-start-navigation', (d) => { if (d.isMainFrame && !d.isSameDocument) end(page); });
    page.on('render-process-gone', () => end(page));
    page.on('destroyed', () => end(page));
  });
}
module.exports = { setup, on };
