// desktop/main.js — Electron entry. Starts the embedded static server on a random
// localhost port and loads the app in a native window. External links open in the
// system browser. The app itself is unchanged — this is just a shell around it.

const { app, BrowserWindow, shell, ipcMain, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { startServer } = require('./static-server');

// Native "Save PDF": render the current page (the report, which its own @media print CSS isolates)
// through Chromium's printToPDF, so the file carries real selectable/searchable text instead of the
// flattened image a system "Print to PDF" driver would produce. Honours the page's @page CSS.
ipcMain.handle('loadnado:save-pdf', async (e, opts = {}) => {
  const wc = e.sender;
  const win = BrowserWindow.fromWebContents(wc);
  let data;
  try {
    data = await wc.printToPDF({ printBackground: true, preferCSSPageSize: true });
  } catch (err) {
    return { saved: false, error: String(err && err.message || err) };
  }
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Save PDF',
    defaultPath: (opts.name || 'loadnado-report.pdf').replace(/[^\w.\-]+/g, '-'),
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (canceled || !filePath) return { saved: false };
  try { await fs.promises.writeFile(filePath, data); return { saved: true, path: filePath }; }
  catch (err) { return { saved: false, error: String(err && err.message || err) }; }
});

let serverClose = null;
let mainWin = null;

async function createWindow() {
  const { port, close } = await startServer(path.join(__dirname, 'www'));
  serverClose = close;

  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    title: 'Loadnado',
    backgroundColor: '#f7f8fa',
    webPreferences: { contextIsolation: true, nodeIntegration: false, preload: path.join(__dirname, 'preload.js') },
  });
  mainWin = win;
  win.removeMenu();
  win.loadURL(`http://127.0.0.1:${port}/`);

  // Open target=_blank / external links in the real browser, not a new Electron window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    const project = 'https://github.com/Cmphl/loadnado-public';
    if (url === project || url.startsWith(project + '/')) shell.openExternal(url);
    return { action: 'deny' };
  });
}

// Single-instance lock: a second launch would otherwise start a second server on a fall-back
// port — a different origin with its own empty localStorage. Instead, focus the running window.
app.setPath('userData', path.join(app.getPath('appData'), 'Loadnado Public Edition'));
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWin) { if (mainWin.isMinimized()) mainWin.restore(); mainWin.focus(); }
  });
  app.whenReady().then(createWindow);
}
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
app.on('window-all-closed', () => {
  if (serverClose) serverClose();
  if (process.platform !== 'darwin') app.quit();
});
