'use strict';
// Combines instrument series into asset figures. A figure is only compared (change, relative volume) across
// the same set of markets that has both sides of the comparison, so partial coverage cannot fake a surge.
const { MIN, HOUR } = require('./series');
const TIMEFRAMES = { '1m': 1, '5m': 5, '15m': 15, '1h': 60, '24h': 1440, '7d': 10080 };

function instrumentWindow(i, tf, now) {
  const s = i.series, w = TIMEFRAMES[tf], rate = i.rate;
  let cur = null, prev = null, base = null;
  const avgHour = s.baseline(now);
  if (tf === '24h') {
    // the exchange's own rolling 24h figure; side split comes from hourly history where available
    if (i.vol24 >= 0 && i.tickerAt && now - i.tickerAt < 15 * MIN) cur = { q: i.vol24 };
    const side = s.hours(now, 24, 0, 0.9);
    if (cur && side) { cur.buy = side.buy; cur.sell = side.sell; cur.sideTotal = side.q; }
    const a = s.hours(now, 24, 24, 0.95);
    if (a) prev = a.q * (24 / a.samples);
    if (avgHour != null) base = avgHour * 24;
  } else if (tf === '7d') {
    const r = s.hours(now, 168, 0, 0.99);
    if (r) cur = { q: r.q, buy: r.buy, sell: r.sell };
    const a = s.hours(now, 168, 168, 0.99);
    if (a) prev = a.q;
  } else {
    cur = s.window(now, w);
    const p = s.window(now, w, w);
    if (p) prev = p.q;
    if (avgHour != null) base = avgHour * (w / 60);
  }
  if (!cur) return null;
  const sideSum = (cur.buy || 0) + (cur.sell || 0);
  const sideBase = cur.sideTotal != null ? cur.sideTotal : cur.q;
  const out = { q: cur.q * rate, buy: 0, sell: 0, sideOf: 0, prev: prev == null ? null : prev * rate, base: base == null ? null : base * rate };
  // pressure counts only when side data explains most of this market's volume
  if (sideSum > 0 && sideSum >= sideBase * 0.6) { out.buy = (cur.buy || 0) * rate; out.sell = (cur.sell || 0) * rate; out.sideOf = cur.q * rate; }
  return out;
}

function combine(instruments, tf, now) {
  let q = 0, buy = 0, sell = 0, sideOf = 0, have = 0, cmpCur = 0, cmpPrev = 0, relCur = 0, relBase = 0;
  for (const i of instruments) {
    const w = instrumentWindow(i, tf, now);
    if (!w) continue;
    have++; q += w.q; buy += w.buy; sell += w.sell; sideOf += w.sideOf;
    if (w.prev != null) { cmpCur += w.q; cmpPrev += w.prev; }
    if (w.base != null) { relCur += w.q; relBase += w.base; }
  }
  const side = buy + sell;
  return {
    vol: have ? q : null, have, of: instruments.length,
    change: cmpPrev > 0 ? (cmpCur / cmpPrev - 1) * 100 : null,
    avg: relBase > 0 && have ? relBase : null,
    rel: relBase > 0 ? relCur / relBase : null,
    buy: side > 0 ? buy : null, sell: side > 0 ? sell : null,
    buyPct: side > 0 ? (buy / side) * 100 : null,
    sideCoverage: q > 0 ? sideOf / q : 0
  };
}

// Acceleration: pace of the last 5 minutes compared with the pace of the last hour (1.0 = unchanged).
function acceleration(instruments, now) {
  let a = 0, b = 0;
  for (const i of instruments) {
    const f = i.series.window(now, 5), h = i.series.window(now, 60);
    if (f && h) { a += f.q * i.rate; b += h.q * i.rate; }
  }
  return b > 0 ? (a * 12) / b : null;
}

function surgeLevel(rel, levels) { let l = 0; if (rel != null) levels.forEach((x, k) => { if (rel >= x) l = k + 1; }); return l; }

// A surge needs a real baseline (48+ hours), a minimum dollar size and a complete window.
function detectSurge(instruments, now, settings) {
  let best = null;
  for (const [win, share] of [['5m', 1 / 12], ['1h', 1]]) {
    let cur = 0, base = 0, buy = 0, sell = 0;
    for (const i of instruments) {
      const w = instrumentWindow(i, win, now);
      if (!w || w.base == null) continue;
      cur += w.q; base += w.base; buy += w.buy; sell += w.sell;
    }
    if (!(base > 0) || cur < settings.minUsd * share || base < 5000 * share) continue;
    const rel = cur / base, level = surgeLevel(rel, settings.levels);
    if (level && (!best || rel > best.rel)) best = { win, rel, level, vol: cur, avg: base, increasePct: (rel - 1) * 100, buyPct: buy + sell > 0 ? (buy / (buy + sell)) * 100 : null };
  }
  return best;
}
module.exports = { TIMEFRAMES, instrumentWindow, combine, acceleration, surgeLevel, detectSurge, MIN, HOUR };
