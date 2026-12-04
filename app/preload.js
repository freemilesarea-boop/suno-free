const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('suno', {
  init: () => ipcRenderer.invoke('init'),
  openSuno: () => ipcRenderer.invoke('open-suno'),
  start: () => ipcRenderer.invoke('start'),
  stop: () => ipcRenderer.invoke('stop'),
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  openFolder: () => ipcRenderer.invoke('open-folder'),
  openLog: () => ipcRenderer.invoke('open-log'),
  openUrl: (u) => ipcRenderer.invoke('open-url', u),
  forgetDone: () => ipcRenderer.invoke('forget-done'),
  on: (ch, fn) => {
    if (['status', 'log', 'songs', 'progress', 'result', 'update'].includes(ch)) ipcRenderer.on(ch, (e, d) => fn(d));
  },
});
