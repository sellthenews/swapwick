# Swapwick data proxy (Cloudflare Worker)

A narrow proxy for the XRPL and Xahau DEX. It is not an open proxy:

- DEX / GeckoTerminal: only `GET /dex/gt/…` on an allow-listed path
  (`/search/pools`, `/networks/{network}`, `/networks/{network}/trending_pools`,
  `/networks/{network}/pools/{address}`, and
  `/networks/{network}/pools/{address}/ohlcv/{minute|hour|day}`).
- DEX / ledgers: only `POST /dex/rpc/xrpl` and `POST /dex/rpc/xahau`, and only
  the read-only methods `amm_info`, `account_tx`, `book_offers`, `ledger`,
  `server_info`, and `account_info`. `submit`, `sign`, and any other method are
  rejected with 403. Upstream hosts come from `src/config/ledger-nodes.ts`
  (XRPL: xrplcluster, honeycluster, s2, s1; Xahau: xahau.network).
  `account_tx` uses only the full-history nodes.

Client cookies and headers are never forwarded. Production CORS allows
`https://swapwick.com`, `https://www.swapwick.com` and
`https://sellthenews.github.io` only. Localhost is allowed only when the Worker
var `ALLOW_PREVIEW_ORIGINS` is `1` (a dev Worker, never production). The
workers.dev host lists `Authorization` so a tab-scoped session fallback can
call it until `swapwick.com/api` is routed. Responses from `swapwick.com`
itself do not. Each client IP is limited to 240 requests per minute inside one
Worker isolate. Every API response also sends `X-Content-Type-Options: nosniff`,
`Referrer-Policy: no-referrer`, `X-Frame-Options: DENY` and a CSP of
`default-src 'none'; frame-ancestors 'none'`.

DEX pool data (`/dex/gt/…`) goes through this Worker first, and the browser only
falls back to the keyless public GeckoTerminal API if the Worker fails. Ledger
RPC still goes browser-first to the official nodes with this Worker as fallback.
A 404 from an older Worker is turned into a clear “proxy not updated yet” status.

## Shared cache and CoinGecko Demo key

- Optional secret `COINGECKO_DEMO_KEY` (`wrangler secret put COINGECKO_DEMO_KEY`;
  never in `wrangler.toml`, git, logs or chat). With it, a cache miss on
  `/dex/gt/…` is fetched from `https://api.coingecko.com/api/v3/onchain/…` with the
  `x-cg-demo-api-key` header. Without it, or on any CoinGecko error (401, 403, 429,
  5xx, budget exhausted), the Worker uses keyless GeckoTerminal. After a CoinGecko
  error it skips CoinGecko for 15 s to 60 min (per isolate), at most 4 CoinGecko calls run at once and 40 per minute, and fallbacks are marked with `X-Swapwick-Fallback`.
- Demo plan limit: CoinGecko Demo only returns the last 180 days of OHLCV. Pages older than
  175 days (`before_timestamp`) skip CoinGecko and go to keyless GeckoTerminal (no credit spent);
  a plan-limit 401 only falls back for that request and does not block the key.
- Credit guard: `worker/market.ts` counts every CoinGecko call per UTC day in D1
  (`api_budget`, created on first use; `migrations/0002_api_budget.sql` is optional).
  Hard stops: 300 per day and 9,000 per month (Demo plan is 10,000). Lists and search
  stop at 150 per day so charts keep priority. Without D1 an in-memory guard of 100
  per isolate per day is used.
- Cache API TTLs (seconds, shared by all users; stretched 2x at 50% and 4x at 80% of
  the daily budget, 2x when CoinGecko is not serving):
  OHLCV 1m 60 · 5m 60 (last bars) / 120 (full) · 15m 120 / 300 · 1h 300 / 600 ·
  4h 600 / 900 · 1D 600 / 1800; older pages (`before_timestamp`) 1 to 6 h;
  pool detail 120; pool lists 300; search 600.
  Ledger RPC reads: `server_info`/`ledger` 10, `amm_info`/`book_offers`/`account_info` 15,
  `account_tx` 60, requests pinned to a past ledger 3600. Errors are never cached.
- Browsers only reuse live data for 30 s (DEX) so polling stays fresh.
- Cache hits are not counted toward the 240 requests/min/IP limit.
- Responses carry `X-Swapwick-Cache: HIT|MISS` and `X-Swapwick-Upstream: coingecko|geckoterminal`.
- Data from CoinGecko must be credited: the site footer links to coingecko.com.

Changes in this Worker are not live until the owner deploys them with wrangler.

Do not put `account_id` or secrets in `wrangler.toml`.

## Local tests

From the repository root (no Cloudflare account required):

```bash
npm install
npm run worker:test
```

Optional live listen (also does not require `wrangler login` when used with
`--local`):

```bash
npm run worker:dev
# DEX:    curl -X POST http://127.0.0.1:8787/dex/rpc/xrpl \
#            -H 'Content-Type: application/json' \
#            -d '{"method":"amm_info","params":[{"amm_account":"rhWTXC2m2gGGA9WozUaoMm6kLAVPb1tcS3"}]}'
```

## Deploy (needs the operator's Cloudflare login)

This cannot be done from a machine that is not logged in to the Swapwick
Cloudflare account. After `wrangler login` on the operator's machine:

```bash
export OPENCHARTS_D1_ID="…"   # D1 database_id for opencharts-accounts
export OPENCHARTS_KV_ID="…"   # KV namespace id bound as ACCOUNTS
npm run worker:deploy
```

`worker/wrangler.toml` stores those ids as `$OPENCHARTS_D1_ID` and `$OPENCHARTS_KV_ID`.
`npm run worker:deploy` writes a gitignored config and deploys that. A direct
`wrangler deploy` of the committed file is rejected, so a deploy cannot drop
the D1 and KV bindings by accident. Copy the ids from the Cloudflare dashboard.
Do not commit them.

Confirm the script name is still `opencharts-proxy` (see `wrangler.toml`).
The public URL stays `https://opencharts-proxy.opencharts.workers.dev`
(account workers.dev subdomain `opencharts`). The app default in `src/config.ts`
already points at this URL, so no frontend rebuild is required after a
same-name deploy. You do not need to set or commit `account_id`; Wrangler
fills it on the logged-in machine.

After deploy, a previously 404 `/dex/gt/…` or `/dex/rpc/…` path should return
the upstream JSON (or a 403 for a disallowed method), and the DEX chart will
use the proxy when a direct official request fails.

## No accounts

The Worker has no sign-in, sessions or drawing sync. D1 (`DB`) stores the API credit budget and feedback; KV (`ACCOUNTS`, name kept from earlier versions) stores the visit counter and feedback rate limits. The old `users` table from migration `0001_users.sql` is unused and can be dropped by the operator.

## Token prices (`/dex/xrpl/prices`, `/dex/xahau/prices`)

`GET /dex/xrpl/prices?t=CUR:rIssuer,CUR:rIssuer` (and the same for `/dex/xahau/prices`; up to 100 tokens; `CUR` is the 3-character or
40-hex code exactly as on the ledger) returns `{ updatedAt, prices, skipped, source }`. Prices are in the native asset (XRP or XAH) per token:

1. order book mid against the native asset,
2. on XRPL only, the AMM spot price (Xahau has no AMM),
3. a route through a bridge token when there is no direct market: RLUSD on XRPL, EVR on Xahau (token/bridge x bridge/native).

`null` means no direct or bridged market; the browser may still try pathfinding for it. Tokens in `skipped` were not looked at (budget or node
trouble), so the client prices them itself.

- `source: "snapshot"`: answered from the KV snapshot written by the cron (no upstream calls).
- `source: "live"` or `"mixed"`: some or all tokens were priced on the spot (shared Cache API for 30 s).
- Every asked token is remembered in KV (`prices:<net>:seen`, 7 days, written at most every 6 h per token).
- A cron (`[triggers]` in `wrangler.toml`, every minute) prices up to 90 remembered tokens per network and stores `prices:<net>:snapshot`.
  A snapshot older than 3 minutes is ignored.

Needs the Workers Paid plan: one cron run makes several hundred upstream calls, and the Free plan stops at about 50 per invocation.

Cost cap: only the live path (tokens not in the snapshot) is counted, per day (20,000) and per month (400,000), in the same D1 `api_budget` table
(`prices:` rows). Past the cap the route answers from the snapshot and lists the rest in `skipped`; the browser prices those itself.
Requests and KV reads are bounded by the Cloudflare rate limit rule and a billing alert, not by this counter.
