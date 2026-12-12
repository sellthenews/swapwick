// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleRequest, resetRateLimit } from './index.ts';
import { ACCOUNTS_UNCONFIGURED, PBKDF2_ITERS, SESSION_COOKIE, hashPassword, type Env } from './accounts.ts';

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

test('non-GET and unknown paths are rejected, and the retired Yahoo, stock and quote routes are gone', async () => {
  assert.equal((await handleRequest(req('/xaman/config', { method: 'POST', origin: PAGES }))).status, 405);
  assert.equal((await handleRequest(req('/xaman/config', { method: 'PUT' }))).status, 405);
  assert.equal((await handleRequest(req('/open?url=https://example.com'))).status, 404);
  for (const gone of [
    '/v8/finance/chart/AAPL?interval=1d&range=1y',
    '/v1/finance/search?q=AAPL',
    '/api/stock-live?symbol=AAPL&region=USA&interval=1D&prepost=0',
    '/treasury/yields',
    '/quotes/xrp',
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
  for (let i = 0; i < 60; i++) {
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

interface UserRec {
  id: string;
  email: string | null;
  password_hash: string | null;
  password_salt: string | null;
  password_iters: number | null;
  github_id: string | null;
  google_id: string | null;
  display_name: string | null;
  created_at: number;
}

interface FeedbackRec {
  id: string;
  created_at: number;
  category: string;
  message: string;
  contact: string | null;
}

class MemoryD1 {
  users: UserRec[] = [];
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
  query(sql: string, bound: unknown[]): UserRec[] {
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
    if (s.startsWith('SELECT COUNT(*) AS n FROM users')) {
      return [{ n: this.users.length } as unknown as UserRec];
    }
    if (s.startsWith('SELECT * FROM users WHERE')) {
      const col = /WHERE (\w+) = \?/.exec(s)?.[1];
      const value = bound[0];
      return this.users.filter((u) => (u as unknown as Record<string, unknown>)[col!] === value);
    }
    if (s.startsWith('INSERT INTO users')) {
      const email = bound[1] as string | null;
      if (email && this.users.some((u) => u.email === email)) throw new Error('UNIQUE');
      const github = bound[5] as string | null;
      if (github && this.users.some((u) => u.github_id === github)) throw new Error('UNIQUE');
      const google = bound[6] as string | null;
      if (google && this.users.some((u) => u.google_id === google)) throw new Error('UNIQUE');
      this.users.push({
        id: String(bound[0]),
        email,
        password_hash: bound[2] as string | null,
        password_salt: bound[3] as string | null,
        password_iters: bound[4] as number | null,
        github_id: github,
        google_id: google,
        display_name: bound[7] as string | null,
        created_at: Number(bound[8]),
      });
      return [];
    }
    if (s.startsWith('UPDATE users SET')) {
      const id = String(bound[bound.length - 1]);
      const user = this.users.find((u) => u.id === id);
      if (!user) return [];
      if (s.includes('password_hash')) {
        user.password_hash = String(bound[0]);
        user.password_iters = Number(bound[1]);
      } else if (s.includes('github_id')) {
        user.github_id = String(bound[0]);
        user.email = user.email ?? (bound[1] as string | null);
        user.display_name = (bound[2] as string | null) ?? user.display_name;
      } else if (s.includes('google_id')) {
        user.google_id = String(bound[0]);
        user.email = user.email ?? (bound[1] as string | null);
        user.display_name = (bound[2] as string | null) ?? user.display_name;
      }
      return [];
    }
    throw new Error(`Unsupported SQL in test D1: ${s}`);
  }
}

function testEnv(): Env {
  return { DB: new MemoryD1() as unknown as D1Database, ACCOUNTS: new MemoryKV() as unknown as KVNamespace };
}

function cookieFrom(res: Response): string | null {
  const raw = res.headers.get('Set-Cookie') ?? '';
  const match = new RegExp(`${SESSION_COOKIE}=([^;]+)`).exec(raw);
  return match ? `${SESSION_COOKIE}=${match[1]}` : null;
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

test('public account count needs no session and stays 503 until accounts are configured', async () => {
  const missing = await handleRequest(authReq('/auth/count', { origin: PAGES }));
  assert.equal(missing.status, 503);
  const env = testEnv();
  const empty = await handleRequest(authReq('/auth/count', { origin: PAGES }), {}, env);
  assert.equal(empty.status, 200);
  assert.equal(((await empty.json()) as { n: number }).n, 0);
  const created = await handleRequest(
    authReq('/auth/register', {
      method: 'POST',
      origin: PAGES,
      body: JSON.stringify({ email: 'count@example.com', password: 'correct-horse' }),
    }),
    {},
    env,
  );
  assert.equal(created.status, 201);
  const one = await handleRequest(authReq('/auth/count', { origin: PAGES }), {}, env);
  assert.equal(((await one.json()) as { n: number }).n, 1);
});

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

test('accounts return 503 until D1 and KV bindings are configured', async () => {
  const res = await handleRequest(authReq('/auth/me', { origin: PAGES }));
  assert.equal(res.status, 503);
  const body = (await res.json()) as { error?: string };
  assert.equal(body.error, ACCOUNTS_UNCONFIGURED);
});

test('email signup sets an HttpOnly session cookie and hashes the password with PBKDF2', async () => {
  const env = testEnv();
  const res = await handleRequest(
    authReq('/auth/register', {
      method: 'POST',
      origin: PAGES,
      body: JSON.stringify({ email: 'Ada@Example.com', password: 'correct-horse' }),
    }),
    {},
    env,
  );
  assert.equal(res.status, 201);
  const setCookie = res.headers.get('Set-Cookie') ?? '';
  assert.match(setCookie, new RegExp(`${SESSION_COOKIE}=[0-9a-f]+`, 'i'));
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /Secure/i);
  assert.match(setCookie, /SameSite=None/i);
  assert.doesNotMatch(setCookie, /correct-horse/);
  const body = (await res.json()) as { user?: { email?: string; providers?: string[] } };
  assert.equal(body.user?.email, 'ada@example.com');
  assert.deepEqual(body.user?.providers, ['password']);

  const db = env.DB as unknown as MemoryD1;
  assert.equal(db.users.length, 1);
  assert.notEqual(db.users[0]!.password_hash, 'correct-horse');
  assert.equal(db.users[0]!.password_iters, PBKDF2_ITERS);
  assert.ok((db.users[0]!.password_salt ?? '').length >= 16);
  assert.doesNotMatch(JSON.stringify(db.users[0]), /correct-horse/);
});

test('user B cannot read or overwrite user A drawings', async () => {
  const env = testEnv();
  const origin = { origin: PAGES };
  const a = await handleRequest(
    authReq('/auth/register', { method: 'POST', ...origin, body: JSON.stringify({ email: 'a@example.com', password: 'password-a' }) }),
    {},
    env,
  );
  const b = await handleRequest(
    authReq('/auth/register', { method: 'POST', ...origin, body: JSON.stringify({ email: 'b@example.com', password: 'password-b' }) }),
    {},
    env,
  );
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  const cookieA = cookieFrom(a);
  const cookieB = cookieFrom(b);
  assert.ok(cookieA && cookieB);

  const payload = { data: { 'opencharts:drawings:kraken:XRPUSD': '[{"id":"secret-of-a"}]' } };
  const putA = await handleRequest(
    authReq('/sync', { method: 'PUT', ...origin, headers: { Cookie: cookieA, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
    {},
    env,
  );
  assert.equal(putA.status, 200);

  const getB = await handleRequest(authReq('/sync', { ...origin, headers: { Cookie: cookieB } }), {}, env);
  assert.equal(getB.status, 200);
  const bodyB = (await getB.json()) as { data?: Record<string, string> };
  assert.deepEqual(bodyB.data, {});
  assert.ok(!JSON.stringify(bodyB).includes('secret-of-a'));

  const getA = await handleRequest(authReq('/sync', { ...origin, headers: { Cookie: cookieA } }), {}, env);
  const bodyA = (await getA.json()) as { data?: Record<string, string> };
  assert.equal(bodyA.data?.['opencharts:drawings:kraken:XRPUSD'], '[{"id":"secret-of-a"}]');

  const overwrite = await handleRequest(
    authReq('/sync', {
      method: 'PUT',
      ...origin,
      headers: { Cookie: cookieB, 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: { 'opencharts:drawings:kraken:XRPUSD': '[{"id":"from-b"}]' } }),
    }),
    {},
    env,
  );
  assert.equal(overwrite.status, 200);
  const stillA = await handleRequest(authReq('/sync', { ...origin, headers: { Cookie: cookieA } }), {}, env);
  const stillABody = (await stillA.json()) as { data?: Record<string, string> };
  assert.equal(stillABody.data?.['opencharts:drawings:kraken:XRPUSD'], '[{"id":"secret-of-a"}]');

  const noCookie = await handleRequest(authReq('/sync', { ...origin }), {}, env);
  assert.equal(noCookie.status, 401);

  const wrong = await handleRequest(
    authReq('/auth/login', { method: 'POST', ...origin, body: JSON.stringify({ email: 'a@example.com', password: 'wrong-password' }) }),
    {},
    env,
  );
  assert.equal(wrong.status, 401);
  assert.equal((wrong.headers.get('Set-Cookie') ?? '').includes(SESSION_COOKIE + '='), false);

  const login = await handleRequest(
    authReq('/auth/login', { method: 'POST', ...origin, body: JSON.stringify({ email: 'a@example.com', password: 'password-a' }) }),
    {},
    env,
  );
  assert.equal(login.status, 200);
  const cookieLogin = cookieFrom(login);
  assert.ok(cookieLogin);
  const me = await handleRequest(authReq('/auth/me', { ...origin, headers: { Cookie: cookieLogin } }), {}, env);
  const meBody = (await me.json()) as { user?: { email?: string } };
  assert.equal(meBody.user?.email, 'a@example.com');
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

test('GitHub sign-in returns a one-time code and still works when the email list is not an array', async () => {
  resetRateLimit();
  const env = testEnv();
  env.APP_ORIGIN = 'https://swapwick.com/';
  env.GITHUB_CLIENT_ID = 'Iv1.test-client';
  env.GITHUB_CLIENT_SECRET = 'github-secret-not-real';
  const original = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('https://github.com/login/oauth/access_token')) {
      return new Response(JSON.stringify({ access_token: 'gho_test_token' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === 'https://api.github.com/user/emails') {
      return new Response(JSON.stringify({ message: 'no email list' }), { status: 403 });
    }
    if (url === 'https://api.github.com/user') {
      return new Response(JSON.stringify({ id: 42, login: 'ada', name: 'Ada Lovelace', email: null }), { status: 200 });
    }
    return original(input as RequestInfo);
  };
  try {
    const start = await handleRequest(authReq('/auth/github', { origin: 'https://swapwick.com' }), {}, env);
    assert.equal(start.status, 302);
    const authorize = new URL(start.headers.get('Location') ?? '');
    assert.equal(authorize.origin, 'https://github.com');
    assert.equal(authorize.searchParams.get('redirect_uri'), 'https://opencharts-proxy.workers.dev/auth/github/callback');
    assert.equal(authorize.searchParams.get('client_id'), 'Iv1.test-client');
    assert.equal(start.headers.get('Location')?.includes('github-secret-not-real'), false);
    const state = authorize.searchParams.get('state') ?? '';
    const back = await handleRequest(authReq(`/auth/github/callback?code=abc&state=${state}`), {}, env);
    assert.equal(back.status, 302);
    const returned = new URL(back.headers.get('Location') ?? '');
    assert.equal(returned.origin + returned.pathname, 'https://swapwick.com/');
    const hash = new URLSearchParams(returned.hash.replace(/^#/, ''));
    assert.equal(hash.get('account'), 'code');
    const code = hash.get('c') ?? '';
    assert.match(code, /^[0-9a-f]{32,}$/);
    assert.equal(returned.hash.includes('gho_test_token'), false);
    const cookie = back.headers.get('Set-Cookie') ?? '';
    assert.match(cookie, /HttpOnly/);
    assert.equal(cookie.includes(code), false);

    const exchange = await handleRequest(
      authReq('/auth/exchange', { method: 'POST', origin: 'https://swapwick.com', body: JSON.stringify({ code }) }),
      {},
      env,
    );
    assert.equal(exchange.status, 200);
    const body = (await exchange.json()) as { user?: { displayName?: string }; token?: string };
    assert.equal(body.user?.displayName, 'Ada Lovelace');
    assert.match(body.token ?? '', /^[0-9a-f]{32,}$/);
    assert.match(exchange.headers.get('Set-Cookie') ?? '', /Partitioned/);
    const again = await handleRequest(
      authReq('/auth/exchange', { method: 'POST', origin: 'https://swapwick.com', body: JSON.stringify({ code }) }),
      {},
      env,
    );
    assert.equal(again.status, 400);
    const me = await handleRequest(authReq('/auth/me', { origin: 'https://swapwick.com', headers: { Authorization: `Bearer ${body.token}` } }), {}, env);
    assert.equal(me.status, 200);
  } finally {
    globalThis.fetch = original;
  }
});

function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

test('a successful login rehashes a 100000-iteration password up to the current count', async () => {
  const env = testEnv();
  const db = env.DB as unknown as MemoryD1;
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const hash = await hashPassword('correct-horse', salt, 100_000);
  db.users.push({
    id: 'old-user',
    email: 'old@example.com',
    password_hash: hex(hash),
    password_salt: hex(salt),
    password_iters: 100_000,
    github_id: null,
    google_id: null,
    display_name: 'Old',
    created_at: 1,
  });
  const res = await handleRequest(
    authReq('/auth/login', { method: 'POST', origin: PAGES, body: JSON.stringify({ email: 'old@example.com', password: 'correct-horse' }) }),
    {},
    env,
  );
  assert.equal(res.status, 200);
  assert.equal(db.users[0]!.password_iters, PBKDF2_ITERS);
  assert.notEqual(db.users[0]!.password_hash, hex(hash));
  const again = await handleRequest(
    authReq('/auth/login', { method: 'POST', origin: PAGES, body: JSON.stringify({ email: 'old@example.com', password: 'correct-horse' }) }),
    {},
    env,
  );
  assert.equal(again.status, 200);
});

test('OAuth returns only to an allow-listed site, even with a bad APP_ORIGIN', async () => {
  const env = testEnv();
  env.APP_ORIGIN = 'https://evil.example/phish';
  env.GITHUB_CLIENT_ID = 'Iv1.test-client';
  env.GITHUB_CLIENT_SECRET = 'not-real';
  const start = await handleRequest(authReq('/auth/github', { origin: 'https://evil.example' }), {}, env);
  assert.equal(start.status, 302);
  const state = new URL(start.headers.get('Location') ?? '').searchParams.get('state') ?? '';
  const back = await handleRequest(authReq(`/auth/github/callback?error=access_denied&state=${state}`), {}, env);
  const loc = new URL(back.headers.get('Location') ?? 'http://invalid/');
  assert.equal(`${loc.origin}${loc.pathname}`, 'https://swapwick.com/');
  assert.match(loc.hash, /^#account=/);

  env.APP_ORIGIN = undefined;
  const start2 = await handleRequest(authReq('/auth/github', { origin: 'https://not-swapwick.com' }), {}, env);
  const state2 = new URL(start2.headers.get('Location') ?? '').searchParams.get('state') ?? '';
  const back2 = await handleRequest(authReq(`/auth/github/callback?error=access_denied&state=${state2}`), {}, env);
  assert.equal(new URL(back2.headers.get('Location') ?? 'http://invalid/').origin, 'https://swapwick.com');
});

test('same-origin /api sets a first-party cookie and does not return the session token', async () => {
  resetRateLimit();
  const env = testEnv();
  env.APP_ORIGIN = 'https://swapwick.com/';
  env.GITHUB_CLIENT_ID = 'Iv1.test-client';
  env.GITHUB_CLIENT_SECRET = 'github-secret-not-real';
  const original = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('https://github.com/login/oauth/access_token')) {
      return new Response(JSON.stringify({ access_token: 'gho_test_token' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === 'https://api.github.com/user/emails') return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (url === 'https://api.github.com/user') {
      return new Response(JSON.stringify({ id: 7, login: 'ada', name: 'Ada', email: 'ada@example.com' }), { status: 200 });
    }
    return original(input as RequestInfo);
  };
  try {
    const start = await handleRequest(
      new Request('https://swapwick.com/api/auth/github', { headers: { Origin: 'https://swapwick.com' } }),
      {},
      env,
    );
    const authorize = new URL(start.headers.get('Location') ?? '');
    assert.equal(authorize.searchParams.get('redirect_uri'), 'https://opencharts-proxy.opencharts.workers.dev/auth/github/callback');
    const state = authorize.searchParams.get('state') ?? '';
    const back = await handleRequest(new Request(`https://swapwick.com/api/auth/github/callback?code=abc&state=${state}`), {}, env);
    const returned = new URL(back.headers.get('Location') ?? '');
    assert.equal(`${returned.origin}${returned.pathname}`, 'https://swapwick.com/');
    const code = new URLSearchParams(returned.hash.replace(/^#/, '')).get('c') ?? '';
    const cookie = back.headers.get('Set-Cookie') ?? '';
    assert.match(cookie, /SameSite=Lax/i);
    assert.doesNotMatch(cookie, /Partitioned/);
    const exchange = await handleRequest(
      new Request('https://swapwick.com/api/auth/exchange', {
        method: 'POST',
        headers: { Origin: 'https://swapwick.com', 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      }),
      {},
      env,
    );
    assert.equal(exchange.status, 200);
    const body = (await exchange.json()) as { token?: string; user?: { email?: string } };
    assert.equal(body.token, undefined);
    assert.equal(body.user?.email, 'ada@example.com');
    const setCookie = exchange.headers.get('Set-Cookie') ?? '';
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /Secure/);
    assert.match(setCookie, /SameSite=Lax/i);
    assert.doesNotMatch(setCookie, /SameSite=None/i);
  } finally {
    globalThis.fetch = original;
  }
});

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

  const api = await handleRequest(new Request('https://swapwick.com/api/auth/me'));
  assert.equal(api.status, 503);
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
