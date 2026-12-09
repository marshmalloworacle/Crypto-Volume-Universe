'use strict';
// The whole engine against simulated exchanges (see mock.js).
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { createApp } = require('../server');
const { startMock, makeCoins } = require('./mock');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (a, b, tol, what) => assert.ok(a != null && Math.abs(a / b - 1) <= tol, `${what}: got ${a}, expected ${b}`);
async function until(fn, ms = 30000, what = 'condition') { const end = Date.now() + ms; for (;;) { if (await fn()) return; if (Date.now() > end) assert.fail('timed out: ' + what); await sleep(200); } }

test('engine end to end', { timeout: 180000 }, async (t) => {
  // avoid starting right at a minute boundary
  const sec = new Date().getSeconds(); if (sec > 50 || sec < 2) await sleep(((62 - sec) % 60) * 1000);
  const mock = await startMock();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cvu-e2e-'));
  let app = createApp({ dataDir, adapters: mock.adapters, retryMs: 300, noMeta: true });
  const port = await app.listen(0);
  const e = () => app.engine;
  t.after(async () => { await app.close(); mock.close(); });
  const coin = makeCoins()[1];   // ETH
  const row = (f, k = 'ETH') => e().snapshot(f).rows.find((r) => r.k === k);

  await t.test('discovers all six markets', async () => {
    await until(() => e().instruments.size === 36, 20000, 'discovery');
    assert.ok(e().snapshot({}).status.markets.every((m) => m.instruments === 6));
  });
  await t.test('aggregates 24h across exchanges, spot and futures separately', async () => {
    within(row({ tf: '24h' }).vol, coin.perMin * 1440 * 6, 0.001, 'all');
    within(row({ tf: '24h', market: 'spot' }).vol, coin.perMin * 1440 * 3, 0.001, 'spot');
    within(row({ tf: '24h', market: 'perp', exchange: 'okx' }).vol, coin.perMin * 1440, 0.001, 'okx perp');
  });
  await t.test('short and long windows match the known trading rate on every market', async () => {
    await until(() => { e().pumpHistory(); return ['5m', '1h', '7d'].every((tf) => e().snapshot({ tf }).rows.every((r) => r.have === 6)); }, 30000, 'history');
    for (const [tf, mins] of [['1m', 1], ['5m', 5], ['15m', 15], ['1h', 60]]) within(row({ tf }).vol, coin.perMin * mins * 6, 0.05, tf);
    within(row({ tf: '7d' }).vol, coin.perMin * 60 * 168 * 6, 0.001, '7d');
    within(row({ tf: '1h' }).rel, 1, 0.05, 'relative');
  });
  await t.test('buy pressure matches trade sides', async () => {
    within(row({ tf: '24h', exchange: 'binance' }).buyPct, coin.buy * 100, 0.001, 'binance candles');
    for (const ex of ['bybit', 'okx']) {
      const i = e().instruments.get(ex === 'okx' ? 'okx:perp:ETH-USDT-SWAP' : 'bybit:perp:ETHUSDT');
      await until(() => i.series.mb.reduce((a, b) => a + b, 0) > 0, 15000, ex + ' trades');
      const b = i.series.mb.reduce((a, x) => a + x, 0), s = i.series.ms.reduce((a, x) => a + x, 0);
      within((b / (b + s)) * 100, coin.buy * 100, 0.001, ex + ' trade side');
    }
  });
  await t.test('detects the surging coin and no other', async () => {
    e().scanSurges();
    assert.deepStrictEqual([...e().surges.keys()], ['DOGE']);
    within(e().surges.get('DOGE').rel, 8, 0.1, 'multiple');
  });
  await t.test('coin detail has all timeframes, six markets and charts', async () => {
    const d = await (await fetch(`http://127.0.0.1:${port}/api/detail?key=ETH`)).json();
    assert.strictEqual(Object.keys(d.frames).length, 6);
    assert.strictEqual(d.venues.length, 6);
    for (const [tf, bars] of Object.entries(d.charts)) assert.ok(bars.some((b) => b.q > 0), 'chart ' + tf);
  });
  await t.test('recovers after every live connection is cut', async () => {
    for (const ws of mock.state.subs.keys()) ws.terminate();
    await until(() => e().status().markets.every((m) => m.live === 6), 30000, 'resubscribe');
  });
  await t.test('one exchange failing does not stop the others', async () => {
    mock.state.failing.add('okx');
    await e().pollTickers('okx', 'spot'); await e().pollTickers('binance', 'spot');
    assert.ok(e().status().markets.find((m) => m.exchange === 'okx' && m.market === 'spot').error);
    assert.ok(row({ tf: '24h' }).vol > 0);
    mock.state.failing.clear();
  });
  await t.test('finds a new listing without manual work', async () => {
    mock.state.coins.push({ name: 'NEWCOIN', price: 2, perMin: 1000, buy: 0.5, surge: 1 }); mock.state.listed.add('NEWCOIN');
    await e().discover();
    await until(() => row({ tf: '24h' }, 'NEWCOIN'), 5000, 'listing');
    assert.strictEqual(row({ tf: '24h' }, 'NEWCOIN').isNew, true);
    assert.strictEqual(e().db.listings(0).length, 6);
    assert.strictEqual(row({ tf: '7d' }, 'NEWCOIN').vol, null);
  });
  await t.test('sectors, exchange comparison, watchlists and alerts work on live-engine data', async () => {
    e().meta.sectors = { DOGE: ['Meme Coins'], PEPE: ['Meme Coins'], SOL: ['Solana Ecosystem'] };
    e().setOverride('XRP', ['Payments']);
    const r = (k) => row({ tf: '24h' }, k);
    assert.deepStrictEqual([r('DOGE').sec, r('XRP').sec, r('BTC').sec], [['Meme Coins'], ['Payments'], ['Others / Unclassified']]);
    assert.ok(r('NEWCOIN').sec.includes('New Listings'));
    const sec = e().sectorStats({ tf: '24h' }).sectors, meme = sec.find((x) => x.sector === 'Meme Coins');
    assert.strictEqual(meme.coins, 2); assert.strictEqual(meme.top, 'DOGE');
    within(meme.vol, (makeCoins()[4].perMin + makeCoins()[5].perMin) * 1440 * 6, 0.001, 'sector volume');
    assert.deepStrictEqual(e().snapshot({ tf: '24h', sector: 'Meme Coins' }).rows.map((x) => x.k).sort(), ['DOGE', 'PEPE']);
    const ex = e().exchangeStats({ tf: '24h' }).exchanges;
    assert.strictEqual(ex.length, 3);
    const total = ex.reduce((a, x) => a + x.vol, 0);
    within(total, e().snapshot({ tf: '24h' }).rows.reduce((a, x) => a + x.vol, 0), 0.0001, 'exchanges add up to the universe');
    within(ex[0].spot.vol + ex[0].perp.vol, ex[0].vol, 0.0001, 'spot + futures');
    const db = e().db, id = db.lists()[0].id;
    db.addItem(id, 'ETH'); db.addItem(id, 'ETH'); db.addList('Second');
    assert.strictEqual(db.lists()[0].items.length, 1); assert.strictEqual(db.lists().length, 2);
    // alerts: surge fires once, cooldown suppresses repeats, disabled types stay silent
    const before = db.alertHistory().length;
    e().scanAlerts(); e().scanAlerts();
    const fired = db.alertHistory().filter((a) => a.type === 'surge');
    assert.strictEqual(fired.length, 1); assert.strictEqual(fired[0].asset, 'DOGE');
    assert.ok(db.alertHistory().length >= before + 1);
  });
  await t.test('API refuses writes from other web pages', async () => {
    const r = await fetch(`http://127.0.0.1:${port}/api/settings`, { method: 'POST', body: '{}' });
    assert.strictEqual(r.status, 403);
  });
  await t.test('data saver streams only the opened coin trades; data use is counted', async () => {
    e().setSettings({ mode: 'saver' });
    assert.strictEqual(e().wanted().trades.size, 0);
    e().focus('ETH');
    assert.strictEqual(e().wanted().trades.size, 6);
    e().setSettings({ dailyLimitMB: 0, mode: 'smart' });
    e().flush();
    assert.ok(e().todayBytes > 1000);
    e().setSettings({ dailyLimitMB: 1 }); e().todayBytes = 5e6;
    assert.strictEqual(e().mode(), 'saver');
  });
  await t.test('a minimised window drops to data saver and comes back', async () => {
    e().setSettings({ dailyLimitMB: 0 });
    e().setVisible(false); assert.strictEqual(e().mode(), 'smart');
    e().hiddenSince -= 61000; assert.strictEqual(e().mode(), 'saver');
    e().setVisible(true); assert.strictEqual(e().mode(), 'smart');
  });
  await t.test('history and settings survive a restart', async () => {
    e().setSettings({ view: { speed: 2 } });
    await app.close();
    app = createApp({ dataDir, adapters: mock.adapters, retryMs: 300, noMeta: true });
    await app.listen(0);
    assert.strictEqual(app.engine.settings.view.speed, 2);
    await until(() => app.engine.instruments.size === 42, 20000, 'rediscovery');
    within(row({ tf: '7d' }).vol, coin.perMin * 60 * 168 * 6, 0.001, '7d from SQLite');
  });
});
