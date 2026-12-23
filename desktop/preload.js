// Exposes a tiny, safe API to the Loft web app (no Node access in the page).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('loftDesktop', {
  isDesktop: true,
  platform: process.platform,
  setBadge: (n) => ipcRenderer.send('badge', n),
  focus: () => ipcRenderer.send('focus'),
  attention: () => ipcRenderer.send('attention'),
  agentStatus: () => ipcRenderer.invoke('agent-status'),
  agentEnable: (id, on) => ipcRenderer.invoke('agent-enable', id, on),
  agentAsk: (req) => ipcRenderer.invoke('agent-ask', req),
  agentDecide: (req) => ipcRenderer.invoke('agent-decide', req),
  notify: (o) => ipcRenderer.invoke('notify', o),
  onNotifyClick: (cb) => ipcRenderer.on('notify-click', (_e, tag) => cb(tag)),
  setServer: (url) => ipcRenderer.invoke('set-server', url),
  // Talking into a note. Only the Mac has speech recognition the app can use; elsewhere the page falls back to dictation.
  ...(process.platform === 'darwin' ? {
    voiceStart: (o) => ipcRenderer.invoke('voice-start', o),
    voiceAudio: (pcm) => ipcRenderer.send('voice-audio', pcm),
    voiceStop: () => ipcRenderer.send('voice-stop'),
    voiceKill: () => ipcRenderer.send('voice-kill'),
    onVoice: (cb) => ipcRenderer.on('voice', (_e, m) => cb(m)),
  } : {}),
});
