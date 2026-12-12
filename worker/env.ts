// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/** Worker bindings and the small helpers shared by route modules. */

export interface Env {
  /** D1: API credit budget and feedback. */
  DB?: D1Database;
  /** KV (binding name kept from earlier versions): visit counter and feedback rate limits. */
  ACCOUNTS?: KVNamespace;
  /** Set to 1 only on a dev Worker so localhost preview origins pass CORS. Never on production. */
  ALLOW_PREVIEW_ORIGINS?: string;
  /** GitHub Pages origin fetched when this Worker also serves swapwick.com HTML. Empty keeps /api-only mode. */
  PAGES_ORIGIN?: string;
  /** CoinGecko Demo API key, stored as a Worker secret. Never commit or log it. */
  COINGECKO_DEMO_KEY?: string;
  /** Public Xaman (Xumm) API key, used as the OAuth2 client id in the browser. Never the API secret. */
  XAMAN_API_KEY?: string;
}

export interface RouteHelpers {
  origin: string | null;
  jsonError: (status: number, message: string, origin: string | null) => Response;
  applyCors: (headers: Headers, origin: string | null) => void;
}
