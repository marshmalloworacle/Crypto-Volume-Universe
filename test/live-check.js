'use strict';
// Checks the adapters against the REAL exchanges (needs internet). Run: node test/live-check.js
const { ADAPTERS } = require('../src/engine/engine');
const { Http } = require('../src/engine/net/http');
const { SocketPool } = require('../src/engine/net/socket');

async function check(a, market) {
  const http = new Http(), out = { name: `${a.name} ${market}`, problems: [] };
  const get = (m, p) => http.get(a.rest[m], p, { gate: http.gate(m, 5) });
  const step = async (label, fn) => { try { return await fn(); } catch (e) { out.problems.push(`${label}: ${e.message}`); return null; } };
  const list = await step('instruments', () => a.instruments(get, market));
  if (!list) return out;
  out.instruments = list.length;
  const inst = list.find((i) => i.base === 'BTC' && i.quote === 'USDT');
  if (!inst) { out.problems.push('no BTC-USDT'); return out; }
  inst.market = market;
  const tick = await step('tickers', () => a.tickers(get, market));
  const t = tick && tick.find((x) => x.symbol === inst.symbol);
  if (t) out.vol24 = Math.round(t.vol24);
  if (!t || !(t.price > 0 && t.vol24 > 1e6)) out.problems.push('BTC ticker looks wrong: ' + JSON.stringify(t));
  const mins = await step('1m candles', () => a.klines(get, inst, '1m', 125));
  const hours = await step('1h candles', () => a.klines(get, inst, '1h', 25));
  if (mins) { out.minutes = mins.length; if (!(mins.length >= 100 && mins.reduce((s, r) => s + r.q, 0) > 0)) out.problems.push('1m candles look wrong'); }
  if (hours && t) {
    // 24 hourly candles should be close to the exchange's own 24h figure: this catches unit mistakes
    out.ratio = Number((hours.slice(-25, -1).reduce((s, r) => s + r.q, 0) / t.vol24).toFixed(2));
    if (!(out.ratio > 0.8 && out.ratio < 1.2)) out.problems.push(`hourly sum / 24h ticker = ${out.ratio}`);
  }
  const events = { candle: 0, trade: 0 };
  const pools = [];
  for (const kind of a.splitSockets ? ['candle', 'trades'] : ['all']) {
    const pool = new SocketPool(a.socket(market, kind), {
      onMessage: (msg) => { for (const e of a.parse(msg, () => inst)) if (Number.isFinite(e.q) && Number.isFinite(e.t)) events[e.type]++; },
      onStatus: (s) => { if (!s.up) out.socketError = s.error; }
    });
    pool.setTopics(a.topics(inst, { candle: kind !== 'trades', trades: !a.candleHasSide && kind !== 'candle' }));
    pools.push(pool);
  }
  await new Promise((r) => setTimeout(r, 25000));
  let bytes = 0; pools.forEach((p) => p.close());
  out.candleEvents = events.candle; out.tradeEvents = events.trade;
  if (!events.candle) out.problems.push('no live candles' + (out.socketError ? `: ${out.socketError}` : ''));
  if (!a.candleHasSide && !events.trade) out.problems.push('no live trades');
  return out;
}

(async () => {
  const jobs = [];
  for (const a of Object.values(ADAPTERS)) for (const m of a.markets) jobs.push(check(a, m));
  const results = await Promise.all(jobs);
  for (const r of results) console.log(`LIVECHECK ${r.problems.length ? 'FAIL' : 'OK  '} ${JSON.stringify(r)}`);
  process.exit(0);
})();
