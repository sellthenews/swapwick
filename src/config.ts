// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/** Shown in the Stocks search and on the chart when the Worker URL is empty. */
export const STOCKS_PROXY_UNCONFIGURED = 'Stock data proxy not configured yet';

/**
 * Origin of the Swapwick proxy Worker, without a trailing slash.
 * Override at build time with `VITE_STOCKS_PROXY`. Tests may set
 * `opencharts:stocks-proxy` in localStorage (`off` clears it for the unconfigured-message test).
 */
const FALLBACK_PROXY = 'https://opencharts-proxy.opencharts.workers.dev';
const SAME_ORIGIN_FLAG = 'swapwick-api-same';

const envProxy =
  typeof import.meta.env === 'object' &&
  import.meta.env &&
  typeof import.meta.env.VITE_STOCKS_PROXY === 'string'
    ? import.meta.env.VITE_STOCKS_PROXY.trim()
    : '';

export const STOCKS_PROXY_DEFAULT = (envProxy || FALLBACK_PROXY).replace(/\/$/, '');

function pageHostname(): string {
  try {
    return typeof location === 'undefined' ? '' : location.hostname;
  } catch {
    return '';
  }
}

/** Same-site API (`https://swapwick.com/api`) once the Cloudflare route answers JSON. */
export function sameOriginApiBase(): string | null {
  const host = pageHostname();
  if (host !== 'swapwick.com' && host !== 'www.swapwick.com') return null;
  return `${location.origin}/api`;
}

let resolvedBase: string | null = null;

function storedOverride(): string | null {
  try {
    const raw = localStorage.getItem('opencharts:stocks-proxy');
    if (raw !== null) {
      const value = raw.trim();
      if (!value || value === 'off' || value === '-') return '';
      return value.replace(/\/$/, '');
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function getStocksProxyUrl(): string {
  const override = storedOverride();
  if (override !== null) return override;
  if (resolvedBase) return resolvedBase;
  try {
    if (sessionStorage.getItem(SAME_ORIGIN_FLAG) === '1') {
      const same = sameOriginApiBase();
      if (same) return same;
    }
  } catch {
    /* ignore */
  }
  return STOCKS_PROXY_DEFAULT;
}

/**
 * On swapwick.com, use `/api` when that path is the Worker (JSON). Until the
 * Cloudflare route exists, keep the workers.dev host so charts and sign-in
 * keep working.
 */
export async function prepareApiBase(): Promise<void> {
  const override = storedOverride();
  if (override !== null) {
    resolvedBase = override;
    return;
  }
  const same = sameOriginApiBase();
  if (!same) {
    resolvedBase = STOCKS_PROXY_DEFAULT;
    return;
  }
  try {
    const res = await fetch(`${same}/xaman/config`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(2500),
    });
    const type = res.headers.get('content-type') ?? '';
    if (/json/i.test(type)) {
      resolvedBase = same;
      try {
        sessionStorage.setItem(SAME_ORIGIN_FLAG, '1');
      } catch {
        /* ignore */
      }
      return;
    }
  } catch {
    /* the /api route is not in front of the site yet */
  }
  resolvedBase = STOCKS_PROXY_DEFAULT;
  try {
    sessionStorage.removeItem(SAME_ORIGIN_FLAG);
  } catch {
    /* ignore */
  }
}
