// Exposes a tiny, safe API to the Loft web app (no Node access in the page).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('loftDesktop', {
  isDesktop: true,
  platform: process.platform,
  setBadge: (n) => ipcRenderer.send('badge', n),
  focus: () => ipcRenderer.send('focus'),
  attention: () => ipcRenderer.send('attention'),
  claudeStatus: () => ipcRenderer.invoke('claude-status'),
  claudeEnable: (on) => ipcRenderer.invoke('claude-enable', on),
  claudeAsk: (req) => ipcRenderer.invoke('claude-ask', req),
  setServer: (url) => ipcRenderer.invoke('set-server', url),
});
