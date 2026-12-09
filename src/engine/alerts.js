'use strict';
// Alert rules, cooldowns and duplicate suppression. Delivery (notification, sound) happens in the window.
const TYPES = ['surge', 'pressure', 'listing', 'ranking'];
const LEVELS = ['', 'Increasing', 'Significant', 'Major', 'Extreme'];

class Alerts {
  constructor({ db, now = () => Date.now() }) { this.db = db; this.now = now; this.last = new Map(); this.top = null; this.listingSeen = new Set(); this.startedAt = now(); }
  // true when this key may fire again; records the firing
  allow(key, cooldownMs) { const t = this.now(), l = this.last.get(key); if (l != null && t - l < cooldownMs) return false; this.last.set(key, t); return true; }
  fire(type, asset, title, detail, cfg, key) {
    if (!this.allow(`${type}:${key || asset}`, cfg.cooldownMin * 60000)) return;
    this.db.addAlert({ ts: this.now(), type, asset, title, detail });
  }
  // rows: engine snapshot rows (24h, all markets); watch: Set of assets with alerts on
  evaluate({ rows, cfg, watch, newListings, rankNow }) {
    if (!cfg.enabled) return;
    const eligible = (r) => cfg.scope === 'all' || watch.has(r.k);
    for (const r of rows) {
      if (!eligible(r)) continue;
      if (cfg.types.surge && r.surge && r.surge.level >= cfg.surgeLevel) {
        const s = r.surge;
        this.fire('surge', r.k, `${r.k}: ${LEVELS[s.level]} volume surge`, `${s.rel.toFixed(1)}× normal over ${s.win}, buying ${s.buyPct == null ? 'unknown' : s.buyPct.toFixed(0) + '%'}`, cfg, `${r.k}:${s.level}`);
      }
    }
    if (cfg.types.pressure) for (const r of rows) {
      const p = r.p15;
      if (!p || !eligible(r) || p.vol < cfg.pressureMinUsd || p.cov < 0.6) continue;
      if (p.buyPct >= cfg.pressureHigh) this.fire('pressure', r.k, `${r.k}: strong buying`, `${p.buyPct.toFixed(0)}% buyer-initiated over 15 minutes ($${Math.round(p.vol).toLocaleString('en-US')})`, cfg, `${r.k}:buy`);
      else if (p.buyPct <= 100 - cfg.pressureHigh) this.fire('pressure', r.k, `${r.k}: strong selling`, `${(100 - p.buyPct).toFixed(0)}% seller-initiated over 15 minutes ($${Math.round(p.vol).toLocaleString('en-US')})`, cfg, `${r.k}:sell`);
    }
    if (cfg.types.listing) for (const l of newListings) {
      if (this.listingSeen.has(l.id) || l.ts < this.startedAt - 60000) continue;
      this.listingSeen.add(l.id);
      this.fire('listing', l.symbol, `New listing: ${l.symbol}`, `${l.exchange} ${l.market === 'perp' ? 'futures' : 'spot'}`, cfg, l.id);
    }
    if (cfg.types.ranking) {
      const top = new Set(rankNow.slice(0, cfg.rankTop));
      if (this.top) for (const k of top) if (!this.top.has(k) && eligible({ k })) this.fire('ranking', k, `${k} entered the top ${cfg.rankTop}`, 'by 24h volume', cfg, `${k}:rank`);
      this.top = top;
    }
  }
}
module.exports = { Alerts, TYPES };
