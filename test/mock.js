'use strict';
// SIMULATED exchanges for tests only. Nothing here is used by the application.
// Each market trades a constant amount per minute, so every expected figure is known exactly.
const http = require('http');
const { WebSocketServer } = require('ws');
const { ADAPTERS } = require('../src/engine/engine');

const MIN = 60000, HOUR = 3600000;
function makeCoins(count = 6) {
  const named = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'PEPE'];
  return Array.from({ length: count }, (_, k) => ({
    name: named[k] || `SIM${k}`, price: k === 0 ? 100000 : 1000 / (k + 1), perMin: Math.round(2e6 / Math.pow(k + 1, 1.1)),
    buy: 0.3 + ((k * 37) % 41) / 100, surge: k === 4 || (k > 6 && k % 29 === 0) ? 8 : 1
  }));
}

function startMock({ coins = makeCoins(), tickMs = 200 } = {}) {
  const state = { coins, subs: new Map(), hits: [], listed: new Set(coins.map((c) => c.name)), failing: new Set() };
  const mine = () => state.coins.filter((c) => state.listed.has(c.name));
  const frac = () => (Date.now() % MIN) / MIN;
  const rate = (c) => c.perMin * c.surge;
  // history: normal pace, except the surge coin whose last 60 minutes run at `surge` times normal
  const minuteRows = (c, limit) => Array.from({ length: limit }, (_, k) => {
    const t = Math.floor(Date.now() / MIN) * MIN - (limit - 1 - k) * MIN;
    const q = k === limit - 1 ? rate(c) * frac() : Date.now() - t <= 61 * MIN ? rate(c) : c.perMin;
    return { t, q, buy: q * c.buy };
  });
  const hourRows = (c, limit) => Array.from({ length: limit }, (_, k) => {
    const t = Math.floor(Date.now() / HOUR) * HOUR - (limit - 1 - k) * HOUR;
    return { t, q: c.perMin * 60, buy: c.perMin * 60 * c.buy };
  });
  const sym = { binance: (c) => `${c.name}USDT`, bybit: (c) => `${c.name}USDT`, okx: (c, m) => (m === 'spot' ? `${c.name}-USDT` : `${c.name}-USDT-SWAP`) };
  const byS = (ex, m, s) => state.coins.find((c) => sym[ex](c, m) === s);

  function rest(ex, market, path, q) {
    const list = mine();
    if (ex === 'binance') {
      if (path.endsWith('/exchangeInfo')) return { symbols: list.map((c) => ({ symbol: sym.binance(c), baseAsset: c.name, quoteAsset: 'USDT', status: 'TRADING', contractType: 'PERPETUAL' })) };
      if (path.endsWith('/ticker/24hr')) return list.map((c) => ({ symbol: sym.binance(c), lastPrice: String(c.price), openPrice: String(c.price / 1.02), quoteVolume: String(c.perMin * 1440) }));
      if (path.endsWith('/klines')) { const c = byS('binance', market, q.symbol); return (q.interval === '1h' ? hourRows : minuteRows)(c, +q.limit).map((r) => [r.t, '0', '0', '0', String(c.price), '0', 0, String(r.q), 0, '0', String(r.buy)]); }
      return {};
    }
    if (ex === 'bybit') {
      const wrap = (result) => ({ retCode: 0, result });
      if (path.endsWith('/instruments-info')) return wrap({ list: list.map((c) => ({ symbol: sym.bybit(c), baseCoin: c.name, quoteCoin: 'USDT', status: 'Trading', contractType: 'LinearPerpetual' })) });
      if (path.endsWith('/tickers')) return wrap({ list: list.map((c) => ({ symbol: sym.bybit(c), lastPrice: String(c.price), price24hPcnt: '0.02', turnover24h: String(c.perMin * 1440) })) });
      if (path.endsWith('/kline')) { const c = byS('bybit', market, q.symbol); return wrap({ list: (q.interval === '60' ? hourRows : minuteRows)(c, +q.limit).reverse().map((r) => [String(r.t), '0', '0', '0', String(c.price), '0', String(r.q)]) }); }
      return wrap({});
    }
    const wrap = (data) => ({ code: '0', data });
    if (path.endsWith('/instruments')) return wrap(list.map((c) => (market === 'spot' ? { instId: sym.okx(c, market), baseCcy: c.name, quoteCcy: 'USDT', state: 'live' } : { instId: sym.okx(c, market), uly: `${c.name}-USDT`, settleCcy: 'USDT', ctType: 'linear', ctVal: '0.01', ctMult: '1', state: 'live' })));
    if (path.endsWith('/tickers')) return wrap(list.map((c) => ({ instId: sym.okx(c, market), last: String(c.price), open24h: String(c.price / 1.02), volCcy24h: String((c.perMin * 1440) / (market === 'spot' ? 1 : c.price)) })));
    if (path.endsWith('/candles')) { const c = byS('okx', market, q.instId); return wrap((q.bar === '1H' ? hourRows : minuteRows)(c, +q.limit).reverse().map((r) => [String(r.t), '0', '0', '0', String(c.price), '0', '0', String(r.q), '0'])); }
    return wrap([]);
  }

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), [, key, ...rest_] = u.pathname.split('/'), [ex, market] = key.split('-');
    state.hits.push(key);
    if (state.failing.has(ex)) { res.writeHead(503); return res.end('{}'); }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(rest(ex, market, '/' + rest_.join('/'), Object.fromEntries(u.searchParams))));
  });

  const wss = new WebSocketServer({ server });
  let tradeId = 0;
  wss.on('connection', (ws, req) => {
    const [, key] = req.url.split('/'), [ex, market] = key.split('-');
    if (state.failing.has(ex)) return ws.terminate();
    const topics = new Set();
    state.subs.set(ws, { ex, market, topics });
    ws.on('message', (raw) => {
      if (String(raw) === 'ping') return ws.send('pong');
      const m = JSON.parse(raw);
      const list = ex === 'binance' ? m.params : ex === 'bybit' ? m.args : (m.args || []).map((a) => `${a.channel}|${a.instId}`);
      const add = /^(SUBSCRIBE|subscribe)$/.test(m.method || m.op);
      for (const t of list || []) if (add) topics.add(t); else topics.delete(t);
    });
    ws.on('close', () => state.subs.delete(ws));
  });
  const feed = setInterval(() => {
    const now = Date.now(), t = Math.floor(now / MIN) * MIN;
    for (const [ws, { ex, market, topics }] of state.subs) {
      for (const topic of topics) {
        const isTrade = /^publicTrade|^trades/.test(topic);
        const s = ex === 'binance' ? topic.split('@')[0].toUpperCase() : ex === 'bybit' ? topic.split('.').pop() : topic.split('|')[1];
        const c = byS(ex, market, s);
        if (!c) continue;
        const q = rate(c) * frac();
        if (ex === 'binance') ws.send(JSON.stringify({ stream: topic, data: { e: 'kline', s, k: { t, q: String(q), Q: String(q * c.buy), c: String(c.price) } } }));
        else if (!isTrade) ws.send(JSON.stringify(ex === 'bybit' ? { topic, data: [{ start: t, turnover: String(q), close: String(c.price) }] } : { arg: { channel: 'candle1m', instId: s }, data: [[String(t), '0', '0', '0', String(c.price), '0', '0', String(q), '0']] }));
        else {
          // trades since the last tick, split into one buy and one sell
          const part = (rate(c) * tickMs) / MIN;
          const trades = [['Buy', part * c.buy], ['Sell', part * (1 - c.buy)]].map(([S, value]) => ({ S, value, id: ++tradeId }));
          if (ex === 'bybit') ws.send(JSON.stringify({ topic, data: trades.map((x) => ({ T: now, s, i: String(x.id), S: x.S, p: String(c.price), v: String(x.value / c.price) })) }));
          else ws.send(JSON.stringify({ arg: { channel: 'trades', instId: s }, data: trades.map((x) => ({ instId: s, ts: String(now), tradeId: String(x.id), side: x.S.toLowerCase(), px: String(c.price), sz: String(x.value / c.price / (market === 'perp' ? 0.01 : 1)) })) }));
        }
      }
    }
  }, tickMs);

  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    const adapters = Object.fromEntries(Object.entries(ADAPTERS).map(([ex, a]) => [ex, {
      ...a, ratePerSec: { spot: 2000, perp: 2000 },
      rest: { spot: [`http://127.0.0.1:${port}/${ex}-spot`], perp: [`http://127.0.0.1:${port}/${ex}-perp`] },
      socket: (market, kind) => ({ ...a.socket(market, kind), urls: [`ws://127.0.0.1:${port}/${ex}-${market}`], sendGapMs: 5 })
    }]));
    resolve({ port, adapters, state, close: () => { clearInterval(feed); for (const ws of wss.clients) ws.terminate(); wss.close(); server.closeAllConnections(); server.close(); } });
  }));
}
module.exports = { startMock, makeCoins };
