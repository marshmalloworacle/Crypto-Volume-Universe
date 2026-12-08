'use strict';
// Electron shell. Data lives in %APPDATA%\Crypto Volume Universe so updates and reinstalls keep it.
const { app, BrowserWindow, utilityProcess, dialog, shell } = require('electron');
const path = require('path');

if (!app.requestSingleInstanceLock()) { app.quit(); } else {
  let win = null, engine = null, closing = false;
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    engine = utilityProcess.fork(path.join(__dirname, 'host.js'), [], { serviceName: 'market-engine' });
    engine.once('message', (m) => {
      if (m.error) { dialog.showErrorBox('Crypto Volume Universe could not start', m.error); app.quit(); return; }
      const origin = `http://127.0.0.1:${m.port}`;
      win = new BrowserWindow({
        width: 1500, height: 940, minWidth: 1000, minHeight: 640, show: false, backgroundColor: '#07090c', autoHideMenuBar: true,
        title: 'Crypto Volume Universe', icon: path.join(__dirname, 'build', 'icon.png'),
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
      });
      win.removeMenu();
      win.webContents.setWindowOpenHandler(({ url }) => { if (url.startsWith('https://')) shell.openExternal(url); return { action: 'deny' }; });
      win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(origin)) e.preventDefault(); });
      win.once('ready-to-show', () => win.show());
      win.on('closed', () => { win = null; });
      win.loadURL(origin);
    });
    engine.on('exit', () => { if (!closing) { dialog.showErrorBox('Crypto Volume Universe', 'The market engine stopped unexpectedly. Please reopen the app.'); app.quit(); } });
    engine.postMessage({ dataDir: app.getPath('userData') });
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (e) => {
    if (closing || !engine) return;
    closing = true; e.preventDefault();
    const done = () => app.quit();
    engine.once('exit', done); engine.postMessage('close'); setTimeout(done, 3000);
  });
}
