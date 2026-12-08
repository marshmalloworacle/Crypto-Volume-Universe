'use strict';
// Binance public market data. Spot: api.binance.com. USDT-M perpetuals: fapi.binance.com.
// Candles carry taker-buy quote volume, so buy/sell pressure needs no separate trade feed.
const n = Number;
const QUOTES = ['USDT', 'USDC'];

const REST = {
  spot: ['https://api.binance.com', 'https://data-api.binance.vision', 'https://api1.binance.com'],
  perp: ['https://fapi.binance.com', 'https://fapi1.binance.com', 'https://fapi2.binance.com']
};
const WS = {
  spot: ['wss://stream.binance.com:9443/stream', 'wss://data-stream.binance.vision/stream', 'wss://stream.binance.com:443/stream'],
  perp: ['wss://fstream.binance.com/market/stream']
};
const P = { spot: '/api/v3', perp: '/fapi/v1' };

function parseInstruments(json, market) {
  return (json.symbols || [])
    .filter((s) => s.status === 'TRADING' && QUOTES.includes(s.quoteAsset) && (market === 'spot' ? s.isSpotTradingAllowed !== false : s.contractType === 'PERPETUAL'))
    .map((s) => ({ symbol: s.symbol, base: s.baseAsset, quote: s.quoteAsset, contractValue: 1 }));
}
// spot is requested as type=MINI (much smaller download), which has openPrice instead of a percent field
function parseTickers(list) {
  return list.map((t) => {
    const price = n(t.lastPrice), open = n(t.openPrice);
    return { symbol: t.symbol, price, change: t.priceChangePercent != null ? n(t.priceChangePercent) : open ? ((price - open) / open) * 100 : NaN, vol24: n(t.quoteVolume) };
  });
}
const parseKlines = (rows) => rows.map((r) => ({ t: n(r[0]), q: n(r[7]), buy: n(r[10]), close: n(r[4]) }));

module.exports = {
  id: 'binance', name: 'Binance', markets: ['spot', 'perp'],
  candleHasSide: true, ratePerSec: { spot: 8, perp: 5 },
  rest: REST,
  parseInstruments, parseTickers, parseKlines,
  async instruments(get, market) { return parseInstruments(await get(market, `${P[market]}/exchangeInfo${market === 'spot' ? '?permissions=SPOT&showPermissionSets=false' : ''}`), market); },
  async tickers(get, market) { return parseTickers(await get(market, `${P[market]}/ticker/24hr${market === 'spot' ? '?type=MINI' : ''}`)); },
  async klines(get, inst, interval, limit) {
    return parseKlines(await get(inst.market, `${P[inst.market]}/klines?symbol=${inst.symbol}&interval=${interval}&limit=${limit}`));
  },
  socket(market) {
    return {
      urls: WS[market], perSocket: 200, batch: 50, sendGapMs: 300, pingMs: 30000, staleMs: 90000,
      message: (topics, sub) => JSON.stringify({ method: sub ? 'SUBSCRIBE' : 'UNSUBSCRIBE', params: topics, id: Date.now() % 1e9 })
    };
  },
  topics: (inst, { candle }) => (candle ? [`${inst.symbol.toLowerCase()}@kline_1m`] : []),
  parse(msg) {
    const d = msg.data || msg;
    if (d.e !== 'kline') return [];
    const k = d.k;
    return [{ type: 'candle', symbol: d.s, t: n(k.t), q: n(k.q), buy: n(k.Q), close: n(k.c) }];
  }
};
