// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SERVER_PRICE_CHUNK, fetchServerPrices, parseServerPrices, serverPriceKey } from '../src/dex/server-prices';

const ISSUER = 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De';

test('server answer keeps only asked tokens with a usable price or an explicit null', () => {
  const asked = new Set(['AAA:r1', 'BBB:r1', 'CCC:r1', 'DDD:r1']);
  const out = parseServerPrices({ prices: { 'AAA:r1': 1.5, 'BBB:r1': null, 'CCC:r1': -2, 'DDD:r1': '3', 'ZZZ:r1': 9 } }, asked);
  assert.deepEqual([...out.entries()], [['AAA:r1', 1.5], ['BBB:r1', null]]);
  assert.equal(parseServerPrices(null, asked).size, 0);
  assert.equal(parseServerPrices({ prices: 5 }, asked).size, 0);
});

test('tokens are sent in chunks and a failed chunk only loses its own tokens', async () => {
  const tokens = Array.from({ length: SERVER_PRICE_CHUNK + 5 }, (_, i) => ({ currency: `T${String(i).padStart(2, '0')}`, issuer: ISSUER }));
  const urls: string[] = [];
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    const asked = decodeURIComponent(url.split('t=')[1] ?? '').split(',');
    if (asked.length <= 5) return new Response('nope', { status: 502 });
    return new Response(JSON.stringify({ prices: Object.fromEntries(asked.map((k) => [k, 2])) }), { status: 200 });
  }) as typeof fetch;
  const out = await fetchServerPrices('https://p.example', 'xahau', tokens, fakeFetch);
  assert.equal(urls.length, 2);
  assert.ok(urls.every((u) => u.startsWith('https://p.example/dex/xahau/prices?t=')));
  assert.equal(out.size, SERVER_PRICE_CHUNK);
  assert.equal(out.get(serverPriceKey(tokens[0]!)), 2);
  assert.equal(out.has(serverPriceKey(tokens[SERVER_PRICE_CHUNK + 1]!)), false);
});

test('no proxy, no tokens or a thrown fetch gives an empty map', async () => {
  const boom = (async () => {
    throw new Error('offline');
  }) as typeof fetch;
  assert.equal((await fetchServerPrices('', 'xrpl', [{ currency: 'AAA', issuer: ISSUER }], boom)).size, 0);
  assert.equal((await fetchServerPrices('https://p.example', 'xrpl', [], boom)).size, 0);
  assert.equal((await fetchServerPrices('https://p.example', 'xrpl', [{ currency: 'AAA', issuer: ISSUER }], boom)).size, 0);
});
