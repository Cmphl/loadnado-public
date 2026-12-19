// desktop/preload.js — the ONE bridge between the sandboxed renderer (the web app) and the Electron
// main process. contextIsolation is on, so the app can't touch Node/Electron directly; we expose a
// single, narrow API. Today: a native "Save PDF" that renders the current page through Chromium's
// printToPDF (real, selectable text — never a rasterised system-printer dump) and writes it to a
// user-chosen file. Absent in the browser build, so the app feature-detects window.loadnadoDesktop.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('loadnadoDesktop', {
  isDesktop: true,
  savePdf: (opts) => ipcRenderer.invoke('loadnado:save-pdf', opts || {}),
});
