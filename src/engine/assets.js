'use strict';
// Maps exchange instruments to one canonical asset. Multiplier tickers (1000PEPE, SHIB1000, 1MBABYDOGE) are
// unwrapped, and a market whose unit price disagrees with the main market is kept separate, because the same
// ticker can mean a different coin on another exchange.
function normaliseBase(base) {
  let b = String(base).toUpperCase(), mult = 1, m;
  if ((m = b.match(/^(1000000|100000|10000|1000)([A-Z][A-Z0-9]*)$/))) { mult = Number(m[1]); b = m[2]; }
  else if ((m = b.match(/^([A-Z][A-Z]+?)(1000000|100000|10000|1000)$/))) { mult = Number(m[2]); b = m[1]; }
  else if ((m = b.match(/^1M([A-Z]{3,})$/))) { mult = 1e6; b = m[1]; }
  return { base: b, mult };
}
// instruments: [{ exchange, base, price, vol24, ... }]  ->  sets instrument.asset
function assignAssets(instruments, tolerance = 0.2) {
  const groups = new Map();
  for (const i of instruments) {
    const n = normaliseBase(i.base);
    i.assetBase = n.base; i.mult = n.mult;
    if (!groups.has(n.base)) groups.set(n.base, []);
    groups.get(n.base).push(i);
  }
  for (const [base, list] of groups) {
    const priced = list.filter((i) => i.price > 0).sort((a, b) => (b.vol24 || 0) - (a.vol24 || 0));
    const ref = priced.length ? priced[0].price / priced[0].mult : null;
    for (const i of list) {
      const p = i.price > 0 ? i.price / i.mult : null;
      i.asset = ref && p && Math.abs(p / ref - 1) > tolerance ? `${base}@${i.exchange}` : base;
    }
  }
  return instruments;
}
module.exports = { normaliseBase, assignAssets };
