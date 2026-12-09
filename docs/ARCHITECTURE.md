# Architecture
Electron window (`main.js`) + a background utility process (`host.js`) running the engine behind a localhost-only server (`server.js`). The window polls batched snapshots, so market processing never blocks the 3D view.

| Module | File in `src/engine` |
|---|---|
| Exchange adapters | `exchanges/binance.js`, `bybit.js`, `okx.js` |
| REST, backup hosts, rate limits | `net/http.js` |
| Secure DNS fallback | `net/doh.js` |
| WebSocket pool, reconnect, stale detection | `net/socket.js` |
| Discovery, subscriptions, data modes, queries | `engine.js` |
| Rolling windows | `series.js` |
| Volume, pressure, acceleration, surge | `metrics.js` |
| Asset identity | `assets.js` |
| SQLite, migrations, retention | `db.js` |
| Settings | `config.js` |
| Sectors, coin info (CoinGecko) | `sectors.js`, `meta.js` |
| Alert rules | `alerts.js` |

Add an exchange by writing an adapter with the same members and listing it in `ADAPTERS`.
Interface: `renderer/universe.js` (Three.js, instanced rendering) and `renderer/app.js`.
