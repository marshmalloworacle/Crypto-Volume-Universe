'use strict';
// Multiplexed WebSocket pool: a few connections carry many topics. Reconnects with exponential backoff,
// falls back to secure DNS for the handshake, detects stale feeds and counts real bytes received.
const WebSocket = require('ws');
const { resolveName } = require('./doh');
const { classify, TRIGGERS } = require('./http');

class Socket {
  constructor(spec, opts) {
    this.spec = spec; this.opts = opts;
    this.topics = new Set(); this.sent = new Set();
    this.attempts = 0; this.urlIndex = 0; this.useDoh = false; this.dead = false;
    this.lastMsg = 0; this.lastBytes = 0; this.queue = [];
    this.connect();
  }
  async connect() {
    if (this.dead || this.connecting) return;
    this.connecting = true;
    const url = this.spec.urls[this.urlIndex % this.spec.urls.length];
    const u = new URL(url);
    const options = { handshakeTimeout: 12000, maxPayload: 16 * 1024 * 1024 };
    if (this.useDoh && u.protocol === 'wss:') {
      try {
        const ips = await resolveName(u.hostname);
        options.servername = u.hostname;
        options.lookup = (_h, o, cb) => { const l = ips.map((address) => ({ address, family: 4 })); if (o && o.all) cb(null, l); else cb(null, l[0].address, 4); };
      } catch { /* fall back to system lookup */ }
    }
    this.connecting = false;
    if (this.dead) return;
    const ws = new WebSocket(url, options);
    this.ws = ws;
    ws.on('open', () => {
      this.attempts = 0; this.lastMsg = Date.now(); this.lastBytes = 0; this.sent = new Set(); this.queue = [];
      this.opts.onStatus({ up: true, route: this.useDoh ? 'secure-dns' : 'system', url });
      this.sync();
      this.pinger = setInterval(() => this.heartbeat(), this.spec.pingMs || 20000);
      this.sender = setInterval(() => { const m = this.queue.shift(); if (m && ws.readyState === 1) { ws.send(m.text); m.after && m.after(); } }, this.spec.sendGapMs || 300);
    });
    ws.on('message', (data) => {
      this.lastMsg = Date.now();
      const text = data.toString();
      if (text === 'pong') return;
      let json;
      try { json = JSON.parse(text); } catch { return; }
      this.opts.onMessage(json);
    });
    ws.on('error', (e) => {
      this.error = e.message;
      if (TRIGGERS.includes(classify(e)) && this.opts.secureDns()) this.useDoh = !this.useDoh;
    });
    ws.on('close', () => this.onClose(url));
  }
  onClose(url) {
    clearInterval(this.pinger); clearInterval(this.sender); this.countBytes();
    const lost = [...this.sent];
    this.sent = new Set();
    if (this.dead) return;
    this.opts.onStatus({ up: false, url, error: this.error || 'connection closed', topics: lost });
    this.attempts++;
    if (this.attempts % 2 === 0) this.urlIndex++;
    const delay = Math.min(60000, 1000 * 2 ** Math.min(this.attempts - 1, 6)) * (0.7 + Math.random() * 0.6);
    this.retry = setTimeout(() => this.connect(), this.opts.retryMs != null ? this.opts.retryMs : delay);
  }
  countBytes() {
    const s = this.ws && this.ws._socket;
    if (!s) return;
    const b = s.bytesRead || 0;
    if (b > this.lastBytes) { this.opts.usage(b - this.lastBytes); this.lastBytes = b; }
  }
  heartbeat() {
    if (!this.ws || this.ws.readyState !== 1) return;
    this.countBytes();
    if (Date.now() - this.lastMsg > (this.spec.staleMs || 60000)) { this.error = 'feed went quiet'; this.ws.terminate(); return; }
    if (this.spec.ping) this.ws.send(this.spec.ping); else this.ws.ping();
  }
  sync() {   // send only the difference between wanted and subscribed topics
    if (!this.ws || this.ws.readyState !== 1) return;
    const add = [...this.topics].filter((t) => !this.sent.has(t));
    const del = [...this.sent].filter((t) => !this.topics.has(t));
    const size = this.spec.batch || 10;
    for (const [list, sub] of [[del, false], [add, true]]) {
      for (let i = 0; i < list.length; i += size) {
        const part = list.slice(i, i + size);
        for (const t of part) if (sub) this.sent.add(t); else this.sent.delete(t);
        this.queue.push({ text: this.spec.message(part, sub), after: sub ? () => this.opts.onSubscribed(part) : null });
      }
    }
  }
  close() { this.dead = true; clearTimeout(this.retry); clearInterval(this.pinger); clearInterval(this.sender); this.countBytes(); if (this.ws) { try { this.ws.terminate(); } catch { /* gone */ } } }
}

class SocketPool {
  constructor(spec, opts) {
    this.spec = spec;
    this.opts = { onMessage() {}, onStatus() {}, onSubscribed() {}, usage() {}, secureDns: () => true, ...opts };
    this.sockets = [];
  }
  setTopics(wanted) {
    const want = new Set(wanted);
    for (const s of this.sockets) for (const t of s.topics) if (!want.has(t)) s.topics.delete(t);
    const have = new Set(this.sockets.flatMap((s) => [...s.topics]));
    const max = this.spec.perSocket || 200;
    for (const t of want) {
      if (have.has(t)) continue;
      let s = this.sockets.find((x) => x.topics.size < max);
      if (!s) { s = new Socket(this.spec, this.opts); this.sockets.push(s); }
      s.topics.add(t);
    }
    this.sockets = this.sockets.filter((s) => { if (s.topics.size) return true; s.close(); return false; });
    for (const s of this.sockets) s.sync();
  }
  status() { return { sockets: this.sockets.length, open: this.sockets.filter((s) => s.ws && s.ws.readyState === 1).length, error: (this.sockets.find((s) => s.error) || {}).error }; }
  countBytes() { for (const s of this.sockets) s.countBytes(); }
  close() { for (const s of this.sockets) s.close(); this.sockets = []; }
}
module.exports = { SocketPool };
