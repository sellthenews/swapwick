// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleRequest, resetRateLimit } from './index.ts';
import type { Env } from './env.ts';

const PAGES = 'https://sellthenews.github.io';
const OTHER = 'https://evil.example';

function req(path: string, init: RequestInit & { origin?: string } = {}): Request {
  const headers = new Headers(init.headers);
  if (init.origin) headers.set('Origin', init.origin);
  if (init.headers && 'Cookie' in (init.headers as Record<string, string>)) {
    /* already set */
  }
  return new Request(`https://opencharts-proxy.workers.dev${path}`, { method: init.method ?? 'GET', headers });
}

test('OPTIONS from the Pages origin gets CORS, other origins do not', async () => {
  const ok = await handleRequest(req('/v8/finance/chart/AAPL', { method: 'OPTIONS', origin: PAGES }));
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), PAGES);
  assert.equal(ok.headers.get('Access-Control-Allow-Methods'), 'GET, POST, PUT, OPTIONS');
  assert.equal(ok.headers.get('Access-Control-Allow-Credentials'), 'true');

  const custom = await handleRequest(req('/v8/finance/chart/AAPL', { method: 'OPTIONS', origin: 'https://swapwick.com' }));
  assert.equal(custom.status, 204);
  assert.equal(custom.headers.get('Access-Control-Allow-Origin'), 'https://swapwick.com');

  const local = await handleRequest(req('/v8/finance/chart/AAPL', { method: 'OPTIONS', origin: 'http://127.0.0.1:4173' }));
  assert.equal(local.status, 204);
  assert.equal(local.headers.get('Access-Control-Allow-Origin'), null);
  assert.match(ok.headers.get('Access-Control-Allow-Headers') ?? '', /Authorization/);
  assert.equal(ok.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.match(ok.headers.get('Content-Security-Policy') ?? '', /frame-ancestors 'none'/);

  const preview = await handleRequest(req('/v8/finance/chart/AAPL', { method: 'OPTIONS', origin: 'http://127.0.0.1:4173' }), {}, { ALLOW_PREVIEW_ORIGINS: '1' } as Env);
  assert.equal(preview.headers.get('Access-Control-Allow-Origin'), 'http://127.0.0.1:4173');

  const sameSite = await handleRequest(
    new Request('https://swapwick.com/api/v8/finance/chart/AAPL', { method: 'OPTIONS', headers: { Origin: 'https://swapwick.com' } }),
  );
  assert.equal(sameSite.headers.get('Access-Control-Allow-Headers'), 'Content-Type');
  assert.equal(sameSite.headers.get('Referrer-Policy'), 'no-referrer');

  const denied = await handleRequest(req('/v8/finance/chart/AAPL', { method: 'OPTIONS', origin: OTHER }));
  assert.equal(denied.status, 204);
  assert.equal(denied.headers.get('Access-Control-Allow-Origin'), null);
});

test('non-GET and unknown paths are rejected, and the retired Yahoo, stock, quote and account routes are gone', async () => {
  assert.equal((await handleRequest(req('/xaman/config', { method: 'POST', origin: PAGES }))).status, 405);
  assert.equal((await handleRequest(req('/xaman/config', { method: 'PUT' }))).status, 405);
  assert.equal((await handleRequest(req('/open?url=https://example.com'))).status, 404);
  for (const gone of [
    '/v8/finance/chart/AAPL?interval=1d&range=1y',
    '/v1/finance/search?q=AAPL',
    '/api/stock-live?symbol=AAPL&region=USA&interval=1D&prepost=0',
    '/treasury/yields',
    '/quotes/xrp',
    '/auth/me',
    '/auth/login',
    '/auth/github',
    '/auth/count',
    '/sync',
  ]) {
    assert.equal((await handleRequest(req(gone, { origin: PAGES }))).status, 404, gone);
  }
});

test('a burst from one IP is rate limited', async () => {
  resetRateLimit();
  const burst = () => {
    const headers = new Headers({ Origin: PAGES, 'CF-Connecting-IP': '203.0.113.9' });
    return new Request('https://opencharts-proxy.workers.dev/xaman/config', { headers });
  };
  for (let i = 0; i < 240; i++) {
    const res = await handleRequest(burst());
    assert.equal(res.status, 200);
  }
  const blocked = await handleRequest(burst());
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get('Access-Control-Allow-Origin'), PAGES);
  assert.equal(blocked.headers.get('Retry-After'), '60');
});

test('DEX GeckoTerminal paths are allow-listed and cookies are not forwarded', async () => {
  let forwarded: { url?: string; headers?: Headers; method?: string } = {};
  const runtime = {
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      forwarded = { url: String(input), headers: new Headers(init?.headers), method: init?.method ?? 'GET' };
      return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  };
  const ok = await handleRequest(
    new Request('https://opencharts-proxy.workers.dev/dex/gt/networks/eth/pools/0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640/ohlcv/hour?aggregate=1&limit=10&currency=token', {
      headers: { Origin: PAGES, Cookie: 'session=secret' },
    }),
    runtime,
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), PAGES);
  assert.ok(forwarded.url?.startsWith('https://api.geckoterminal.com/api/v2/networks/eth/pools/'));
  assert.equal(forwarded.headers?.get('Cookie'), null);
  assert.equal(forwarded.headers?.get('Authorization'), null);

  assert.equal((await handleRequest(req('/dex/gt/networks/ETH/pools'), runtime)).status, 404);
  assert.equal((await handleRequest(req('/dex/gt/../admin'), runtime)).status, 404);
  assert.equal((await handleRequest(req('/dex/gt/networks/eth/pools/0xabc/ohlcv/week'), runtime)).status, 404);
  assert.equal((await handleRequest(req('/dex/gt/networks/eth/pools?foo=1'), runtime)).status, 403);
});

test('ledger RPC proxy only allows official read methods and official hosts', async () => {
  let forwarded: { url?: string; body?: string; headers?: Headers } = {};
  const runtime = {
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      forwarded = { url: String(input), body: String(init?.body ?? ''), headers: new Headers(init?.headers) };
      return new Response(JSON.stringify({ result: { status: 'success', info: { network_id: 0 } } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  };
  const ok = await handleRequest(
    new Request('https://opencharts-proxy.workers.dev/dex/rpc/xrpl', {
      method: 'POST',
      headers: { Origin: PAGES, 'Content-Type': 'application/json', Cookie: 'session=secret' },
      body: JSON.stringify({ method: 'amm_info', params: [{ amm_account: 'rhWTXC2m2gGGA9WozUaoMm6kLAVPb1tcS3' }] }),
    }),
    runtime,
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), PAGES);
  assert.equal(forwarded.url, 'https://xrplcluster.com/');
  assert.equal(forwarded.headers?.get('Cookie'), null);
  assert.match(forwarded.body ?? '', /amm_info/);

  const submit = await handleRequest(
    new Request('https://opencharts-proxy.workers.dev/dex/rpc/xrpl', {
      method: 'POST',
      headers: { Origin: PAGES, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'submit', params: [{ tx_blob: 'abc' }] }),
    }),
    runtime,
  );
  assert.equal(submit.status, 403);

  const xahau = await handleRequest(
    new Request('https://opencharts-proxy.workers.dev/dex/rpc/xahau', {
      method: 'POST',
      headers: { Origin: PAGES, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'book_offers', params: [{}] }),
    }),
    runtime,
  );
  assert.equal(xahau.status, 200);
  assert.equal(forwarded.url, 'https://xahau.network/');
});

test('identical concurrent ledger RPC calls each return 200', async () => {
  resetRateLimit();
  let calls = 0;
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const runtime = {
    fetch: async () => {
      calls += 1;
      await gate;
      return new Response(JSON.stringify({ result: { status: 'success', ledger_index: 1 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  };
  const post = () =>
    new Request('https://opencharts-proxy.workers.dev/dex/rpc/xrpl', {
      method: 'POST',
      headers: { Origin: PAGES, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'ledger', params: [{ ledger_index: 'validated' }] }),
    });
  const pending = Promise.all([handleRequest(post(), runtime), handleRequest(post(), runtime), handleRequest(post(), runtime)]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  release();
  const results = await pending;
  assert.equal(calls, 1);
  for (const res of results) {
    assert.equal(res.status, 200);
    const body = (await res.json()) as { result?: { status?: string; ledger_index?: number } };
    assert.equal(body.result?.status, 'success');
    assert.equal(body.result?.ledger_index, 1);
  }
});

test('ledger RPC fails over on 418, 429, 403 and a busy JSON body', async () => {
  resetRateLimit();
  const urls: string[] = [];
  let mode: 'mixed' | 'json' | 'all' = 'mixed';
  const runtime = {
    fetch: async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      const json = (error: string) =>
        new Response(JSON.stringify({ result: { status: 'error', error } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (mode === 'all') return new Response('usage exceeded', { status: 418, headers: { 'Content-Type': 'text/plain' } });
      if (mode === 'json') {
        if (url.includes('xrplcluster.com')) return json('slowDown');
        if (url.includes('xrpl.ws')) return json('noNetwork');
        return new Response(JSON.stringify({ result: { status: 'success', info: { server_state: 'full' } } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('xrplcluster.com')) return new Response('usage exceeded', { status: 418, headers: { 'Content-Type': 'text/plain' } });
      if (url.includes('xrpl.ws')) return json('tooBusy');
      if (url.includes('honeycluster.io')) return new Response('slow', { status: 429 });
      if (url.includes('s2.ripple.com')) return new Response('forbidden', { status: 403 });
      return new Response(JSON.stringify({ result: { status: 'success', info: { server_state: 'full' } } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  };
  const post = () =>
    new Request('https://opencharts-proxy.workers.dev/dex/rpc/xrpl', {
      method: 'POST',
      headers: { Origin: PAGES, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'server_info', params: [{}] }),
    });
  const ok = await handleRequest(post(), runtime);
  assert.equal(ok.status, 200);
  const body = (await ok.json()) as { result?: { status?: string; info?: { server_state?: string } } };
  assert.equal(body.result?.status, 'success');
  assert.equal(body.result?.info?.server_state, 'full');
  assert.deepEqual(
    urls.map((url) => new URL(url).host),
    ['xrplcluster.com', 'xrpl.ws', 'honeycluster.io', 's2.ripple.com:51234', 's1.ripple.com:51234'],
  );

  urls.length = 0;
  mode = 'json';
  const afterJson = await handleRequest(post(), runtime);
  assert.equal(afterJson.status, 200);
  assert.deepEqual(urls.map((url) => new URL(url).host).slice(0, 3), ['xrplcluster.com', 'xrpl.ws', 'honeycluster.io']);

  urls.length = 0;
  mode = 'all';
  const limited = await handleRequest(post(), runtime);
  assert.equal(limited.status, 418);
  assert.equal(await limited.text(), 'usage exceeded');
  assert.deepEqual(
    urls.map((url) => new URL(url).host),
    ['xrplcluster.com', 'xrpl.ws', 'honeycluster.io', 's2.ripple.com:51234', 's1.ripple.com:51234'],
  );
});

class MemoryKV {
  private data = new Map<string, string>();
  async get(key: string): Promise<string | null> {
    return this.data.get(key) ?? null;
  }
  async put(key: string, value: string, _opts?: { expirationTtl?: number }): Promise<void> {
    this.data.set(key, value);
  }
  async delete(key: string): Promise<void> {
    this.data.delete(key);
  }
}

interface FeedbackRec {
  id: string;
  created_at: number;
  category: string;
  message: string;
  contact: string | null;
}

class MemoryD1 {
  feedback: FeedbackRec[] = [];
  prepare(sql: string) {
    const db = this;
    const bound: unknown[] = [];
    const stmt = {
      bind(...args: unknown[]) {
        bound.splice(0, bound.length, ...args);
        return stmt;
      },
      async first<T>(): Promise<T | null> {
        const rows = db.query(sql, bound);
        return (rows[0] as T) ?? null;
      },
      async run() {
        db.query(sql, bound);
        return { success: true };
      },
    };
    return stmt;
  }
  query(sql: string, bound: unknown[]): unknown[] {
    const s = sql.replace(/\s+/g, ' ').trim();
    if (s.startsWith('CREATE TABLE') || s.startsWith('CREATE INDEX')) return [];
    if (s.startsWith('INSERT INTO feedback')) {
      this.feedback.push({
        id: String(bound[0]),
        created_at: Number(bound[1]),
        category: String(bound[2]),
        message: String(bound[3]),
        contact: (bound[4] as string | null) ?? null,
      });
      return [];
    }
    throw new Error(`Unsupported SQL in test D1: ${s}`);
  }
}

function testEnv(): Env {
  return { DB: new MemoryD1() as unknown as D1Database, ACCOUNTS: new MemoryKV() as unknown as KVNamespace };
}

function authReq(path: string, init: RequestInit & { origin?: string } = {}): Request {
  const headers = new Headers(init.headers);
  if (init.origin !== undefined) headers.set('Origin', init.origin);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  return new Request(`https://opencharts-proxy.workers.dev${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body,
  });
}

test('landing feedback stores a note, hides the honeypot, and limits one IP', async () => {
  const missing = await handleRequest(
    authReq('/feedback', { method: 'POST', origin: PAGES, body: JSON.stringify({ message: 'Add a session VWAP please' }) }),
  );
  assert.equal(missing.status, 503);

  const env = testEnv();
  const db = env.DB as unknown as MemoryD1;
  const sent = await handleRequest(
    authReq('/feedback', {
      method: 'POST',
      origin: PAGES,
      headers: { 'CF-Connecting-IP': '203.0.113.8' },
      body: JSON.stringify({ message: 'Add a session VWAP please', category: 'indicator', contact: '@trader' }),
    }),
    {},
    env,
  );
  assert.equal(sent.status, 200);
  assert.equal(db.feedback.length, 1);
  assert.equal(db.feedback[0]?.category, 'indicator');
  assert.equal(db.feedback[0]?.contact, '@trader');
  assert.equal(((await sent.json()) as { ok?: boolean }).ok, true);

  const bot = await handleRequest(
    authReq('/feedback', {
      method: 'POST',
      origin: PAGES,
      headers: { 'CF-Connecting-IP': '203.0.113.8' },
      body: JSON.stringify({ message: 'Buy followers now please', website: 'https://spam.example' }),
    }),
    {},
    env,
  );
  assert.equal(bot.status, 200);
  assert.equal(db.feedback.length, 1);

  const short = await handleRequest(
    authReq('/feedback', { method: 'POST', origin: PAGES, body: JSON.stringify({ message: 'hi' }) }),
    {},
    env,
  );
  assert.equal(short.status, 400);

  const ip = '203.0.113.40';
  for (let i = 0; i < 5; i++) {
    const ok = await handleRequest(
      authReq('/feedback', {
        method: 'POST',
        origin: PAGES,
        headers: { 'CF-Connecting-IP': ip },
        body: JSON.stringify({ message: `A real note about drawings ${i}` }),
      }),
      {},
      env,
    );
    assert.equal(ok.status, 200);
  }
  const limited = await handleRequest(
    authReq('/feedback', {
      method: 'POST',
      origin: PAGES,
      headers: { 'CF-Connecting-IP': ip },
      body: JSON.stringify({ message: 'Another real note about drawings' }),
    }),
    {},
    env,
  );
  assert.equal(limited.status, 429);
  assert.equal(db.feedback.length, 6);
});


test('XRPL GeckoTerminal pool addresses with dots are allowed and list responses are cached', async () => {
  let hits = 0;
  const store = new Map<string, Response>();
  const runtime = {
    cache: {
      match: async (req: Request) => store.get(new URL(String(req.url)).toString()) ?? undefined,
      put: async (req: Request, res: Response) => {
        store.set(new URL(String(req.url)).toString(), res);
      },
    } as unknown as Cache,
    fetch: async (input: RequestInfo | URL) => {
      hits += 1;
      return new Response(JSON.stringify({ data: { attributes: { name: 'RLUSD / XRP' } } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  };
  const path = '/dex/gt/networks/xrpl/pools/524C555344000000000000000000000000000000.rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De_XRP/ohlcv/day?aggregate=1&limit=10&currency=token';
  const first = await handleRequest(req(path), runtime);
  assert.equal(first.status, 200);
  const second = await handleRequest(req(path), runtime);
  assert.equal(second.status, 200);
  assert.equal(hits, 1);

  const list = await handleRequest(req('/dex/gt/networks/xrpl/pools?page=1'), runtime);
  assert.equal(list.status, 200);
  assert.ok((list.headers.get('Cache-Control') ?? '').includes('max-age=300'));
});

/* ---------- CoinGecko Demo key, shared cache, credit budget ---------- */

import { beyondDemoHistory, buildXahauPairs, geckoPolicy, ledgerTtl, reserveCredit, resetBudgetForTests, stretchTtl, DAILY_CREDITS, type BudgetDb } from './market.ts';
import { resetGeckoStateForTests } from './index.ts';

const FAKE_KEY = 'CG-test-key-not-real';
const POOL = '/dex/gt/networks/eth/pools/0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640/ohlcv/hour?aggregate=1&limit=1000&currency=token';

function memoryCache(): Cache {
  const store = new Map<string, Response>();
  return {
    match: async (r: Request) => store.get(String(r.url))?.clone(),
    put: async (r: Request, res: Response) => {
      store.set(String(r.url), res);
    },
  } as unknown as Cache;
}

function fakeDb(rows: Map<string, number> = new Map()): BudgetDb {
  return {
    prepare(sql: string) {
      const run = async () => {
        if (/INSERT INTO api_budget/.test(sql)) return undefined;
        return undefined;
      };
      return {
        run,
        bind(...values: unknown[]) {
          return {
            run: async () => {
              if (/INSERT INTO api_budget/.test(sql)) {
                const day = String(values[0]);
                rows.set(day, (rows.get(day) ?? 0) + 1);
              }
              return undefined;
            },
            first: async <T,>() => {
              if (/FROM api_budget WHERE day = \?/.test(sql)) {
                const used = rows.get(String(values[0]));
                return (used === undefined ? null : { used }) as T | null;
              }
              const prefix = String(values[0]).replace('%', '');
              let sum = 0;
              for (const [day, used] of rows) if (day.startsWith(prefix)) sum += used;
              return { used: sum } as T;
            },
          };
        },
      };
    },
  };
}

test('GeckoTerminal data comes from CoinGecko with the Demo key only on a cache miss', async () => {
  resetRateLimit();
  resetBudgetForTests();
  resetGeckoStateForTests();
  const seen: Array<{ url: string; headers: Headers }> = [];
  const runtime = {
    cache: memoryCache(),
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), headers: new Headers(init?.headers) });
      return new Response(JSON.stringify({ data: { attributes: { ohlcv_list: [] } } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  };
  const env = { COINGECKO_DEMO_KEY: FAKE_KEY } as Env;
  const mk = () => new Request(`https://opencharts-proxy.workers.dev${POOL}`, { headers: { Origin: PAGES, Cookie: 'x=1' } });
  const first = await handleRequest(mk(), runtime, env);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('X-Swapwick-Cache'), 'MISS');
  assert.equal(first.headers.get('X-Swapwick-Upstream'), 'coingecko');
  assert.equal(seen.length, 1);
  assert.ok(seen[0]!.url.startsWith('https://api.coingecko.com/api/v3/onchain/networks/eth/pools/'));
  assert.equal(seen[0]!.headers.get('x-cg-demo-api-key'), FAKE_KEY);
  assert.equal(seen[0]!.headers.get('Cookie'), null);
  // the key never reaches the browser
  assert.ok(![...first.headers.values()].some((v) => v.includes(FAKE_KEY)));
  assert.ok(!(await first.text()).includes(FAKE_KEY));

  const second = await handleRequest(mk(), runtime, env);
  assert.equal(second.status, 200);
  assert.equal(second.headers.get('X-Swapwick-Cache'), 'HIT');
  assert.equal(second.headers.get('X-Swapwick-Upstream'), 'coingecko');
  assert.equal(seen.length, 1);
  assert.equal(second.headers.get('Access-Control-Allow-Origin'), PAGES);
  assert.match(second.headers.get('Cache-Control') ?? '', /max-age=30/); // browser reuse is capped
});

test('CoinGecko errors and an exhausted budget fall back to keyless GeckoTerminal', async () => {
  resetRateLimit();
  resetBudgetForTests();
  resetGeckoStateForTests();
  const urls: string[] = [];
  const runtime = {
    cache: memoryCache(),
    fetch: async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.startsWith('https://api.coingecko.com/')) return new Response('{"status":{"error_code":429}}', { status: 429, headers: { 'Content-Type': 'application/json' } });
      return new Response('{"data":[]}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  };
  const env = { COINGECKO_DEMO_KEY: FAKE_KEY } as Env;
  const a = await handleRequest(req(POOL), runtime, env);
  assert.equal(a.status, 200);
  assert.equal(a.headers.get('X-Swapwick-Upstream'), 'geckoterminal');
  assert.equal(urls.filter((u) => u.includes('coingecko.com')).length, 1);
  // cooldown: the next miss goes straight to GeckoTerminal without touching CoinGecko again
  const b = await handleRequest(req('/dex/gt/networks/base/pools?page=1'), runtime, env);
  assert.equal(b.status, 200);
  assert.equal(urls.filter((u) => u.includes('coingecko.com')).length, 1);

  // daily budget exhausted in D1: CoinGecko is not called at all
  resetGeckoStateForTests();
  resetBudgetForTests();
  const day = new Date().toISOString().slice(0, 10);
  const rows = new Map([[day, DAILY_CREDITS]]);
  const urls2: string[] = [];
  const runtime2 = {
    cache: memoryCache(),
    fetch: async (input: RequestInfo | URL) => {
      urls2.push(String(input));
      return new Response('{"data":[]}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  };
  const c = await handleRequest(req(POOL), runtime2, { COINGECKO_DEMO_KEY: FAKE_KEY, DB: fakeDb(rows) as unknown as Env['DB'] } as Env);
  assert.equal(c.status, 200);
  assert.equal(c.headers.get('X-Swapwick-Upstream'), 'geckoterminal');
  assert.ok(urls2.every((u) => u.startsWith('https://api.geckoterminal.com/')));
});

test('credit budget counts in D1, reserves lists below charts, and stops at the monthly cap', async () => {
  resetBudgetForTests();
  const rows = new Map<string, number>();
  const db = fakeDb(rows);
  const now = new Date('2026-11-26T12:00:00Z');
  const r = await reserveCredit(db, 'high', now);
  assert.equal(r.ok, true);
  assert.equal(rows.get('2026-11-26'), 1);
  rows.set('2026-11-26', DAILY_CREDITS / 2);
  assert.equal((await reserveCredit(db, 'low', now)).ok, false); // lists stop at half a day
  assert.equal((await reserveCredit(db, 'high', now)).ok, true); // charts continue
  rows.set('2026-11-26', 0);
  rows.set('2026-11-01', 9000);
  assert.equal((await reserveCredit(db, 'high', now)).ok, false); // month cap
  assert.equal((await reserveCredit(db, 'high', new Date('2026-12-01T00:10:00Z'))).ok, true); // new month
});

test('TTL tables follow the timeframe and stretch when credits run low', () => {
  assert.equal(geckoPolicy('/networks/eth/pools/0xa/ohlcv/minute?aggregate=1&limit=1000').ttl, 60);
  assert.equal(geckoPolicy('/networks/eth/pools/0xa/ohlcv/minute?aggregate=5&limit=1000').ttl, 120);
  assert.equal(geckoPolicy('/networks/eth/pools/0xa/ohlcv/minute?aggregate=15&limit=1000').ttl, 300);
  assert.equal(geckoPolicy('/networks/eth/pools/0xa/ohlcv/hour?aggregate=1&limit=1000').ttl, 600);
  assert.equal(geckoPolicy('/networks/eth/pools/0xa/ohlcv/hour?aggregate=4&limit=1000').ttl, 900);
  assert.equal(geckoPolicy('/networks/eth/pools/0xa/ohlcv/day?aggregate=1&limit=1000').ttl, 1800);
  // last-bar polls are cheaper to keep fresh
  assert.equal(geckoPolicy('/networks/eth/pools/0xa/ohlcv/day?aggregate=1&limit=3').ttl, 600);
  assert.equal(geckoPolicy('/networks/eth/pools/0xa/ohlcv/hour?aggregate=1&limit=3').ttl, 300);
  // older pages are closed history
  assert.equal(geckoPolicy('/networks/eth/pools/0xa/ohlcv/day?aggregate=1&limit=1000&before_timestamp=1700000000').ttl, 6 * 3600);
  assert.deepEqual(geckoPolicy('/search/pools?query=weth'), { kind: 'search', ttl: 600 });
  assert.deepEqual(geckoPolicy('/networks/eth/pools?page=1'), { kind: 'list', ttl: 300 });
  assert.deepEqual(geckoPolicy('/networks/eth/pools/0xa'), { kind: 'detail', ttl: 120 });
  assert.deepEqual(geckoPolicy('/networks/eth/pools/0xa?include=base_token'), { kind: 'icon', ttl: 86400 });
  assert.equal(stretchTtl(600, 0.1, true, true), 600);
  assert.equal(stretchTtl(600, 0.6, true, true), 1200);
  assert.equal(stretchTtl(600, 0.9, true, true), 2400);
  assert.equal(stretchTtl(600, 0, false, true), 1200);
  assert.equal(stretchTtl(600, 0.9, true, false), 600);

  assert.equal(ledgerTtl('server_info', [{}]), 10);
  assert.equal(ledgerTtl('amm_info', [{ ledger_index: 'validated' }]), 15);
  assert.equal(ledgerTtl('book_offers', [{ ledger_index: 95000000 }]), 3600);
  assert.equal(ledgerTtl('account_tx', [{ ledger_index_min: -1, ledger_index_max: -1 }]), 60);
});

test('a burst of misses spills over to keyless GeckoTerminal instead of tripping the CoinGecko limit', async () => {
  resetRateLimit();
  resetBudgetForTests();
  resetGeckoStateForTests();
  let cg = 0;
  let gt = 0;
  const runtime = {
    cache: memoryCache(),
    fetch: async (input: RequestInfo | URL) => {
      if (String(input).startsWith('https://api.coingecko.com/')) cg += 1;
      else gt += 1;
      return new Response('{"data":[]}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  };
  const env = { COINGECKO_DEMO_KEY: FAKE_KEY } as Env;
  for (let i = 0; i < 55; i++) {
    const res = await handleRequest(
      new Request(`https://opencharts-proxy.workers.dev/dex/gt/networks/eth/pools/0x${i.toString(16).padStart(40, '0')}`, { headers: { 'CF-Connecting-IP': `203.0.113.${i}` } }),
      runtime,
      env,
    );
    assert.equal(res.status, 200);
  }
  assert.equal(cg, 40);
  assert.equal(gt, 15);
});

test('cache hits do not count toward the per-IP limit', async () => {
  resetRateLimit();
  resetBudgetForTests();
  resetGeckoStateForTests();
  let upstream = 0;
  const runtime = {
    cache: memoryCache(),
    fetch: async () => {
      upstream += 1;
      return new Response('{"data":[]}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  };
  const mk = () => new Request(`https://opencharts-proxy.workers.dev${POOL}`, { headers: { Origin: PAGES, 'CF-Connecting-IP': '198.51.100.7' } });
  for (let i = 0; i < 90; i++) {
    const res = await handleRequest(mk(), runtime);
    assert.equal(res.status, 200, `request ${i}`);
  }
  assert.equal(upstream, 1);
});

test('read-only ledger RPC reads are cached briefly, failures and unsafe methods are not', async () => {
  resetRateLimit();
  let upstream = 0;
  let mode: 'ok' | 'error' = 'ok';
  const runtime = {
    cache: memoryCache(),
    fetch: async () => {
      upstream += 1;
      const body = mode === 'ok' ? { result: { status: 'success', amm: {} } } : { result: { status: 'error', error: 'actNotFound' } };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  };
  const post = (method: string, params: unknown) =>
    new Request('https://opencharts-proxy.workers.dev/dex/rpc/xrpl', {
      method: 'POST',
      headers: { Origin: PAGES, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method, params }),
    });
  const a = await handleRequest(post('amm_info', [{ amm_account: 'rX', ledger_index: 'validated' }]), runtime);
  assert.equal(a.status, 200);
  assert.equal(a.headers.get('X-Swapwick-Cache'), 'MISS');
  const b = await handleRequest(post('amm_info', [{ amm_account: 'rX', ledger_index: 'validated' }]), runtime);
  assert.equal(b.headers.get('X-Swapwick-Cache'), 'HIT');
  assert.equal(b.headers.get('Cache-Control'), 'no-store');
  assert.equal(upstream, 1);
  // a different request is a different cache key
  await handleRequest(post('amm_info', [{ amm_account: 'rY', ledger_index: 'validated' }]), runtime);
  assert.equal(upstream, 2);
  // error results are never stored
  mode = 'error';
  await handleRequest(post('account_info', [{ account: 'rZ' }]), runtime);
  await handleRequest(post('account_info', [{ account: 'rZ' }]), runtime);
  assert.equal(upstream, 4);
  // unsafe methods are still refused
  assert.equal((await handleRequest(post('submit', [{ tx_blob: '00' }]), runtime)).status, 403);
});

test('Demo plan history limit: old pages skip CoinGecko, a plan-limit 401 does not block the key', async () => {
  resetRateLimit();
  resetBudgetForTests();
  resetGeckoStateForTests();
  const now = Math.floor(Date.now() / 1000);
  assert.equal(beyondDemoHistory(`/networks/eth/pools/0xa/ohlcv/day?before_timestamp=${now - 200 * 86400}`), true);
  assert.equal(beyondDemoHistory(`/networks/eth/pools/0xa/ohlcv/day?before_timestamp=${now - 30 * 86400}`), false);
  assert.equal(beyondDemoHistory('/networks/eth/pools/0xa/ohlcv/day?limit=1000'), false);

  const urls: string[] = [];
  const runtime = {
    cache: memoryCache(),
    fetch: async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.startsWith('https://api.coingecko.com/') && url.includes('limit=7')) {
        return new Response('{"status":{"error_code":401,"error_message":"You can only access data from the past 180 days. To access data beyond 180 days, please upgrade to the Analyst plan"}}', { status: 401, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{"data":[]}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  };
  const env = { COINGECKO_DEMO_KEY: FAKE_KEY } as Env;
  const old = await handleRequest(req(`/dex/gt/networks/eth/pools/0xa1/ohlcv/day?aggregate=1&limit=1000&before_timestamp=${now - 300 * 86400}`), runtime, env);
  assert.equal(old.headers.get('X-Swapwick-Upstream'), 'geckoterminal');
  assert.equal(old.headers.get('X-Swapwick-Fallback'), 'history');
  assert.equal(urls.filter((u) => u.includes('coingecko.com')).length, 0);
  const limited = await handleRequest(req('/dex/gt/networks/eth/pools/0xa2/ohlcv/day?aggregate=1&limit=7'), runtime, env);
  assert.equal(limited.headers.get('X-Swapwick-Fallback'), 'cg-plan-limit');
  // the key keeps working for the next request
  const next = await handleRequest(req('/dex/gt/networks/eth/pools/0xa3/ohlcv/day?aggregate=1&limit=1000'), runtime, env);
  assert.equal(next.headers.get('X-Swapwick-Upstream'), 'coingecko');
});

test('xahau pairs: every token vs XAH, USD and XRP, traded pairs first; xaman config hides junk', async () => {
  const tokens = [
    { currency: 'EVR', issuer: 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8', trust_count: 60000, holder_count: 30000, domain_verified: false, blackholed: true },
    { currency: 'USD', issuer: 'rhub8VRN55s94qWKDv6jmDy1pUykJzF3wq', trust_count: 5000 },
    { currency: 'XRP', issuer: 'rhub8VRN55s94qWKDv6jmDy1pUykJzF3wq', trust_count: 4000 },
    { currency: 'ABC', issuer: 'rDCoqEkGfyjCZRi67cVYpUmgR5U2LdcztB', trust_count: 10, icon_url: 'http://insecure' },
  ];
  const tickers = [{ base: 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8_EVR', counter: 'XAH', counter_volume: 2000, last: 6.5 }];
  const { pairs, tokens: list } = buildXahauPairs(tokens, tickers);
  assert.equal(list.find((t) => t.currency === 'ABC')?.icon, null);
  const names = pairs.map((p) => `${p.base.currency}/${p.quote.currency}`);
  assert.equal(names[0], 'EVR/XAH');
  for (const n of ['XAH/USD', 'XAH/XRP', 'EVR/USD', 'EVR/XRP', 'ABC/XAH', 'ABC/USD', 'ABC/XRP', 'XRP/USD']) assert.ok(names.includes(n), n);
  assert.equal(new Set(names).size, names.length);

  resetRateLimit();
  const none = await handleRequest(req('/xaman/config'), {}, {} as Env);
  assert.deepEqual(await none.json(), { apiKey: null });
  const bad = await handleRequest(req('/xaman/config'), {}, { XAMAN_API_KEY: 'secret-looking' } as Env);
  assert.deepEqual(await bad.json(), { apiKey: null });
  const good = await handleRequest(req('/xaman/config'), {}, { XAMAN_API_KEY: '01234567-89ab-cdef-0123-456789abcdef' } as Env);
  assert.deepEqual(await good.json(), { apiKey: '01234567-89ab-cdef-0123-456789abcdef' });
});

function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

test('swapwick.com outside /api can be shielded, and /api is the Worker', async () => {
  const bare = await handleRequest(new Request('https://swapwick.com/'));
  assert.equal(bare.status, 404);
  assert.equal(bare.headers.get('X-Frame-Options'), 'DENY');
  assert.match(bare.headers.get('Content-Security-Policy') ?? '', /frame-ancestors 'none'/);

  const runtime = {
    fetch: async (input: RequestInfo | URL) => new Response(`<html>${String(input)}</html>`, { status: 200, headers: { 'Content-Type': 'text/html' } }),
  };
  const page = await handleRequest(new Request('https://www.swapwick.com/chart'), runtime, { PAGES_ORIGIN: 'https://sellthenews.github.io/opencharts' } as Env);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /sellthenews\.github\.io\/opencharts\/chart/);
  assert.equal(page.headers.get('X-Frame-Options'), 'DENY');
  assert.match(page.headers.get('Content-Security-Policy') ?? '', /frame-ancestors 'none'/);
  assert.doesNotMatch(page.headers.get('Content-Security-Policy') ?? '', /default-src 'none'/);

  const api = await handleRequest(new Request('https://swapwick.com/api/retired'));
  assert.equal(api.status, 404);
  assert.match(api.headers.get('Content-Security-Policy') ?? '', /default-src 'none'/);
  assert.equal(api.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(api.headers.get('X-Frame-Options'), null);
  assert.match(api.headers.get('Content-Security-Policy') ?? '', /frame-ancestors \*/);
});

const META_TOKENS = {
  tokens: [
    { currency: '50484E4958000000000000000000000000000000', issuer: 'rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN', meta: { token: { name: 'Phoenix', icon: 'https://s2.xrplmeta.org/icon/phnix.png' } }, metrics: { volume_24h: '10' } },
    { currency: '524C555344000000000000000000000000000000', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De', meta: { token: { name: 'Ripple USD' } }, metrics: { volume_24h: '99' } },
    { currency: '534F4C4F00000000000000000000000000000000', issuer: 'rsoLo2S1kiGeCcn6hCUXVrCpGMWLrRrLZz', meta: { token: { name: 'Sologenic' } }, metrics: { volume_24h: '50' } },
  ],
};

const TVL_TOKENS = {
  tokens: [
    { currency: '50484E4958000000000000000000000000000000', issuer: 'rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN', tvl: 5000, name: 'Phoenix', vol24hxrp: 1 },
    { currency: '524C555344000000000000000000000000000000', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De', tvl: 10, name: 'Ripple USD', vol24hxrp: 99 },
  ],
};

test('XRPL token list ranks one TVL page ahead of volume and is cached', async () => {
  let metaCalls = 0;
  let ammCalls = 0;
  const runtime = {
    cache: memoryCache(),
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('amm-rank.json')) return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } });
      if (url.includes('api.xrpl.to')) {
        ammCalls += 1;
        assert.match(url, /\/v1\/tokens\?/);
        assert.match(url, /sort=tvl/);
        assert.doesNotMatch(url, /offset=/);
        assert.match(new Headers(init?.headers).get('user-agent') ?? '', /Swapwick\/1\.0/);
        return new Response(JSON.stringify(TVL_TOKENS), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      assert.match(url, /s1\.xrplmeta\.org\/tokens/);
      metaCalls += 1;
      return new Response(JSON.stringify(META_TOKENS), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  };
  const res = await handleRequest(req('/dex/xrpl/tokens', { origin: PAGES }), runtime);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('X-Swapwick-Amm'), 'ranked');
  assert.equal(res.headers.get('X-Swapwick-Amm-Upstream'), '200');
  const body = await res.json() as { tokens: { issuer: string; code: string; volume: number; ammXrp: number }[] };
  assert.equal(body.tokens[0]?.code, 'PHNIX');
  assert.equal(body.tokens[0]?.ammXrp, 5000);
  assert.equal(body.tokens[1]?.code, 'RLUSD');
  assert.equal(body.tokens[1]?.ammXrp, 10);
  assert.equal(body.tokens[2]?.code, 'SOLO');
  assert.equal(body.tokens[2]?.ammXrp, 0);
  const again = await handleRequest(req('/dex/xrpl/tokens', { origin: PAGES }), runtime);
  assert.equal(again.headers.get('X-Swapwick-Cache'), 'HIT');
  assert.equal(metaCalls, 1);
  assert.equal(ammCalls, 1);
});

test('a failed AMM refresh keeps the last ranking instead of caching zeros', async () => {
  const store = new Map<string, Response>();
  const cache = {
    match: async (r: Request) => store.get(String(r.url))?.clone(),
    put: async (r: Request, res: Response) => {
      store.set(String(r.url), res.clone());
    },
  } as unknown as Cache;
  let failLiquidity = false;
  let liquidityCalls = 0;
  const runtime = {
    cache,
    fetch: async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('amm-rank.json')) return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } });
      if (url.includes('api.xrpl.to')) {
        liquidityCalls += 1;
        if (failLiquidity) return new Response('{"error":"rate"}', { status: 429, headers: { 'Content-Type': 'application/json', 'retry-after': '0' } });
        return new Response(JSON.stringify(TVL_TOKENS), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify(META_TOKENS), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  };
  const first = await handleRequest(req('/dex/xrpl/tokens', { origin: PAGES }), runtime);
  const ranked = await first.json() as { tokens: { code: string; ammXrp: number }[] };
  assert.equal(ranked.tokens[0]?.ammXrp, 5000);
  for (const key of [...store.keys()]) if (!key.includes('/ranked')) store.delete(key);
  failLiquidity = true;
  const before = liquidityCalls;
  const second = await handleRequest(req('/dex/xrpl/tokens', { origin: PAGES }), runtime);
  assert.equal(second.headers.get('X-Swapwick-Amm'), 'stale');
  assert.match(second.headers.get('Cache-Control') ?? '', /max-age=300/);
  const kept = await second.json() as { tokens: { code: string; ammXrp: number }[] };
  assert.equal(kept.tokens[0]?.code, 'PHNIX');
  assert.equal(kept.tokens[0]?.ammXrp, 5000);
  assert.ok(kept.tokens.some((row) => row.ammXrp > 0));
  assert.ok(liquidityCalls > before);

  store.clear();
  const cold = await handleRequest(req('/dex/xrpl/tokens', { origin: PAGES }), runtime);
  assert.equal(cold.headers.get('X-Swapwick-Amm'), 'none');
  assert.match(cold.headers.get('Cache-Control') ?? '', /max-age=120/);
  const zeros = await cold.json() as { tokens: { ammXrp: number }[] };
  assert.ok(zeros.tokens.length > 0);
  assert.ok(zeros.tokens.every((row) => row.ammXrp === 0));
  assert.ok(![...store.keys()].some((key) => key.includes('/ranked')));
});

test('a blocked api.xrpl.to still ranks from the published file and reports the status', async () => {
  const runtime = {
    cache: memoryCache(),
    fetch: async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('api.xrpl.to')) return new Response('blocked', { status: 403, headers: { 'Content-Type': 'text/plain' } });
      if (url.includes('amm-rank.json')) {
        return new Response(JSON.stringify({
          updatedAt: '2026-12-10T00:00:00.000Z',
          tokens: [{ currency: '43525950544F0000000000000000000000000000', issuer: 'rRbiKwcueo6MchUpMFDce9XpDwHhRLPFo', ammXrp: 5000000 }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify(META_TOKENS), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  };
  const res = await handleRequest(req('/dex/xrpl/tokens', { origin: PAGES }), runtime);
  assert.equal(res.headers.get('X-Swapwick-Amm'), 'ranked');
  assert.equal(res.headers.get('X-Swapwick-Amm-Upstream'), '403');
  const body = await res.json() as { tokens: { code: string; ammXrp: number }[] };
  assert.equal(body.tokens[0]?.code, 'CRYPTO');
  assert.equal(body.tokens[0]?.ammXrp, 5000000);
});

/* ---------- XRP token prices (free-plan friendly, cached, partial answers allowed) ---------- */

const PRICE_RLUSD = '524C555344000000000000000000000000000000';
const PRICE_ISSUER_A = 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De';
const PRICE_ISSUER_B = 'rXmagwMmnFtVet3uL26Q2iwk287SRvVMJ';
const PRICE_ISSUER_C = 'rXPMxBeefHGxx2K7g5qmmWq3gFsgawkoa';

test('price token list is validated and bounded', async () => {
  const { parsePriceTokens, MAX_TOKENS } = await import('./prices.ts');
  assert.equal(parsePriceTokens(null), null);
  assert.equal(parsePriceTokens(''), null);
  assert.equal(parsePriceTokens('MAG'), null);
  assert.equal(parsePriceTokens(`MAG:notanissuer`), null);
  assert.equal(parsePriceTokens(`XRP:${PRICE_ISSUER_B}`), null);
  assert.equal(parsePriceTokens(`MAG:${PRICE_ISSUER_B}:extra`), null);
  assert.equal(parsePriceTokens(`<b>:${PRICE_ISSUER_B}`), null);
  const ok = parsePriceTokens(`MAG:${PRICE_ISSUER_B},MAG:${PRICE_ISSUER_B},${PRICE_RLUSD.toLowerCase()}:${PRICE_ISSUER_A}`);
  assert.deepEqual(ok, [
    { currency: 'MAG', issuer: PRICE_ISSUER_B },
    { currency: PRICE_RLUSD, issuer: PRICE_ISSUER_A },
  ]);
  const many = Array.from({ length: MAX_TOKENS + 1 }, (_, i) => `T${String(i).padStart(2, '0')}:${PRICE_ISSUER_A}`).join(',');
  assert.equal(parsePriceTokens(many), null);
});

test('book mid and AMM spot give XRP per token', async () => {
  const { midFromOffers, spotFromAmm } = await import('./prices.ts');
  const ask = { TakerGets: { currency: 'MAG', issuer: PRICE_ISSUER_B, value: '100' }, TakerPays: '130000000' };
  const bid = { TakerGets: '129000000', TakerPays: { currency: 'MAG', issuer: PRICE_ISSUER_B, value: '100' } };
  assert.equal(midFromOffers([ask], [bid], 'MAG'), (1.3 + 1.29) / 2);
  assert.equal(midFromOffers([ask], [], 'MAG'), 1.3);
  assert.equal(midFromOffers([], [bid], 'MAG'), 1.29);
  assert.equal(midFromOffers([], [], 'MAG'), null);
  assert.equal(midFromOffers([ask], [bid], 'OTHER'), null);
  // A spent offer listed with a funded amount of ~0 must not drag the mid to half.
  const dustAsk = { TakerGets: { currency: 'MAG', issuer: PRICE_ISSUER_B, value: '5360' }, TakerPays: '202089158', taker_gets_funded: { currency: 'MAG', issuer: PRICE_ISSUER_B, value: '0.00000087902' }, taker_pays_funded: '0' };
  assert.equal(midFromOffers([dustAsk, ask], [bid], 'MAG'), (1.3 + 1.29) / 2);
  assert.equal(midFromOffers([dustAsk], [bid], 'MAG'), 1.29);
  const amm = { amm: { amount: '1000000000', amount2: { currency: 'MAG', issuer: PRICE_ISSUER_B, value: '500' } } };
  assert.equal(spotFromAmm(amm, 'MAG'), 2);
  assert.equal(spotFromAmm({ amm: { amount: '1', amount2: '2' } }, 'MAG'), null);
});

test('a wide book is marked at the AMM price between bid and ask, or at the bid; a tight book at the mid', async () => {
  const { markFromTouch, WIDE_SPREAD } = await import('./prices.ts');
  assert.equal(WIDE_SPREAD, 1.1);
  // tight: mid, the AMM is not used
  assert.equal(markFromTouch({ bid: 0.0352, ask: 0.0363 }, 0.05), (0.0352 + 0.0363) / 2);
  // wide (RNTB-like): AMM price
  assert.equal(markFromTouch({ bid: 2.27, ask: 32.13 }, 3.52), 3.52);
  // wide, AMM outside the touch: kept between bid and ask
  assert.equal(markFromTouch({ bid: 2.27, ask: 32.13 }, 100), 32.13);
  assert.equal(markFromTouch({ bid: 2.27, ask: 32.13 }, 0.5), 2.27);
  // wide, no AMM: the bid, what a sale gets
  assert.equal(markFromTouch({ bid: 2.27, ask: 32.13 }, null), 2.27);
  // one side only, as before
  assert.equal(markFromTouch({ bid: 1.5, ask: null }, 9), 1.5);
  assert.equal(markFromTouch({ bid: null, ask: 1.6 }, 9), 1.6);
  assert.equal(markFromTouch({ bid: null, ask: null }, 9), null);
});

test('prices route: book price, AMM price, and a failing token is skipped not zero', async () => {
  resetRateLimit();
  const calls: string[] = [];
  const runtime = {
    fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { method: string; params: Record<string, unknown>[] };
      const p = payload.params[0]!;
      const side = (p.taker_gets as { issuer?: string } | undefined)?.issuer ?? (p.taker_pays as { issuer?: string } | undefined)?.issuer ?? (p.asset as { issuer?: string } | undefined)?.issuer;
      calls.push(`${payload.method}:${side}`);
      const ok = (result: Record<string, unknown>) =>
        new Response(JSON.stringify({ result: { status: 'success', ...result } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (side === PRICE_ISSUER_C) throw new Error('node down');
      if (side === PRICE_ISSUER_A && payload.method === 'book_offers') {
        const asks = (p.taker_gets as { issuer?: string }).issuer === PRICE_ISSUER_A;
        return ok({
          offers: asks
            ? [{ TakerGets: { currency: PRICE_RLUSD, issuer: PRICE_ISSUER_A, value: '100' }, TakerPays: '130000000' }]
            : [{ TakerGets: '129000000', TakerPays: { currency: PRICE_RLUSD, issuer: PRICE_ISSUER_A, value: '100' } }],
        });
      }
      if (side === PRICE_ISSUER_B && payload.method === 'book_offers') return ok({ offers: [] });
      if (side === PRICE_ISSUER_B && payload.method === 'amm_info') {
        return ok({ amm: { amount: '1000000000', amount2: { currency: 'MAG', issuer: PRICE_ISSUER_B, value: '500' } } });
      }
      return ok({});
    },
  };
  const query = `t=${PRICE_RLUSD}:${PRICE_ISSUER_A},MAG:${PRICE_ISSUER_B},XPM:${PRICE_ISSUER_C}`;
  const res = await handleRequest(
    new Request(`https://opencharts-proxy.workers.dev/dex/xrpl/prices?${query}`, { headers: { Origin: PAGES } }),
    runtime,
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), PAGES);
  const body = (await res.json()) as { prices: Record<string, number | null>; skipped: string[] };
  assert.equal(body.prices[`${PRICE_RLUSD}:${PRICE_ISSUER_A}`], 1.295);
  assert.equal(body.prices[`MAG:${PRICE_ISSUER_B}`], 2);
  assert.equal(`XPM:${PRICE_ISSUER_C}` in body.prices, false);
  assert.deepEqual(body.skipped, [`XPM:${PRICE_ISSUER_C}`]);

  const bad = await handleRequest(new Request('https://opencharts-proxy.workers.dev/dex/xrpl/prices?t=nope', { headers: { Origin: PAGES } }), runtime);
  assert.equal(bad.status, 400);
});

test('priceTokens lists tokens it could not look at as skipped', async () => {
  const { priceTokens, BudgetExceeded } = await import('./prices.ts');
  let calls = 0;
  const answer = await priceTokens(
    ['AAA', 'BBB', 'CCC', 'DDD'].map((currency) => ({ currency, issuer: PRICE_ISSUER_A })),
    async () => {
      calls += 1;
      if (calls > 6) throw new BudgetExceeded();
      return { offers: [] };
    },
  );
  assert.ok(answer.skipped.length > 0);
  assert.equal(Object.keys(answer.prices).length + answer.skipped.length, 4);
  for (const value of Object.values(answer.prices)) assert.equal(value, null);
});

test('cron fills a KV snapshot for recently used tokens and the route then needs no upstream calls', async () => {
  resetRateLimit();
  const kv = new MemoryKV();
  const env = { ACCOUNTS: kv as unknown as KVNamespace } as Env;
  let upstream = 0;
  const runtime = {
    fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
      upstream += 1;
      const payload = JSON.parse(String(init?.body ?? '{}')) as { method: string; params: Record<string, unknown>[] };
      const p = payload.params[0]!;
      const ok = (result: Record<string, unknown>) =>
        new Response(JSON.stringify({ result: { status: 'success', ...result } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (payload.method === 'book_offers') {
        const gets = p.taker_gets as { issuer?: string };
        return ok({
          offers: gets.issuer
            ? [{ TakerGets: { currency: 'MAG', issuer: PRICE_ISSUER_B, value: '100' }, TakerPays: '200000000' }]
            : [{ TakerGets: '198000000', TakerPays: { currency: 'MAG', issuer: PRICE_ISSUER_B, value: '100' } }],
        });
      }
      return ok({});
    },
  };
  const url = `https://opencharts-proxy.workers.dev/dex/xrpl/prices?t=MAG:${PRICE_ISSUER_B}`;

  const first = await handleRequest(new Request(url, { headers: { Origin: PAGES } }), runtime, env);
  const firstBody = (await first.json()) as { source: string; prices: Record<string, number | null> };
  assert.equal(firstBody.source, 'live');
  assert.equal(firstBody.prices[`MAG:${PRICE_ISSUER_B}`], 1.99);
  assert.ok(upstream > 0);

  const { runScheduled } = await import('./index.ts');
  const ran = await runScheduled(env, runtime);
  assert.equal(ran.priced, 1);

  resetRateLimit();
  upstream = 0;
  const second = await handleRequest(new Request(url, { headers: { Origin: PAGES } }), runtime, env);
  const secondBody = (await second.json()) as { source: string; prices: Record<string, number | null> };
  assert.equal(secondBody.source, 'snapshot');
  assert.equal(secondBody.prices[`MAG:${PRICE_ISSUER_B}`], 1.99);
  assert.equal(upstream, 0);

  const mixed = await handleRequest(new Request(`${url},XPM:${PRICE_ISSUER_C}`, { headers: { Origin: PAGES } }), runtime, env);
  assert.equal(((await mixed.json()) as { source: string }).source, 'mixed');
});

test('seen list writes to KV only when a token is new or old', async () => {
  const { noteSeen, SEEN_REFRESH_MS, PRICE_NETWORKS } = await import('./prices.ts');
  let puts = 0;
  const store = new Map<string, string>();
  const kv = {
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, value: string) => {
      puts += 1;
      store.set(key, value);
    },
  };
  const token = { currency: 'MAG', issuer: PRICE_ISSUER_B };
  const t0 = 1_800_000_000_000;
  await noteSeen(kv, [token], PRICE_NETWORKS.xrpl, t0);
  await noteSeen(kv, [token], PRICE_NETWORKS.xrpl, t0 + 60_000);
  assert.equal(puts, 1);
  await noteSeen(kv, [token], PRICE_NETWORKS.xrpl, t0 + SEEN_REFRESH_MS + 1000);
  assert.equal(puts, 2);
});

test('prices route stops live pricing at the budget cap but still serves the snapshot', async () => {
  resetRateLimit();
  resetBudgetForTests();
  const day = `prices:${new Date().toISOString().slice(0, 10)}`;
  const rows = new Map([[day, 20_000]]);
  let upstream = 0;
  const runtime = {
    fetch: async () => {
      upstream += 1;
      return new Response(JSON.stringify({ result: { status: 'success', offers: [] } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  };
  const env = { DB: fakeDb(rows) as unknown as Env['DB'] } as Env;
  const res = await handleRequest(
    new Request(`https://opencharts-proxy.workers.dev/dex/xrpl/prices?t=MAG:${PRICE_ISSUER_B}`, { headers: { Origin: PAGES } }),
    runtime,
    env,
  );
  assert.equal(res.status, 200);
  const body = (await res.json()) as { prices: Record<string, number | null>; skipped: string[] };
  assert.equal(upstream, 0);
  assert.deepEqual(body.skipped, [`MAG:${PRICE_ISSUER_B}`]);
  assert.deepEqual(body.prices, {});
  resetBudgetForTests();
});

test('Xahau prices: direct book against XAH, bridge through EVR, no AMM calls, own KV keys', async () => {
  resetRateLimit();
  const EVR_ISSUER = 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8';
  const OTHER = 'rXmagwMmnFtVet3uL26Q2iwk287SRvVMJ';
  const methods: string[] = [];
  const kv = new MemoryKV();
  const env = { ACCOUNTS: kv as unknown as KVNamespace } as Env;
  const runtime = {
    fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { method: string; params: Record<string, unknown>[] };
      methods.push(payload.method);
      const p = payload.params[0]!;
      const getsA = p.taker_gets as { currency?: string; issuer?: string };
      const paysA = p.taker_pays as { currency?: string; issuer?: string };
      const ok = (result: Record<string, unknown>) =>
        new Response(JSON.stringify({ result: { status: 'success', ...result } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      // EVR against XAH: ask 6 XAH per EVR (book where the taker pays XAH and gets EVR)
      if (getsA.currency === 'EVR' && paysA.currency === 'XAH') {
        return ok({ offers: [{ TakerGets: { currency: 'EVR', issuer: EVR_ISSUER, value: '10' }, TakerPays: '60000000' }] });
      }
      // OTHER against EVR: ask 0.5 EVR per OTHER
      if (getsA.currency === 'OTH' && paysA.currency === 'EVR') {
        return ok({ offers: [{ TakerGets: { currency: 'OTH', issuer: OTHER, value: '10' }, TakerPays: { currency: 'EVR', issuer: EVR_ISSUER, value: '5' } }] });
      }
      return ok({ offers: [] });
    },
  };
  const url = `https://opencharts-proxy.workers.dev/dex/xahau/prices?t=EVR:${EVR_ISSUER},OTH:${OTHER}`;
  const res = await handleRequest(new Request(url, { headers: { Origin: PAGES } }), runtime, env);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { prices: Record<string, number | null>; skipped: string[] };
  assert.equal(body.prices[`EVR:${EVR_ISSUER}`], 6);
  assert.equal(body.prices[`OTH:${OTHER}`], 3); // 0.5 EVR x 6 XAH
  assert.deepEqual(body.skipped, []);
  assert.equal(methods.includes('amm_info'), false);

  const { runScheduled } = await import('./index.ts');
  const ran = await runScheduled(env, runtime);
  assert.equal(ran.priced, 2);
  assert.ok(await kv.get('prices:xahau:snapshot'));
  assert.equal(await kv.get('prices:xrpl:snapshot'), null);

  const native = await handleRequest(new Request(`https://opencharts-proxy.workers.dev/dex/xahau/prices?t=XAH:${EVR_ISSUER}`, { headers: { Origin: PAGES } }), runtime, env);
  assert.equal(native.status, 400);
});

test('/api/quotes validates ids, prices a pair via RPC, and serves subsequent reads from cache', async () => {
  resetRateLimit();
  const bad = await handleRequest(new Request('https://swapwick.com/api/quotes'));
  assert.equal(bad.status, 400);

  const store = new Map<string, Response>();
  const cache = {
    async match(key: RequestInfo | URL) {
      const k = typeof key === 'string' ? key : key instanceof URL ? key.href : key.url;
      const hit = store.get(k);
      return hit ? hit.clone() : undefined;
    },
    async put(key: RequestInfo | URL, res: Response) {
      const k = typeof key === 'string' ? key : key instanceof URL ? key.href : key.url;
      store.set(k, res.clone());
    },
  } as unknown as Cache;

  const RLUSD = '524C555344000000000000000000000000000000';
  const RLUSD_ISSUER = 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De';
  let rpcCalls = 0;
  const mockFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    rpcCalls++;
    const body = JSON.parse(String(init?.body ?? '{}')) as { method: string; params: [Record<string, unknown>] };
    if (body.method === 'ledger') {
      return new Response(JSON.stringify({ result: { ledger: { ledger_index: 100000000 } } }), { headers: { 'content-type': 'application/json' } });
    }
    if (body.method === 'book_offers') {
      const p = body.params[0] as { taker_gets?: { currency?: string }; ledger_index?: number };
      const isOld = typeof p.ledger_index === 'number';
      const price = isOld ? 0.5 : 0.6;
      const isAsk = p.taker_gets?.currency === 'XRP';
      const offer = isAsk
        ? { TakerGets: '100000000', TakerPays: { currency: RLUSD, issuer: RLUSD_ISSUER, value: String(100 * (price + 0.005)) } }
        : { TakerGets: { currency: RLUSD, issuer: RLUSD_ISSUER, value: String(100 * (price - 0.005)) }, TakerPays: '100000000' };
      return new Response(JSON.stringify({ result: { offers: [offer] } }), { headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ result: {} }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  const id = 'amm:xrpl:rhWTXC2m2gGGA9WozUaoMm6kLAVPb1tcS3';
  const first = await handleRequest(
    new Request(`https://swapwick.com/api/quotes?ids=${encodeURIComponent(id)}`),
    { cache, fetch: mockFetch },
  );
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('Access-Control-Allow-Origin'), '*');
  const j1 = (await first.json()) as { quotes: Record<string, { last: number; change24hPct: number }>; ledger: { xrpl: number }; cached: number };
  assert.equal(j1.cached, 0);
  assert.equal(j1.ledger.xrpl, 100000000);
  assert.ok(Math.abs(j1.quotes[id].last - 0.6) < 1e-9);
  assert.ok(Math.abs(j1.quotes[id].change24hPct - 20) < 1e-6);
  const callsAfterFirst = rpcCalls;

  const second = await handleRequest(
    new Request(`https://swapwick.com/api/quotes?ids=${encodeURIComponent(id)}`),
    { cache, fetch: mockFetch },
  );
  assert.equal(second.status, 200);
  const j2 = (await second.json()) as { cached: number; quotes: Record<string, { last: number }> };
  assert.equal(j2.cached, 1);
  assert.ok(Math.abs(j2.quotes[id].last - 0.6) < 1e-9);
  assert.equal(rpcCalls, callsAfterFirst);
});
