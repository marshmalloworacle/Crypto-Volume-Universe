'use strict';
// Bybit V5 public market data. Candles give quote turnover; buy/sell side comes from publicTrade.
const n = Number;
const QUOTES = ['USDT', 'USDC'];
const HOSTS = ['https://api.bybit.com', 'https://api.bytick.com'];
const CAT = { spot: 'spot', perp: 'linear' };

function parseInstruments(list, market) {
  return list
    .filter((s) => s.status === 'Trading' && QUOTES.includes(s.quoteCoin) && (market === 'spot' || (s.contractType === 'LinearPerpetual' && s.quoteCoin === 'USDT')))
    .map((s) => ({ symbol: s.symbol, base: s.baseCoin, quote: s.quoteCoin, contractValue: 1 }));
}
const parseTickers = (json) => ((json.result && json.result.list) || []).map((t) => ({ symbol: t.symbol, price: n(t.lastPrice), change: n(t.price24hPcnt) * 100, vol24: n(t.turnover24h) }));
const parseKlines = (json) => ((json.result && json.result.list) || []).map((r) => ({ t: n(r[0]), q: n(r[6]), close: n(r[4]) })).sort((a, b) => a.t - b.t);

function ok(json) { if (json.retCode !== 0) { const e = new Error(`Bybit: ${json.retMsg}`); if (json.retCode === 10006) e.status = 429; throw e; } return json; }

module.exports = {
  id: 'bybit', name: 'Bybit', markets: ['spot', 'perp'],
  candleHasSide: false, ratePerSec: { spot: 8, perp: 8 },
  rest: { spot: HOSTS, perp: HOSTS },
  parseInstruments, parseTickers, parseKlines,
  async instruments(get, market) {
    let cursor = '', all = [];
    for (let page = 0; page < 10; page++) {
      const j = ok(await get(market, `/v5/market/instruments-info?category=${CAT[market]}&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`));
      all = all.concat(j.result.list || []);
      cursor = j.result.nextPageCursor;
      if (!cursor) break;
    }
    return parseInstruments(all, market);
  },
  async tickers(get, market) { return parseTickers(ok(await get(market, `/v5/market/tickers?category=${CAT[market]}`))); },
  async klines(get, inst, interval, limit) {
    const iv = interval === '1h' ? '60' : '1';
    return parseKlines(ok(await get(inst.market, `/v5/market/kline?category=${CAT[inst.market]}&symbol=${inst.symbol}&interval=${iv}&limit=${limit}`)));
  },
  socket(market) {
    return {
      urls: [`wss://stream.bybit.com/v5/public/${CAT[market]}`, `wss://stream.bytick.com/v5/public/${CAT[market]}`],
      perSocket: 300, batch: 10, sendGapMs: 150, pingMs: 20000, staleMs: 70000, ping: '{"op":"ping"}',
      message: (args, sub) => JSON.stringify({ op: sub ? 'subscribe' : 'unsubscribe', args })
    };
  },
  topics: (inst, { candle, trades }) => [...(candle ? [`kline.1.${inst.symbol}`] : []), ...(trades ? [`publicTrade.${inst.symbol}`] : [])],
  parse(msg) {
    const topic = msg.topic || '';
    if (topic.startsWith('publicTrade.')) return (msg.data || []).map((d) => ({ type: 'trade', symbol: d.s, t: n(d.T), id: String(d.i), q: n(d.p) * n(d.v), side: d.S === 'Buy' ? 'buy' : 'sell', price: n(d.p) }));
    if (topic.startsWith('kline.1.')) { const symbol = topic.slice(8); return (msg.data || []).map((k) => ({ type: 'candle', symbol, t: n(k.start), q: n(k.turnover), close: n(k.close) })); }
    return [];
  }
};
