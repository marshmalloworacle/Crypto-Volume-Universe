'use strict';
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { Series, MIN, HOUR } = require('../src/engine/series');
const { assignAssets, normaliseBase } = require('../src/engine/assets');
const M = require('../src/engine/metrics');
const { Db, MIGRATIONS } = require('../src/engine/db');
const { sanitise } = require('../src/engine/config');
const { Http, classify } = require('../src/engine/net/http');
const binance = require('../src/engine/exchanges/binance'), bybit = require('../src/engine/exchanges/bybit'), okx = require('../src/engine/exchanges/okx');

const NOW = 1700000000000 - (1700000000000 % HOUR) + 30 * MIN + 15000;
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= Math.abs(b) * eps + 1e-9, `${a} != ${b}`);
function steady(perMin, minutes = 130, buy = 0.6) {
  const s = new Series(), m = Math.floor(NOW / MIN);
  for (let k = minutes; k >= 1; k--) s.candle((m - k) * MIN, perMin, perMin * buy);
  s.candle(m * MIN, perMin * 0.25, perMin * 0.25 * buy);
  return s;
}
const history = (s, perHour, hours = 168) => { for (let k = 1; k <= hours; k++) s.hour(Math.floor(NOW / HOUR) - k, perHour, perHour * 0.5); };
const inst = (o) => ({ exchange: 'binance', series: new Series(), rate: 1, vol24: 0, tickerAt: NOW, ...o });

test('rolling windows pro-rate the oldest minute', () => {
  const s = steady(1000);
  for (const w of [1, 5, 15, 60]) near(s.window(NOW, w).q, 1000 * w);
  near(s.window(NOW, 5).buy, 3000);
});
test('missing data is not zero; a known quiet minute is', () => {
  const s = new Series(), m = Math.floor(NOW / MIN);
  assert.strictEqual(s.window(NOW, 5), null);
  for (let k = 0; k <= 5; k++) s.markKnown((m - k) * MIN);
  assert.strictEqual(s.window(NOW, 5).q, 0);
  assert.strictEqual(s.window(NOW, 15), null);
});
test('candle updates replace and are never double counted', () => {
  const s = new Series();
  s.candle(NOW, 100); s.candle(NOW, 250); s.candle(NOW, 250); s.candle(NOW, 90);
  assert.strictEqual(s.mq[Math.floor(NOW / MIN) % 1500], 250);
});
test('duplicate trades are ignored and trades never add to total volume', () => {
  const s = new Series(), i = Math.floor(NOW / MIN) % 1500;
  assert.ok(s.trade(NOW, 'a', 10, 'buy'));
  assert.ok(!s.trade(NOW, 'a', 10, 'buy'));
  s.trade(NOW, 'b', 5, 'sell'); s.trade(NOW, 'c', 5, 'oops');
  assert.deepStrictEqual([s.mq[i], s.mb[i], s.ms[i]], [0, 10, 5]);
});
test('24h uses the exchange rolling figure, 7d uses 168 complete hours', () => {
  const i = inst({ series: steady(10), vol24: 5000 });
  history(i.series, 100);
  assert.strictEqual(M.combine([i], '24h', NOW).vol, 5000);
  near(M.combine([i], '7d', NOW).vol, 16800);
  const young = inst({}); history(young.series, 100, 30);
  assert.strictEqual(M.combine([young], '7d', NOW).vol, null);
});
test('buy pressure comes from trade side, not price, and needs coverage', () => {
  const i = inst({ series: steady(1000, 130, 0.8), change: -9 });
  near(M.combine([i], '5m', NOW).buyPct, 80);
  const noSide = new Series(), m = Math.floor(NOW / MIN);
  for (let k = 0; k <= 5; k++) noSide.candle((m - k) * MIN, 1000);
  noSide.trade(NOW, 'x', 10, 'buy');
  assert.strictEqual(M.combine([inst({ series: noSide })], '5m', NOW).buyPct, null);
});
test('cross-exchange totals add each market once, convert USDC, and report coverage', () => {
  const a = inst({ series: steady(1000) }), b = inst({ exchange: 'okx', series: steady(500), rate: 0.999 }), c = inst({ exchange: 'bybit' });
  const r = M.combine([a, b, c], '5m', NOW);
  near(r.vol, 5000 + 2500 * 0.999); assert.strictEqual(r.have, 2); assert.strictEqual(r.of, 3);
});
test('change and relative volume only compare markets that have both sides', () => {
  const full = inst({ series: steady(1000) }); history(full.series, 60000);
  const noHistory = inst({ series: steady(999999, 5) });
  const r = M.combine([full, noHistory], '5m', NOW);
  near(r.rel, 1); near(r.change, 0, 1e-3);
});
test('surge: detected with history, ignored for new listings and tiny volume', () => {
  const settings = sanitise({}).surge;
  const hot = inst({ series: steady(60000) }); history(hot.series, 600000);
  const s = M.detectSurge([hot], NOW, settings);
  near(s.rel, 6); assert.strictEqual(s.level, 3);
  const fresh = inst({ series: steady(60000) }); history(fresh.series, 600000, 20);
  assert.strictEqual(M.detectSurge([fresh], NOW, settings), null);
  const tiny = inst({ series: steady(60) }); history(tiny.series, 600);
  assert.strictEqual(M.detectSurge([tiny], NOW, settings), null);
  assert.deepStrictEqual([1.9, 2, 3, 5, 12].map((x) => M.surgeLevel(x, settings.levels)), [0, 1, 2, 3, 4]);
});
test('asset mapping: multipliers unwrap, same ticker at a different price stays separate', () => {
  assert.deepStrictEqual(normaliseBase('1000PEPE'), { base: 'PEPE', mult: 1000 });
  assert.deepStrictEqual(normaliseBase('SHIB1000'), { base: 'SHIB', mult: 1000 });
  assert.deepStrictEqual(normaliseBase('1INCH'), { base: '1INCH', mult: 1 });
  const list = assignAssets([
    { exchange: 'binance', base: '1000PEPE', price: 0.01, vol24: 100 }, { exchange: 'okx', base: 'PEPE', price: 0.00001, vol24: 50 },
    { exchange: 'bybit', base: 'PEPE', price: 3, vol24: 1 }
  ]);
  assert.deepStrictEqual(list.map((i) => i.asset), ['PEPE', 'PEPE', 'PEPE@bybit']);
});
test('exchange parsers: units and trade side', () => {
  assert.strictEqual(binance.parseKlines([[0, '1', '1', '1', '2', '9', 0, '100', 1, '1', '70']])[0].buy, 70);
  assert.strictEqual(bybit.parse({ topic: 'publicTrade.BTCUSDT', data: [{ T: 1, s: 'BTCUSDT', i: 'q', S: 'Sell', p: '100', v: '2' }] })[0].q, 200);
  const swap = okx.parseInstruments({ data: [{ instId: 'BTC-USDT-SWAP', uly: 'BTC-USDT', settleCcy: 'USDT', ctType: 'linear', ctVal: '0.01', ctMult: '1', state: 'live' }, { instId: 'BTC-USD-SWAP', uly: 'BTC-USD', settleCcy: 'BTC', ctType: 'inverse', ctVal: '100', state: 'live' }] }, 'perp');
  assert.strictEqual(swap.length, 1);
  near(okx.parse({ arg: { channel: 'trades' }, data: [{ instId: 'BTC-USDT-SWAP', ts: '1', tradeId: '1', side: 'buy', px: '100000', sz: '3' }] }, () => swap[0])[0].q, 3000);
  near(okx.parseTickers({ data: [{ instId: 'x', last: '10', open24h: '8', volCcy24h: '5' }] }, 'perp')[0].vol24, 50);
  assert.strictEqual(okx.parseTickers({ data: [{ instId: 'x', last: '10', open24h: '8', volCcy24h: '5' }] }, 'spot')[0].vol24, 5);
});
test('database: migrates an old file, keeps data, records only later listings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cvu-')), file = path.join(dir, 'u.db');
  const { DatabaseSync } = require('node:sqlite');
  const old = new DatabaseSync(file); old.exec(MIGRATIONS[0]); old.exec('PRAGMA user_version=1'); old.exec(`INSERT INTO settings VALUES ('app','{"mode":"saver"}')`); old.close();
  let db = new Db(file);
  assert.strictEqual(db.getSetting('app').mode, 'saver');
  assert.ok(fs.existsSync(file + '.v1.bak'));
  db.addUsage('2026-01-01', 5); db.addUsage('2026-01-01', 7);
  assert.strictEqual(db.usage('2026-01-01'), 12);
  const one = [{ id: 'a', symbol: 'A' }];
  assert.strictEqual(db.recordInstruments('okx', 'spot', one).length, 0);
  assert.strictEqual(db.recordInstruments('okx', 'spot', [...one, { id: 'b', symbol: 'B' }]).length, 1);
  assert.strictEqual(db.listings(0).length, 1);
  db.saveHours([{ id: 'a', hour: 100, q: 5, buy: null }]);
  db.close(); db = new Db(file);
  let rows = 0; db.loadHours(0, () => rows++);
  assert.strictEqual(rows, 1);
  db.db.exec('PRAGMA user_version=99'); db.close();
  assert.throws(() => new Db(file), /newer version/);
});
test('settings are validated', () => {
  const s = sanitise({ mode: 'x', liveMarkets: 1e9, surge: { levels: [10, 2, 5, 3] }, view: { speed: 'a' } });
  assert.strictEqual(s.mode, 'smart'); assert.strictEqual(s.liveMarkets, 1000);
  assert.deepStrictEqual(s.surge.levels, [2, 3, 5, 10]); assert.strictEqual(s.view.speed, 1); assert.strictEqual(s.secureDns, true);
});
test('secure DNS backup is used on DNS failure only, and remembered', async () => {
  let normal = 0, doh = 0;
  const reply = { ok: true, status: 200, text: async () => '{"a":1}' };
  const h = new Http({ fetchFn: async () => { normal++; const e = new Error('x'); e.cause = { code: 'ENOTFOUND' }; throw e; }, dohFn: async () => { doh++; return reply; } });
  assert.deepStrictEqual(await h.get(['https://blocked.test'], '/p'), { a: 1 });
  await h.get(['https://blocked.test'], '/p');
  assert.deepStrictEqual([normal, doh, h.route.get('blocked.test')], [1, 2, 'secure-dns']);
  const h2 = new Http({ fetchFn: async () => ({ ok: false, status: 400, text: async () => '' }), dohFn: async () => assert.fail('not for HTTP errors') });
  await assert.rejects(h2.get(['https://a.test', 'https://b.test'], '/'), /HTTP 400/);
  assert.strictEqual(classify({ code: 'ECONNRESET' }), 'reset');
});
test('backup hostname is used when the first one is down', async () => {
  const seen = [];
  const h = new Http({ secureDns: () => false, fetchFn: async (u) => { seen.push(u); return u.includes('one') ? { ok: false, status: 503, text: async () => '' } : { ok: true, status: 200, text: async () => '1' }; } });
  await h.get(['https://one.test', 'https://two.test'], '/x'); await h.get(['https://one.test', 'https://two.test'], '/x');
  assert.deepStrictEqual(seen, ['https://one.test/x', 'https://two.test/x', 'https://two.test/x']);
});

const { Alerts } = require('../src/engine/alerts');
const { build } = require('../src/engine/meta');
const { sectorsOf } = require('../src/engine/sectors');
test('alerts: pressure, listing, ranking, cooldown, scope and switches', () => {
  let t = 1e12; const stored = [], db = { addAlert: (a) => stored.push(a) };
  const a = new Alerts({ db, now: () => t });
  const cfg = sanitise({}).alerts;
  const row = (k, buyPct, vol = 1e6, cov = 0.9) => ({ k, surge: null, p15: { buyPct, vol, cov } });
  const run = (o) => a.evaluate({ cfg, watch: new Set(), newListings: [], rankNow: [], rows: [], ...o });
  run({ rows: [row('A', 90), row('B', 50), row('C', 10), row('D', 90, 1000), row('E', 90, 1e6, 0.2)] });
  assert.deepStrictEqual(stored.map((x) => x.title), ['A: strong buying', 'C: strong selling']);
  t += 60000; run({ rows: [row('A', 90)] });
  assert.strictEqual(stored.length, 2, 'cooldown suppresses the repeat');
  t += 31 * 60000; run({ rows: [row('A', 90)] });
  assert.strictEqual(stored.length, 3);
  run({ rankNow: ['X', 'Y'], cfg: { ...cfg, rankTop: 3 } });
  run({ rankNow: ['Z', 'X', 'Y'], cfg: { ...cfg, rankTop: 3 } });
  assert.ok(stored.some((x) => x.title === 'Z entered the top 3'));
  run({ newListings: [{ id: 'old', symbol: 'OLD', ts: 1, exchange: 'okx', market: 'spot' }, { id: 'n', symbol: 'NEW', ts: t, exchange: 'okx', market: 'spot' }] });
  assert.deepStrictEqual(stored.filter((x) => x.type === 'listing').map((x) => x.asset), ['NEW']);
  const n = stored.length;
  run({ rows: [row('Q', 99)], cfg: { ...cfg, scope: 'watchlist' } }); assert.strictEqual(stored.length, n);
  run({ rows: [row('Q', 99)], cfg: { ...cfg, scope: 'watchlist' }, watch: new Set(['Q']) }); assert.strictEqual(stored.length, n + 1);
  run({ rows: [row('R', 99)], cfg: { ...cfg, types: { ...cfg.types, pressure: false } } }); assert.strictEqual(stored.length, n + 1);
  run({ rows: [row('S', 99)], cfg: { ...cfg, enabled: false } }); assert.strictEqual(stored.length, n + 1);
});
test('sector mapping: from category data, never the ticker; clashes and corrections handled', () => {
  const top = [{ id: 'dogecoin', symbol: 'doge', name: 'Dogecoin', market_cap: 5 }, { id: 'real-sol', symbol: 'sol', name: 'Solana', market_cap: 9 }];
  const cats = [['Meme Coins', [{ id: 'dogecoin', symbol: 'doge' }, { id: 'tiny-meme', symbol: 'tiny' }, { id: 'fake-sol', symbol: 'sol' }]], ['Layer 1', [{ id: 'real-sol', symbol: 'sol' }]]];
  const m = build(top, cats);
  assert.deepStrictEqual(m.sectors, { DOGE: ['Meme Coins'], TINY: ['Meme Coins'], SOL: ['Layer 1'] });
  assert.deepStrictEqual(sectorsOf('DOGE', m.sectors, {}, false), ['Meme Coins']);
  assert.deepStrictEqual(sectorsOf('PEPE', {}, {}, false), ['Others / Unclassified'], 'a meme-looking ticker alone is not classified');
  assert.deepStrictEqual(sectorsOf('DOGE', m.sectors, { DOGE: ['Payments'] }, true), ['Payments', 'New Listings']);
});
test('watchlists persist and survive migration from release 1 data', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cvu-')), file = path.join(dir, 'w.db');
  const { DatabaseSync } = require('node:sqlite');
  const old = new DatabaseSync(file); old.exec(MIGRATIONS[0] + MIGRATIONS[1]); old.exec('PRAGMA user_version=2'); old.close();
  let db = new Db(file); const id = db.lists()[0].id;
  db.addItem(id, 'BTC'); db.setItemAlerts(id, 'BTC', false); db.addList('Mine'); db.setOverride('X', ['Privacy']); db.close();
  db = new Db(file);
  assert.deepStrictEqual(db.lists().map((l) => [l.name, l.items.length]), [['Watchlist', 1], ['Mine', 0]]);
  assert.strictEqual(db.lists()[0].items[0].alerts, false);
  assert.deepStrictEqual(db.overrides(), { X: ['Privacy'] });
  db.removeList(db.lists()[1].id); assert.strictEqual(db.lists().length, 1);
  db.close();
});
