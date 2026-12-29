// Loft desktop: a thin, secure Electron shell around your team's hosted Loft workspace.
const { app, BrowserWindow, Menu, Tray, nativeImage, shell, ipcMain, session, dialog, Notification } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { setupUpdates, checkNow } = require('./updater');
const claude = require('./claude-runner');
const voice = require('./voice');
const calls = require('./calls');

const CONFIG = () => path.join(app.getPath('userData'), 'config.json');
const readConfig = () => { try { return JSON.parse(fs.readFileSync(CONFIG(), 'utf8')); } catch { return {}; } };
const writeConfig = (c) => { fs.mkdirSync(path.dirname(CONFIG()), { recursive: true }); fs.writeFileSync(CONFIG(), JSON.stringify(c, null, 2)); };
const isMac = process.platform === 'darwin';

let win = null;
let tray = null;
let quitting = false;

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', (_e, argv) => { const url = linkIn(argv); if (url) openLink(url); else showWindow(); });
app.on('open-url', (e, url) => { e.preventDefault(); openLink(url); }); // the Mac hands links over like this

const serverOrigin = () => { try { return new URL(readConfig().server).origin; } catch { return null; } };
const isAppUrl = (url) => url.startsWith('file:') || (serverOrigin() && (() => { try { return new URL(url).origin === serverOrigin(); } catch { return false; } })());
const openExternal = (url) => { if (/^(https?|mailto):/i.test(url)) shell.openExternal(url); };

// Links to Loft. In the app they are ordinary web links to the workspace; from anywhere else they come as loft://your-workspace/#/m/123.
// Anyone can write such a link, so it can only go to a page of the workspace this app is connected to, and do nothing else.
const PAGE = /^#\/(?:(?:m|notes)\/\d+|(?:t|dm)\/[\w%.~-]{1,200}(?:\/(?:notes|ideas|pins|calendar)(?:\/\d+)?)?|new|later|notes|ideas|pins|calendar|stats|account)$/;
const linkIn = (argv) => argv.find((a) => /^loft:\/\//i.test(a));
let firstPage = null, started = false; // a link that came in before there was a window
function openLink(url) {
  let u; try { u = new URL(url); } catch { return; }
  const server = serverOrigin(); if (!server || u.protocol !== 'loft:' || !PAGE.test(u.hash)) return showWindow();
  if (u.host !== new URL(server).host) { showWindow(); return void app.whenReady().then(() => dialog.showMessageBox({ type: 'info', message: 'That link is for another Loft workspace.', detail: `This app is connected to ${new URL(server).host}.` })); }
  openPage(u.hash);
}
function openPage(hash) {
  if (!win || win.isDestroyed()) { firstPage = hash; if (started) createWindow(); return; }
  showWindow();
  const wc = win.webContents, h = JSON.stringify(hash);
  const go = () => { if (isAppUrl(wc.getURL()) && !wc.getURL().startsWith('file:')) wc.executeJavaScript(`window.loftGo ? loftGo(${h}) : void (location.hash = ${h})`).catch(() => {}); };
  if (wc.isLoadingMainFrame()) wc.once('did-finish-load', go); else go();
}
const pageOf = (url) => { try { const u = new URL(url), hash = u.hash.replace(/^#\/thread\//, '#/m/'); return u.origin === serverOrigin() && u.pathname === '/' && PAGE.test(hash) ? hash : null; } catch { return null; } };

function loadSetup(error) {
  win.loadFile(path.join(__dirname, 'setup.html'), { query: { error: error || '', server: readConfig().server || '' } });
}
function loadApp(target) {
  const { server } = readConfig();
  if (!server) return loadSetup();
  win.loadURL(target || server);
}

function createWindow() {
  started = true;
  const { bounds } = readConfig();
  win = new BrowserWindow({
    width: 1280, height: 820, ...(bounds || {}), minWidth: 720, minHeight: 480,
    title: 'Loft', backgroundColor: '#18181d', show: false,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true,
      backgroundThrottling: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.on('close', (e) => {
    const c = readConfig(); c.bounds = win.getBounds(); writeConfig(c);
    if (process.platform === 'win32' && !quitting && c.server) { e.preventDefault(); win.hide(); }
  });
  win.on('focus', () => win.flashFrame(false));

  // Links to other sites open in the user's browser; the window only ever shows Loft.
  // The one exception: a thread can be opened in its own window.
  win.webContents.setWindowOpenHandler(({ url, disposition }) => {
    if (disposition !== 'foreground-tab' && disposition !== 'background-tab' && isAppUrl(url) && /#\/thread\/\d+$/.test(url)) {
      return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 720, minWidth: 360, minHeight: 420, title: 'Loft thread', backgroundColor: '#ffffff', autoHideMenuBar: true,
        webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } } };
    }
    if (pageOf(url)) openPage(pageOf(url)); else openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('did-create-window', (child) => {
    child.webContents.setWindowOpenHandler(({ url }) => { if (pageOf(url)) openPage(pageOf(url)); else openExternal(url); return { action: 'deny' }; });
    child.webContents.on('will-navigate', (e, url) => { if (!isAppUrl(url)) { e.preventDefault(); openExternal(url); } });
  });
  win.webContents.on('will-navigate', (e, url) => { if (!isAppUrl(url)) { e.preventDefault(); openExternal(url); } });
  win.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (isMainFrame && code !== -3 && !url.startsWith('file:')) loadSetup(`Couldn't reach ${new URL(url).host} (${desc}). Check your connection or the workspace address.`);
  });
  const first = firstPage && serverOrigin(); loadApp(first ? `${first}/${firstPage}` : undefined); firstPage = null;
}
function showWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}
function createTray() {
  if (process.platform !== 'win32') return;
  const icon = nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png')).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip('Loft');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Loft', click: showWindow },
    { type: 'separator' },
    { label: 'Quit Loft', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('double-click', showWindow);
}

// ------------------------------------------------------------------ IPC from the page
const fromSetup = (e) => (e.senderFrame?.url || '').startsWith('file:');

ipcMain.handle('set-server', async (e, input) => {
  if (!fromSetup(e)) throw new Error('Not allowed');
  let url;
  try { url = new URL(/^https?:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`); }
  catch { return { ok: false, error: 'That doesn’t look like a web address.' }; }
  try {
    const res = await fetch(`${url.origin}/api/config`, { signal: AbortSignal.timeout(10_000) });
    const cfg = await res.json();
    if (cfg.app !== 'loft' && !cfg.workspace) throw new Error('not loft');
    const c = readConfig(); c.server = url.origin; writeConfig(c);
    loadApp(url.href); // keeps ?invite=… from an invite link
    return { ok: true, workspace: cfg.workspace };
  } catch {
    return { ok: false, error: `Couldn’t find a Loft workspace at ${url.origin}.` };
  }
});
// "Let my Claude answer me here": only the Loft page itself may use these.
const fromApp = (e) => { try { return !!serverOrigin() && new URL(e.senderFrame?.url || '').origin === serverOrigin(); } catch { return false; } };
ipcMain.handle('agent-status', async (e) => {
  if (!fromApp(e)) throw new Error('Not allowed');
  const found = await claude.status(); const on = readConfig().agents || {};
  return Object.fromEntries(Object.keys(found).map((id) => [id, { ...found[id], enabled: !!on[id] }]));
});
ipcMain.handle('agent-enable', async (e, id, on) => {
  if (!fromApp(e) || !claude.AGENTS[id]) throw new Error('Not allowed');
  const c = readConfig(); c.agents = { ...(c.agents || {}), [id]: !!on }; writeConfig(c); return { enabled: !!on };
});
ipcMain.handle('agent-ask', async (e, req) => {
  if (!fromApp(e)) throw new Error('Not allowed');
  if (!claude.AGENTS[req.agent] || !(readConfig().agents || {})[req.agent]) return { ok: false, error: 'Turn that assistant on in Connect AI first.' };
  const str = (v, n) => String(v || '').slice(0, n);
  return claude.ask({ agent: req.agent, server: serverOrigin(), token: str(req.token, 200), text: str(req.text, 8000), topic: str(req.topic, 60), messageId: Number(req.messageId) || 0, parentId: Number(req.parentId) || 0, author: str(req.author, 40), followup: !!req.followup });
});
// Native notifications from the main process: this is what makes macOS and Windows register Loft and ask for permission.
const live = new Set();
ipcMain.handle('notify', (e, o) => {
  if (!fromApp(e)) throw new Error('Not allowed');
  if (!Notification.isSupported()) return { ok: false, error: 'This computer does not support notifications.' };
  const n = new Notification({ title: String(o.title || 'Loft').slice(0, 120), body: String(o.body || '').slice(0, 300), silent: !!o.silent });
  live.add(n);
  n.on('click', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); win.webContents.send('notify-click', String(o.tag || '')); } });
  n.on('close', () => live.delete(n));
  n.on('failed', () => live.delete(n));
  n.show();
  return { ok: true };
});
ipcMain.handle('agent-decide', async (e, req) => {
  if (!fromApp(e)) throw new Error('Not allowed');
  if (!claude.AGENTS[req.agent] || !(readConfig().agents || {})[req.agent]) return { ok: false };
  const str = (v, n) => String(v || '').slice(0, n);
  return claude.decide({ agent: req.agent, author: str(req.author, 40), context: str(req.context, 6000), text: str(req.text, 4000) });
});
app.on('before-quit', () => { quitting = true; claude.stopAll(); });
ipcMain.on('badge', (_e, n) => { const count = Math.max(0, Number(n) || 0); app.setBadgeCount(count); });
ipcMain.on('focus', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
ipcMain.on('attention', () => { if (win && !win.isFocused()) { win.flashFrame(true); if (isMac) app.dock.bounce('informational'); } });

async function switchWorkspace() {
  const { response } = await dialog.showMessageBox(win, {
    type: 'question', buttons: ['Switch', 'Cancel'], defaultId: 0, cancelId: 1,
    message: 'Connect to a different Loft workspace?', detail: `Currently: ${readConfig().server || 'none'}`,
  });
  if (response !== 0) return;
  const c = readConfig(); delete c.server; writeConfig(c);
  app.setBadgeCount(0);
  loadSetup();
}

function buildMenu() {
  const template = [
    ...(isMac ? [{ label: app.name, submenu: [
      { role: 'about' }, { label: 'Check for Updates…', click: checkNow }, { type: 'separator' },
      { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
      { type: 'separator' }, { role: 'quit' },
    ] }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Switch Workspace…', click: switchWorkspace },
        { label: 'Open in Browser', click: () => { const s = readConfig().server; if (s) shell.openExternal(s); } },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [{ role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }, { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }],
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: [...(isMac ? [] : [{ label: 'Check for Updates…', click: checkNow }]), { label: `Loft ${app.getVersion()} on GitHub`, click: () => shell.openExternal(require('./package.json').homepage || 'https://github.com') }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(() => {
  // Only grant what Loft needs, and only to the Loft server: notifications, clipboard writes, the microphone (never the camera) in a call
  // or while someone is talking into a note, and in a call the screen they choose to share.
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
    if (permission === 'media') return cb(!!details.isMainFrame && isAppUrl(details.requestingUrl || wc.getURL()) && (details.mediaTypes || []).join() === 'audio' && (voice.listening(wc) || calls.on(wc)));
    if (permission === 'display-capture') return cb(!!details.isMainFrame && isAppUrl(details.requestingUrl || wc.getURL()) && calls.on(wc));
    cb(['notifications', 'clipboard-sanitized-write'].includes(permission) && isAppUrl(details.requestingUrl || wc.getURL()));
  });
  if (process.platform === 'win32') app.setAppUserModelId('app.loft.desktop');
  if (app.isPackaged) app.setAsDefaultProtocolClient('loft'); // Mac and Linux learn it from the installed app; Windows needs to be told
  const link = linkIn(process.argv); if (link) openLink(link);
  voice.setup(isAppUrl);
  calls.setup(isAppUrl, session.defaultSession);
  createTray();
  buildMenu();
  createWindow();
  setupUpdates(() => win);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); else win.show(); });
});
app.on('window-all-closed', () => { if (!isMac) app.quit(); });
// Block any unexpected new webviews or windows.
app.on('web-contents-created', (_e, contents) => { contents.on('will-attach-webview', (ev) => ev.preventDefault()); });
