// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors
//
// App HTML is served from cache first and refreshed in the background; version.json is always fetched fresh, so a new GitHub Pages deploy
// reaches users. Cache-first only for hashed /assets/ files (content-hashed
// by Vite, safe to keep). Cross-origin market-data requests are never
// intercepted. Scope is "./" so this works at root and subpaths.

const CACHE_ASSETS = 'opencharts-assets-v110';
const CACHE_PAGES = 'opencharts-pages-v110';

// Filled at build time with the shell the trade form needs. Empty in dev.
const PRECACHE = [];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    if (!PRECACHE.length) return;
    const pages = await caches.open(CACHE_PAGES);
    const assets = await caches.open(CACHE_ASSETS);
    const docs = PRECACHE.filter((path) => !path.includes('/assets/'));
    const files = PRECACHE.filter((path) => path.includes('/assets/'));
    if (docs.length) await pages.addAll(docs);
    if (files.length) await assets.addAll(files);
  })());
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([CACHE_ASSETS, CACHE_PAGES]);
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith('opencharts-') && !keep.has(key))
          .map((key) => caches.delete(key)),
      );
    })(),
  );
});

function isHashedAsset(url) {
  return /\/assets\/[^/]+-[A-Za-z0-9_-]{6,}\.[a-z0-9]+$/i.test(url.pathname);
}

function isAppNavigation(url) {
  const scopePath = new URL(self.registration.scope).pathname;
  return url.pathname === scopePath || url.pathname === scopePath + 'index.html';
}

function isAlwaysFresh(url) {
  return /\/(version\.json|sw\.js|manifest\.webmanifest|amm-rank\.json|token-snapshot\.json|book-snapshot\.json)$/i.test(url.pathname);
}

function isSupportPage(url) {
  return /\/support\/?$/i.test(url.pathname) || /\/support\/index\.html$/i.test(url.pathname);
}

function supportUnavailable(status) {
  return new Response('Support page is unavailable.', {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

// Navigation requests are redirect:manual. /support answers 301 to /support/,
// and returning that opaqueredirect response leaves the WebView loading forever.
// A separate GET follows the redirect and must never be swapped for the app shell.
async function supportNavigation(request) {
  const cache = await caches.open(CACHE_PAGES);
  const timer = new AbortController();
  const timeout = setTimeout(() => timer.abort(), 8000);
  try {
    const fresh = await fetch(new Request(request.url, {
      method: 'GET',
      redirect: 'follow',
      credentials: 'same-origin',
      cache: 'no-store',
    }), { signal: timer.signal });
    if (fresh.type === 'opaqueredirect' || fresh.status === 0 || !fresh.ok) {
      throw new Error('support redirect');
    }
    // A followed 301 stays flagged as redirected. Handing that response to a
    // navigation (redirect:manual) fails the load. Copy it into a plain 200.
    const headers = new Headers(fresh.headers);
    headers.delete('location');
    const clean = new Response(await fresh.arrayBuffer(), {
      status: fresh.status,
      statusText: fresh.statusText,
      headers,
    });
    try { await cache.put(request.url, clean.clone()); } catch { /* ignore a cache miss on the way out */ }
    return clean;
  } catch {
    const cached = await cache.match(request.url);
    return cached || supportUnavailable(504);
  } finally {
    clearTimeout(timeout);
  }
}

async function networkFirst(request, cacheName) {
  try {
    const fresh = await fetch(request);
    if (fresh.ok) {
      const cache = await caches.open(cacheName);
      cache.put(request, fresh.clone());
    }
    return fresh;
  } catch (err) {
    const cached = await caches.match(request);
    if (cached) return cached;
    if (request.mode === 'navigate' && !isSupportPage(new URL(request.url))) {
      const scope = self.registration.scope;
      const fallback =
        (await caches.match(new URL('./', scope))) ||
        (await caches.match(new URL('./index.html', scope)));
      if (fallback) return fallback;
    }
    throw err;
  }
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const fresh = await fetch(request);
  if (fresh.ok) {
    const cache = await caches.open(CACHE_ASSETS);
    cache.put(request, fresh.clone());
  }
  return fresh;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/cdn-cgi/')) return;

  if (request.mode === 'navigate' && isSupportPage(url)) {
    event.respondWith(supportNavigation(request));
    return;
  }

  if (isAlwaysFresh(url)) {
    event.respondWith(fetch(request).catch(() => caches.match(request).then((r) => r || fetch(request))));
    return;
  }

  // Only the app itself gets the cached shell. Other pages (privacy.html, terms.html)
  // are real documents: serving the shell for them opened the chart, and storing
  // them as the shell would replace the app with a legal page.
  if (request.mode === 'navigate' && !isAppNavigation(url)) {
    event.respondWith(fetch(request).catch(() => caches.match(request).then((r) => r || Response.error())));
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_PAGES);
      const cached = (await cache.match('./index.html')) || (await cache.match('./'));
      const fresh = fetch(request).then((res) => {
        if (res.ok) cache.put('./index.html', res.clone());
        return res;
      }).catch(() => cached);
      return cached || fresh;
    })());
    return;
  }

  if (isHashedAsset(url)) {
    event.respondWith(cacheFirst(request));
    return;
  }

  event.respondWith(networkFirst(request, CACHE_PAGES));
});
