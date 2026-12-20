// Automatic updates from GitHub Releases.
//
// Windows and Linux (AppImage): the new version downloads in the background and is
// installed when you click "Restart now" or the next time you quit Loft.
// macOS: Apple only lets signed apps replace themselves, so unsigned builds get a prompt
// that opens the download page instead. Opening the new .dmg and dragging Loft into
// Applications replaces the old copy; nothing needs deleting and your sign-in is kept.
const { app, dialog, shell } = require('electron');
const { execFileSync } = require('node:child_process');
const { autoUpdater } = require('electron-updater');

const RELEASES = 'https://github.com/Zane-122/loft/releases/latest';
const CHECK_EVERY = 4 * 60 * 60 * 1000;
const isMac = process.platform === 'darwin';
// Signed (Developer ID) Mac builds can replace themselves like Windows ones; unsigned ones only send you to the download page.
const macSigned = () => {
  if (!isMac) return false;
  try { return /Authority=Developer ID Application/.test(String(execFileSync('codesign', ['-dvv', process.execPath.replace(/\.app\/Contents\/.*$/, '.app')], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }) || '')); }
  catch (e) { return /Authority=Developer ID Application/.test(String(e.stderr || '')); }
};
const manualMac = isMac && !macSigned();

let getWindow = () => null;
let manualCheck = false;
let promptedFor = null;

function setupUpdates(windowGetter) {
  getWindow = windowGetter;
  if (!app.isPackaged) return; // nothing to update when running from source
  autoUpdater.autoDownload = !manualMac;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = console;

  autoUpdater.on('update-available', async (info) => {
    if (!manualMac || promptedFor === info.version) return;
    promptedFor = info.version;
    const { response } = await dialog.showMessageBox(getWindow(), {
      type: 'info', buttons: ['Download', 'Later'], defaultId: 0, cancelId: 1,
      message: `Loft ${info.version} is available`,
      detail: `You have ${app.getVersion()}. Download the new .dmg, open it and drag Loft into Applications. Choose “Replace” when asked; your workspace and sign-in are kept.`,
    });
    if (response === 0) shell.openExternal(RELEASES);
  });

  autoUpdater.on('update-downloaded', async (info) => {
    if (promptedFor === info.version) return;
    promptedFor = info.version;
    const { response } = await dialog.showMessageBox(getWindow(), {
      type: 'info', buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1,
      message: `Loft ${info.version} is ready`,
      detail: 'Restart to finish updating. If you choose Later, it installs the next time you quit Loft.',
    });
    if (response === 0) setImmediate(() => autoUpdater.quitAndInstall());
  });

  autoUpdater.on('update-not-available', () => {
    if (!manualCheck) return;
    manualCheck = false;
    dialog.showMessageBox(getWindow(), { type: 'info', message: 'You’re up to date', detail: `Loft ${app.getVersion()} is the latest version.` });
  });

  autoUpdater.on('error', (err) => {
    console.error('[updater]', err?.message || err);
    if (!manualCheck) return; // stay quiet for background checks (offline, rate limits…)
    manualCheck = false;
    dialog.showMessageBox(getWindow(), {
      type: 'warning', buttons: ['Open download page', 'OK'], defaultId: 1,
      message: 'Couldn’t check for updates', detail: String(err?.message || err).slice(0, 300),
    }).then(({ response }) => { if (response === 0) shell.openExternal(RELEASES); });
  });

  // Check right after launch, whenever you come back to the app (at most every 5 minutes), and every few hours.
  let lastCheck = 0;
  const check = () => { lastCheck = Date.now(); autoUpdater.checkForUpdates().catch(() => {}); };
  setTimeout(check, 3_000);
  setInterval(check, CHECK_EVERY).unref?.();
  app.on('browser-window-focus', () => { if (Date.now() - lastCheck > 5 * 60_000) check(); });
}

function checkNow() {
  if (!app.isPackaged) {
    dialog.showMessageBox(getWindow(), { type: 'info', message: 'Updates only work in the installed app', detail: 'You are running Loft from source.' });
    return;
  }
  manualCheck = true;
  promptedFor = null;
  autoUpdater.checkForUpdates().catch(() => {});
}

module.exports = { setupUpdates, checkNow };
