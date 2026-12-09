# Crypto Volume Universe

A Windows app that shows crypto trading **volume** from Binance, Bybit and OKX (spot and USDT perpetuals) as a live 3D universe of bubbles. Public data only: no account or API key.

## Install
Open **Releases** on this repository and download one file:
- `Crypto-Volume-Universe-Setup-1.1.0.exe`: installs with a desktop shortcut and uninstaller.
- `Crypto-Volume-Universe-Portable-1.1.0.exe`: runs without installing.

The app is not code-signed, so Windows may show "Windows protected your PC". Choose **More info > Run anyway**.

## First run
1. Open **Connection & data** and press **Test connection**. You should see a tick for each market.
2. Give it a few minutes: history downloads in the background, and colours, 7 day figures and surge detection fill in.

## Using it
- **Bubble size** = volume for the chosen timeframe. **Colour** = buyer vs seller initiated volume (green, red, grey for balanced or unknown). A **pulse and halo** = volume surge. Blue = new listing.
- Drag to rotate, right-drag or Shift-drag to move, scroll to zoom, click a bubble for details, Esc to close.
- A tiny dim bubble on 1m to 1h means that coin is not being streamed right now. Click it, or search it, to start.

## Screens
Universe, Sectors (one universe per sector), Volume leaders, Volume surge, Exchanges, Watchlists, Alerts, Connection & data, Settings. Coin names, logos, market cap and sectors come from CoinGecko (free, about 4 MB a day) and are optional.

## Internet data
| Mode | Live feed | Everything else |
|---|---|---|
| Smart (default) | Busiest 100 markets, surging coins, the coin you open | 24h volume and price every 2 minutes |
| Saver | Busiest 30 markets, the coin you open | every 5 minutes |
| Full | Every market, every trade | every minute |

Live feeds use a lot of data, even in Smart mode. Watch **Data today** (top right) for ten minutes to learn your real rate, then set a **daily limit** in Settings. Reaching it switches to Saver. Minimising the window also switches to Saver after one minute.

Your history and settings are in `%APPDATA%\Crypto Volume Universe` and survive updates and uninstall.

## Developers
`npm install`, then `npm test`, `npm start` (desktop) or `npm run web` (browser). See `docs/`.
