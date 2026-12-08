'use strict';
// Local-only web server: serves the interface and a small JSON API to it.
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const { Db } = require('./src/engine/db');
const { Engine } = require('./src/engine/engine');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png' };

function createApp({ dataDir, fetchFn, adapters, log = () => {}, retryMs } = {}) {
  const db = new Db(path.join(dataDir, 'data', 'universe.db'));
  const engine = new Engine({ db, fetchFn, adapters, log, retryMs });
  const three = path.dirname(require.resolve('three'));
  const send = (res, code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
  const body = (req) => new Promise((resolve, reject) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > 65536) req.destroy(); }); req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch (e) { reject(e); } }); });

  const server = http.createServer(async (req, res) => {
    try {
      // only this computer's own window may talk to the app
      if (!/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host || '')) return send(res, 403, { error: 'forbidden' });
      const u = new URL(req.url, 'http://x'), p = u.pathname, q = Object.fromEntries(u.searchParams);
      if (p.startsWith('/api/')) {
        if (req.method === 'POST') {
          if (req.headers['x-cvu'] !== '1') return send(res, 403, { error: 'forbidden' });
          const b = await body(req);
          if (p === '/api/settings') return send(res, 200, engine.setSettings(b));
          if (p === '/api/visibility') { engine.setVisible(b.visible !== false); return send(res, 200, { ok: true }); }
          if (p === '/api/focus') return send(res, 200, { ok: engine.focus(String(b.key)) });
          if (p === '/api/diagnose') return send(res, 200, await engine.diagnose());
        }
        if (p === '/api/snapshot') return send(res, 200, engine.snapshot(q));
        if (p === '/api/detail') { const d = engine.detail(q.key); return d ? send(res, 200, d) : send(res, 404, { error: 'unknown asset' }); }
        if (p === '/api/settings') return send(res, 200, engine.settings);
        if (p === '/api/events') return send(res, 200, { surges: db.surges(100), listings: db.listings(Date.now() - 7 * 86400000), usage: db.usageHistory() });
        return send(res, 404, { error: 'not found' });
      }
      const name = p === '/' ? 'index.html' : p.slice(1);
      const file = name === 'vendor/three.module.js' ? path.join(three, 'three.module.js')
        : name === 'vendor/three.core.js' ? path.join(three, 'three.core.js')
        : /^[a-z0-9_-]+\.(html|js|css)$/i.test(name) ? path.join(__dirname, 'renderer', name) : null;
      if (!file || !fs.existsSync(file)) return send(res, 404, { error: 'not found' });
      send(res, 200, fs.readFileSync(file), TYPES[path.extname(file)]);
    } catch (e) { log(e.message); send(res, 500, { error: e.message }); }
  });
  return {
    db, engine, server,
    listen: (port = 0) => new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => { engine.start().catch((e) => log(e.message)); resolve(server.address().port); }); }),
    close: async () => { engine.stop(); server.closeAllConnections(); await new Promise((r) => server.close(r)); db.close(); }
  };
}
module.exports = { createApp };

if (require.main === module) {
  const app = createApp({ dataDir: process.env.CVU_DATA || path.join(os.homedir(), '.crypto-volume-universe'), log: console.log });
  app.listen(Number(process.env.PORT) || 4870).then((port) => console.log(`Crypto Volume Universe: http://127.0.0.1:${port}`));
}
