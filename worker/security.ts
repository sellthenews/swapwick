// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Shared allow-lists and response headers.
 * Production CORS does not include localhost. A dev Worker may set
 * ALLOW_PREVIEW_ORIGINS=1. OAuth may only send the browser back to the
 * addresses below, even when APP_ORIGIN is missing or wrong.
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

/** Callback registered on the GitHub and Google apps. Do not change it from the request host. */
export const REGISTERED_OAUTH_ORIGIN = 'https://opencharts-proxy.opencharts.workers.dev';

const APP_RETURNS = new Set([
  'https://swapwick.com/',
  'https://www.swapwick.com/',
  'https://sellthenews.github.io/opencharts/',
]);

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

/** Accept only the three site roots. Anything else, including a lookalike host, is dropped. */
export function normalizeAppReturn(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.username || url.password || url.origin !== url.origin.toLowerCase()) return null;
  const path = url.pathname.replace(/\/+$/, '') || '/';
  if (url.origin === 'https://swapwick.com' && path === '/') return 'https://swapwick.com/';
  if (url.origin === 'https://www.swapwick.com' && path === '/') return 'https://www.swapwick.com/';
  if (url.origin === 'https://sellthenews.github.io' && path === '/opencharts') return 'https://sellthenews.github.io/opencharts/';
  return null;
}

export function allowedAppReturns(): readonly string[] {
  return [...APP_RETURNS];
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
  "form-action 'self' https://github.com https://accounts.google.com",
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

/** swapwick.com/api/auth/me → /auth/me. workers.dev paths are left alone. */
export function unwrapSameOriginApi(request: Request): Request {
  const url = new URL(request.url);
  if (!isFirstPartyHost(url.hostname)) return request;
  if (url.pathname === '/api') url.pathname = '/';
  else if (url.pathname.startsWith('/api/')) url.pathname = url.pathname.slice('/api'.length);
  else return request;
  return new Request(url.toString(), request);
}
