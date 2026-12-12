// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Shared allow-lists and response headers.
 * Production CORS does not include localhost. A dev Worker may set
 * ALLOW_PREVIEW_ORIGINS=1.
 */

import { ledgerConnectSources } from '../src/config/ledger-nodes';

export const PRODUCTION_ORIGINS = new Set([
  'https://swapwick.com',
  'https://www.swapwick.com',
  'https://sellthenews.github.io',
]);

export const PREVIEW_ORIGINS = new Set([
  'http://127.0.0.1:4173',
  'http://localhost:4173',
  'http://127.0.0.1:5173',
  'http://localhost:5173',
  'http://127.0.0.1:8787',
  'http://localhost:8787',
]);

export const FIRST_PARTY_HOSTS = new Set(['swapwick.com', 'www.swapwick.com']);

export interface PreviewEnv {
  ALLOW_PREVIEW_ORIGINS?: string;
}

export function previewOriginsEnabled(env?: PreviewEnv): boolean {
  const flag = (env?.ALLOW_PREVIEW_ORIGINS ?? '').trim().toLowerCase();
  return flag === '1' || flag === 'true' || flag === 'yes';
}

export function originAllowed(origin: string | null, env?: PreviewEnv): boolean {
  if (!origin) return false;
  if (PRODUCTION_ORIGINS.has(origin)) return true;
  return previewOriginsEnabled(env) && PREVIEW_ORIGINS.has(origin);
}

export function isFirstPartyHost(hostname: string): boolean {
  return FIRST_PARTY_HOSTS.has(hostname);
}

export function isFirstPartyRequest(request: Request): boolean {
  return isFirstPartyHost(new URL(request.url).hostname);
}

/**
 * JSON API responses. No scripts, no embedding. frame-ancestors is set here
 * because these responses are produced by the Worker, not by GitHub Pages.
 */
export const API_CSP = "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

/**
 * Page CSP for a Worker in front of GitHub Pages, or a Cloudflare response
 * header rule. frame-ancestors is ignored when this policy is only a <meta> tag,
 * so it has to be a real HTTP header. script-src allows the small boot script
 * in index.html. connect-src lists the hosts the chart calls itself.
 */
export const PAGE_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "manifest-src 'self'",
  "worker-src 'self'",
  `connect-src 'self' https://opencharts-proxy.opencharts.workers.dev https://api.kraken.com wss://ws.kraken.com https://api.binance.com https://api.exchange.coinbase.com https://www.bitstamp.net https://api.coingecko.com https://api.geckoterminal.com ${ledgerConnectSources()} https://cdn.jsdelivr.net https://assets.coincap.io https://assets.parqet.com https://images.financialmodelingprep.com https://s1.xrplmeta.org https://abacus.jasoncameron.dev https://xumm.app https://*.xumm.app wss://xumm.app wss://*.xumm.app`,
].join('; ');

export function applyApiSecurityHeaders(headers: Headers): void {
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Content-Security-Policy', API_CSP);
}

export function applyPageSecurityHeaders(headers: Headers): void {
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Content-Security-Policy', PAGE_CSP);
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
}

/** swapwick.com/api/visits → /visits. workers.dev paths are left alone. */
export function unwrapSameOriginApi(request: Request): Request {
  const url = new URL(request.url);
  if (!isFirstPartyHost(url.hostname)) return request;
  if (url.pathname === '/api') url.pathname = '/';
  else if (url.pathname.startsWith('/api/')) url.pathname = url.pathname.slice('/api'.length);
  else return request;
  return new Request(url.toString(), request);
}
