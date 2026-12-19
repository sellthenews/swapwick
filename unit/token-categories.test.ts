// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { XRPL_DEFAULT_PAIR } from '../src/sources/ledger-tokens.ts';
import { CATEGORY_TOKENS, categoryPairId, categoryResults, categorySymbol } from '../src/token-categories.ts';
import { lookupDexPair } from '../src/sources/dex.ts';

const EXPECTED: [string, string, string, string][] = [
  ['OUSG', 'rHuiXXjHLpMP8ZE9sSQU5aADQVWDwv6h5p', '4F55534700000000000000000000000000000000', 'rwa'],
  ['NEXF', 'rLP4u2mkmqbSUhjnDJvDqawMdccdC4pp7x', '4E45584600000000000000000000000000000000', 'rwa'],
  ['XAUa', 'rJanYBNcgXZFRqTNcaY5AoPdSEgveJofGw', '5841556100000000000000000000000000000000', 'rwa'],
  ['XAGa', 'rQJ1EbtepKKzx4sBCUtPjvSk8CfiAx2H8e', '5841476100000000000000000000000000000000', 'rwa'],
  ['XPTa', 'rGE4oF6VCDPj48ghZYb9uEQwGQ1beqoTJo', '5850546100000000000000000000000000000000', 'rwa'],
  ['RLUSD', 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De', '524C555344000000000000000000000000000000', 'stablecoin'],
  ['USDC', 'rGm7WCVp9gb4jZHWTEtGUr4dd74z2XuWhE', '5553444300000000000000000000000000000000', 'stablecoin'],
];

function sameChars(actual: string, expected: string): void {
  assert.equal(actual.length, expected.length, `${expected}: length`);
  for (let i = 0; i < expected.length; i++) {
    assert.equal(actual[i], expected[i], `${expected}: character ${i} is ${actual[i]}, expected ${expected[i]}`);
  }
}

test('RWA and Stablecoin category tokens have the verified issuers and currency hex', () => {
  assert.equal(CATEGORY_TOKENS.length, EXPECTED.length);
  EXPECTED.forEach(([ticker, issuer, hex, category], i) => {
    const token = CATEGORY_TOKENS[i]!;
    sameChars(token.ticker, ticker);
    sameChars(token.issuer, issuer);
    sameChars(token.currency, hex);
    assert.equal(token.category, category);
    // USD stablecoins open as XRP priced in the stablecoin; the issuer and currency stay the same.
    const stableId = ticker === 'RLUSD' ? XRPL_DEFAULT_PAIR.id : ticker === 'USDC' ? 'gt:xrpl:' + hex + '.' + issuer + '_XRP:inv' : 'gt:xrpl:' + hex + '.' + issuer + '_XRP';
    sameChars(categoryPairId(token), stableId);
  });
});

test('category rows open as XRPL token/XRP pairs', () => {
  for (const token of CATEGORY_TOKENS) {
    const row = categorySymbol(token);
    assert.equal(row.sourceId, 'dex');
    assert.equal(row.label, token.category === 'stablecoin' ? 'XRP/' + token.ticker : token.ticker + '/XRP');
    const ref = lookupDexPair(row.id);
    assert.ok(ref, row.id);
    assert.equal(ref!.networkId, 'xrpl');
  }
});

test('category tabs and rwa/stablecoin queries list the right tokens, XRPL only', () => {
  const tickers = (rows: { base: string; quote: string }[]) => rows.map((r) => (r.base === 'XRP' ? r.quote : r.base));
  assert.deepEqual(tickers(categoryResults('rwa', '', 'xrpl')), ['OUSG', 'NEXF', 'XAUa', 'XAGa', 'XPTa']);
  assert.deepEqual(tickers(categoryResults('stablecoin', '', 'xrpl')), ['RLUSD', 'USDC']);
  assert.deepEqual(tickers(categoryResults('rwa', 'silver', 'xrpl')), ['XAGa']);
  assert.deepEqual(tickers(categoryResults('xrpl', 'RWA', 'xrpl')), ['OUSG', 'NEXF', 'XAUa', 'XAGa', 'XPTa']);
  assert.deepEqual(tickers(categoryResults('xrpl', ' stablecoin ', 'xrpl')), ['RLUSD', 'USDC']);
  assert.deepEqual(tickers(categoryResults('xrpl', '', 'xrpl')), []);
  assert.deepEqual(tickers(categoryResults('rwa', '', 'xahau')), []);
  assert.deepEqual(tickers(categoryResults('xrpl', 'rwa', 'xahau')), []);
  assert.deepEqual(tickers(categoryResults('xahau', 'stablecoin', 'xahau')), []);
});
