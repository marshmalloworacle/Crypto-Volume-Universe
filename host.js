'use strict';
// Runs the market engine in its own background process so the window never freezes.
const { net } = require('electron');
const { createApp } = require('./server');
let app = null;
process.parentPort.once('message', async ({ data }) => {
  try {
    // Chromium's network stack: follows Windows proxy / VPN / certificate settings like a browser
    app = createApp({ dataDir: data.dataDir, fetchFn: (u, o) => net.fetch(u, o), log: (m) => console.log('[engine]', m) });
    process.parentPort.postMessage({ port: await app.listen(0) });
  } catch (e) { process.parentPort.postMessage({ error: e.message }); }
  process.parentPort.on('message', async (m) => { if (m.data === 'close') { try { await app.close(); } finally { process.exit(0); } } });
});
