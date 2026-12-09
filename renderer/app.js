import { Universe } from './universe.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NA = '<span class="dim" title="Not available: not enough data yet">—</span>';
const money = (v) => { if (v == null) return '—'; const a = Math.abs(v); return '$' + (a >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : a >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : a >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : v.toFixed(0)); };
const price = (v) => (v == null ? '—' : '$' + (v >= 1000 ? v.toLocaleString('en-US', { maximumFractionDigits: 1 }) : v >= 1 ? v.toFixed(3) : v.toPrecision(4)));
const pct = (v) => (v == null ? NA : `<span class="${v >= 0 ? 'up' : 'dn'}">${v >= 0 ? '+' : ''}${v.toFixed(1)}%</span>`);
const times = (v) => (v == null ? NA : v.toFixed(2) + '×');
const side = (v) => (v == null ? NA : `<span class="${v >= 52 ? 'up' : v <= 48 ? 'dn' : ''}">${v.toFixed(1)}%</span>`);
const vol = (v) => (v == null ? NA : money(v));
const EX = { binance: 'Binance', bybit: 'Bybit', okx: 'OKX' }, MK = { spot: 'Spot', perp: 'Futures' };
const LEVEL = ['', 'Increasing', 'Significant', 'Major', 'Extreme'];

const api = async (path, body) => {
  const r = await fetch('/api/' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-cvu': '1' }, body: JSON.stringify(body) } : undefined);
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
};

const state = { sector: 'all', lastAlert: null, unread: 0, lists: [], list: null, view: 'universe', tf: '24h', market: 'all', exchange: 'all', search: '', rows: [], status: null, selected: null, chartTf: '1h', venueTf: '24h', sort: 'vol', dir: -1, settings: null, events: null, diag: null };

let universe = null;
try {
  universe = new Universe($('#gl'), $('#labels'), {
    onPick: openCoin,
    onHover: (r, x, y) => {
      const t = $('#tip');
      t.hidden = !r;
      if (!r) return;
      t.innerHTML = `<b>${esc(r.k)}</b>${r.name ? ' ' + esc(r.name) : ''} ${price(r.price)}<br>${state.tf} volume ${vol(r.vol)}<br>Buying ${side(r.buyPct)} · Relative ${times(r.rel)}`;
      t.style.left = Math.min(x + 14, $('#gl').clientWidth - 220) + 'px'; t.style.top = y + 14 + 'px';
    }
  });
} catch (e) { $('#empty').textContent = '3D graphics could not start on this PC. The tables still work. ' + e.message; }

const SECTOR_NAMES = ['Meme Coins', 'Artificial Intelligence', 'Solana Ecosystem', 'Ethereum Ecosystem', 'Bitcoin Ecosystem', 'DeFi', 'Layer 1', 'Layer 2', 'Gaming and Metaverse', 'RWA', 'DePIN', 'Infrastructure', 'Exchange Tokens', 'Payments', 'Privacy', 'New Listings', 'Others / Unclassified'];
function fillSectors() {
  const hidden = new Set(state.settings.hiddenSectors);
  $('#sector').innerHTML = '<option value="all">All sectors</option>' + SECTOR_NAMES.filter((s) => !hidden.has(s)).map((s) => `<option ${s === state.sector ? 'selected' : ''}>${s}</option>`).join('');
}
const matches = (r) => !state.search || r.k.toUpperCase().includes(state.search);
function visibleRows() {
  const v = state.settings.view;
  return state.rows.filter((r) => matches(r) && r.vol24 >= v.minVolume);
}

async function refresh() {
  try {
    const snap = await api(`snapshot?tf=${state.tf}&market=${state.market}&exchange=${state.exchange}&sector=${encodeURIComponent(state.sector)}`);
    if (snap.tf !== state.tf) return;
    state.rows = snap.rows; state.status = snap.status;
    $('#updated').textContent = 'Updated ' + new Date(snap.ts).toLocaleTimeString();
    header(); render();
    if (state.selected) loadDetail();
  } catch { $('#updated').textContent = 'Engine not responding'; }
}

function header() {
  const s = state.status, by = {};
  for (const m of s.markets) (by[m.exchange] = by[m.exchange] || []).push(m);
  const rank = ['down', 'stale', 'degraded', 'connecting', 'live'];
  $('#pills').innerHTML = Object.entries(by).map(([ex, list]) => {
    const worst = list.map((m) => m.state).sort((a, b) => rank.indexOf(a) - rank.indexOf(b))[0];
    return `<div class="pill" title="${esc(list.map((m) => `${MK[m.market]}: ${m.state}${m.error ? ' - ' + m.error : ''}`).join('\n'))}"><i class="dot ${worst}"></i><span>${EX[ex]}</span></div>`;
  }).join('');
  $('#usage').textContent = `Data today ≈ ${s.todayMB >= 1000 ? (s.todayMB / 1000).toFixed(2) + ' GB' : s.todayMB.toFixed(1) + ' MB'}`;
  const bad = s.markets.filter((m) => m.state === 'down' || m.state === 'stale');
  const text = s.limitReached ? `Daily data limit of ${s.limitMB} MB reached: running in Data saver.` : bad.length ? bad.map((m) => `${m.name} ${MK[m.market]} is ${m.state === 'stale' ? 'not updating' : 'unreachable'}`).join(' · ') + ' — figures exclude it.' : '';
  $('#banner').hidden = !text || state.view !== 'universe'; $('#banner').textContent = text;
}

function render() {
  if (!state.settings) return;
  if (universe) universe.visible = state.view === 'universe';
  if (state.view === 'universe') renderUniverse();
  else if (state.view === 'leaders') renderLeaders();
  else if (state.view === 'surge') renderSurge();
  else if (state.view === 'connect') renderConnect();
  else if (state.view === 'sectors') renderSectors();
  else if (state.view === 'exchanges') renderExchanges();
  else if (state.view === 'watch') renderWatch();
  else if (state.view === 'alerts') renderAlerts();
}

function renderUniverse() {
  const rows = visibleRows().slice(0, state.settings.view.maxBubbles);
  if (universe) universe.update(rows, (r) => (r.vol == null ? 'not live' : money(r.vol)));
  let total = 0, buy = 0, sell = 0;
  for (const r of state.rows) { total += r.vol || 0; buy += r.buy || 0; sell += r.sell || 0; }
  const withData = state.rows.filter((r) => r.vol != null).length;
  const surging = state.rows.filter((r) => r.surge).length;
  const share = buy + sell > 0 ? (buy / (buy + sell)) * 100 : null;
  $('#stats').innerHTML = `
    <div class="stat"><small>${state.tf} volume tracked</small><b>${withData ? money(total) : '—'}</b></div>
    <div class="stat"><small>Coins with ${state.tf} data</small><b>${withData} <span class="dim small">of ${state.rows.length}</span></b></div>
    <div class="stat"><small>Buying / selling (where known)</small><b>${share == null ? '—' : `<span class="up">${share.toFixed(1)}%</span> / <span class="dn">${(100 - share).toFixed(1)}%</span>`}</b></div>
    <div class="stat"><small>Surging now</small><b>${surging}</b></div>`;
  const down = state.status && state.status.markets.every((m) => m.state === 'down');
  $('#empty').textContent = !universe ? $('#empty').textContent : rows.length ? '' : down ? 'No exchange can be reached.\nOpen “Connection & data” and press Test connection.' : state.search ? 'No coin matches your search.' : 'Discovering markets…';
}

const table = (cols, rows, empty) => `<table><thead><tr>${cols.map((c) => `<th ${c.sort ? `data-sort="${c.sort}"` : ''} class="${c.sort === state.sort ? 'on' : ''}">${c.h}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.map((r) => `<tr data-key="${esc(r.k)}">${cols.map((c) => `<td>${c.f(r)}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${cols.length}" class="dim">${empty}</td></tr>`}</tbody></table>`;
const coinCell = (r) => `<b>${esc(r.k)}</b>${r.name ? ` <span class="dim small">${esc(r.name)}</span>` : ''}${r.isNew ? ' <span class="tag l1">new</span>' : ''}`;

function renderLeaders() {
  const key = state.sort;
  const val = (r) => (key === 'k' ? r.k : key === 'sellPct' ? (r.buyPct == null ? null : 100 - r.buyPct) : r[key]);
  const rows = visibleRows().slice().sort((a, b) => {
    const x = val(a), y = val(b);
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
    return (x > y ? 1 : x < y ? -1 : 0) * state.dir;
  }).slice(0, 200);
  $('#view-leaders').innerHTML = `<h2>Volume leaders · ${state.tf}</h2><p class="dim">Change compares with the previous ${state.tf}. Acceleration is the last 5 minutes’ pace against the last hour’s. Click a column to sort.</p>` + table([
    { h: 'Coin', sort: 'k', f: coinCell }, { h: 'Price', f: (r) => price(r.price) }, { h: `${state.tf} volume`, sort: 'vol', f: (r) => vol(r.vol) },
    { h: 'Volume change', sort: 'dv', f: (r) => pct(r.dv) }, { h: 'Relative', sort: 'rel', f: (r) => times(r.rel) }, { h: 'Acceleration', sort: 'accel', f: (r) => times(r.accel) },
    { h: 'Buying', sort: 'buyPct', f: (r) => side(r.buyPct) }, { h: 'Selling', sort: 'sellPct', f: (r) => (r.buyPct == null ? NA : (100 - r.buyPct).toFixed(1) + '%') },
    { h: '24h volume', sort: 'vol24', f: (r) => money(r.vol24) }, { h: 'Markets', f: (r) => `${r.have}/${r.of}` }
  ], rows, 'No data yet.');
}

function renderSurge() {
  const rows = state.rows.filter((r) => r.surge && matches(r)).sort((a, b) => b.surge.rel - a.surge.rel);
  const L = state.settings.surge.levels;
  const history = (state.events ? state.events.surges : []).slice(0, 40);
  $('#view-surge').innerHTML = `<h2>Volume surge</h2><p class="dim">Current 5-minute or 1-hour volume against the average of the previous 7 days. Needs 48+ hours of history and at least ${money(state.settings.surge.minUsd)} per hour. Levels: ${L.map((x, i) => `${x}× ${LEVEL[i + 1].toLowerCase()}`).join(', ')}.</p>` + table([
    { h: 'Coin', f: coinCell }, { h: 'Level', f: (r) => `<span class="tag l${r.surge.level}">${LEVEL[r.surge.level]}</span>` }, { h: 'Window', f: (r) => r.surge.win },
    { h: 'Current', f: (r) => money(r.surge.vol) }, { h: 'Normal', f: (r) => money(r.surge.avg) }, { h: 'Multiple', f: (r) => times(r.surge.rel) },
    { h: 'Increase', f: (r) => pct(r.surge.increasePct) }, { h: 'Acceleration', f: (r) => times(r.accel) }, { h: 'Buying', f: (r) => side(r.surge.buyPct) },
    { h: 'Top exchange', f: (r) => `${EX[r.top]} ${r.topShare == null ? '' : (r.topShare * 100).toFixed(0) + '%'}` }, { h: 'Price 24h', f: (r) => pct(r.change) }
  ], rows, 'No coin is surging right now. Newly started apps need history to download first.') +
  `<h3>Recent surges</h3>` + table([
    { h: 'Coin', f: (r) => `<b>${esc(r.k)}</b>` }, { h: 'Time', f: (r) => new Date(r.ts).toLocaleString() }, { h: 'Window', f: (r) => r.win }, { h: 'Multiple', f: (r) => times(r.rel) }, { h: 'Volume', f: (r) => money(r.vol) }, { h: 'Buying', f: (r) => side(r.buy_pct) }
  ], history.map((h) => ({ ...h, k: h.asset })), 'None recorded yet.');
}

function renderConnect() {
  const s = state.status;
  if (!s) return;
  const diag = state.diag === 'busy' ? '<p>Testing…</p>' : state.diag ? `<table><thead><tr><th>Exchange</th><th>History requests</th><th>Live feed</th></tr></thead><tbody>${state.diag.map((d) => {
    const cell = (x) => (x.ok ? `<span class="up">✓</span> ${x.ms} ms · ${x.route === 'secure-dns' ? 'secure DNS backup' : 'normal route'}` : `<span class="dn">✗</span> ${esc(x.error)}`);
    return `<tr><td>${d.name} ${MK[d.market]}</td><td>${cell(d.rest)}</td><td>${cell(d.ws)}</td></tr>`;
  }).join('')}</tbody></table><p class="dim small">The secure DNS backup fixes “cannot find address” errors. It cannot get past a block on the exchange’s IP address or a refusal for your country (HTTP 451/403).</p>` : '';
  const listings = state.events ? state.events.listings : [], usage = state.events ? state.events.usage : [];
  $('#view-connect').innerHTML = `<h2>Connection &amp; data</h2><p><button class="primary" id="runDiag">Test connection</button></p>${diag}
    <h3>Live status</h3><table><thead><tr><th>Market</th><th>State</th><th>Instruments</th><th>Streaming live</th><th>Last data</th><th>Problem</th></tr></thead><tbody>${s.markets.map((m) => `<tr><td>${m.name} ${MK[m.market]}</td><td><i class="dot ${m.state}" style="display:inline-block"></i> ${m.state}</td><td>${m.instruments}</td><td>${m.live}</td><td>${m.age == null ? '—' : Math.round(m.age / 1000) + 's ago'}</td><td class="dim">${esc(m.error || '')}</td></tr>`).join('')}</tbody></table>
    <p class="dim">History downloads waiting: ${s.historyPending}. USDC is converted at ${s.usdcRate.toFixed(4)}; USDT and USD are counted as 1 US dollar.</p>
    <h3>Data used by this app (approximate)</h3><table><thead><tr><th>Day</th><th>Downloaded</th></tr></thead><tbody>${usage.map((u) => `<tr><td>${u.day}</td><td>${(u.bytes / 1e6).toFixed(1)} MB</td></tr>`).join('') || '<tr><td colspan="2" class="dim">Nothing recorded yet.</td></tr>'}</tbody></table>
    <h3>New listings (7 days)</h3><table><thead><tr><th>Symbol</th><th>Exchange</th><th>Market</th><th>First seen</th></tr></thead><tbody>${listings.map((l) => `<tr><td>${esc(l.symbol)}</td><td>${EX[l.exchange]}</td><td>${MK[l.market]}</td><td>${new Date(l.ts).toLocaleString()}</td></tr>`).join('') || '<tr><td colspan="4" class="dim">None since the app was first run.</td></tr>'}</tbody></table>`;
  $('#runDiag').onclick = async () => { state.diag = 'busy'; renderConnect(); try { state.diag = await api('diagnose', {}); } catch { state.diag = null; } render(); };
}

function renderSettings() {
  const s = state.settings;
  const check = (id, label, on) => `<label for="${id}">${label}</label><input type="checkbox" id="${id}" ${on ? 'checked' : ''}>`;
  const num = (id, label, v, step = 1) => `<label for="${id}">${label}</label><input type="number" id="${id}" value="${v}" step="${step}" min="0">`;
  const pick = (id, label, v, opts) => `<label for="${id}">${label}</label><select id="${id}">${opts.map(([k, t]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
  $('#view-settings').innerHTML = `<h2>Settings</h2>
    <h3>Coverage</h3><div class="form">${Object.keys(EX).map((e) => check('ex_' + e, EX[e], s.exchanges[e])).join('')}${check('mk_spot', 'Spot markets', s.markets.spot)}${check('mk_perp', 'USDT perpetual futures', s.markets.perp)}</div>
    <h3>Internet data</h3><div class="form">${pick('mode', 'Data mode', s.mode, [['smart', 'Smart (recommended)'], ['saver', 'Data saver'], ['full', 'Full: every coin live (heavy)']])}${num('liveMarkets', 'Smart mode: markets streamed live', s.liveMarkets, 10)}${num('dailyLimitMB', 'Daily limit in MB (0 = none)', s.dailyLimitMB, 100)}${check('pauseHidden', 'Save data while minimised', s.pauseHidden)}${check('secureDns', 'Backup secure DNS', s.secureDns)}</div>
    <h3>Universe</h3><div class="form">${pick('scale', 'Bubble size scaling', s.view.scale, [['sqrt', 'Square root'], ['log', 'Logarithmic']])}${num('speed', 'Animation speed (0 = still, 1 = normal)', s.view.speed, 0.25)}${pick('quality', '3D quality', s.view.quality, [['low', 'Performance mode'], ['medium', 'Medium'], ['high', 'High']])}${num('maxBubbles', 'Maximum bubbles', s.view.maxBubbles, 50)}${num('minVolume', 'Hide coins under this 24h volume ($)', s.view.minVolume, 100000)}${check('glow', 'Glow on surges and new listings', s.view.glow)}</div>
    <h3>Surge detection</h3><div class="form">${s.surge.levels.map((v, i) => num('lv' + i, `${LEVEL[i + 1]} from (× normal)`, v, 0.5)).join('')}${num('minUsd', 'Minimum hourly volume ($)', s.surge.minUsd, 50000)}</div>
    <h3>Alerts</h3><div class="form">${check('al_on', 'Alerts switched on', s.alerts.enabled)}${pick('al_scope', 'Alert for', s.alerts.scope, [['all', 'All coins'], ['watchlist', 'Watchlist coins only']])}${check('al_surge', 'Volume surge alerts', s.alerts.types.surge)}${num('al_level', 'Surge alert from level (1-4)', s.alerts.surgeLevel)}${check('al_pressure', 'Extreme pressure alerts', s.alerts.types.pressure)}${num('al_high', 'Pressure alert at (% one side)', s.alerts.pressureHigh)}${num('al_pmin', 'Pressure alert minimum 15 min volume ($)', s.alerts.pressureMinUsd, 50000)}${check('al_listing', 'New listing alerts', s.alerts.types.listing)}${check('al_rank', 'Top volume ranking alerts', s.alerts.types.ranking)}${num('al_top', 'Ranking alert: top N by 24h volume', s.alerts.rankTop)}${num('al_cool', 'Cooldown per alert (minutes)', s.alerts.cooldownMin)}${check('al_desktop', 'Desktop notifications', s.alerts.desktop)}${check('al_sound', 'Sound', s.alerts.sound)}</div>
    <h3>Sectors shown</h3><div class="form">${SECTOR_NAMES.map((n, i) => check('sh' + i, n, !s.hiddenSectors.includes(n))).join('')}</div>
    <h3>History</h3><div class="form">${num('retentionDays', 'Keep hourly history (days)', s.retentionDays)}</div>
    <p><button class="primary" id="save">Save settings</button> <span id="saved" class="up"></span></p>`;
  $('#save').onclick = async () => {
    const c = (id) => $('#view-settings #' + id).checked, v = (id) => $('#view-settings #' + id).value;
    await saveSettings({
      exchanges: Object.fromEntries(Object.keys(EX).map((e) => [e, c('ex_' + e)])), markets: { spot: c('mk_spot'), perp: c('mk_perp') },
      mode: v('mode'), liveMarkets: v('liveMarkets'), dailyLimitMB: v('dailyLimitMB'), secureDns: c('secureDns'), pauseHidden: c('pauseHidden'),
      surge: { levels: [0, 1, 2, 3].map((i) => v('lv' + i)), minUsd: v('minUsd') }, retentionDays: v('retentionDays'),
      alerts: { enabled: c('al_on'), scope: v('al_scope'), surgeLevel: v('al_level'), pressureHigh: v('al_high'), pressureMinUsd: v('al_pmin'), rankTop: v('al_top'), cooldownMin: v('al_cool'), desktop: c('al_desktop'), sound: c('al_sound'), types: { surge: c('al_surge'), pressure: c('al_pressure'), listing: c('al_listing'), ranking: c('al_rank') } },
      hiddenSectors: SECTOR_NAMES.filter((n, i) => !c('sh' + i)),
      view: { scale: v('scale'), speed: v('speed'), quality: v('quality'), maxBubbles: v('maxBubbles'), minVolume: v('minVolume'), glow: c('glow') }
    });
    renderSettings(); $('#saved').textContent = 'Saved';
  };
}
async function saveSettings(patch) {
  state.settings = await api('settings', patch);
  fillSectors();
  $('#mode').value = state.settings.mode;
  if (universe) universe.setView(state.settings.view);
  refresh();
}

async function openCoin(key) {
  state.selected = key;
  $('#detail').hidden = false; $('#detail').innerHTML = '<p class="dim">Loading…</p>';
  if (universe) universe.focusOn(key);
  try { await api('focus', { key }); } catch { /* detail still opens */ }
  loadDetail();
}
function closeCoin() { state.selected = null; $('#detail').hidden = true; if (universe) universe.reset(); }

async function loadDetail() {
  const key = state.selected;
  if (!key) return;
  let d;
  try { d = await api('detail?key=' + encodeURIComponent(key)); } catch { return; }
  if (state.selected !== key) return;
  const tfs = Object.keys(d.frames), day = d.frames['24h'], vtf = state.venueTf;
  const total = d.venues.reduce((a, v) => a + (v.frames[vtf].vol || 0), 0);
  const byMarket = (m) => { const l = d.venues.filter((v) => v.market === m && v.frames[vtf].vol != null); return l.length ? l.reduce((a, v) => a + v.frames[vtf].vol, 0) : null; };
  const scroll = $('#detail').scrollTop;
  $('#detail').innerHTML = `
    <div class="head">${d.info && d.info.img ? `<img class="logo" src="${esc(d.info.img)}" alt="" onerror="this.outerHTML='<div class=avatar>${esc(key.slice(0, 2))}</div>'">` : `<div class="avatar">${esc(key.slice(0, 2))}</div>`}<div><h2>${esc(key)}${d.info ? ` <span class="dim" style="font-size:13px;font-weight:400">${esc(d.info.name)}</span>` : ""}</h2><div>${price(d.price)} ${pct(d.change)} <span class="dim">24h</span></div></div><button class="x" id="close">✕</button></div>
    <p class="dim small">Market cap ${d.info && d.info.cap ? money(d.info.cap) : "not available"}${d.info && d.info.rank ? ` (rank ${d.info.rank})` : ""} · ${d.venues.filter((v) => v.live).length} of ${d.venues.length} markets streaming live · as of ${new Date(d.ts).toLocaleTimeString()}</p>
    <div class="chips" id="secs">${d.allSectors.map((s) => `<span class="chip ${d.sectors.includes(s) ? "on" : ""}" data-s="${esc(s)}">${esc(s)}</span>`).join("")}</div>
    <p class="small dim">${d.overridden ? "Sectors set by you. " : "Sectors from CoinGecko categories. "}Click a sector to correct it. <button id="resetSec" ${d.overridden ? "" : "hidden"}>Undo my changes</button> <button id="addWatch">★ Add to watchlist</button></p>
    <div class="press"><i style="width:${day.buyPct || 0}%"></i><u style="width:${day.buyPct == null ? 0 : 100 - day.buyPct}%"></u></div>
    <p class="small">24h buying ${side(day.buyPct)} (${vol(day.buy)}) · selling ${day.buyPct == null ? NA : (100 - day.buyPct).toFixed(1) + '%'} (${vol(day.sell)})<br>Acceleration ${times(d.accel)} · Relative volume (1h) ${times(d.frames['1h'].rel)}${d.surge ? ` · <span class="tag l${d.surge.level}">${LEVEL[d.surge.level]} surge ${d.surge.rel.toFixed(1)}×</span>` : ''}</p>
    <h3>All timeframes</h3><table><thead><tr><th>Window</th><th>Volume</th><th>Change</th><th>Average</th><th>Buy</th><th>Sell</th><th>Buying</th></tr></thead><tbody>${tfs.map((t) => { const f = d.frames[t]; return `<tr title="${f.have} of ${f.of} markets; pressure covers ${(f.sideCoverage * 100).toFixed(0)}% of volume"><td>${t}${f.vol != null && f.have < f.of ? ' <span class="dim">*</span>' : ''}</td><td>${vol(f.vol)}</td><td>${pct(f.change)}</td><td>${vol(f.avg)}</td><td>${vol(f.buy)}</td><td>${vol(f.sell)}</td><td>${side(f.buyPct)}</td></tr>`; }).join('')}</tbody></table>
    <p class="dim small">* not every market has data for that window yet. Buy and sell only include markets with trade-side data, so they can add up to less than the volume. Hover a row to see coverage.</p>
    <h3>Volume history</h3><div class="seg" id="ctf">${tfs.map((t) => `<button class="${t === state.chartTf ? 'on' : ''}">${t}</button>`).join('')}</div><canvas id="chart"></canvas><p class="dim small" id="chartNote"></p>
    <h3>Exchange breakdown</h3><div class="seg" id="vtf">${tfs.map((t) => `<button class="${t === vtf ? 'on' : ''}">${t}</button>`).join('')}</div>
    <p class="small">Spot ${vol(byMarket('spot'))} · Futures ${vol(byMarket('perp'))}</p>
    <table><thead><tr><th>Market</th><th>Volume</th><th>Share</th><th></th><th>Buying</th><th>Selling</th></tr></thead><tbody>${d.venues.map((v) => { const f = v.frames[vtf], sh = f.vol != null && total ? (f.vol / total) * 100 : null; return `<tr title="${esc(v.symbol)}"><td>${EX[v.exchange]} ${MK[v.market]} <span class="dim small">${v.quote}</span> ${v.live ? '<i class="dot live" style="display:inline-block"></i>' : ''}</td><td>${vol(f.vol)}</td><td>${sh == null ? NA : sh.toFixed(1) + '%'}</td><td><div class="bar"><i style="width:${sh || 0}%"></i></div></td><td>${side(f.buyPct)}</td><td>${f.buyPct == null ? NA : (100 - f.buyPct).toFixed(1) + '%'}</td></tr>`; }).join('')}</tbody></table>`;
  $('#detail').scrollTop = scroll;
  $('#close').onclick = closeCoin;
  for (const c of $('#secs').children) c.onclick = async () => {
    const on = new Set([...$('#secs').querySelectorAll('.on')].map((x) => x.dataset.s)); on.has(c.dataset.s) ? on.delete(c.dataset.s) : on.add(c.dataset.s);
    await api('sector', { asset: key, sectors: [...on].filter((s) => s !== 'New Listings' && s !== 'Others / Unclassified') }); loadDetail();
  };
  $('#resetSec').onclick = async () => { await api('sector', { asset: key, sectors: null }); loadDetail(); };
  $('#addWatch').onclick = async () => { await ensureLists(); state.lists = await api('watch', { action: 'add', list: state.list, asset: key }); $('#addWatch').textContent = '★ Added'; };
  for (const b of $('#ctf').children) b.onclick = () => { state.chartTf = b.textContent; loadDetail(); };
  for (const b of $('#vtf').children) b.onclick = () => { state.venueTf = b.textContent; loadDetail(); };
  drawChart(d.charts[state.chartTf]);
}

function drawChart(bars) {
  const c = $('#chart'), dpr = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
  c.width = w * dpr; c.height = h * dpr;
  const g = c.getContext('2d'); g.scale(dpr, dpr);
  const max = Math.max(0, ...bars.map((b) => b.q || 0)), step = w / bars.length;
  const known = bars.filter((b) => b.q != null);
  bars.forEach((b, i) => {
    if (b.q == null || !max) { g.fillStyle = '#232b36'; g.fillRect(i * step + 1, h - 16, Math.max(1, step - 2), 2); return; }
    const bh = (b.q / max) * (h - 32), x = i * step + 1, y = h - 16 - bh, bw = Math.max(1, step - 2);
    g.globalAlpha = b.have < b.of ? 0.55 : 1;
    const s = b.buy + b.sell;
    if (s > 0) { const bp = b.buy / s; g.fillStyle = '#e5545f'; g.fillRect(x, y, bw, bh * (1 - bp)); g.fillStyle = '#27e37f'; g.fillRect(x, y + bh * (1 - bp), bw, bh * bp); }
    else { g.fillStyle = '#6c7685'; g.fillRect(x, y, bw, bh); }
    g.globalAlpha = 1;
  });
  g.fillStyle = '#8793a3'; g.font = '10px "Segoe UI",sans-serif';
  const fmt = (t) => (/^(24h|7d)$/.test(state.chartTf) ? new Date(t).toLocaleDateString() : new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
  g.textAlign = 'left'; g.fillText(fmt(bars[0].t), 0, h - 3); g.fillText(money(max || null), 0, 10);
  g.textAlign = 'right'; g.fillText(fmt(bars[bars.length - 1].t), w, h - 3);
  $('#chartNote').textContent = `One bar = ${state.chartTf} (completed periods). ${known.length} of ${bars.length} bars have data. Faded bars are missing some markets; green/red shows the buy/sell split where known.`;
}

// ---------------------------------------------------------------- sectors, exchanges, watchlists, alerts
async function renderSectors() {
  let s;
  try { s = await api(`sectors?tf=${state.tf}&market=${state.market}&exchange=${state.exchange}`); } catch { return; }
  const hidden = new Set(state.settings.hiddenSectors);
  $('#view-sectors').innerHTML = `<h2>Sector universes · ${state.tf}</h2><p class="dim">Each sector is its own bubble universe: click a card to open it. A coin can belong to several sectors, so shares add up to more than 100%. Sectors come from CoinGecko categories (refreshed daily) plus your corrections.</p><div class="cards">${s.sectors.filter((x) => !hidden.has(x.sector)).sort((a, b) => (b.vol || 0) - (a.vol || 0)).map((x) => `<div class="card" data-sector="${esc(x.sector)}"><h4>${esc(x.sector)} ${x.surging ? `<span class="tag l3">${x.surging} surging</span>` : ''}</h4>
    <div class="row"><span>Volume</span><b>${vol(x.vol)}</b></div><div class="row"><span>Share of tracked volume</span><b>${x.share == null ? '—' : x.share.toFixed(1) + '%'}</b></div><div class="row"><span>Change vs previous</span><b>${pct(x.change)}</b></div>
    <div class="row"><span>Active coins</span><b>${x.active} of ${x.coins}</b></div><div class="row"><span>Highest volume</span><b>${x.top ? esc(x.top) : '—'}</b></div><div class="row"><span>Strongest acceleration</span><b>${x.fast ? `${esc(x.fast.k)} ${x.fast.accel.toFixed(1)}×` : '—'}</b></div>
    <div class="press" style="margin-top:8px"><i style="width:${x.buyPct || 0}%"></i><u style="width:${x.buyPct == null ? 0 : 100 - x.buyPct}%"></u></div><div class="row"><span>Buying ${x.buyPct == null ? '—' : x.buyPct.toFixed(1) + '%'}</span><span>Selling ${x.buyPct == null ? '—' : (100 - x.buyPct).toFixed(1) + '%'}</span></div></div>`).join('')}</div>
    <p class="dim small">${s.status.coinInfo.coins ? `Coin info updated ${new Date(s.status.coinInfo.at).toLocaleString()}.` : 'Sector data is still downloading: until then most coins show as Others.'}${s.status.coinInfo.error ? ' Last problem: ' + esc(s.status.coinInfo.error) : ''}</p>`;
}
async function renderExchanges() {
  let s;
  try { s = await api(`exchanges?tf=${state.tf}`); } catch { return; }
  $('#view-exchanges').innerHTML = `<h2>Exchange comparison · ${state.tf}</h2><p class="dim">Each market counted once. Spot and futures are separate measurements; shares compare total quote-currency turnover. Pressure is buyer vs seller initiated where the exchange gives trade side.</p>
  <div class="cards">${s.exchanges.map((x) => `<div class="card" style="cursor:default"><h4>${x.name} ${x.enabled ? '' : '<span class="tag">off</span>'}</h4>
    <div class="row"><span>Volume</span><b>${vol(x.vol)}</b></div><div class="row"><span>Share of the three</span><b>${x.share == null ? '—' : x.share.toFixed(1) + '%'}</b></div>
    <div class="row"><span>Spot</span><b>${vol(x.spot.vol)} · ${x.spot.coins} markets</b></div><div class="row"><span>Futures</span><b>${vol(x.perp.vol)} · ${x.perp.coins} markets</b></div>
    <div class="row"><span>Coins streaming live</span><b>${x.spot.live + x.perp.live}</b></div><div class="row"><span>Buying / selling</span><b>${x.buyPct == null ? '—' : `${x.buyPct.toFixed(1)}% / ${(100 - x.buyPct).toFixed(1)}%`}</b></div>
    <div class="press" style="margin:8px 0"><i style="width:${x.buyPct || 0}%"></i><u style="width:${x.buyPct == null ? 0 : 100 - x.buyPct}%"></u></div>
    <div class="row"><span>Busiest coins</span><b>${x.leaders.map((l) => esc(l.k)).join(', ') || '—'}</b></div></div>`).join('')}</div>
  <h3>Share of total volume</h3>${s.exchanges.map((x) => `<div class="row" style="display:grid;grid-template-columns:90px 1fr 60px;gap:10px;align-items:center;margin:5px 0"><span>${x.name}</span><div class="bar"><i style="width:${x.share || 0}%"></i></div><span>${x.share == null ? '—' : x.share.toFixed(1) + '%'}</span></div>`).join('')}
  <p class="dim small">${s.exchanges.some((x) => x.vol != null && x.have < x.of) ? 'Some markets have no data for this window yet (short windows need live streaming), so totals for short timeframes cover streamed markets only.' : ''} Open any coin to see its own exchange breakdown.</p>`;
}
async function ensureLists() { if (!state.lists.length) state.lists = await api('watch'); if (!state.lists.find((l) => l.id === state.list)) state.list = state.lists[0].id; }
async function renderWatch() {
  await ensureLists();
  const L = state.lists, cur = L.find((l) => l.id === state.list), byKey = new Map(state.rows.map((r) => [r.k, r]));
  $('#view-watch').innerHTML = `<h2>Watchlists</h2><div class="seg" id="lists">${L.map((l) => `<button data-id="${l.id}" class="${l.id === state.list ? 'on' : ''}">${esc(l.name)} (${l.items.length})</button>`).join('')}</div>
   <p><button id="newList">New list</button> <button id="renList">Rename</button> <button id="delList">Delete list</button> &nbsp; <input id="addAsset" placeholder="Add coin, e.g. SOL" style="width:160px"> <button id="addBtn" class="primary">Add</button></p>
   <p class="dim small">Live figures follow the timeframe at the top (${state.tf}). The alerts switch decides whether alerts are sent for that coin; with “Alerts for watchlist only” (Settings) only those coins alert. Open a coin and click “Add to watchlist” as well.</p>` + table([
    { h: 'Coin', f: coinCell }, { h: 'Price', f: (r) => price(r.price) }, { h: `${state.tf} volume`, f: (r) => vol(r.vol) }, { h: 'Relative', f: (r) => times(r.rel) }, { h: 'Acceleration', f: (r) => times(r.accel) },
    { h: 'Buying', f: (r) => side(r.buyPct) }, { h: 'Surge', f: (r) => (r.surge ? `<span class="tag l${r.surge.level}">${LEVEL[r.surge.level]}</span>` : '') },
    { h: 'Alerts', f: (r) => `<input type="checkbox" data-alert="${esc(r.k)}" ${r.alertsOn ? 'checked' : ''}>` }, { h: '', f: (r) => `<button data-rm="${esc(r.k)}">Remove</button>` }
  ], cur.items.map((i) => ({ ...(byKey.get(i.asset) || { k: i.asset, s: i.asset, price: null, vol: null }), alertsOn: i.alerts })), 'Empty. Add a coin above or from its panel.');
  const act = async (body) => { state.lists = await api('watch', body); renderWatch(); };
  for (const b of $('#lists').children) b.onclick = () => { state.list = Number(b.dataset.id); renderWatch(); };
  $('#newList').onclick = () => { const n = prompt('Name of the new list'); if (n) act({ action: 'addList', name: n }); };
  $('#renList').onclick = () => { const n = prompt('New name', cur.name); if (n) act({ action: 'renameList', list: cur.id, name: n }); };
  $('#delList').onclick = () => { if (confirm(`Delete “${cur.name}”?`)) act({ action: 'removeList', list: cur.id }); };
  const add = () => { const v = $('#addAsset').value.trim().toUpperCase(); const r = state.rows.find((x) => x.k === v || x.s === v); if (!r) return alert('No tracked coin with that symbol.'); act({ action: 'add', list: cur.id, asset: r.k }); };
  $('#addBtn').onclick = add; $('#addAsset').onkeydown = (e) => e.key === 'Enter' && add();
  for (const c of $('#view-watch').querySelectorAll('[data-alert]')) c.onclick = (e) => { e.stopPropagation(); act({ action: 'alerts', list: cur.id, asset: c.dataset.alert, on: c.checked }); };
  for (const b of $('#view-watch').querySelectorAll('[data-rm]')) b.onclick = (e) => { e.stopPropagation(); act({ action: 'remove', list: cur.id, asset: b.dataset.rm }); };
}
const ICON = { surge: '⚡', pressure: '⇅', listing: '✦', ranking: '▲' };
async function renderAlerts() {
  state.unread = 0; $('#alertCount').textContent = '';
  let list = []; try { list = await api('alerts'); } catch { /* keep empty */ }
  $('#view-alerts').innerHTML = `<h2>Alerts</h2><p class="dim">Alerts only run while the app is open. Click one to open the coin. Switch types, thresholds, sound and cooldown in Settings. <button id="clearAlerts">Clear history</button></p>` + table([
    { h: 'Time', f: (a) => new Date(a.ts).toLocaleString() }, { h: 'Type', f: (a) => `${ICON[a.type]} ${a.type}` }, { h: 'Alert', f: (a) => `<b>${esc(a.title)}</b>` }, { h: 'Detail', f: (a) => esc(a.detail) }
  ], list.map((a) => ({ ...a, k: a.asset })), 'No alerts yet.');
  $('#clearAlerts').onclick = async () => { await api('alerts/clear', {}); renderAlerts(); };
}
function beep() { try { const c = new AudioContext(), o = c.createOscillator(), g = c.createGain(); o.connect(g); g.connect(c.destination); o.frequency.value = 880; g.gain.setValueAtTime(0.15, c.currentTime); g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + 0.4); o.start(); o.stop(c.currentTime + 0.4); } catch { /* no audio */ } }
function toast(a) {
  const el = document.createElement('div'); el.className = 'toast'; el.innerHTML = `<b>${ICON[a.type]} ${esc(a.title)}</b><span>${esc(a.detail)}</span>`;
  el.onclick = () => { el.remove(); const r = state.rows.find((x) => x.k === a.asset || x.s === a.asset); if (r) openCoin(r.k); };
  $('#toasts').prepend(el); setTimeout(() => el.remove(), 12000);
  while ($('#toasts').children.length > 4) $('#toasts').lastChild.remove();
}
async function pollAlerts() {
  try {
    if (state.lastAlert == null) { const h = await api('alerts'); state.lastAlert = h.length ? h[0].id : 0; return; }
    const fresh = await api('alerts?since=' + state.lastAlert);
    const cfg = state.settings.alerts;
    for (const a of fresh) {
      state.lastAlert = a.id; toast(a);
      if (cfg.desktop && 'Notification' in window && Notification.permission === 'granted') { const n = new Notification(a.title, { body: a.detail, silent: !cfg.sound }); n.onclick = () => { window.focus(); const r = state.rows.find((x) => x.k === a.asset || x.s === a.asset); if (r) openCoin(r.k); }; }
      if (cfg.sound) beep();
    }
    if (fresh.length && state.view !== 'alerts') { state.unread += fresh.length; $('#alertCount').textContent = state.unread; }
    else if (fresh.length) renderAlerts();
  } catch { /* try again next time */ }
}
setInterval(pollAlerts, 5000);
if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();

// ---------------------------------------------------------------- wiring
for (const b of document.querySelectorAll('nav [data-view]')) b.onclick = async () => {
  state.view = b.dataset.view;
  for (const x of document.querySelectorAll('nav [data-view]')) x.classList.toggle('on', x === b);
  for (const v of document.querySelectorAll('.view')) v.classList.toggle('on', v.id === 'view-' + state.view);
  if (state.view === 'surge' || state.view === 'connect') { try { state.events = await api('events'); } catch { /* keep old */ } }
  if (state.view === 'settings') renderSettings();
  if (state.view === 'alerts') state.unread = 0;
  if (state.status) header();
  render();
};
$('#collapse').onclick = () => document.body.classList.toggle('slim');
for (const b of $('#tf').children) b.onclick = () => { state.tf = b.textContent; for (const x of $('#tf').children) x.classList.toggle('on', x === b); refresh(); };
$('#market').onchange = (e) => { state.market = e.target.value; refresh(); };
$('#exchange').onchange = (e) => { state.exchange = e.target.value; refresh(); };
$('#sector').onchange = (e) => { state.sector = e.target.value; refresh(); };
$('#mode').onchange = (e) => saveSettings({ mode: e.target.value });
$('#search').oninput = (e) => { state.search = e.target.value.trim().toUpperCase(); render(); };
$('#search').onkeydown = (e) => { if (e.key === 'Enter') { const r = state.rows.find((x) => x.s === state.search) || state.rows.find(matches); if (r) openCoin(r.k); } };
document.addEventListener('visibilitychange', () => api('visibility', { visible: !document.hidden }).catch(() => {}));
$('#reset').onclick = () => universe && universe.reset();
$('#full').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen());
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.selected) closeCoin(); });
// delegated so rows stay clickable while tables refresh
document.addEventListener('click', (e) => {
  const th = e.target.closest('th[data-sort]');
  if (th) { if (state.sort === th.dataset.sort) state.dir *= -1; else { state.sort = th.dataset.sort; state.dir = -1; } render(); return; }
  const card = e.target.closest('[data-sector]');
  if (card) { state.sector = card.dataset.sector; $('#sector').value = state.sector; document.querySelector('nav [data-view=universe]').click(); refresh(); return; }
  const tr = e.target.closest('tr[data-key]');
  if (tr) openCoin(tr.dataset.key);
});

(async () => {
  state.settings = await api('settings');
  fillSectors();
  $('#mode').value = state.settings.mode;
  if (universe) universe.setView(state.settings.view);
  for (;;) { await refresh(); await new Promise((r) => setTimeout(r, state.rows.length ? 2500 : 1000)); }
})();
