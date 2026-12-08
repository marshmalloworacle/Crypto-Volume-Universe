# Data sources and definitions
Official public APIs only.

| | Instruments and 24h | Candles (volume) | Buy/sell side |
|---|---|---|---|
| Binance spot / USDT-M | exchangeInfo, ticker/24hr | klines, `@kline_1m` | taker-buy volume inside each candle |
| Bybit spot / linear | v5 instruments-info, tickers | v5 kline, `kline.1` | `publicTrade` side |
| OKX spot / swap | v5 instruments, tickers | v5 candles, `candle1m` (business socket) | `trades` side; contracts x ctVal x ctMult x price |

- **Volume** is quote-currency turnover. USDT and USD count as 1 US dollar; USDC uses the Binance USDC/USDT price.
- **1m, 5m, 15m, 1h** are rolling, built from 1-minute buckets; the oldest minute is pro-rated.
- **24h** is the exchange's own rolling ticker figure. **7d** is the last 168 complete hours.
- **Totals** come only from candles or tickers. Trades add side information, never volume, so nothing is counted twice.
- **Pressure** is shown for a market only when side data explains at least 60% of its volume.
- **Relative volume** = window volume / average of the same length over the previous 7 days (48+ hours required).
- **Change** compares with the previous window, only across markets that have both.
- **Acceleration** = last 5 minutes' pace / last hour's pace.
- **Asset identity**: base symbol with multiplier prefixes removed; a market whose price differs by more than 20% from the main one is kept separate.
