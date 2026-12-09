'use strict';
const { Series, MIN, HOUR } = require('./series');
const { assignAssets } = require('./assets');
const { sanitise } = require('./config');
const M = require('./metrics');
const { Http, classify, MESSAGES } = require('./net/http');
const { SocketPool } = require('./net/socket');
const { resolveName } = require('./net/doh');
const WebSocket = require('ws');
const { Meta } = require('./meta');
const { Alerts } = require('./alerts');
const { sectorsOf, NAMES } = require('./sectors');

const ADAPTERS = { binance: require('./exchanges/binance'), bybit: require('./exchanges/bybit'), okx: require('./exchanges/okx') };
const TICKER_EVERY = { full: 60000, smart: 120000, saver: 300000 };
const PING = { binance: { spot: '/api/v3/ping', perp: '/fapi/v1/ping' }, bybit: { spot: '/v5/market/time', perp: '/v5/market/time' }, okx: { spot: '/api/v5/public/time', perp: '/api/v5/public/time' } };
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

class Engine {
  constructor({ db, adapters = ADAPTERS, fetchFn, log = () => {}, now = () => Date.now(), retryMs, noMeta = false } = {}) {
    this.db = db; this.adapters = adapters; this.log = log; this.now = now; this.retryMs = retryMs;
    this.settings = sanitise(db.getSetting('app'));
    this.pendingBytes = 0; this.todayBytes = db.usage(today()); this.day = today();
    this.usage = (b) => { this.pendingBytes += b; };
    this.http = new Http({ fetchFn, usage: this.usage, secureDns: () => this.settings.secureDns });
    this.meta = noMeta ? { coins: {}, sectors: {}, at: 0, info: () => null, due: () => false, refresh: async () => {} } : new Meta({ http: this.http, db, now, log });
    this.alerts = new Alerts({ db, now }); this.overrides = db.overrides();
    this.instruments = new Map();
    this.pools = new Map();
    this.health = {};          // "exchange:market" -> state
    this.heat = new Map(); this.focused = new Map(); this.surges = new Map();
    this.jobs = { minute: [], hour: [] }; this.queued = new Set(); this.hourBuffer = [];
    this.timers = []; this.rolled = Math.floor(this.now() / HOUR) - 1; this.stopped = false;
  }

  // ------------------------------------------------------------------ lifecycle
  async start() {
    this.every(5000, () => this.tick());
    this.every(2000, () => this.pumpHistory());
    this.every(15000, () => { this.scanSurges(); this.plan(); this.scanAlerts(); });
    this.every(30000, () => { if (this.meta.due()) return this.meta.refresh(); });
    this.every(10000, () => this.flush());
    this.every(10000, () => this.pollDue());
    this.every(3600000, () => { this.discover(); this.db.prune(this.settings.retentionDays); });
    await this.discover();
  }
  every(ms, fn) { const t = setInterval(() => { try { const r = fn(); if (r && r.catch) r.catch((e) => this.log(e.message)); } catch (e) { this.log(e.stack || e.message); } }, ms); this.timers.push(t); }
  stop() { this.stopped = true; this.timers.forEach(clearInterval); this.timers = []; for (const p of this.pools.values()) p.close(); this.pools.clear(); this.flush(); }

  getter(ex) {
    const a = this.adapters[ex];
    return (market, path) => this.http.get(a.rest[market], path, { gate: this.http.gate(`${ex}:${market}`, a.ratePerSec[market]) });
  }
  enabledPairs() {
    const out = [];
    for (const [id, a] of Object.entries(this.adapters)) for (const m of a.markets) if (this.settings.exchanges[id] && this.settings.markets[m]) out.push([id, m]);
    return out;
  }
  h(ex, m) { return this.health[`${ex}:${m}`] || (this.health[`${ex}:${m}`] = { exchange: ex, market: m, discovered: false, tickerAt: 0, dataAt: 0, error: null, wsError: null, route: null }); }

  async discover() { await Promise.all(this.enabledPairs().map(([ex, m]) => this.discoverOne(ex, m))); this.plan(); }
  async discoverOne(ex, market) {
    const h = this.h(ex, market), a = this.adapters[ex];
    h.attemptAt = this.now();
    try {
      const list = await a.instruments(this.getter(ex), market);
      if (!list.length) throw new Error('exchange returned no instruments');
      const full = list.map((i) => ({ ...i, id: `${ex}:${market}:${i.symbol}`, exchange: ex, market }));
      const fresh = this.db.recordInstruments(ex, market, full, this.now());
      const ids = new Set(full.map((i) => i.id)), added = [];
      for (const i of full) if (!this.instruments.has(i.id)) { const inst = { ...i, series: new Series(), rate: 1, price: null, vol24: null, change: null, tickerAt: 0 }; this.instruments.set(i.id, inst); added.push(inst); }
      for (const [id, i] of this.instruments) if (i.exchange === ex && i.market === market && !ids.has(id)) this.instruments.delete(id);
      this.loadHistory(added);
      for (const f of fresh) { const i = this.instruments.get(f.id); if (i) i.listedAt = this.now(); }
      h.discovered = true; h.error = null;
      await this.pollTickers(ex, market);
    } catch (e) { h.error = e.message; this.log(`${ex} ${market}: ${e.message}`); }
  }
  loadHistory(list) {
    if (!list.length) return;
    const byId = new Map(list.map((i) => [i.id, i]));
    this.db.loadHours(Math.floor(this.now() / HOUR) - 336, (r) => { const i = byId.get(r.id); if (i) i.series.hour(r.hour, r.q, r.buy); });
  }

  // ------------------------------------------------------------------ tickers (one bulk request per market)
  pollDue() {
    const every = TICKER_EVERY[this.mode()], now = this.now();
    return Promise.all(this.enabledPairs().map(([ex, m]) => {
      const h = this.h(ex, m);
      if (!h.discovered) return now - (h.attemptAt || 0) > 30000 ? this.discoverOne(ex, m) : null;
      return now - (h.pollAt || 0) >= every ? this.pollTickers(ex, m) : null;
    }));
  }
  async pollTickers(ex, market) {
    const h = this.h(ex, market), a = this.adapters[ex];
    h.pollAt = this.now();
    try {
      const rows = await a.tickers(this.getter(ex), market), now = this.now();
      for (const t of rows) {
        const i = this.instruments.get(`${ex}:${market}:${t.symbol}`);
        if (!i || !(t.vol24 >= 0)) continue;
        // a jump in the rolling 24h figure is only used to decide what to stream live, never displayed as volume
        if (i.vol24 != null && i.tickerAt && now > i.tickerAt) {
          const grown = (t.vol24 - i.vol24) * i.rate, usual = t.vol24 * i.rate * ((now - i.tickerAt) / 86400000);
          if (grown > 25000 && grown > 3 * usual) this.heat.set(i.id, now + 900000);
        }
        i.vol24 = t.vol24; i.price = t.price; i.change = Number.isFinite(t.change) ? t.change : null; i.tickerAt = now;
      }
      h.tickerAt = now; h.dataAt = now; h.error = null;
      h.route = this.http.route.get(new URL(this.http.preferred.get(a.rest[market][0]) || a.rest[market][0]).hostname) || null;
      this.remap();
    } catch (e) { h.error = e.message; }
  }
  remap() {
    const all = [...this.instruments.values()];
    const usdc = this.instruments.get('binance:spot:USDCUSDT');
    this.usdcRate = usdc && usdc.price > 0.9 && usdc.price < 1.1 ? usdc.price : 1;
    for (const i of all) i.rate = i.quote === 'USDC' ? this.usdcRate : 1;
    assignAssets(all);
  }

  // ------------------------------------------------------------------ live subscriptions
  overLimit() { const l = this.settings.dailyLimitMB; return l > 0 && this.todayBytes + this.pendingBytes > l * 1e6; }
  idle() { return this.settings.pauseHidden && !!this.hiddenSince && this.now() - this.hiddenSince > 60000; }
  mode() { return this.overLimit() || this.idle() ? 'saver' : this.settings.mode; }
  setVisible(visible) { if (visible) { const was = this.hiddenSince; this.hiddenSince = 0; if (was) { this.plan(); this.pollDue().catch(() => {}); } } else if (!this.hiddenSince) this.hiddenSince = this.now(); }
  active() { return [...this.instruments.values()].filter((i) => this.settings.exchanges[i.exchange] && this.settings.markets[i.market]); }

  wanted() {
    const mode = this.mode(), now = this.now();
    for (const [k, until] of this.focused) if (until < now) this.focused.delete(k);
    for (const [k, until] of this.heat) if (until < now) this.heat.delete(k);
    const all = this.active().sort((a, b) => (b.vol24 || 0) * b.rate - (a.vol24 || 0) * a.rate);
    const focus = new Set(all.filter((i) => this.focused.has(i.asset)).map((i) => i.id));
    let candle;
    if (mode === 'full') candle = new Set(all.map((i) => i.id));
    else {
      candle = new Set(all.slice(0, mode === 'smart' ? this.settings.liveMarkets : 30).map((i) => i.id));
      if (mode === 'smart') [...this.heat.keys()].slice(-50).forEach((id) => candle.add(id));
      focus.forEach((id) => candle.add(id));
    }
    const trades = mode === 'saver' ? focus : candle;
    const history = mode === 'full' ? all : all.filter((i) => candle.has(i.id) || (mode === 'smart' && (i.vol24 || 0) * i.rate >= 500000));
    return { mode, candle, trades, history, focus };
  }

  plan() {
    if (this.stopped) return;
    const w = this.wanted(), topics = new Map();
    this.topicOwner = this.topicOwner || new Map();
    for (const i of this.active()) {
      const a = this.adapters[i.exchange];
      const kinds = [['candle', w.candle.has(i.id)], ['trades', !a.candleHasSide && w.trades.has(i.id)]];
      for (const [kind, on] of kinds) {
        if (!on) { if (kind === 'candle') { if (i.liveSince) i.minuteAt = 0; i.liveSince = null; i.confirmed = false; } else i.tradesLive = false; continue; }
        const poolKey = `${i.exchange}:${i.market}:${a.splitSockets ? kind : 'all'}`;
        for (const t of a.topics(i, { candle: kind === 'candle', trades: kind === 'trades' })) {
          if (!topics.has(poolKey)) topics.set(poolKey, []);
          topics.get(poolKey).push(t);
          this.topicOwner.set(`${poolKey}#${t}`, { inst: i, kind });
        }
      }
    }
    for (const [key, list] of topics) this.pool(key).setTopics(list);
    for (const [key, p] of this.pools) if (!topics.has(key)) { p.close(); this.pools.delete(key); }
    this.queueHistory(w);
  }

  pool(key) {
    if (this.pools.has(key)) return this.pools.get(key);
    const [ex, market, kind] = key.split(':'), a = this.adapters[ex], h = this.h(ex, market);
    const owner = (t) => this.topicOwner.get(`${key}#${t}`);
    const p = new SocketPool(a.socket(market, kind), {
      usage: this.usage, secureDns: () => this.settings.secureDns, retryMs: this.retryMs,
      onMessage: (msg) => this.onMessage(ex, market, msg),
      onSubscribed: (list) => { for (const t of list) { const o = owner(t); if (!o) continue; if (o.kind === 'candle') { o.inst.liveSince = this.now(); this.queue('minute', o.inst, this.focused.has(o.inst.asset)); } else o.inst.tradesLive = true; } },
      onStatus: (s) => {
        if (s.up) { h.wsError = null; h.wsRoute = s.route; return; }
        h.wsError = s.error;
        for (const t of s.topics || []) { const o = owner(t); if (!o) continue; if (o.kind === 'candle') { o.inst.liveSince = null; o.inst.confirmed = false; o.inst.minuteAt = 0; } else o.inst.tradesLive = false; }
      }
    });
    this.pools.set(key, p);
    return p;
  }

  onMessage(ex, market, msg) {
    const a = this.adapters[ex], find = (s) => this.instruments.get(`${ex}:${market}:${s}`);
    let events;
    try { events = a.parse(msg, find); } catch (e) { this.log(`${ex} parse: ${e.message}`); return; }
    if (!events.length) return;
    this.h(ex, market).dataAt = this.now();
    for (const e of events) {
      const i = find(e.symbol);
      if (!i || !Number.isFinite(e.t) || !Number.isFinite(e.q) || e.q < 0) continue;
      if (e.type === 'candle') { i.series.candle(e.t, e.q, e.buy); i.confirmed = true; i.candleAt = this.now(); if (e.close > 0) i.price = e.close; }
      else i.series.trade(e.t, e.id, e.q, e.side);
    }
  }

  tick() {
    const now = this.now(), minuteStart = now - (now % MIN);
    for (const i of this.instruments.values()) {
      // while a feed is connected and has delivered, a quiet minute is a real zero
      if (i.liveSince && i.confirmed && i.liveSince <= minuteStart && now - this.h(i.exchange, i.market).dataAt < 90000) i.series.markKnown(now);
    }
    const lastHour = Math.floor(now / HOUR) - 1;
    if (lastHour > this.rolled && now % HOUR > 20000) {
      for (const i of this.instruments.values()) { const r = i.series.rollHour(lastHour); if (r) this.hourBuffer.push({ id: i.id, hour: lastHour, q: r.q, buy: this.adapters[i.exchange].candleHasSide || r.buy + r.sell >= r.q * 0.6 ? r.buy : null }); }
      this.rolled = lastHour;
    }
  }

  // ------------------------------------------------------------------ history recovery (cached in SQLite)
  queue(kind, inst, first) {
    const key = `${kind}:${inst.id}`;
    if (this.queued.has(key)) {
      // already waiting: an opened coin jumps to the front
      const at = first ? this.jobs[kind].indexOf(inst) : -1;
      if (at > 0) { this.jobs[kind].splice(at, 1); this.jobs[kind].unshift(inst); }
      return;
    }
    this.queued.add(key);
    if (first) this.jobs[kind].unshift(inst); else this.jobs[kind].push(inst);
  }
  queueHistory(w) {
    const now = this.now(), last = Math.floor(now / HOUR) - 1, wanted = new Set(w.history);
    // drop downloads that a lighter data mode no longer needs
    this.jobs.hour = this.jobs.hour.filter((i) => wanted.has(i) || (this.queued.delete(`hour:${i.id}`), false));
    for (const i of w.history) if (!i.series.hourHas(last) && now - (i.hourAt || 0) > 900000) this.queue('hour', i, w.focus.has(i.id));
  }
  pumpHistory() {
    for (const [ex, a] of Object.entries(this.adapters)) for (const m of a.markets) {
      const key = `${ex}:${m}`;
      this.busy = this.busy || {};
      while ((this.busy[key] || 0) < 3) {
        let kind = 'minute', at = this.jobs.minute.findIndex((i) => i.exchange === ex && i.market === m);
        if (at < 0) { kind = 'hour'; at = this.jobs.hour.findIndex((i) => i.exchange === ex && i.market === m); }
        if (at < 0) break;
        const [inst] = this.jobs[kind].splice(at, 1);
        this.busy[key] = (this.busy[key] || 0) + 1;
        this.fetchHistory(kind, inst).finally(() => { this.busy[key]--; this.queued.delete(`${kind}:${inst.id}`); if (!this.stopped) setImmediate(() => this.pumpHistory()); });
      }
    }
  }
  async fetchHistory(kind, i) {
    if (this.stopped) return;
    const a = this.adapters[i.exchange], now = this.now();
    try {
      if (kind === 'minute') {
        if (now - (i.minuteAt || 0) < 120000) return;
        const rows = await a.klines(this.getter(i.exchange), i, '1m', 125);
        if (this.stopped || !rows.length) return;
        // exchanges may omit minutes without trades; those between the first row and now are real zeros
        for (let t = rows[0].t; t <= rows[rows.length - 1].t; t += MIN) i.series.markKnown(t);
        for (const r of rows) i.series.candle(r.t, r.q, r.buy);
        i.minuteAt = this.now();
      } else {
        i.hourAt = now;
        const cur = Math.floor(now / HOUR);
        let missing = 200;
        for (let k = 1; k <= 200; k++) if (i.series.hourHas(cur - k)) { missing = k - 1; break; }
        const rows = await a.klines(this.getter(i.exchange), i, '1h', Math.max(2, missing + 2));
        if (this.stopped) return;
        for (const r of rows) {
          const hour = Math.floor(r.t / HOUR);
          if (hour >= cur) continue;
          i.series.hour(hour, r.q, r.buy);
          this.hourBuffer.push({ id: i.id, hour, q: r.q, buy: r.buy });
        }
      }
    } catch (e) { this.h(i.exchange, i.market).historyError = e.message; }
  }

  flush() {
    for (const p of this.pools.values()) p.countBytes();
    if (this.day !== today()) { this.day = today(); this.todayBytes = 0; }
    if (this.pendingBytes) { this.db.addUsage(this.day, this.pendingBytes); this.todayBytes += this.pendingBytes; this.pendingBytes = 0; }
    if (this.hourBuffer.length) this.db.saveHours(this.hourBuffer.splice(0));
  }

  scanSurges() {
    const now = this.now();
    for (const [key, list] of this.groups(this.active())) {
      const s = M.detectSurge(list, now, this.settings.surge), prev = this.surges.get(key);
      if (!s) { if (prev && now - prev.seen > 120000) this.surges.delete(key); continue; }
      const price = this.main(list);
      this.surges.set(key, { ...s, seen: now, since: prev ? prev.since : now, change: price.change });
      if (!prev || s.level > prev.level) this.db.addSurge({ ts: now, asset: key, win: s.win, rel: s.rel, vol: s.vol, buyPct: s.buyPct, change: price.change });
      for (const i of list) this.heat.set(i.id, now + 900000);
    }
  }

  sectorList(key, isNew) { return sectorsOf(key, this.meta.sectors, this.overrides, isNew); }
  scanAlerts() {
    const cfg = this.settings.alerts, now = this.now();
    if (!cfg.enabled || !this.meta) return;
    const rows = this.snapshot({ tf: '24h' }).rows;
    const by = this.groups(this.active());
    for (const r of rows) { const c = M.combine(by.get(r.k), '15m', now); r.p15 = c.buyPct == null ? null : { buyPct: c.buyPct, vol: c.vol, cov: c.sideCoverage }; }
    const rankNow = rows.slice().sort((a, b) => b.vol24 - a.vol24).map((r) => r.k);
    this.alerts.evaluate({ rows, cfg, watch: this.db.watchedAlertAssets(), newListings: this.db.listings(now - 3600000).map((l) => ({ ...l, symbol: l.symbol })), rankNow });
  }
  setOverride(asset, sectors) { this.db.setOverride(asset, sectors); this.overrides = this.db.overrides(); }
  sectorStats(filter = {}) {
    const snap = this.snapshot(filter), out = new Map(NAMES.map((n) => [n, { sector: n, rows: [] }]));
    let total = 0;
    for (const r of snap.rows) { total += r.vol || 0; for (const s of r.sec) out.get(s).rows.push(r); }
    const list = [...out.values()].map(({ sector, rows }) => {
      let vol = 0, buy = 0, sell = 0, cmpCur = 0, cmpPrev = 0, top = null, fast = null;
      for (const r of rows) {
        vol += r.vol || 0; buy += r.buy || 0; sell += r.sell || 0;
        if (r.dv != null && r.vol) { cmpCur += r.vol; cmpPrev += r.vol / (1 + r.dv / 100); }
        if (r.vol != null && (!top || r.vol > top.vol)) top = r;
        if (r.accel != null && r.vol && (!fast || r.accel > fast.accel)) fast = r;
      }
      const side = buy + sell;
      return { sector, coins: rows.length, active: rows.filter((r) => r.vol != null).length, vol, share: total > 0 ? (vol / total) * 100 : null, change: cmpPrev > 0 ? (cmpCur / cmpPrev - 1) * 100 : null, buyPct: side > 0 ? (buy / side) * 100 : null, top: top && top.k, fast: fast && { k: fast.k, accel: fast.accel }, surging: rows.filter((r) => r.surge).length };
    });
    return { tf: snap.tf, ts: snap.ts, sectors: list.filter((s) => s.coins), status: snap.status };
  }
  exchangeStats(filter = {}) {
    const tf = M.TIMEFRAMES[filter.tf] ? filter.tf : '24h', now = this.now(), out = [];
    let grand = 0;
    for (const ex of Object.keys(this.adapters)) {
      const part = (market) => this.active().filter((i) => i.exchange === ex && (!market || i.market === market));
      const all = part(), c = M.combine(all, tf, now);
      const mk = (m) => { const x = M.combine(part(m), tf, now); return { vol: x.vol, buyPct: x.buyPct, coins: part(m).length, live: part(m).filter((i) => i.liveSince && i.confirmed).length }; };
      const byAsset = new Map();
      for (const i of all) byAsset.set(i.asset, (byAsset.get(i.asset) || 0) + (M.combine([i], tf, now).vol || 0));
      const leaders = [...byAsset].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => ({ k, vol: v }));
      grand += c.vol || 0;
      out.push({ exchange: ex, name: this.adapters[ex].name, enabled: !!this.settings.exchanges[ex], vol: c.vol, buy: c.buy, sell: c.sell, buyPct: c.buyPct, spot: mk('spot'), perp: mk('perp'), coins: byAsset.size, leaders, vol24: all.reduce((x, i) => x + (i.vol24 || 0) * i.rate, 0), have: c.have, of: c.of });
    }
    for (const o of out) o.share = grand > 0 && o.vol != null ? (o.vol / grand) * 100 : null;
    return { tf, ts: now, exchanges: out, status: this.status() };
  }
  // ------------------------------------------------------------------ queries for the UI
  groups(list) { const g = new Map(); for (const i of list) { if (!i.asset) continue; if (!g.has(i.asset)) g.set(i.asset, []); g.get(i.asset).push(i); } return g; }
  main(list) { return list.reduce((a, b) => ((b.vol24 || 0) > (a.vol24 || 0) ? b : a), list[0]); }
  select({ market = 'all', exchange = 'all' } = {}) { return this.active().filter((i) => (market === 'all' || i.market === market) && (exchange === 'all' || i.exchange === exchange)); }

  snapshot(filter = {}) {
    const tf = M.TIMEFRAMES[filter.tf] ? filter.tf : '24h', now = this.now();
    const rows = [], hidden = new Set(this.settings.hiddenSectors);
    for (const [key, list] of this.groups(this.select(filter))) {
      const c = M.combine(list, tf, now), top = this.main(list), s = this.surges.get(key);
      const day = list.reduce((x, i) => x + (i.vol24 || 0) * i.rate, 0);
      if (!top.tickerAt && c.vol == null) continue;
      rows.push({
        k: key, s: key.split('@')[0], price: top.price != null ? top.price / top.mult : null, change: top.change, vol: c.vol, vol24: day,
        dv: c.change, rel: c.rel, avg: c.avg, accel: M.acceleration(list, now), buy: c.buy, sell: c.sell, buyPct: c.buyPct,
        cov: c.sideCoverage, have: c.have, of: c.of, live: list.some((i) => i.liveSince && i.confirmed),
        surge: s ? { level: s.level, rel: s.rel, win: s.win, avg: s.avg, vol: s.vol, buyPct: s.buyPct, increasePct: s.increasePct, since: s.since } : null,
        top: top.exchange, topShare: day > 0 ? ((top.vol24 || 0) * top.rate) / day : null,
        isNew: list.some((i) => i.listedAt && now - i.listedAt < 172800000)
      });
      const row = rows[rows.length - 1], info = this.meta.info(key);
      row.sec = this.sectorList(key, row.isNew); row.name = info ? info.name : null;
      if ((filter.sector && filter.sector !== 'all' && !row.sec.includes(filter.sector)) || (!filter.sector || filter.sector === 'all' ? row.sec.every((s) => hidden.has(s)) && hidden.size : false)) rows.pop();
    }
    rows.sort((a, b) => (b.vol != null ? b.vol : -1) - (a.vol != null ? a.vol : -1) || b.vol24 - a.vol24);
    return { tf, ts: now, rows, status: this.status() };
  }

  status() {
    const now = this.now(), counts = {};
    for (const i of this.instruments.values()) { const c = counts[`${i.exchange}:${i.market}`] || (counts[`${i.exchange}:${i.market}`] = [0, 0]); c[0]++; if (i.liveSince && i.confirmed) c[1]++; }
    const limit = this.settings.dailyLimitMB;
    return {
      mode: this.mode(), chosenMode: this.settings.mode, limitReached: this.overLimit() && this.settings.mode !== 'saver',
      todayMB: (this.todayBytes + this.pendingBytes) / 1e6, limitMB: limit, usdcRate: this.usdcRate || 1,
      coinInfo: { at: this.meta.at || 0, error: this.meta.error || null, coins: Object.keys(this.meta.coins).length, missing: this.meta.missing || [] },
      historyPending: this.jobs.hour.length + this.jobs.minute.length,
      markets: this.enabledPairs().map(([ex, m]) => {
        const h = this.h(ex, m), c = counts[`${ex}:${m}`] || [0, 0], age = h.dataAt ? now - h.dataAt : null;
        const state = !h.discovered ? (h.error ? 'down' : 'connecting') : age != null && age > TICKER_EVERY[this.mode()] * 2.5 ? 'stale' : h.wsError && !c[1] ? 'degraded' : 'live';
        return { exchange: ex, name: this.adapters[ex].name, market: m, state, instruments: c[0], live: c[1], age, error: h.error || h.wsError || null, route: h.route, wsRoute: h.wsRoute || null };
      })
    };
  }

  focus(key) {
    if (!this.groups(this.active()).has(key)) return false;
    this.focused.set(key, this.now() + 600000);
    this.plan();
    for (const i of this.active()) if (i.asset === key) { this.queue('minute', i, true); if (!i.series.hourHas(Math.floor(this.now() / HOUR) - 1)) { i.hourAt = 0; this.queue('hour', i, true); } }
    this.pumpHistory();
    return true;
  }

  detail(key) {
    const list = this.groups(this.active()).get(key);
    if (!list) return null;
    const now = this.now(), top = this.main(list), frames = {};
    for (const tf of Object.keys(M.TIMEFRAMES)) frames[tf] = M.combine(list, tf, now);
    const venues = list.map((i) => ({
      exchange: i.exchange, market: i.market, symbol: i.symbol, quote: i.quote, price: i.price != null ? i.price / i.mult : null,
      live: !!(i.liveSince && i.confirmed), age: i.candleAt ? now - i.candleAt : i.tickerAt ? now - i.tickerAt : null,
      frames: Object.fromEntries(Object.keys(M.TIMEFRAMES).map((tf) => { const c = M.combine([i], tf, now); return [tf, { vol: c.vol, buyPct: c.buyPct }]; }))
    })).sort((a, b) => (b.frames['24h'].vol || 0) - (a.frames['24h'].vol || 0));
    return {
      key, price: top.price != null ? top.price / top.mult : null, change: top.change, frames, venues,
      info: this.meta.info(key), sectors: this.sectorList(key, list.some((i) => i.listedAt && now - i.listedAt < 172800000)), allSectors: NAMES, overridden: !!(this.overrides[key] || this.overrides[key.split('@')[0]]),
      accel: M.acceleration(list, now), surge: this.surges.get(key) || null, charts: this.charts(list, now), ts: now
    };
  }
  charts(list, now) {
    const m = Math.floor(now / MIN), h = Math.floor(now / HOUR);
    const build = (count, size, end, has, read, unit) => {
      const out = [];
      for (let b = count - 1; b >= 0; b--) {
        const from = end - (b + 1) * size + 1;
        let q = 0, buy = 0, sell = 0, have = 0;
        for (const i of list) {
          let n = 0, v = 0, vb = 0, vs = 0;
          for (let x = from; x < from + size; x++) if (has(i.series, x)) { const r = read(i.series, x); n++; v += r[0]; vb += r[1]; vs += r[2]; }
          if (n < size) continue;
          have++; q += v * i.rate; if (vb + vs >= v * 0.6) { buy += vb * i.rate; sell += vs * i.rate; }
        }
        out.push({ t: from * unit, q: have ? q : null, buy, sell, have, of: list.length });
      }
      return out;
    };
    const mins = (count, size) => build(count, size, Math.floor(m / size) * size - 1, (s, x) => s.has(x), (s, x) => { const k = x % 1500; return [s.mq[k], s.mb[k], s.ms[k]]; }, MIN);
    const hrs = (count, size) => build(count, size, h - 1, (s, x) => s.hourHas(x), (s, x) => { const k = x % 340; return [s.hq[k], s.hb[k], s.hs[k]]; }, HOUR);
    return { '1m': mins(60, 1), '5m': mins(24, 5), '15m': mins(8, 15), '1h': hrs(48, 1), '24h': hrs(8, 24), '7d': hrs(2, 168) };
  }

  setSettings(next) {
    this.settings = sanitise({ ...this.settings, ...next });
    this.db.setSetting('app', this.settings);
    for (const [key, p] of this.pools) { const [ex, m] = key.split(':'); if (!this.settings.exchanges[ex] || !this.settings.markets[m]) { p.close(); this.pools.delete(key); } }
    for (const i of this.instruments.values()) if (!this.settings.exchanges[i.exchange] || !this.settings.markets[i.market]) { i.liveSince = null; i.confirmed = false; i.tradesLive = false; i.minuteAt = 0; }
    this.plan();
    this.pollDue().catch(() => {});
    return this.settings;
  }

  // "Test connection": REST and live feed for every exchange, showing which route worked.
  async diagnose() {
    const test = async (ex, market) => {
      const a = this.adapters[ex], out = { exchange: ex, name: a.name, market };
      const t0 = this.now();
      try {
        await this.http.get(a.rest[market], PING[ex][market], { timeoutMs: 12000 });
        const used = this.http.preferred.get(a.rest[market][0]);
        out.rest = { ok: true, ms: this.now() - t0, host: new URL(used).host, route: this.http.route.get(new URL(used).hostname) };
      } catch (e) { out.rest = { ok: false, error: e.message }; }
      out.ws = await this.testSocket(a.socket(market, 'candle').urls);
      return out;
    };
    const pairs = [];
    for (const [id, a] of Object.entries(this.adapters)) for (const m of a.markets) pairs.push([id, m]);
    return Promise.all(pairs.map(([e, m]) => test(e, m)));
  }
  async testSocket(urls) {
    const open = (url, doh, ips) => new Promise((resolve, reject) => {
      const u = new URL(url), opts = { handshakeTimeout: 9000 };
      if (doh) { opts.servername = u.hostname; opts.lookup = (_h, o, cb) => { const l = ips.map((address) => ({ address, family: 4 })); if (o && o.all) cb(null, l); else cb(null, l[0].address, 4); }; }
      const ws = new WebSocket(url, opts);
      ws.on('open', () => { ws.terminate(); resolve(); });
      ws.on('error', reject);
    });
    let last = 'failed';
    for (const url of urls.slice(0, 2)) {
      const t0 = this.now(), u = new URL(url);
      try { await open(url, false); return { ok: true, ms: this.now() - t0, host: u.host, route: 'system' }; }
      catch (e) { last = MESSAGES[classify(e)] || e.message; }
      if (this.settings.secureDns && u.protocol === 'wss:') {
        try { await open(url, true, await resolveName(u.hostname)); return { ok: true, ms: this.now() - t0, host: u.host, route: 'secure-dns' }; }
        catch (e) { last = MESSAGES[classify(e)] || e.message; }
      }
    }
    return { ok: false, error: last };
  }
}
module.exports = { Engine, ADAPTERS };
