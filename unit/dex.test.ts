// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';

import { currencyCode, getDexNetwork, rippleToUnix, unixToRipple, amountValue, RIPPLE_EPOCH } from '../src/sources/dex-networks';
import { aggregateTrades, bookQualityToPrice, currencySpec, estimateLedgerIndex, mergeSamples, midFromBooks, parseAmmInfo, tradesFromAccountTx, isRetryableLedgerError, isWorkerOverQuota, ledgerRpc, proxyThenOneNode, raceLedgerRound, retryDelayMs, setLedgerFetchForTests, setLedgerLinkForTests, slowLinkFromHints, slowScriptTransfer, shouldStopAccountTxPaging, shouldTryWorkerFallback, initialSampleCount, winnerThenOther } from '../src/sources/ledger-rpc';
import { afterCandleLoad, beginCandleLoad, endCandleLoad } from '../src/sources/candle-priority';
import { candlesFromOhlcvList, geckoTimeframe, poolFromGecko } from '../src/sources/geckoterminal';
import { dex, parseDexPairId } from '../src/sources/dex';
import { displayPairName } from '../src/sources/catalog';
import { formatOhlcPrice, priceDecimals } from '../src/ohlc-legend';
import { buildOffer, OFFER_FLAGS } from '../src/dex/tx';
import { executionPrice } from '../src/dex/swap-exec';

test('getDexNetwork lists XRPL AMM and Xahau books only', () => {
  assert.equal(getDexNetwork('xrpl')?.kind, 'amm');
  assert.equal(getDexNetwork('xahau')?.kind, 'book');
  assert.equal(getDexNetwork('xahau')?.native, 'XAH');
  assert.equal(getDexNetwork('eth'), undefined);
  assert.equal(getDexNetwork('sui-network'), undefined);
  assert.equal(getDexNetwork('ton'), undefined);
  assert.equal(getDexNetwork('sui'), undefined);
  assert.equal(getDexNetwork('nope'), undefined);
});

test('currencyCode decodes 160-bit hex tickers and ripple time converts', () => {
  assert.equal(currencyCode('524C555344000000000000000000000000000000'), 'RLUSD');
  assert.equal(currencyCode('EVR'), 'EVR');
  assert.equal(rippleToUnix(0), RIPPLE_EPOCH);
  assert.equal(unixToRipple(RIPPLE_EPOCH + 10), 10);
  const native = amountValue('1000000', 'XRP');
  assert.deepEqual(native, { currency: 'XRP', value: 1 });
});

test('parseDexPairId understands AMM, book, and GeckoTerminal ids', () => {
  const amm = parseDexPairId('amm:xrpl:rhWTXC2m2gGGA9WozUaoMm6kLAVPb1tcS3');
  assert.equal(amm?.kind, 'amm');
  assert.equal(amm?.account, 'rhWTXC2m2gGGA9WozUaoMm6kLAVPb1tcS3');
  const book = parseDexPairId('book:xahau:XAH:EVR.rEvernodee8dJLaFsujS6q1EiXvZYmHXr8');
  assert.equal(book?.kind, 'book');
  assert.equal(book?.label, 'XAH/EVR');
  assert.equal(book?.quoteIssuer, 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8');
  const gt = parseDexPairId('gt:eth:0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640');
  assert.equal(gt?.kind, 'gt');
  assert.equal(gt?.address, '0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640');
  assert.equal(parseDexPairId('nope'), undefined);
});

test('tradesFromAccountTx keeps opposite-reserve swaps and skips same-way moves', () => {
  const account = 'rAMM';
  const txs = [
    {
      tx: { date: 100 },
      meta: {
        AffectedNodes: [
          {
            ModifiedNode: {
              LedgerEntryType: 'AccountRoot',
              FinalFields: { Account: account, Balance: '2000000' },
              PreviousFields: { Balance: '1000000' },
            },
          },
          {
            ModifiedNode: {
              LedgerEntryType: 'RippleState',
              FinalFields: {
                Balance: { currency: 'USD', issuer: 'rIOU', value: '10' },
                HighLimit: { issuer: account, currency: 'USD' },
                LowLimit: { issuer: 'rUser', currency: 'USD' },
              },
              PreviousFields: { Balance: { currency: 'USD', issuer: 'rIOU', value: '20' } },
            },
          },
        ],
      },
    },
  ];
  const trades = tradesFromAccountTx(txs, account, 'XRP');
  assert.equal(trades.length, 1);
  assert.equal(trades[0]!.volume, 1);
  assert.equal(trades[0]!.price, 5);
  assert.equal(trades[0]!.time, RIPPLE_EPOCH + 100);
});

test('aggregateTrades and mergeSamples fill candle buckets', () => {
  const trades = [
    { time: 100, price: 2, volume: 1 },
    { time: 110, price: 4, volume: 3 },
    { time: 200, price: 5, volume: 1 },
  ];
  const candles = aggregateTrades(trades, 100);
  assert.equal(candles.length, 2);
  assert.deepEqual(candles[0], { time: 100, open: 2, high: 4, low: 2, close: 4, volume: 4 });
  const merged = mergeSamples(candles, [{ time: 0, price: 1 }, { time: 100, price: 99 }]);
  assert.equal(merged[0]!.time, 0);
  assert.equal(merged[0]!.close, 1);
  assert.equal(merged.find((c) => c.time === 100)?.close, 4);
});

test('book mid and quality convert both sides of an order book', () => {
  const ask = bookQualityToPrice(
    { TakerGets: '1000000', TakerPays: { currency: 'USD', issuer: 'rI', value: '2' } },
    'XRP',
    'USD',
    'XRP',
  );
  const bid = bookQualityToPrice(
    { TakerGets: { currency: 'USD', issuer: 'rI', value: '3' }, TakerPays: '1000000' },
    'XRP',
    'USD',
    'XRP',
  );
  assert.equal(ask, 2);
  assert.equal(bid, 3);
  assert.deepEqual(midFromBooks([3], [2]), { bid: 3, ask: 2, mid: 2.5 });
});

test('parseAmmInfo and ledger index estimate', () => {
  const snap = parseAmmInfo(
    {
      amm: {
        account: 'rAMM',
        amount: '2000000',
        amount2: { currency: 'USD', issuer: 'rI', value: '10' },
      },
    },
    'XRP',
  );
  assert.equal(snap?.price, 5);
  assert.equal(estimateLedgerIndex(1000, 1_000_000, 999_996), 999);
});

test('GeckoTerminal pool, timeframe, and OHLCV helpers', () => {
  const pool = poolFromGecko(
    {
      attributes: { address: '0xabc', name: 'WETH / USDC 0.05%', reserve_in_usd: '10' },
      relationships: { network: { data: { id: 'eth' } } },
    },
    'base',
  );
  assert.equal(pool?.id, 'gt:eth:0xabc');
  assert.equal(pool?.base, 'WETH');
  assert.equal(pool?.quote, 'USDC');
  assert.deepEqual(geckoTimeframe('4h'), { timeframe: 'hour', aggregate: 4 });
  assert.equal(geckoTimeframe('13m'), null);
  const candles = candlesFromOhlcvList([[200, 1, 3, 0.5, 2, 9]], 0);
  assert.deepEqual(candles[0], { time: 200, open: 1, high: 3, low: 0.5, close: 2, volume: 9 });
});

test('non-standard currency codes are sent as 160-bit hex', () => {
  assert.equal(currencySpec('PHNIX', 'rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN', 'XRP').currency, '50484E4958000000000000000000000000000000');
  assert.equal(currencySpec('USD', 'rhub8VRN55s94qWKDv6jmDy1pUykJzF3wq', 'XRP').currency, 'USD');
  assert.deepEqual(currencySpec('XRP', undefined, 'XRP'), { currency: 'XRP' });
});

test('tooBusy and Worker 418 are retryable; Worker is not used for a busy official node', () => {
  assert.equal(isRetryableLedgerError('rate limit: units quota (2000 per 10s) exhausted, retry in ~13892ms'), true);
  assert.equal(isRetryableLedgerError('tooBusy'), true);
  assert.equal(isWorkerOverQuota('HTTP 418 for https://opencharts-proxy.opencharts.workers.dev/dex/rpc/xrpl'), true);
  assert.equal(isWorkerOverQuota('usage exceeded'), true);
  assert.equal(shouldTryWorkerFallback('tooBusy'), false);
  assert.equal(shouldTryWorkerFallback('rate limit: units quota exhausted'), false);
  assert.equal(shouldTryWorkerFallback('HTTP 418 for https://opencharts-proxy.opencharts.workers.dev/dex/rpc/xrpl'), false);
  assert.equal(shouldTryWorkerFallback('Failed to fetch'), true);
  assert.equal(shouldStopAccountTxPaging(0, new Error('tooBusy')), false);
  assert.equal(shouldStopAccountTxPaging(12, new Error('tooBusy')), true);
  assert.equal(retryDelayMs('rate limit exhausted, retry in ~200ms', 0), 200);
  assert.equal(initialSampleCount('1D', false), 16);
  assert.ok(initialSampleCount('1D', true) < 120);
});

test('ledgerRpc retries a reachable tooBusy official node and ignores Worker 418', async () => {
  const calls: string[] = [];
  let clusterHits = 0;
  setLedgerFetchForTests(async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('workers.dev')) {
      return new Response('usage exceeded', { status: 418 });
    }
    if (url.includes('ripple.com') || url.includes('honeycluster.io')) {
      return Promise.reject(new TypeError('Failed to fetch'));
    }
    clusterHits += 1;
    if (clusterHits <= 2) {
      return new Response(
        JSON.stringify({
          result: {
            status: 'error',
            error: 'tooBusy',
            error_message: 'rate limit: units quota exhausted, retry in ~200ms',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({
        result: {
          status: 'success',
          amm: { account: 'rAMM', amount: '1000000', amount2: { currency: 'USD', issuer: 'rI', value: '2' } },
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  });
  try {
    const network = getDexNetwork('xrpl')!;
    const result = await ledgerRpc<{ amm?: { account?: string } }>(network, 'amm_info', { amm_account: 'rAMM' });
    assert.equal(result.amm?.account, 'rAMM');
    assert.equal(calls.filter((u) => u.includes('workers.dev')).length, 1);
    assert.equal(calls.some((u) => u.includes('s1.ripple.com')), true);
    assert.ok(clusterHits >= 3);
    assert.equal(calls.some((u) => u.includes('honeycluster.io')), true);
  } finally {
    setLedgerFetchForTests(null);
  }
});

test('the browser race keeps the first good reply and drops a Worker 418', async () => {
  setLedgerFetchForTests(async (input) => {
    const url = String(input);
    if (url.includes('workers.dev')) return new Response('usage exceeded', { status: 418 });
    if (url.includes('slow.example')) {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return new Response(JSON.stringify({ result: { status: 'success', node: 'slow' } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ result: { status: 'success', node: 'fast' } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  try {
    const round = await raceLedgerRound(
      ['https://slow.example/', 'https://fast.example/'],
      { method: 'server_info', params: [{}] },
      'https://proxy.workers.dev/dex/rpc/xrpl',
    );
    assert.equal((round.result as { node?: string } | null)?.node, 'fast');
  } finally {
    setLedgerFetchForTests(null);
  }
});

test('a slow link asks one public node, then the worker', async () => {
  const calls: string[] = [];
  setLedgerFetchForTests(async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('fallback.example')) return new Response('no', { status: 503 });
    if (url.includes('workers.dev')) {
      return new Response(JSON.stringify({ result: { status: 'success', node: 'worker' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('unused', { status: 500 });
  });
  try {
    const round = await proxyThenOneNode(
      ['https://fallback.example/', 'https://other.example/'],
      { method: 'server_info', params: [{}] },
      'https://proxy.workers.dev/dex/rpc/xrpl',
    );
    assert.equal((round.result as { node?: string } | null)?.node, 'worker');
    assert.equal(calls.some((url) => url.includes('other.example')), false);
    assert.equal(calls.filter((url) => url.includes('fallback.example')).length, 1);
    assert.equal(calls.filter((url) => url.includes('workers.dev')).length, 1);
  } finally {
    setLedgerFetchForTests(null);
    setLedgerLinkForTests(null);
  }
});

test('a stuck winner fails over to the other node before the long timeout', async () => {
  setLedgerFetchForTests(async (input, init) => {
    const url = String(input);
    if (url.includes('stuck.example')) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 5_000);
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        });
      });
      return new Response('late', { status: 200 });
    }
    return new Response(JSON.stringify({ result: { status: 'success', node: 'other' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  const started = Date.now();
  try {
    const round = await winnerThenOther(
      'https://stuck.example/',
      ['https://other.example/', 'https://proxy.workers.dev/dex/rpc/xrpl'],
      { method: 'server_info', params: [{}] },
      40,
    );
    assert.equal((round.result as { node?: string } | null)?.node, 'other');
    assert.ok(Date.now() - started < 1_000);
  } finally {
    setLedgerFetchForTests(null);
    setLedgerLinkForTests(null);
  }
});

test('slow link hints cover 2g, 3g, slow-4g, save-data, and a slow first RTT', () => {
  assert.equal(slowLinkFromHints({ effectiveType: '4g' }), false);
  assert.equal(slowLinkFromHints({ effectiveType: '2g' }), true);
  assert.equal(slowLinkFromHints({ effectiveType: '3g' }), true);
  assert.equal(slowLinkFromHints({ effectiveType: 'slow-4g' }), true);
  assert.equal(slowLinkFromHints({ saveData: true }), true);
  assert.equal(slowLinkFromHints({ rttMs: 300 }), false);
  assert.equal(slowLinkFromHints({ rttMs: 301 }), true);
  assert.equal(slowScriptTransfer(30, 207_000), false);
  assert.equal(slowScriptTransfer(1763, 207_000), true);
  assert.equal(slowScriptTransfer(900, 20_000), false);
});

test('the live book waits until the candle load finishes', async () => {
  beginCandleLoad();
  let open = false;
  const pending = afterCandleLoad().then(() => {
    open = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(open, false);
  endCandleLoad();
  await pending;
  assert.equal(open, true);
});

test('account_tx skips the recent-history XRPL node', async () => {
  const calls: string[] = [];
  setLedgerFetchForTests(async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('s1.ripple.com')) throw new Error('s1 is not full history');
    if (!url.includes('honeycluster.io')) return Promise.reject(new TypeError('Failed to fetch'));
    return new Response(JSON.stringify({ result: { status: 'success', transactions: [] } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  try {
    const network = getDexNetwork('xrpl')!;
    await ledgerRpc(network, 'account_tx', { account: 'rX' });
    assert.equal(calls.some((u) => u.includes('s1.ripple.com')), false);
    assert.equal(calls.some((u) => u.includes('honeycluster.io')), true);
    assert.equal(calls[0]?.includes('xrplcluster.com'), true);
  } finally {
    setLedgerFetchForTests(null);
  }
});

test('DEX candles stay available when a later account_tx page is rate limited', async () => {
  let accountPages = 0;
  setLedgerFetchForTests(async (input, init) => {
    const url = String(input);
    if (url.includes('workers.dev')) return new Response('usage exceeded', { status: 418 });
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
    const method = body.method;
    if (method === 'amm_info') {
      return new Response(
        JSON.stringify({
          result: {
            amm: {
              account: 'rhWTXC2m2gGGA9WozUaoMm6kLAVPb1tcS3',
              amount: '2000000',
              amount2: { currency: 'USD', issuer: 'rI', value: '10' },
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (method === 'account_tx') {
      accountPages += 1;
      if (accountPages > 1) {
        return new Response(
          JSON.stringify({
            result: {
              status: 'error',
              error: 'tooBusy',
              error_message: 'rate limit: units quota exhausted, retry in ~200ms',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const account = 'rhWTXC2m2gGGA9WozUaoMm6kLAVPb1tcS3';
      const nowRipple = Math.floor(Date.now() / 1000) - 946684800;
      return new Response(
        JSON.stringify({
          result: {
            transactions: [
              {
                tx: { date: nowRipple - 60 },
                meta: {
                  AffectedNodes: [
                    {
                      ModifiedNode: {
                        LedgerEntryType: 'AccountRoot',
                        FinalFields: { Account: account, Balance: '2000000' },
                        PreviousFields: { Balance: '1000000' },
                      },
                    },
                    {
                      ModifiedNode: {
                        LedgerEntryType: 'RippleState',
                        FinalFields: {
                          Balance: { currency: 'USD', issuer: 'rI', value: '10' },
                          HighLimit: { issuer: account, currency: 'USD' },
                          LowLimit: { issuer: 'rUser', currency: 'USD' },
                        },
                        PreviousFields: { Balance: { currency: 'USD', issuer: 'rI', value: '20' } },
                      },
                    },
                  ],
                },
              },
            ],
            marker: { ledger: 1, seq: 1 },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ result: { status: 'error', error: 'unexpected' } }), { status: 200 });
  });
  try {
    const candles = await dex.fetchCandles('amm:xrpl:rhWTXC2m2gGGA9WozUaoMm6kLAVPb1tcS3', '1D');
    assert.ok(candles.length >= 1);
    assert.ok(candles[candles.length - 1]!.close > 0);
  } finally {
    setLedgerFetchForTests(null);
  }
});

import {
  CURATED_XRPL_PAIRS,
  XAHAU_DEFAULT_PAIR,
  XRPL_DEFAULT_PAIR,
  curatedPairsFor,
  encodeXrplCurrency,
  geckoXrplPoolAddress,
  invertCandles,
  mergeDexPairs,
  parseClassicAddress,
  parseGeckoXrplAddress,
  parseLedgerTokenInput,
  usdPerXahFromExchange,
  xahauExchangesUrl,
} from '../src/sources/ledger-tokens';
import { defaultPairsForNetwork, searchDexSymbols } from '../src/sources/dex';

test('XRPL currency encoding and GeckoTerminal pool addresses', () => {
  assert.equal(encodeXrplCurrency('USD'), 'USD');
  assert.equal(encodeXrplCurrency('PHNIX'), '50484E4958000000000000000000000000000000');
  assert.equal(encodeXrplCurrency('524C555344000000000000000000000000000000'), '524C555344000000000000000000000000000000');
  const addr = geckoXrplPoolAddress('PHNIX', 'rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN');
  assert.equal(addr, '50484E4958000000000000000000000000000000.rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN_XRP');
  const parsed = parseGeckoXrplAddress(addr);
  assert.equal(parsed?.currency, 'PHNIX');
  assert.equal(parsed?.issuer, 'rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN');
  assert.equal(parsed?.quote, 'XRP');
});

test('paste currency+issuer in several forms, and bare classic addresses', () => {
  const dotted = parseLedgerTokenInput('SOLO.rsoLo2S1kiGeCcn6hCUXVrCpGMWLrRrLZz');
  assert.equal(dotted?.currency, 'SOLO');
  assert.equal(dotted?.issuer, 'rsoLo2S1kiGeCcn6hCUXVrCpGMWLrRrLZz');
  const spaced = parseLedgerTokenInput('PHNIX rDFXbW2ZZCG5WgPtqwNiA2xZokLMm9ivmN');
  assert.equal(spaced?.currency, 'PHNIX');
  const plus = parseLedgerTokenInput('USD+rvYAfWj5gh67oV6fW32ZzP3Aw4Eubs59B');
  assert.equal(plus?.currency, 'USD');
  assert.equal(parseClassicAddress('rhWTXC2m2gGGA9WozUaoMm6kLAVPb1tcS3'), 'rhWTXC2m2gGGA9WozUaoMm6kLAVPb1tcS3');
  assert.equal(parseLedgerTokenInput('rhWTXC2m2gGGA9WozUaoMm6kLAVPb1tcS3'), null);
});

test('invertCandles flips an RLUSD/XRP candle to XRP/RLUSD', () => {
  const [row] = invertCandles([{ time: 1, open: 2, high: 4, low: 1, close: 2, volume: 10 }]);
  assert.equal(row!.open, 0.5);
  assert.equal(row!.close, 0.5);
  assert.equal(row!.high, 1);
  assert.equal(row!.low, 0.25);
  assert.equal(row!.volume, 20);
});

test('parseDexPairId understands dotted XRPL GeckoTerminal ids and invert', () => {
  const addr = '524C555344000000000000000000000000000000.rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De_XRP';
  const raw = parseDexPairId(`gt:xrpl:${addr}`);
  assert.equal(raw?.kind, 'gt');
  assert.equal(raw?.address, addr);
  assert.equal(raw?.label, 'RLUSD/XRP');
  assert.equal(raw?.invert, false);
  const inv = parseDexPairId(`gt:xrpl:${addr}:inv`);
  assert.equal(inv?.label, 'XRP/RLUSD');
  assert.equal(inv?.base, 'XRP');
  assert.equal(inv?.quote, 'RLUSD');
  assert.equal(inv?.invert, true);
});

test('tiny prices keep significant digits', () => {
  assert.equal(formatOhlcPrice(0.00000612).replace(/,/g, ''), '0.00000612');
  assert.ok(priceDecimals(0.00000612) >= 8);
  assert.ok(priceDecimals(0.8) >= 4 && priceDecimals(0.8) <= 6);
});

test('the XRP chart is RLUSD per XRP, and the XAH chart is USD per XAH', () => {
  assert.equal(XRPL_DEFAULT_PAIR.base, 'XRP');
  assert.equal(XRPL_DEFAULT_PAIR.quote, 'RLUSD');
  assert.equal(XRPL_DEFAULT_PAIR.invert, true);
  const gecko = invertCandles([{ time: 1, open: 1.30895, high: 1.31354, low: 1.29484, close: 1.30895, volume: 10 }]);
  assert.ok(gecko[0]!.close > 0.7 && gecko[0]!.close < 0.8);
  const phnix = CURATED_XRPL_PAIRS.find((pair) => pair.base === 'PHNIX');
  assert.equal(phnix?.quote, 'XRP');
  assert.equal(Boolean(phnix?.invert), false);

  assert.equal(XAHAU_DEFAULT_PAIR.base, 'XAH');
  assert.equal(XAHAU_DEFAULT_PAIR.quote, 'USD');
  assert.equal(XAHAU_DEFAULT_PAIR.quoteIssuer, 'rhub8VRN55s94qWKDv6jmDy1pUykJzF3wq');
  assert.equal(Boolean(XAHAU_DEFAULT_PAIR.invert), false);
  const price = usdPerXahFromExchange({ base_amount: 0.038003, counter_amount: 5, rate: 131.56856037681234 });
  assert.ok(price != null && Math.abs(price - 0.038003 / 5) < 1e-12);
  assert.ok(price < 0.02);
  assert.ok(Math.abs(price - 1 / 131.56856037681234) < 1e-6);
});

test('native quotes are hidden and other quotes stay in the label', () => {
  assert.equal(displayPairName('XPM/XRP'), 'XPM');
  assert.equal(displayPairName('XAH (IOU)/XRP'), 'XAH (IOU)');
  assert.equal(displayPairName('EVR/XAH'), 'EVR');
  assert.equal(displayPairName('XRP/RLUSD'), 'XRP/RLUSD');
  assert.equal(displayPairName('SOLO/RLUSD'), 'SOLO/RLUSD');
  assert.equal(displayPairName('XAH/EVR'), 'XAH/EVR');
});

test('curated XRPL list includes the required tokens and Xahau has EVR plus CLV', () => {
  const labels = CURATED_XRPL_PAIRS.map((p) => p.label).join(' | ');
  for (const needle of ['XRP/RLUSD', 'XRP/USD (GateHub)', 'SOLO/XRP', 'CORE/XRP', 'XPM/XRP', 'PHNIX/XRP', 'RNTB/XRP', 'ARMY/XRP', 'FUZZY/XRP', 'Opulence/XRP', 'XAH (IOU)/XRP', 'CSC/XRP']) {
    assert.ok(labels.includes(needle), `missing ${needle} in ${labels}`);
  }
  const xrpl = defaultPairsForNetwork('xrpl');
  assert.ok(xrpl.length >= 12);
  assert.equal(xrpl[0]?.id, 'amm:xrpl:rhWTXC2m2gGGA9WozUaoMm6kLAVPb1tcS3');
  const xahau = curatedPairsFor('xahau').map((p) => p.label);
  assert.ok(xahau.some((l) => l.includes('EVR')));
  assert.ok(xahau.some((l) => l.includes('CLV')));
});

test('Xahau search finds CLV and a pasted currency.issuer pair', async () => {
  const hits = await searchDexSymbols('xahau', 'CLV');
  assert.ok(hits.some((p) => p.quote === 'CLV' || p.label.includes('CLV')));
  const pasted = await searchDexSymbols('xahau', 'CLV.rK8rYUs6gFH4QJ9JS814EF9112gKuYZZT');
  assert.ok(pasted.some((p) => p.quoteIssuer === 'rK8rYUs6gFH4QJ9JS814EF9112gKuYZZT'));
});

test('mergeDexPairs dedupes the AMM XRP/RLUSD entry and the GeckoTerminal pool', () => {
  const amm = CURATED_XRPL_PAIRS[0]!;
  const gt = parseDexPairId('gt:xrpl:524C555344000000000000000000000000000000.rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De_XRP')!;
  const merged = mergeDexPairs([amm], [gt]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.id, amm.id);
});

test('a market sell is immediate-or-cancel and cannot fill below the slipped price', () => {
  const quoted = 0.5;
  const worst = executionPrice('sell', quoted, 0.01, 'market');
  assert.equal(worst, quoted * 0.99);
  const tx = buildOffer({
    ledger: 'xrpl',
    account: 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh',
    side: 'sell',
    base: { currency: 'XRP' },
    quote: { currency: 'RLUSD', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De' },
    size: 10,
    price: worst,
    type: 'market',
  });
  assert.equal(tx.Flags, OFFER_FLAGS.immediateOrCancel | OFFER_FLAGS.sell);
  assert.equal(tx.TakerGets, '10000000');
  const pays = tx.TakerPays as { value: string };
  assert.ok(Math.abs(Number(pays.value) - 4.95) < 1e-9);
});

test('a limit sell rests at its price and will not take less', () => {
  const tx = buildOffer({
    ledger: 'xrpl',
    account: 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh',
    side: 'sell',
    base: { currency: 'XRP' },
    quote: { currency: 'RLUSD', issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De' },
    size: 10,
    price: 0.5,
    type: 'limit',
  });
  assert.equal(tx.Flags, OFFER_FLAGS.sell);
  assert.equal(Number(tx.Flags) & OFFER_FLAGS.immediateOrCancel, 0);
  const pays = tx.TakerPays as { value: string };
  assert.ok(Math.abs(Number(pays.value) - 5) < 1e-9);
});

test('Xahau trade history URL covers XAH against any issued token', () => {
  assert.equal(
    xahauExchangesUrl(XAHAU_DEFAULT_PAIR),
    'https://data.xahau.network/v1/iou/exchanges/rhub8VRN55s94qWKDv6jmDy1pUykJzF3wq_USD/XAH?limit=1000&descending=true',
  );
  const evr = curatedPairsFor('xahau').find((p) => p.quote === 'EVR');
  assert.ok(evr);
  assert.equal(
    xahauExchangesUrl(evr),
    'https://data.xahau.network/v1/iou/exchanges/rEvernodee8dJLaFsujS6q1EiXvZYmHXr8_EVR/XAH?limit=1000&descending=true',
  );
  // AMM and non-Xahau pairs have no book history on this feed.
  assert.equal(xahauExchangesUrl(curatedPairsFor('xrpl')[0]!), null);
  assert.equal(xahauExchangesUrl({ ...XAHAU_DEFAULT_PAIR, baseIssuer: 'rSomeone' }), null);
});
