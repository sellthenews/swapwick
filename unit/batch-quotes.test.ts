import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  publicRpc,
  ammSpot,
  batchQuotes,
  markFromTouch,
  parseIds,
  parseQuoteId,
  touchFromOffers,
  type QuoteLedger,
  type RpcFn,
} from '../functions/_lib/quotes.ts';
import {
  batchQuotesUrl,
  fetchBatchQuotes,
  parseBatchQuotes,
  resetBatchQuotesForTests,
} from '../src/dex/batch-quotes.ts';

const RLUSD_ISSUER = 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De';
const USDC = '5553444300000000000000000000000000000000';
const USDC_ISSUER = 'rGm7WCVp9gb4jZHWTEtGUr4dd74z2XuWhE';
const PHNIX = '50484E4958000000000000000000000000000000';
const PHNIX_ISSUER = 'rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN';
const RLUSD_POOL = 'amm:xrpl:rhWTXC2m2gGGA9WozUaoMm6kLAVPb1tcS3';

test('parseQuoteId: AMM XRP/RLUSD, inverted XRP/USDC, standard gt and book pairs', () => {
  const amm = parseQuoteId(RLUSD_POOL);
  assert.equal(amm?.kind, 'amm');
  assert.equal(amm?.base, 'XRP');
  assert.equal(amm?.quote, 'RLUSD');
  assert.equal(amm?.quoteIssuer, RLUSD_ISSUER);
  assert.equal(parseQuoteId('amm:xrpl:rSomeOtherPoolAccountxxxxxxxxxxxxxx'), null);

  const inv = parseQuoteId(`gt:xrpl:${USDC}.${USDC_ISSUER}_XRP:inv`);
  assert.equal(inv?.base, 'XRP');
  assert.equal(inv?.quote, 'USDC');
  assert.equal(inv?.quoteIssuer, USDC_ISSUER);
  assert.equal(inv?.baseIssuer, undefined);

  const phnix = parseQuoteId(`gt:xrpl:${PHNIX}.${PHNIX_ISSUER}_XRP`);
  assert.equal(phnix?.base, 'PHNIX');
  assert.equal(phnix?.baseIssuer, PHNIX_ISSUER);
  assert.equal(phnix?.quote, 'XRP');

  const xah = parseQuoteId('book:xahau:XAH:USD.rhub8VRN55s94qWKDv6jmDy1pUykJzF3wq');
  assert.equal(xah?.ledger, 'xahau');
  assert.equal(xah?.base, 'XAH');
  assert.equal(xah?.quote, 'USD');
  assert.equal(xah?.quoteIssuer, 'rhub8VRN55s94qWKDv6jmDy1pUykJzF3wq');

  const held = parseQuoteId(`book:xrpl:${PHNIX}.${PHNIX_ISSUER}_XRP`);
  assert.equal(held?.base, 'PHNIX');
  assert.equal(held?.baseIssuer, PHNIX_ISSUER);
  assert.equal(held?.quote, 'XRP');

  assert.equal(parseQuoteId('gt:eth:0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640'), null);
  assert.equal(parseQuoteId(''), null);
});

test('parseIds dedupes and caps', () => {
  assert.deepEqual(parseIds('a,b,a,,c'), ['a', 'b', 'c']);
  const many = Array.from({ length: 60 }, (_, i) => `id${i}`).join(',');
  assert.equal(parseIds(many).length, 8);
});

test('book math: XRP priced in USDC is USDC per XRP in both offer directions', () => {
  const asks = [{ TakerGets: '100000000', TakerPays: { currency: USDC, issuer: USDC_ISSUER, value: '76' } }];
  const bids = [{ TakerGets: { currency: USDC, issuer: USDC_ISSUER, value: '74' }, TakerPays: '100000000' }];
  const t = touchFromOffers(asks, bids, 'XRP', 'USDC', 'XRP');
  assert.equal(t.ask, 0.76);
  assert.equal(t.bid, 0.74);
  assert.ok(Math.abs((t.mid ?? 0) - 0.75) < 1e-12);
});

test('AMM spot is oriented to quote per base; wide book mark', () => {
  const amm = { amount: '2000000000000', amount2: { currency: '524C555344000000000000000000000000000000', issuer: RLUSD_ISSUER, value: '1520000' } };
  assert.equal(ammSpot(amm, 'XRP', 'XRP'), 0.76);
  assert.ok(Math.abs((ammSpot(amm, 'RLUSD', 'XRP') ?? 0) - 1 / 0.76) < 1e-9);
  assert.equal(markFromTouch({ bid: 0.7, ask: 0.9 }, 0.76), 0.76);
  assert.equal(markFromTouch({ bid: 0.7, ask: 0.9 }, null), 0.7);
});

interface Px { now: number; old: number | null; wideOld?: boolean }

/** Fake XRP/<token> markets. Books are tight around `now`, and around `old` 21 600 ledgers earlier. */
function fakeRpc(prices: Record<string, Px>, calls: { ledger: number }): RpcFn {
  return async (_ledger: QuoteLedger, method, params) => {
    if (method === 'ledger') {
      calls.ledger++;
      return { ledger: { ledger_index: 1_000_000 } };
    }
    if (method === 'amm_info') {
      const a2 = params.asset2 as { currency: string; issuer: string } | undefined;
      const acct = params.amm_account as string | undefined;
      const issuer = acct ? RLUSD_ISSUER : a2?.issuer ?? '';
      const p = prices[issuer];
      return { amm: { account: 'rPool', amount: '1000000000000', amount2: { currency: 'USD', issuer, value: String(1_000_000 * (p?.now ?? 1)) } } };
    }
    const gets = params.taker_gets as { currency: string; issuer?: string };
    const pays = params.taker_pays as { currency: string; issuer?: string };
    const token = [gets, pays].find((s) => s.currency !== 'XRP' && s.currency !== 'XAH');
    const p = prices[token?.issuer ?? ''];
    const idx = params.ledger_index;
    const isOld = typeof idx === 'number';
    if (isOld) assert.equal(idx, 1_000_000 - 21_600);
    const px = isOld ? p?.old : p?.now;
    if (px == null || !p) return { offers: [] };
    const spread = isOld && p.wideOld ? 1.5 : 1.001;
    // px is quote per base. side 'ask' = taker gets base (params as for asks); here detected from the pair orientation.
    const xrpIsBase = [RLUSD_ISSUER, USDC_ISSUER].includes(token?.issuer ?? '');
    const isAsk = xrpIsBase ? gets.currency === 'XRP' : gets.currency !== 'XRP';
    const level = isAsk ? px * Math.sqrt(spread) : px / Math.sqrt(spread);
    if (xrpIsBase) {
      // XRP/<token>, price token per XRP
      if (isAsk) return { offers: [{ TakerGets: '100000000', TakerPays: { currency: pays.currency, issuer: pays.issuer, value: String(100 * level) } }] };
      return { offers: [{ TakerGets: { currency: gets.currency, issuer: gets.issuer, value: String(100 * level) }, TakerPays: '100000000' }] };
    }
    // <token>/XRP, price XRP per token
    if (isAsk) return { offers: [{ TakerGets: { currency: gets.currency, issuer: gets.issuer, value: '100' }, TakerPays: String(Math.round(100 * level * 1_000_000)) }] };
    return { offers: [{ TakerGets: '100000000', TakerPays: { currency: pays.currency, issuer: pays.issuer, value: String(100 / level) } }] };
  };
}

test('batch quotes: XRP/RLUSD and XRP/USDC in stablecoin per XRP, 24 h change on that price, one ledger call', async () => {
  const calls = { ledger: 0 };
  const rpc = fakeRpc({
    [RLUSD_ISSUER]: { now: 0.76, old: 0.8 },
    [USDC_ISSUER]: { now: 0.75, old: 0.75 },
    [PHNIX_ISSUER]: { now: 0.02, old: 0.01 },
  }, calls);
  const ids = [RLUSD_POOL, `gt:xrpl:${USDC}.${USDC_ISSUER}_XRP:inv`, `gt:xrpl:${PHNIX}.${PHNIX_ISSUER}_XRP`];
  const out = await batchQuotes(ids, rpc);
  assert.equal(calls.ledger, 1);
  const rlusd = out[ids[0]!]!;
  assert.ok(Math.abs(rlusd.last! - 0.76) < 1e-6, String(rlusd.last));
  assert.ok(Math.abs(rlusd.change24hPct! - ((0.76 - 0.8) / 0.8) * 100) < 1e-3, String(rlusd.change24hPct));
  const usdc = out[ids[1]!]!;
  assert.ok(Math.abs(usdc.last! - 0.75) < 1e-6, String(usdc.last));
  assert.ok(Math.abs(usdc.change24hPct!) < 1e-6);
  const phnix = out[ids[2]!]!;
  assert.ok(Math.abs(phnix.last! - 0.02) < 1e-7, String(phnix.last));
  assert.ok(Math.abs(phnix.change24hPct! - 100) < 1e-3, String(phnix.change24hPct));
});

test('batch quotes: wide book 24 h ago gives no change; unknown ids give nulls without failing the batch', async () => {
  const calls = { ledger: 0 };
  const rpc = fakeRpc({ [PHNIX_ISSUER]: { now: 0.02, old: 0.01, wideOld: true } }, calls);
  const id = `gt:xrpl:${PHNIX}.${PHNIX_ISSUER}_XRP`;
  const out = await batchQuotes([id, 'gt:eth:0xabc'], rpc);
  assert.ok(out[id]!.last! > 0);
  assert.equal(out[id]!.change24hPct, null);
  assert.deepEqual(out['gt:eth:0xabc'], { last: null, change24hPct: null });
});

test('client: batch url and parsing', () => {
  assert.equal(batchQuotesUrl('/', ['a:b', 'c']), '/api/quotes?ids=a%3Ab,c');
  const parsed = parseBatchQuotes(
    { quotes: { a: { last: 0.76, change24hPct: -1.2 }, b: { last: null, change24hPct: null }, c: { last: -1 }, d: { last: 2, change24hPct: 'x' }, e: { last: 3 } } },
    new Set(['a', 'b', 'c', 'd']),
  );
  assert.deepEqual([...parsed], [['a', { last: 0.76, change24hPct: -1.2 }], ['d', { last: 2, change24hPct: null }]]);
  assert.equal(parseBatchQuotes('<html>', new Set(['a'])).size, 0);
});

test('client: falls back (null) when /api/quotes is missing, HTML, or errors', async () => {
  resetBatchQuotesForTests();
  const html = (async () => new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch;
  assert.equal(await fetchBatchQuotes(['a'], html, '/'), null);
  let asked = 0;
  const counting = (async () => {
    asked++;
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  assert.equal(await fetchBatchQuotes(['a'], counting, '/'), null);
  assert.equal(asked, 0);

  resetBatchQuotesForTests();
  const notFound = (async () => new Response('nope', { status: 404 })) as unknown as typeof fetch;
  assert.equal(await fetchBatchQuotes(['a'], notFound, '/'), null);

  resetBatchQuotesForTests();
  const offline = (async () => {
    throw new Error('offline');
  }) as unknown as typeof fetch;
  assert.equal(await fetchBatchQuotes(['a'], offline, '/'), null);

  resetBatchQuotesForTests();
  const ok = (async () =>
    new Response(JSON.stringify({ quotes: { a: { last: 1.5, change24hPct: 2 } } }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
  const got = await fetchBatchQuotes(['a', 'b'], ok, '/');
  assert.ok(got);
  assert.deepEqual(got!.get('a'), { last: 1.5, change24hPct: 2 });
  assert.equal(got!.has('b'), false);
  resetBatchQuotesForTests();
});

test('publicRpc: a node answering slowDown (rate limit) is skipped and the next node answers', async () => {
  const seen: string[] = [];
  const fake = (async (url: string) => {
    seen.push(String(url));
    if (String(url).includes('honeycluster')) {
      return new Response(JSON.stringify({ result: { status: 'error', error: 'slowDown', error_message: 'rate limit: units quota exhausted' } }), { status: 200 });
    }
    return new Response(JSON.stringify({ result: { status: 'success', ledger: { ledger_index: 5 } } }), { status: 200 });
  }) as unknown as typeof fetch;
  const rpc = publicRpc(fake);
  const a = await rpc('xrpl', 'ledger', { ledger_index: 'validated' });
  assert.equal((a.ledger as { ledger_index: number }).ledger_index, 5);
  await rpc('xrpl', 'book_offers', {});
  // The rate-limited node is not asked again within the same invocation.
  assert.equal(seen.filter((u) => u.includes('honeycluster')).length, 1);
  assert.equal(seen.length, 3);
});

test('client: chunks visible pairs into groups of 8', async () => {
  resetBatchQuotesForTests();
  const urls: string[] = [];
  const fake = (async (url: string) => {
    urls.push(String(url));
    return new Response(JSON.stringify({ quotes: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  const ids = Array.from({ length: 20 }, (_, i) => `id${i}`);
  const got = await fetchBatchQuotes(ids, fake, '/');
  assert.ok(got);
  assert.equal(urls.length, 3);
  assert.deepEqual(urls.map((u) => u.split('ids=')[1]!.split(',').length), [8, 8, 4]);
  resetBatchQuotesForTests();
});
