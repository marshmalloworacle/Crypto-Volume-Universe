'use strict';
// Rolling volume per instrument: a 1-minute ring (25 h) and an hourly ring (14 days).
// A slot is only "known" when data really covers it, so missing data is never shown as zero.
// Values are in the instrument's quote currency.
const MIN = 60000, HOUR = 3600000, NM = 1500, NH = 340;

class Series {
  constructor() {
    this.mt = new Int32Array(NM).fill(-1); this.mq = new Float64Array(NM); this.mb = new Float64Array(NM); this.ms = new Float64Array(NM);
    this.ht = new Int32Array(NH).fill(-1); this.hq = new Float64Array(NH); this.hb = new Float64Array(NH); this.hs = new Float64Array(NH);
    this.ids = new Set(); this.idQueue = [];
  }
  slot(m) { const i = m % NM; if (this.mt[i] !== m) { if (this.mt[i] > m) return -1; this.mt[i] = m; this.mq[i] = this.mb[i] = this.ms[i] = 0; } return i; }
  has(m) { return this.mt[m % NM] === m; }
  markKnown(t) { this.slot(Math.floor(t / MIN)); }
  // Candle volume is cumulative within its minute: replace, never add (so updates are not double counted).
  candle(t, q, buy) {
    const i = this.slot(Math.floor(t / MIN));
    if (i < 0 || !(q >= 0) || q < this.mq[i]) return;
    this.mq[i] = q;
    if (buy != null && buy >= 0 && buy <= q * 1.000001) { this.mb[i] = buy; this.ms[i] = Math.max(0, q - buy); }
  }
  // Trades only add buy/sell side information; total volume comes from candles. Duplicate ids are ignored.
  trade(t, id, q, side) {
    if (!(q > 0) || (side !== 'buy' && side !== 'sell')) return false;
    if (this.ids.has(id)) return false;
    this.ids.add(id); this.idQueue.push(id);
    if (this.idQueue.length > 1000) this.ids.delete(this.idQueue.shift());
    const i = this.slot(Math.floor(t / MIN));
    if (i < 0) return false;
    if (side === 'buy') this.mb[i] += q; else this.ms[i] += q;
    return true;
  }
  hour(h, q, buy) {
    const i = h % NH;
    if (this.ht[i] > h || !(q >= 0)) return;
    this.ht[i] = h; this.hq[i] = q;
    if (buy != null && buy >= 0) { this.hb[i] = buy; this.hs[i] = Math.max(0, q - buy); } else { this.hb[i] = 0; this.hs[i] = 0; }
  }
  hourHas(h) { return this.ht[h % NH] === h; }

  // Rolling window of W minutes ending now: current partial minute + W-1 full minutes + the pro-rated
  // remainder of the oldest minute. Returns null unless every minute involved is known.
  window(now, w, offset = 0) {
    const end = now - offset * MIN, m = Math.floor(end / MIN), frac = (end % MIN) / MIN;
    let q = 0, b = 0, s = 0;
    for (let k = 0; k <= w; k++) {
      const x = m - k;
      // the current minute may not have produced an update yet during its first seconds
      if (!this.has(x)) { if (k === 0 && offset === 0 && frac < 0.2) continue; return null; }
      // a past window ends part-way through a finished minute, so only that share of it counts
      const i = x % NM, part = k === w ? 1 - frac : k === 0 && offset > 0 ? frac : 1;
      q += this.mq[i] * part; b += this.mb[i] * part; s += this.ms[i] * part;
    }
    return { q, buy: b, sell: s };
  }
  // Sum of `count` complete hours ending `back` hours before the current one.
  hours(now, count, back = 0, minShare = 1) {
    const end = Math.floor(now / HOUR) - 1 - back;
    let q = 0, b = 0, s = 0, n = 0;
    for (let k = 0; k < count; k++) {
      const h = end - k;
      if (!this.hourHas(h)) continue;
      const i = h % NH; q += this.hq[i]; b += this.hb[i]; s += this.hs[i]; n++;
    }
    return n >= count * minShare && n > 0 ? { q, buy: b, sell: s, samples: n } : null;
  }
  // average hourly volume over the previous 7 days (excluding the last complete hour)
  baseline(now, minSamples = 48) {
    const r = this.hours(now, 167, 1, 0);
    return r && r.samples >= minSamples ? r.q / r.samples : null;
  }
  // When a clock hour finishes with all 60 minutes known, it becomes an hourly record.
  rollHour(h) {
    let q = 0, b = 0, s = 0;
    for (let m = h * 60; m < h * 60 + 60; m++) { if (!this.has(m)) return null; const i = m % NM; q += this.mq[i]; b += this.mb[i]; s += this.ms[i]; }
    const i = h % NH;
    if (this.ht[i] > h) return null;
    this.ht[i] = h; this.hq[i] = q; this.hb[i] = b; this.hs[i] = s;
    return { q, buy: b, sell: s };
  }
}
module.exports = { Series, MIN, HOUR };
