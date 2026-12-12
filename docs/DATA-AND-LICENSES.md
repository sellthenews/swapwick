# Data sources and licenses

Swapwick is AGPL-3.0-or-later. This note is a review of the data sources and libraries the site actually calls, what their terms allow, and what to change. It is not legal advice.

## Libraries

| Piece | License | Use here | Issue |
| --- | --- | --- | --- |
| This repository | AGPL-3.0-or-later | The site | Serving a modified copy over the network requires offering the corresponding source. The footer and Settings already link the GitHub repo. |
| lightweight-charts 5.3.0 | Apache-2.0 | Vendored chart | Compatible. Keep the attribution that is already in the footer and `THIRD_PARTY.md`. |
| fancy-canvas | MIT, bundled inside the standalone chart file | Not loaded separately | No extra notice required beyond `THIRD_PARTY.md`. |
| xumm 1.8.1 | MIT | Opens a Xaman sign request | Do not ship an API secret. See `docs/XAMAN-SETUP.md`. |

## Market data

| Source | What we use | Terms, in short | Recommendation |
| --- | --- | --- | --- |
| GeckoTerminal | DEX pool candles on many chains | Free public API with rate limits. Their terms allow display with attribution; they do not allow resale of the dataset. | Keep the Worker cache. Do not bulk-export pools. |
| XRPL and Xahau public JSON-RPC | Books, AMM, account lookups | The networks publish these methods for public use. | Account lookups already go through `ledgerRpc`, which tries the official node and then the Worker cache. That is the rate-limit path. No private key is sent. |
| CoinGecko | Attribution in the footer; optional demo key on the Worker | Their brand terms require the attribution that is already in the footer. The demo key is a secret. | Keep the footer credit. Never commit `COINGECKO_DEMO_KEY`. |
| Removed: Kraken, Binance, Coinbase, Bitstamp, Yahoo Finance, Finnhub, Stooq, US Treasury yields, `public/data/stocks` | Old CEX, stock and yield data | The app no longer calls these. The Worker routes `/v8/finance/*`, `/v1/finance/*`, `/api/stock-live`, `/treasury/yields` and `/quotes/xrp` were removed. | Do not put them back. |

## What was fixed in code

- The visit counter stores only an integer in Worker KV. It sets no cookie and keeps no per-browser id. The same IP is counted at most once every ten minutes, and that memory is inside the Worker, not the browser.
- Xaman’s API secret is not read, stored, or returned. Only the public API key is, and only so the official browser SDK can open a payload. See `docs/XAMAN-SETUP.md`.

## Still manual

- Redeploy the Worker so the retired Yahoo, stock, Treasury and quote routes disappear and `/visits` stays.
- Stock, ETF, forex, and CEX chart sources have been removed from the app. Do not add Yahoo, Stooq, Finnhub, or a CEX REST client back into `src/sources/`.
