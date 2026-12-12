# Swapwick

Full-screen chart and DEX terminal for the **XRP Ledger (XRPL)** and **Xahau**. Live on-chain candles built from the order book and AMM, indicators, drawing tools, wallet PnL and Quick Swap. Trades are signed only with **Xaman**, either on the web or inside the Xaman xApp.

**Live:** [swapwick.com](https://swapwick.com/) · Free and open source (AGPL-3.0-or-later). Formerly called OpenCharts; some browser storage keys still use the `opencharts:` prefix.

Swapwick is independent and is not affiliated with XRPL Labs or Xaman.

## Features

### Markets and trading
- **Networks:** XRPL (public AMM and order-book JSON-RPC, default XRP/RLUSD) and Xahau (public order-book JSON-RPC, default XAH/EVR). Official nodes are tried first; the Swapwick Worker (`/dex/rpc/xrpl`, `/dex/rpc/xahau`) is the fallback.
- **Symbol search** lists XRPL and Xahau pairs only. Verified RWA (RLUSD) gets a blue badge; unverified tokens can show a red anti-scam banner that blocks Quick Swap until the risk is accepted.
- **Trade panel:** Buy/Sell, Limit/Market, with a live order book and Market Activity. Quick Swap builds one `OfferCreate`; Xaman signs it.
- **Portfolio and on-chain PnL:** bought, sold, average buy/sell, left, realized and unrealized PnL and ROI per token, plus best and worst share. Watch Wallet loads any r-address (or the public demo wallet) with buy/sell markers on the chart.
- **Watchlists:** several named lists with drag-and-drop ordering and collapsible sections; last price and change %, refreshed every 60 s while the tab is visible. Default list: XRP/RLUSD, PHNIX/XRP, SOLO/XRP, CORE/XRP, XPM/XRP.
- Prices refresh from the ledger on a timer. There is no exchange WebSocket feed.

### Charting
- **17 chart types:** candles, hollow candles, OHLC bars, Heikin Ashi, line, line with markers, step line, area, HLC area, baseline, columns, high-low, Renko, Kagi, Point & Figure, Line Break and Range.
- **Intervals** from 1m to 1M (quick buttons: 15m, 1h, 4h, 1D, 1W). Missing intervals are aggregated in `src/sources/aggregate.ts`. The chart opens on 1h.
- **Price scales:** logarithmic, percent, indexed to 100, inverted, auto. **Layouts:** 1, 2 or 4 charts. **Time zone:** local, New York or UTC.
- **Compare:** overlay other symbols in percent.
- **Themes:** Light, Dark, Dim, Swapwick. **Languages:** 14.
- Save or copy the chart as an image.

### Indicators
Unlimited and free, calculated in the app from public formulas: SMA, EMA, WMA, session and anchored VWAP (with ±1/2/3σ bands), Bollinger, RSI, MACD (with divergence marks), Stochastic, Stoch RSI, ATR, ADX/DMI, Ichimoku, Parabolic SAR, SuperTrend, OBV, Volume + MA, Volume Profile, Pivot Points, Keltner, Donchian, CCI, MFI, Williams %R, ROC, Momentum, Aroon, CMF, Auto Fib and Auto Trend. Moving Average of Indicator, higher-timeframe inputs and a simplified CVD/footprint (approximated from OHLCV, labelled as such) are included. Overlays sit on price; oscillators use resizable panes. The Indicators window has search, categories and favorites.

### Drawing tools
Grouped tool rail (cursor, lines, Fibonacci, patterns, forecasting/measurers, brush, text, shapes) with a draggable favorites bar, magnet snap to OHLC, a floating style bar and undo/redo. Fib retracement has 24 default levels and a settings dialog with "Save as default". Drawings are saved per network and pair, and can be exported or imported as JSON. Keyboard shortcuts: Alt+T trend line, Alt+H horizontal, Alt+V vertical, Alt+F Fib; Ctrl/Cmd+Z and Ctrl/Cmd+Y; Delete removes the selection; typing a letter opens symbol search and a number plus Enter changes the interval.

### Alerts
Price alerts (≥ / ≤), crosses of a trend or horizontal line, RSI crossing 70, 30 or a set level, and MACD crossing its signal. Sound and browser notifications (permission is requested only after you click). **Alerts work only while the tab is open.**

### Data, accounts and privacy
- **Local first:** drawings, watchlists, templates, alerts and settings stay in your browser (`localStorage`). *Settings → Export/Import data* makes a JSON backup; nothing is uploaded.
- **Templates:** save the current indicators and Fib/line defaults under a name and load them later.
- **Optional accounts** (GitHub, Google or email + password) sync drawings and settings through the Worker (D1 + KV), behind HttpOnly session cookies and PBKDF2 password hashes. Accounts are off until the operator follows [docs/ACCOUNTS-SETUP.md](docs/ACCOUNTS-SETUP.md).
- **PWA:** installable, with a service worker (network-first for HTML and `version.json`, cache-first for hashed assets). See [docs/ANDROID-BUILD.md](docs/ANDROID-BUILD.md) for an Android (Trusted Web Activity) wrapper.

## Architecture

- **Front end** (`src/`): vanilla TypeScript and Vite, built to `site/` with `base: './'` and published to GitHub Pages from `main` by `.github/workflows/pages.yml`. Data sources live under `src/sources/` behind a shared `DataSource` interface: `dex` (XRPL and Xahau) and `calc` (on-chart calculations). See [CONTRIBUTING.md](CONTRIBUTING.md).
- **Worker** (`worker/`, Cloudflare Workers with D1 and KV): `/dex/rpc/{xrpl,xahau}` RPC fallback, `/dex/gt` market data, `/dex/xahau/pairs` and `/dex/xrpl/tokens` pair lists, `/xaman/config`, `/visits`, feedback, and the optional `/auth/*` and `/sync` routes. See [worker/README.md](worker/README.md).
- **Xaman:** payloads are created for the selected network (XRPL or Xahau, `NetworkID 21337`). Setup and xApp notes: [docs/XAMAN-SETUP.md](docs/XAMAN-SETUP.md), [docs/XAMAN_XAPP.md](docs/XAMAN_XAPP.md).
- **AMM rank:** `.github/workflows/amm-rank.yml` refreshes the AMM ranking data every three hours.

### Dependencies

Runtime libraries are **vendored**; nothing loads from a CDN.

| Library | Version | License | Location |
| --- | --- | --- | --- |
| [Lightweight Charts](https://github.com/tradingview/lightweight-charts) | 5.3.0 | Apache 2.0 | `vendor/lightweight-charts@5.3.0/` |

`fancy-canvas` 2.1.0 (MIT) is bundled inside that file. Vite resolves the `lightweight-charts` import to the vendored copy (alias in `vite.config.ts`). License texts are in [THIRD_PARTY.md](THIRD_PARTY.md). Build-only tools (`vite`, `typescript`, `@playwright/test`, `wrangler`) are `devDependencies` and are not shipped.

## Getting started

```bash
npm install
npm run dev        # http://127.0.0.1:5173
npm run build      # type-check + production build into site/
npm run preview    # http://127.0.0.1:4173
```

### Tests

```bash
npm run test:unit      # unit tests (Node)
npm run worker:test    # Worker tests (Node)
npm run test:e2e       # Playwright; start `npm run preview` first
```

The e2e test opens XRP/RLUSD, draws a trend line and checks it survives a reload.

### Worker

```bash
npm run worker:dev
npm run worker:deploy   # needs OPENCHARTS_D1_ID and OPENCHARTS_KV_ID, see worker/README.md
```

## Roadmap

Charting, indicators, drawing tools, watchlists, alerts, XRPL/Xahau trading and Xaman signing are implemented. What remains is extra indicators and drawing tools; the checklist is in [STAN.md](STAN.md#roadmapa-narzędzia-rysowania).

## License

Swapwick is free software under the [GNU Affero General Public License v3.0 or later](LICENSE). If you run a modified version and make it available over a network, you must also make its complete corresponding source code available to its users under the same license. Third-party libraries in `vendor/` keep their own licenses; see [THIRD_PARTY.md](THIRD_PARTY.md).
