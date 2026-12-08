'use strict';
// REST requests: system route first, official backup hostnames, then secure-DNS fallback.
const { dohFetch } = require('./doh');
const TRIGGERS = ['dns', 'timeout', 'refused', 'reset', 'cert'];

function classify(e) {
  const code = `${(e && e.cause && (e.cause.code || e.cause.message)) || ''} ${(e && e.message) || ''} ${(e && e.code) || ''}`;
  if (e && e.kind) return e.kind;
  if (e && e.name === 'AbortError') return 'timeout';
  if (/TUNNEL|PROXY/i.test(code)) return 'proxy';
  if (/ENOTFOUND|EAI_AGAIN|NAME_NOT_RESOLVED/i.test(code)) return 'dns';
  if (/ECONNREFUSED|CONNECTION_REFUSED/i.test(code)) return 'refused';
  if (/ETIMEDOUT|TIMED_OUT|timeout|timed out/i.test(code)) return 'timeout';
  if (/ECONNRESET|CONNECTION_RESET|CONNECTION_CLOSED|EPIPE|SOCKET|hang up/i.test(code)) return 'reset';
  if (/CERT|SSL|TLS|SELF_SIGNED/i.test(code)) return 'cert';
  return 'other';
}
const MESSAGES = {
  dns: 'Cannot find the exchange address (DNS)', timeout: 'Timed out (slow or blocked connection)',
  refused: 'Connection refused (firewall or block)', reset: 'Connection was cut off', cert: 'Security certificate problem (something is intercepting HTTPS)',
  proxy: 'Your proxy or VPN refused the connection'
};

class RateGate {           // simple spacing gate per exchange, with a pause after 429/418
  constructor(perSecond) { this.gap = 1000 / perSecond; this.next = 0; this.blockedUntil = 0; }
  async wait() {
    const now = Date.now();
    const at = Math.max(now, this.next, this.blockedUntil);
    this.next = at + this.gap;
    if (at > now) await new Promise((r) => setTimeout(r, at - now));
  }
  penalise(ms) { this.blockedUntil = Math.max(this.blockedUntil, Date.now() + ms); }
}

class Http {
  constructor({ fetchFn, usage, secureDns = () => true, dohFn = dohFetch } = {}) {
    this.dohFn = dohFn;
    this.fetchFn = fetchFn || ((...a) => fetch(...a));
    this.usage = usage || (() => {});
    this.secureDns = secureDns;
    this.preferred = new Map();   // first host -> host that last worked
    this.dohUntil = new Map();
    this.route = new Map();       // hostname -> 'system' | 'secure-dns'
    this.gates = new Map();
  }
  gate(key, perSecond) { if (!this.gates.has(key)) this.gates.set(key, new RateGate(perSecond)); return this.gates.get(key); }

  async attempt(fetchFn, url, timeoutMs) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetchFn(url, { signal: ctl.signal, headers: { Accept: 'application/json', 'User-Agent': 'CryptoVolumeUniverse/1.0' } });
      const text = await res.text();
      const len = res.headers && Number(res.headers.get && res.headers.get('content-length'));
      this.usage((len > 0 ? len : text.length) + 600);
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}${res.status === 451 || res.status === 403 ? ' (refused for your region or network)' : ''}`);
        err.status = res.status; err.kind = 'http';
        throw err;
      }
      if (!text) { const err = new Error(`Empty reply (HTTP ${res.status}; often a country or network block)`); err.status = res.status; err.kind = 'http'; throw err; }
      return JSON.parse(text);
    } catch (e) {
      const kind = ctl.signal.aborted ? 'timeout' : classify(e);
      const err = new Error(MESSAGES[kind] || e.message);
      err.kind = kind; err.status = e.status;
      throw err;
    } finally { clearTimeout(timer); }
  }

  async once(url, timeoutMs) {
    const host = new URL(url).hostname;
    const canDoh = this.secureDns() && url.startsWith('https:');
    const preferDoh = canDoh && (this.dohUntil.get(host) || 0) > Date.now();
    if (preferDoh) {
      try { const r = await this.attempt(this.dohFn, url, timeoutMs); this.route.set(host, 'secure-dns'); return r; }
      catch (e) { if (!TRIGGERS.includes(e.kind)) throw e; this.dohUntil.delete(host); }
    }
    try { const r = await this.attempt(this.fetchFn, url, timeoutMs); this.route.set(host, 'system'); return r; }
    catch (e) {
      if (!canDoh || preferDoh || !TRIGGERS.includes(e.kind)) throw e;
      try {
        const r = await this.attempt(this.dohFn, url, timeoutMs);
        this.dohUntil.set(host, Date.now() + 600000); this.route.set(host, 'secure-dns');
        return r;
      } catch (e2) { const err = new Error(`${e.message}; secure DNS backup also failed`); err.kind = e.kind; throw err; }
    }
  }

  // hosts: ['https://primary', 'https://backup', ...]
  async get(hosts, path, { gate, timeoutMs = 20000 } = {}) {
    const key = hosts[0];
    const first = this.preferred.get(key) || key;
    const order = [first, ...hosts.filter((h) => h !== first)].slice(0, 3);
    let last;
    for (const h of order) {
      if (gate) await gate.wait();
      try { const r = await this.once(h + path, timeoutMs); this.preferred.set(key, h); return r; }
      catch (e) {
        last = e;
        if (e.status === 429 || e.status === 418) { if (gate) gate.penalise(e.status === 418 ? 300000 : 60000); throw e; }
        if (e.status && e.status >= 300 && e.status < 500 && e.status !== 403 && e.status !== 451) throw e;
      }
    }
    throw last;
  }
}
module.exports = { Http, RateGate, classify, TRIGGERS, MESSAGES };
