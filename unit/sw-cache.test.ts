// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const swSource = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const ORIGIN = 'https://preview.example.com';

type Handler = (event: any) => void;

function keyOf(req: any): string {
  const raw = typeof req === 'string' ? req : req.url;
  return new URL(raw, ORIGIN + '/').href;
}

class FakeCache {
  store = new Map<string, Response>();
  async match(req: any) {
    const hit = this.store.get(keyOf(req));
    return hit ? hit.clone() : undefined;
  }
  async put(req: any, res: Response) {
    this.store.set(keyOf(req), res.clone());
  }
  async delete(req: any) {
    return this.store.delete(keyOf(req));
  }
  async addAll() {}
}

function html(body = '<!doctype html><html></html>', status = 200) {
  return new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}
function js(body = 'export const a = 1;') {
  return new Response(body, { status: 200, headers: { 'Content-Type': 'application/javascript' } });
}
function isHtmlType(res: Response) {
  return /^\s*text\/html/i.test(res.headers.get('content-type') || '');
}

function setup(fetchImpl: (req: any, init?: any) => Promise<Response>, initial: Record<string, Record<string, Response>> = {}) {
  const listeners = new Map<string, Handler>();
  const cachesMap = new Map<string, FakeCache>();
  for (const [name, entries] of Object.entries(initial)) {
    const c = new FakeCache();
    for (const [k, v] of Object.entries(entries)) c.store.set(keyOf(k), v);
    cachesMap.set(name, c);
  }
  const state = { claimed: 0, fetchCalls: [] as { url: string; init: any }[] };
  const caches = {
    async open(name: string) {
      if (!cachesMap.has(name)) cachesMap.set(name, new FakeCache());
      return cachesMap.get(name)!;
    },
    async keys() {
      return [...cachesMap.keys()];
    },
    async delete(name: string) {
      return cachesMap.delete(name);
    },
    async match(req: any) {
      for (const c of cachesMap.values()) {
        const hit = await c.match(req);
        if (hit) return hit;
      }
      return undefined;
    },
  };
  const self: any = {
    location: new URL(ORIGIN + '/sw.js'),
    registration: { scope: ORIGIN + '/' },
    addEventListener: (type: string, fn: Handler) => listeners.set(type, fn),
    skipWaiting: () => {},
    clients: { claim: async () => { state.claimed += 1; } },
  };
  const fetchFn = async (req: any, init?: any) => {
    state.fetchCalls.push({ url: keyOf(req), init });
    return fetchImpl(req, init);
  };
  const ctx = vm.createContext({
    self, caches, fetch: fetchFn, Response, Request, Headers, URL, AbortController, setTimeout, clearTimeout, console,
  });
  vm.runInContext(swSource, ctx);

  async function lifecycle(type: 'install' | 'activate') {
    const pending: Promise<any>[] = [];
    listeners.get(type)!({ waitUntil: (p: Promise<any>) => pending.push(p) });
    await Promise.all(pending);
  }
  async function dispatch(request: any): Promise<Response | null> {
    let responded: Promise<Response> | null = null;
    listeners.get('fetch')!({ request, respondWith: (p: Promise<Response>) => { responded = Promise.resolve(p); }, waitUntil: () => {} });
    return responded ? await responded : null;
  }
  return { state, cachesMap, lifecycle, dispatch };
}

function nav(path = '/') {
  return { url: ORIGIN + path, method: 'GET', mode: 'navigate' };
}
function asset(path: string) {
  return new Request(ORIGIN + path, { method: 'GET' });
}

test('service worker uses cache version v111 and no v110 remains', () => {
  assert.match(swSource, /const CACHE_ASSETS = 'opencharts-assets-v111';/);
  assert.match(swSource, /const CACHE_PAGES = 'opencharts-pages-v111';/);
  assert.doesNotMatch(swSource, /v110/);
});

test('activate deletes old opencharts caches and claims open clients', async () => {
  const env = setup(async () => html(), {
    'opencharts-assets-v110': {},
    'opencharts-pages-v110': {},
    'opencharts-assets-v111': {},
    'other-cache': {},
  });
  await env.lifecycle('activate');
  assert.deepEqual([...env.cachesMap.keys()].sort(), ['opencharts-assets-v111', 'other-cache']);
  assert.equal(env.state.claimed, 1);
});

test('app navigation is network-first: fresh index.html wins over a cached stale shell', async () => {
  const env = setup(async () => html('<html>NEW</html>'), {
    'opencharts-pages-v111': { './index.html': html('<html>OLD</html>') },
  });
  const res = await env.dispatch(nav('/?xapp=1&xAppStyle=LIGHT'));
  assert.equal(await res!.text(), '<html>NEW</html>');
  assert.equal(env.state.fetchCalls.length, 1);
  assert.equal(env.state.fetchCalls[0].init?.cache, 'no-store');
  const stored = env.cachesMap.get('opencharts-pages-v111')!.store.get(ORIGIN + '/index.html')!;
  assert.equal(await stored.text(), '<html>NEW</html>');
});

test('app navigation falls back to the cached shell only when the network fails', async () => {
  const env = setup(async () => { throw new TypeError('offline'); }, {
    'opencharts-pages-v111': { './index.html': html('<html>CACHED</html>') },
  });
  const res = await env.dispatch(nav('/'));
  assert.equal(await res!.text(), '<html>CACHED</html>');
});

test('app navigation does not store a non-HTML response as the shell', async () => {
  const env = setup(async () => js(), {
    'opencharts-pages-v111': { './index.html': html('<html>OLD</html>') },
  });
  await env.dispatch(nav('/'));
  const stored = env.cachesMap.get('opencharts-pages-v111')!.store.get(ORIGIN + '/index.html')!;
  assert.equal(await stored.text(), '<html>OLD</html>');
});

test('legal pages are not served by the app shell handler', async () => {
  const env = setup(async () => html('<html>PRIVACY</html>'), {
    'opencharts-pages-v111': { './index.html': html('<html>APP</html>') },
  });
  const res = await env.dispatch(nav('/privacy.html'));
  assert.equal(await res!.text(), '<html>PRIVACY</html>');
});

for (const ext of ['js', 'css']) {
  test(`hashed .${ext} asset: SPA fallback text/html is not cached and returns 404`, async () => {
    const path = `/assets/index-abc123.${ext}`;
    const env = setup(async () => html());
    const res = await env.dispatch(asset(path));
    assert.equal(res!.status, 404);
    assert.ok(!isHtmlType(res!));
    const stored = env.cachesMap.get('opencharts-assets-v111')?.store.get(ORIGIN + path);
    assert.equal(stored, undefined);
  });

  test(`hashed .${ext} asset: a poisoned cached text/html entry is dropped and fetched fresh`, async () => {
    const path = `/assets/index-def456.${ext}`;
    const env = setup(async () => (ext === 'css'
      ? new Response('body{}', { status: 200, headers: { 'Content-Type': 'text/css' } })
      : js('export const fresh = 1;')), {
      'opencharts-assets-v111': { [path]: html() },
    });
    const res = await env.dispatch(asset(path));
    assert.equal(res!.status, 200);
    assert.ok(!isHtmlType(res!));
    assert.equal(env.state.fetchCalls.length, 1);
    const stored = env.cachesMap.get('opencharts-assets-v111')!.store.get(ORIGIN + path)!;
    assert.ok(!isHtmlType(stored));
  });
}

test('hashed asset: a valid cached file is served without a network request', async () => {
  const path = '/assets/index-good99.js';
  const env = setup(async () => { throw new Error('should not fetch'); }, {
    'opencharts-assets-v111': { [path]: js('export const cached = 1;') },
  });
  const res = await env.dispatch(asset(path));
  assert.equal(await res!.text(), 'export const cached = 1;');
  assert.equal(env.state.fetchCalls.length, 0);
});

test('hashed asset: a real JS response is cached', async () => {
  const path = '/assets/index-real77.js';
  const env = setup(async () => js('export const real = 1;'));
  const res = await env.dispatch(asset(path));
  assert.equal(res!.status, 200);
  const stored = env.cachesMap.get('opencharts-assets-v111')!.store.get(ORIGIN + path)!;
  assert.equal(await stored.text(), 'export const real = 1;');
});
