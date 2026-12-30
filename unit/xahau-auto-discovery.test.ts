// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PROTOCOL_X_AMM_NS,
  PROTOCOL_X_LENDING_NS,
  LSF_GLOBAL_FREEZE,
  buildXahauDiscovery,
  discoverXahauOnChain,
  parseDiscoveredAmmPool,
  parseDiscoveredLendingPool,
} from '../src/dex/xahau-discovery.ts';
import {
  PROTOCOL_X_AMM_POOLS,
  PROTOCOL_X_LENDING_POOLS,
  getActiveProtocolXAmmPools,
  getActiveProtocolXLendingPools,
  setDiscoveredProtocolXPools,
} from '../src/dex/xahau-defi.ts';

test('parseDiscoveredAmmPool picks largest obligation LP and largest positive IOU asset, skips empty pools', () => {
  const rlp = parseDiscoveredAmmPool(
    'rRLPRi86xXjq8QmuvcpUfN6dg3etmCNHT',
    { ELP: '20000', RLP: '206328.762923' },
    { rodinGM9xiKq7rDDnLPyieREkqGJ6zKyb: [{ currency: 'RVN', value: '103414.48' }] },
  );
  assert.ok(rlp);
  assert.equal(rlp.id, 'rlp');
  assert.equal(rlp.lpCode, 'RLP');
  assert.equal(rlp.iouCode, 'RVN');
  assert.equal(rlp.iouIssuer, 'rodinGM9xiKq7rDDnLPyieREkqGJ6zKyb');
  assert.equal(rlp.label, 'XAH / RVN');

  const empty = parseDiscoveredAmmPool('rEwBPgVYLXjHdqRdYhwnf3xsTwo65mFBTN', undefined, undefined);
  assert.equal(empty, null);
});

test('parseDiscoveredLendingPool distinguishes XAH lending with IOU dust from IOU lending', () => {
  const lxh = parseDiscoveredLendingPool(
    'rLoAxwmnrSnTtH58TJYi12coKUWePcENLU',
    { LXH: '1084333.025702' },
    { rEvernodee8dJLaFsujS6q1EiXvZYmHXr8: [{ currency: 'EVR', value: '0.1' }] },
    1_120_468,
  );
  assert.ok(lxh);
  assert.equal(lxh.id, 'lxh');
  assert.equal(lxh.side, 'X');
  assert.equal(lxh.assetCode, 'XAH');
  assert.equal(lxh.assetIssuer, undefined);

  const lev = parseDiscoveredLendingPool(
    'rLoANdfWMtXnv2xYKsTDDkrEDyH71bMUfw',
    { LEV: '125079.223762' },
    { rEvernodee8dJLaFsujS6q1EiXvZYmHXr8: [{ currency: 'EVR', value: '180256.80' }] },
    50,
  );
  assert.ok(lev);
  assert.equal(lev.id, 'lev');
  assert.equal(lev.side, 'I');
  assert.equal(lev.assetCode, 'EVR');
  assert.equal(lev.assetIssuer, 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8');
});

test('discoverXahauOnChain discovers AMM pools, Lending pools, and frozen issuers via single account_info pass', async () => {
  const AMM_ACC = 'rAMMznwkgL1BB6o4eYWufMAdy6t1LPgnf';
  const LEND_ACC = 'rLoAxwmnrSnTtH58TJYi12coKUWePcENLU';
  const FROZEN_ACC = 'rK8rYUs6gFH4QJ9JS814EF9112gKuYZZT';

  const res = await discoverXahauOnChain([AMM_ACC, LEND_ACC, FROZEN_ACC], async (method, params) => {
    const acc = String(params.account);
    if (method === 'account_info') {
      if (acc === AMM_ACC) return { account_data: { Flags: 0, Balance: '2000000000', HookNamespaces: [PROTOCOL_X_AMM_NS] } } as never;
      if (acc === LEND_ACC) return { account_data: { Flags: 0, Balance: '1000000000000', HookNamespaces: [PROTOCOL_X_LENDING_NS] } } as never;
      if (acc === FROZEN_ACC) return { account_data: { Flags: LSF_GLOBAL_FREEZE, Balance: '10000000', HookNamespaces: [] } } as never;
    }
    if (method === 'gateway_balances') {
      if (acc === AMM_ACC) {
        return {
          obligations: { ELP: '3800000' },
          assets: { rEvernodee8dJLaFsujS6q1EiXvZYmHXr8: [{ currency: 'EVR', value: '850000' }] },
        } as never;
      }
      if (acc === LEND_ACC) return { obligations: { LXH: '1000000' }, assets: {} } as never;
    }
    return {} as never;
  });

  assert.equal(res.frozenIssuers.has(FROZEN_ACC), true);
  assert.equal(res.ammPools.length, 1);
  assert.equal(res.ammPools[0].lpCode, 'ELP');
  assert.equal(res.lendingPools.length, 1);
  assert.equal(res.lendingPools[0].lpCode, 'LXH');
});

test('buildXahauDiscovery ranks by volume & holders, drops dead tokens, flags frozen/collapsed/lookalikes and sinks them to bottom', () => {
  const XXX_ISSUER = 'rxxxx9gmp1DSJ8bE4Gya48VtRdPPz7mHF';
  const RVN_ISSUER = 'rodinGM9xiKq7rDDnLPyieREkqGJ6zKyb';
  const OLD_EVR = 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8';
  const NEW_EVR = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
  const FAKE_XXX = 'rDCoqEkGfyjCZRi67cVYpUmgR5U2LdcztB';
  const FROZEN_TOK = 'rK8rYUs6gFH4QJ9JS814EF9112gKuYZZT';
  const DEAD_TOK = 'rAMMznwkgL1BB6o4eYWufMAdy6t1LPgnf';

  const indexTokens = [
    { currency: 'XXX', issuer: XXX_ISSUER, holder_count: 2000, trust_count: 4000, supply: '1000000', domain_verified: true, blackholed: false },
    { currency: 'RVN', issuer: RVN_ISSUER, holder_count: 800, trust_count: 1500, supply: '500000', domain_verified: false, blackholed: true },
    { currency: 'EVR', issuer: OLD_EVR, holder_count: 36000, trust_count: 64000, supply: '72000000', domain_verified: false, blackholed: true },
    { currency: 'EVR', issuer: NEW_EVR, holder_count: 5000, trust_count: 8000, supply: '72000000', domain_verified: true, blackholed: false },
    { currency: 'XXX', issuer: FAKE_XXX, holder_count: 50, trust_count: 80, supply: '999999', domain_verified: false, blackholed: false },
    { currency: 'FRZ', issuer: FROZEN_TOK, holder_count: 300, trust_count: 500, supply: '100000', domain_verified: false, blackholed: false },
    { currency: 'DED', issuer: DEAD_TOK, holder_count: 1, trust_count: 2, supply: '10', domain_verified: false, blackholed: false },
  ];

  const tickers = [
    // Healthy highest-volume pair: XAH/XXX
    { base: 'XAH', counter: `${XXX_ISSUER}_XXX`, base_volume: 250000, counter_volume: 30000, exchanges: 200, high: 0.5, low: 0.1, last: 0.13 },
    // Healthy migrated NEW EVR
    { base: `${NEW_EVR}_EVR`, counter: 'XAH', base_volume: 50000, counter_volume: 100000, exchanges: 120, high: 2.5, low: 1.8, last: 2.0 },
    // Post-hack collapsed OLD EVR (>95% drop)
    { base: `${OLD_EVR}_EVR`, counter: 'XAH', base_volume: 5000000, counter_volume: 10000000, exchanges: 5000, first: 5.4, high: 5.99, low: 0.05, last: 0.09 },
    // Single outlier wick on RVN must NOT trigger liquidity collapse warning
    { base: `${RVN_ISSUER}_RVN`, counter: 'XAH', base_volume: 26000, counter_volume: 57000, exchanges: 166, first: 2.38, high: 33.88, low: 1.56, last: 1.56 },
  ];

  const result = buildXahauDiscovery(indexTokens, tickers, {
    frozenIssuers: new Set([FROZEN_TOK]),
  });

  // Dead token dropped
  assert.equal(result.tokens.some((t) => t.currency === 'DED'), false);

  // Default pair is the highest-volume HEALTHY XAH pair (XAH/XXX), not collapsed OLD EVR
  assert.ok(result.defaultPair);
  assert.equal(result.defaultPair.base.currency, 'XAH');
  assert.equal(result.defaultPair.quote.currency, 'XXX');
  assert.equal(result.defaultPair.quote.issuer, XXX_ISSUER);

  // Warnings assigned properly
  const byId = new Map(result.tokens.map((t) => [`${t.currency}.${t.issuer}`, t]));
  assert.equal(byId.get(`XXX.${XXX_ISSUER}`)?.warning, undefined);
  assert.equal(byId.get(`RVN.${RVN_ISSUER}`)?.warning, undefined);
  assert.equal(byId.get(`EVR.${NEW_EVR}`)?.warning, undefined);
  assert.equal(byId.get(`EVR.${OLD_EVR}`)?.warning, 'liquidity');
  assert.equal(byId.get(`XXX.${FAKE_XXX}`)?.warning, 'lookalike');
  assert.equal(byId.get(`FRZ.${FROZEN_TOK}`)?.warning, 'frozen');

  // Warned tokens sink to the bottom (all healthy tokens appear before any warned token)
  const firstWarnIdx = result.tokens.findIndex((t) => Boolean(t.warning));
  const lastHealthyIdx = result.tokens.map((t) => Boolean(t.warning)).lastIndexOf(false);
  assert.ok(firstWarnIdx > lastHealthyIdx, 'warned tokens must appear after all healthy tokens');
});

test('dynamic Protocol X pool registry falls back to hardcoded defaults when empty', () => {
  setDiscoveredProtocolXPools([], []);
  assert.deepEqual(getActiveProtocolXAmmPools(), PROTOCOL_X_AMM_POOLS);
  assert.deepEqual(getActiveProtocolXLendingPools(), PROTOCOL_X_LENDING_POOLS);

  const customAmm = [{
    id: 'nvp',
    lpCode: 'NVP',
    poolAccount: 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh',
    iouCode: 'EVR',
    iouIssuer: 'rxxxx9gmp1DSJ8bE4Gya48VtRdPPz7mHF',
    namespace: PROTOCOL_X_AMM_NS,
    label: 'XAH / EVR',
  }];
  setDiscoveredProtocolXPools(customAmm, []);
  assert.equal(getActiveProtocolXAmmPools().length, 1);
  assert.equal(getActiveProtocolXAmmPools()[0].lpCode, 'NVP');
  // Empty lending array still falls back to defaults
  assert.deepEqual(getActiveProtocolXLendingPools(), PROTOCOL_X_LENDING_POOLS);

  // Restore
  setDiscoveredProtocolXPools([], []);
});
