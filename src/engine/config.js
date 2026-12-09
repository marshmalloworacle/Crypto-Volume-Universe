'use strict';
const DEFAULTS = {
  exchanges: { binance: true, bybit: true, okx: true },
  markets: { spot: true, perp: true },
  mode: 'smart',              // 'full' | 'smart' | 'saver'
  liveMarkets: 100,           // smart mode: busiest markets streamed live
  pauseHidden: true,          // drop to data saver while the window is minimised or hidden
  dailyLimitMB: 0,            // 0 = no limit
  secureDns: true,
  surge: { levels: [2, 3, 5, 10], minUsd: 250000 },
  retentionDays: 30,
  hiddenSectors: [],
  alerts: { enabled: true, types: { surge: true, pressure: true, listing: true, ranking: true }, scope: 'all', desktop: true, sound: false, cooldownMin: 30, surgeLevel: 2, pressureHigh: 75, pressureMinUsd: 200000, rankTop: 20 },
  view: { scale: 'sqrt', speed: 1, quality: 'medium', maxBubbles: 700, minVolume: 0, glow: true }
};
const num = (v, lo, hi, d) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Math.min(hi, Math.max(lo, Number(v))) : d);
function sanitise(input) {
  const s = input && typeof input === 'object' ? input : {}, d = DEFAULTS, v = s.view || {}, g = s.surge || {};
  const flags = (o, def) => Object.fromEntries(Object.keys(def).map((k) => [k, o && typeof o[k] === 'boolean' ? o[k] : def[k]]));
  let levels = Array.isArray(g.levels) && g.levels.length === 4 ? g.levels.map((x, i) => num(x, 1.2, 100, d.surge.levels[i])) : d.surge.levels.slice();
  levels = levels.sort((a, b) => a - b);
  const al = s.alerts || {}, ad = d.alerts, bool = (o, k) => (o && typeof o[k] === 'boolean' ? o[k] : ad.types[k]);
  const alerts = {
    enabled: al.enabled !== false, types: Object.fromEntries(Object.keys(ad.types).map((k) => [k, bool(al.types, k)])),
    scope: al.scope === 'watchlist' ? 'watchlist' : 'all', desktop: al.desktop !== false, sound: al.sound === true,
    cooldownMin: num(al.cooldownMin, 1, 1440, ad.cooldownMin), surgeLevel: Math.round(num(al.surgeLevel, 1, 4, ad.surgeLevel)),
    pressureHigh: num(al.pressureHigh, 55, 99, ad.pressureHigh), pressureMinUsd: num(al.pressureMinUsd, 0, 1e9, ad.pressureMinUsd), rankTop: Math.round(num(al.rankTop, 3, 500, ad.rankTop))
  };
  return {
    alerts, hiddenSectors: Array.isArray(s.hiddenSectors) ? s.hiddenSectors.filter((x) => typeof x === 'string').slice(0, 30) : [],
    exchanges: flags(s.exchanges, d.exchanges), markets: flags(s.markets, d.markets),
    mode: ['full', 'smart', 'saver'].includes(s.mode) ? s.mode : d.mode,
    liveMarkets: Math.round(num(s.liveMarkets, 20, 1000, d.liveMarkets)),
    dailyLimitMB: Math.round(num(s.dailyLimitMB, 0, 1e6, 0)),
    secureDns: s.secureDns !== false,
    pauseHidden: s.pauseHidden !== false,
    surge: { levels, minUsd: num(g.minUsd, 0, 1e9, d.surge.minUsd) },
    retentionDays: Math.round(num(s.retentionDays, 8, 365, d.retentionDays)),
    view: {
      scale: v.scale === 'log' ? 'log' : 'sqrt', speed: num(v.speed, 0, 3, 1),
      quality: ['low', 'medium', 'high'].includes(v.quality) ? v.quality : 'medium',
      maxBubbles: Math.round(num(v.maxBubbles, 50, 3000, 700)), minVolume: num(v.minVolume, 0, 1e12, 0), glow: v.glow !== false
    }
  };
}
module.exports = { DEFAULTS, sanitise };
