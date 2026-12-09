'use strict';
// Coin names, logos, market cap and sector membership from CoinGecko's free public API (no key).
// Refreshed about once a day, cached in SQLite, and never needed for volume figures.
const { SECTORS } = require('./sectors');
const BASE = ['https://api.coingecko.com'];
const DAY = 86400000;

const row = (c) => ({ id: c.id, sym: String(c.symbol || '').toUpperCase(), name: c.name, img: c.image || null, cap: c.market_cap || null, rank: c.market_cap_rank || null });

// Pick one coin per ticker: the highest-ranked. Category members only map when that coin is the chosen one,
// or when the ticker is not in the top list at all.
function build(top, cats) {
  const best = new Map();
  for (const c of top) { const r = row(c); if (r.sym && (!best.has(r.sym) || (r.cap || 0) > (best.get(r.sym).cap || 0))) best.set(r.sym, r); }
  const sectors = {};
  for (const [sector, members] of cats) {
    for (const c of members) {
      const r = row(c), chosen = best.get(r.sym);
      if (!r.sym || (chosen && chosen.id !== r.id)) continue;
      if (!chosen) best.set(r.sym, r);
      (sectors[r.sym] = sectors[r.sym] || []).includes(sector) || sectors[r.sym].push(sector);
    }
  }
  const coins = {};
  for (const [sym, r] of best) coins[sym] = { name: r.name, img: r.img, cap: r.cap, rank: r.rank };
  return { coins, sectors };
}

class Meta {
  constructor({ http, db, now = () => Date.now(), log = () => {}, gapMs = 2600 }) {
    Object.assign(this, { http, db, now, log, gapMs });
    this.coins = {}; this.sectors = {}; this.at = 0; this.error = null; this.busy = false; this.missing = [];
    const saved = db.getSetting('meta');
    if (saved) Object.assign(this, { coins: saved.coins, sectors: saved.sectors, at: saved.at });
  }
  due() { return !this.busy && this.now() - this.at > DAY && this.now() - (this.tried || 0) > 600000; }
  async get(path) { await new Promise((r) => setTimeout(r, this.gapMs)); return this.http.get(BASE, path, { timeoutMs: 25000 }); }
  async pages(path, n) {
    let all = [];
    for (let p = 1; p <= n; p++) { const part = await this.get(`${path}&per_page=250&page=${p}`); all = all.concat(part); if (part.length < 250) break; }
    return all;
  }
  async refresh() {
    if (this.busy) return;
    this.busy = true; this.tried = this.now();
    try {
      const list = await this.get('/api/v3/coins/categories/list');
      const ids = new Set(list.map((c) => c.category_id));
      const top = await this.pages('/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc', 4);
      const cats = [];
      this.missing = [];
      for (const [sector, wanted] of SECTORS) {
        let members = [];
        for (const id of wanted) {
          if (!ids.has(id)) { this.missing.push(id); continue; }
          members = members.concat(await this.pages(`/api/v3/coins/markets?vs_currency=usd&category=${id}&order=market_cap_desc`, 2));
        }
        cats.push([sector, members]);
      }
      const built = build(top, cats);
      if (Object.keys(built.coins).length < 100) throw new Error('CoinGecko returned too little data');
      Object.assign(this, built, { at: this.now(), error: null });
      this.db.setSetting('meta', { coins: built.coins, sectors: built.sectors, at: this.at });
    } catch (e) { this.error = e.message; this.log('coin info: ' + e.message); }
    this.busy = false;
  }
  info(asset) { return this.coins[String(asset).split('@')[0]] || null; }
}
module.exports = { Meta, build };
