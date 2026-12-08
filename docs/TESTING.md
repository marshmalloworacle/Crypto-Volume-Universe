# Testing
`npm test`: unit tests (windows, missing vs zero, duplicate trades, pressure, aggregation, surge, asset mapping, parsers, migrations, DNS fallback) and end-to-end tests against SIMULATED exchanges (`test/mock.js`): discovery, all timeframes against known trading rates, reconnect, one exchange down, new listings, data modes, restart persistence.

`test/live-check.js` checks the adapters against the real exchanges. The build also installs the app on Windows, checks the desktop shortcut and database, and uninstalls it.

Not tested: performance on low-end hardware, long unattended runs, and real data usage.
