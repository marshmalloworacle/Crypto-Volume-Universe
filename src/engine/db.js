'use strict';
// Local SQLite history (node:sqlite, no native modules). Schema changes go through numbered migrations.
const fs = require('fs'), path = require('path');
const { DatabaseSync } = require('node:sqlite');

const MIGRATIONS = [
  `CREATE TABLE settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);
   CREATE TABLE instruments (id TEXT PRIMARY KEY, exchange TEXT, market TEXT, symbol TEXT, first_seen INTEGER);
   CREATE TABLE hourly (id TEXT, hour INTEGER, q REAL, buy REAL, PRIMARY KEY (id, hour)) WITHOUT ROWID;
   CREATE INDEX hourly_hour ON hourly(hour);
   CREATE TABLE surges (ts INTEGER, asset TEXT, win TEXT, rel REAL, vol REAL, buy_pct REAL, change REAL);
   CREATE INDEX surges_ts ON surges(ts);
   CREATE TABLE listings (ts INTEGER, id TEXT, exchange TEXT, market TEXT, symbol TEXT);`,
  `CREATE TABLE usage (day TEXT PRIMARY KEY, bytes INTEGER NOT NULL);`,
  `CREATE TABLE watchlists (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE);
   CREATE TABLE watch_items (list_id INTEGER NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE, asset TEXT NOT NULL, alerts INTEGER NOT NULL DEFAULT 1, added INTEGER, PRIMARY KEY (list_id, asset)) WITHOUT ROWID;
   CREATE TABLE alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, type TEXT, asset TEXT, title TEXT, detail TEXT);
   CREATE INDEX alerts_ts ON alerts(ts);
   CREATE TABLE sector_overrides (asset TEXT PRIMARY KEY, sectors TEXT NOT NULL);
   INSERT INTO watchlists (name) VALUES ('Watchlist');`
];

class Db {
  constructor(file) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');
    const v = this.db.prepare('PRAGMA user_version').get().user_version;
    if (v > MIGRATIONS.length) throw new Error('This history was created by a newer version of the app.');
    if (v > 0 && v < MIGRATIONS.length && file !== ':memory:') this.db.exec(`VACUUM INTO '${(file + `.v${v}.bak`).replace(/'/g, "''")}'`);
    for (let i = v; i < MIGRATIONS.length; i++) this.tx(() => { this.db.exec(MIGRATIONS[i]); this.db.exec(`PRAGMA user_version=${i + 1}`); });
    this.st = {};
  }
  q(sql) { return this.st[sql] || (this.st[sql] = this.db.prepare(sql)); }
  tx(fn) { this.db.exec('BEGIN'); try { fn(); this.db.exec('COMMIT'); } catch (e) { this.db.exec('ROLLBACK'); throw e; } }
  getSetting(k) { const r = this.q('SELECT v FROM settings WHERE k=?').get(k); return r ? JSON.parse(r.v) : null; }
  setSetting(k, v) { this.q('INSERT INTO settings VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, JSON.stringify(v)); }
  saveHours(rows) { if (rows.length) this.tx(() => { const s = this.q('INSERT OR REPLACE INTO hourly VALUES (?,?,?,?)'); for (const r of rows) s.run(r.id, r.hour, r.q, r.buy == null ? null : r.buy); }); }
  loadHours(sinceHour, fn) { for (const r of this.q('SELECT id, hour, q, buy FROM hourly WHERE hour>=? ORDER BY hour').iterate(sinceHour)) fn(r); }
  // returns the newly listed ids; the very first discovery of a market only seeds the table
  recordInstruments(exchange, market, list, now = Date.now()) {
    const known = new Set(this.q('SELECT id FROM instruments WHERE exchange=? AND market=?').all(exchange, market).map((r) => r.id));
    const fresh = list.filter((i) => !known.has(i.id));
    if (fresh.length) this.tx(() => {
      const a = this.q('INSERT OR IGNORE INTO instruments VALUES (?,?,?,?,?)'), b = this.q('INSERT INTO listings VALUES (?,?,?,?,?)');
      for (const i of fresh) { a.run(i.id, exchange, market, i.symbol, known.size ? now : 0); if (known.size) b.run(now, i.id, exchange, market, i.symbol); }
    });
    return known.size ? fresh : [];
  }
  listings(since) { return this.q('SELECT * FROM listings WHERE ts>=? ORDER BY ts DESC LIMIT 200').all(since); }
  addSurge(s) { this.q('INSERT INTO surges VALUES (?,?,?,?,?,?,?)').run(s.ts, s.asset, s.win, s.rel, s.vol, s.buyPct, s.change); }
  surges(limit = 100) { return this.q('SELECT * FROM surges ORDER BY ts DESC LIMIT ?').all(limit); }
  addUsage(day, bytes) { this.q('INSERT INTO usage VALUES (?,?) ON CONFLICT(day) DO UPDATE SET bytes=bytes+excluded.bytes').run(day, Math.round(bytes)); }
  usage(day) { const r = this.q('SELECT bytes FROM usage WHERE day=?').get(day); return r ? r.bytes : 0; }
  usageHistory() { return this.q('SELECT * FROM usage ORDER BY day DESC LIMIT 30').all(); }
  prune(retentionDays, now = Date.now()) {
    this.q('DELETE FROM hourly WHERE hour<?').run(Math.floor(now / 3600000) - Math.max(8, retentionDays) * 24);
    this.q('DELETE FROM alerts WHERE ts<?').run(now - Math.max(8, retentionDays) * 86400000);
    this.q('DELETE FROM surges WHERE ts<?').run(now - Math.max(8, retentionDays) * 86400000);
  }
  // ---- watchlists
  lists() {
    return this.q('SELECT id, name FROM watchlists ORDER BY id').all().map((l) => ({ ...l, items: this.q('SELECT asset, alerts, added FROM watch_items WHERE list_id=? ORDER BY added').all(l.id).map((i) => ({ asset: i.asset, alerts: !!i.alerts, added: i.added })) }));
  }
  addList(name) { this.q('INSERT OR IGNORE INTO watchlists (name) VALUES (?)').run(String(name).slice(0, 40)); }
  renameList(id, name) { this.q('UPDATE watchlists SET name=? WHERE id=?').run(String(name).slice(0, 40), id); }
  removeList(id) { this.db.exec('PRAGMA foreign_keys=ON'); this.q('DELETE FROM watchlists WHERE id=?').run(id); if (!this.q('SELECT 1 FROM watchlists').get()) this.addList('Watchlist'); }
  addItem(id, asset, now = Date.now()) { this.q('INSERT OR IGNORE INTO watch_items VALUES (?,?,1,?)').run(id, asset, now); }
  removeItem(id, asset) { this.q('DELETE FROM watch_items WHERE list_id=? AND asset=?').run(id, asset); }
  setItemAlerts(id, asset, on) { this.q('UPDATE watch_items SET alerts=? WHERE list_id=? AND asset=?').run(on ? 1 : 0, id, asset); }
  watchedAlertAssets() { return new Set(this.q('SELECT asset FROM watch_items WHERE alerts=1').all().map((r) => r.asset)); }
  // ---- alerts and sector corrections
  addAlert(a) { this.q('INSERT INTO alerts (ts,type,asset,title,detail) VALUES (?,?,?,?,?)').run(a.ts, a.type, a.asset, a.title, a.detail); }
  alertsSince(id) { return this.q('SELECT * FROM alerts WHERE id>? ORDER BY id LIMIT 100').all(id); }
  alertHistory(limit = 200) { return this.q('SELECT * FROM alerts ORDER BY id DESC LIMIT ?').all(limit); }
  clearAlerts() { this.q('DELETE FROM alerts').run(); }
  overrides() { return Object.fromEntries(this.q('SELECT asset, sectors FROM sector_overrides').all().map((r) => [r.asset, JSON.parse(r.sectors)])); }
  setOverride(asset, sectors) { if (sectors) this.q('INSERT INTO sector_overrides VALUES (?,?) ON CONFLICT(asset) DO UPDATE SET sectors=excluded.sectors').run(asset, JSON.stringify(sectors)); else this.q('DELETE FROM sector_overrides WHERE asset=?').run(asset); }
  close() { this.db.close(); }
}
module.exports = { Db, MIGRATIONS };
