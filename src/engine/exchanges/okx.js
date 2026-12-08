'use strict';
// OKX V5 public market data. Candles are on the /business socket, trades on /public.
// Swap trade size is in contracts: quote value = contracts x ctVal x ctMult x price.
const n = Number;
const QUOTES = ['USDT', 'USDC', 'USD'];
const HOSTS = ['https://www.okx.com', 'https://aws.okx.com'];
const TYPE = { spot: 'SPOT', perp: 'SWAP' };

function parseInstruments(json, market) {
  return (json.data || [])
    .filter((s) => s.state === 'live')
    .map((s) => {
      if (market === 'spot') return { symbol: s.instId, base: s.baseCcy, quote: s.quoteCcy, contractValue: 1 };
      const [base, quote] = String(s.uly || s.instFamily || '').split('-');
      return s.ctType === 'linear' && s.settleCcy === 'USDT' ? { symbol: s.instId, base, quote, contractValue: n(s.ctVal) * n(s.ctMult || 1) } : null;
    })
    .filter((s) => s && s.base && QUOTES.includes(s.quote) && s.contractValue > 0);
}
function parseTickers(json, market) {
  return (json.data || []).map((t) => {
    const last = n(t.last), open = n(t.open24h);
    // spot: volCcy24h is quote currency; swap: volCcy24h is base currency
    const vol24 = market === 'spot' ? n(t.volCcy24h) : n(t.volCcy24h) * last;
    return { symbol: t.instId, price: last, change: open ? ((last - open) / open) * 100 : NaN, vol24 };
  });
}
const parseKlines = (json) => (json.data || []).map((r) => ({ t: n(r[0]), q: n(r[7]), close: n(r[4]) })).sort((a, b) => a.t - b.t);
function ok(json) { if (json.code !== '0') { const e = new Error(`OKX: ${json.msg || json.code}`); if (json.code === '50011') e.status = 429; throw e; } return json; }

module.exports = {
  id: 'okx', name: 'OKX', markets: ['spot', 'perp'],
  candleHasSide: false, ratePerSec: { spot: 8, perp: 8 },
  rest: { spot: HOSTS, perp: HOSTS },
  parseInstruments, parseTickers, parseKlines,
  async instruments(get, market) { return parseInstruments(ok(await get(market, `/api/v5/public/instruments?instType=${TYPE[market]}`)), market); },
  async tickers(get, market) { return parseTickers(ok(await get(market, `/api/v5/market/tickers?instType=${TYPE[market]}`)), market); },
  async klines(get, inst, interval, limit) {
    const bar = interval === '1h' ? '1H' : '1m';
    return parseKlines(ok(await get(inst.market, `/api/v5/market/candles?instId=${inst.symbol}&bar=${bar}&limit=${Math.min(limit, 300)}`)));
  },
  // two sockets per market because candles and trades live on different URLs
  socket(market, kind) {
    const path = kind === 'candle' ? 'business' : 'public';
    return {
      urls: [`wss://ws.okx.com:8443/ws/v5/${path}`, `wss://wsaws.okx.com:8443/ws/v5/${path}`],
      perSocket: 200, batch: 40, sendGapMs: 400, pingMs: 20000, staleMs: 70000, ping: 'ping',
      message: (topics, sub) => JSON.stringify({ op: sub ? 'subscribe' : 'unsubscribe', args: topics.map((t) => { const [channel, instId] = t.split('|'); return { channel, instId }; }) })
    };
  },
  splitSockets: true,
  topics: (inst, { candle, trades }) => [...(candle ? [`candle1m|${inst.symbol}`] : []), ...(trades ? [`trades|${inst.symbol}`] : [])],
  parse(msg, instrumentOf) {
    const a = msg.arg;
    if (!a || !msg.data) return [];
    if (a.channel === 'trades') {
      return msg.data.map((d) => {
        const symbol = d.instId || a.instId;
        const inst = instrumentOf(symbol);
        return inst && { type: 'trade', symbol, t: n(d.ts), id: String(d.tradeId), q: n(d.px) * n(d.sz) * inst.contractValue, side: d.side, price: n(d.px) };
      }).filter(Boolean);
    }
    if (a.channel === 'candle1m') return msg.data.map((r) => ({ type: 'candle', symbol: a.instId, t: n(r[0]), q: n(r[7]), close: n(r[4]) }));
    return [];
  }
};
