# Testing
`npm test`: unit tests (windows, missing vs zero, duplicate trades, pressure, aggregation, surge, asset mapping, parsers, migrations, DNS fallback) and end-to-end tests against SIMULATED exchanges (`test/mock.js`): discovery, all timeframes against known trading rates, reconnect, one exchange down, new listings, data modes, restart persistence.

`test/live-check.js` checks the adapters against the real exchanges. The build also installs the app on Windows, checks the desktop shortcut and database, and uninstalls it.

Not tested: performance on low-end hardware, long unattended runs, and real data usage.

## Results for 1.0.0 (build 4, 8-9 Dec 2026)
- 29 of 29 automated tests passed (Linux and Windows).
- Windows build machine: silent per-user install, desktop shortcut, app running, database created, uninstall keeps data: all passed.
- Real exchanges, from GitHub's US-based machine: Binance spot, OKX spot and OKX perpetuals passed (hourly candles agreed with the 24h figure within 2%, live candles received, OKX live trades received).
- NOT verified against the real service: Binance USDT-M futures (empty HTTP 202 reply there) and Bybit spot and perpetuals (HTTP 403 there). Confirm these with Test connection on your own network.
