// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CURATED_XAHAU_PAIRS, XAHAU_PROTOCOL_X_TOKENS } from '../src/sources/ledger-tokens.ts';

const WANT: Record<string, string> = {
  EVR: 'rEvernodee8dJLaFsujS6q1EiXvZYmHXr8',
  XXX: 'rxxxx9gmp1DSJ8bE4Gya48VtRdPPz7mHF',
  RVN: 'rodinGM9xiKq7rDDnLPyieREkqGJ6zKyb',
  ELP: 'rAMMznwkgL1BB6o4eYWufMAdy6t1LPgnf',
  XLP: 'rLPXFdgvriFHXt7WYybqJSu49Ff5DRzq1u',
  RLP: 'rRLPRi86xXjq8QmuvcpUfN6dg3etmCNHT',
  LXH: 'rLoAxwmnrSnTtH58TJYi12coKUWePcENLU',
  LEV: 'rLoANdfWMtXnv2xYKsTDDkrEDyH71bMUfw',
};

test('Xahau search list has every Protocol X token with its issuer', () => {
  for (const [code, issuer] of Object.entries(WANT).filter(([c]) => ['EVR', 'XXX', 'RVN'].includes(c))) {
    const hit = CURATED_XAHAU_PAIRS.find((p) => p.quote === code && p.quoteIssuer === issuer);
    assert.ok(hit, code + ' missing from CURATED_XAHAU_PAIRS');
    assert.equal(hit!.networkId, 'xahau');
    assert.equal(hit!.base, 'XAH');
  }
  assert.equal(new Set(CURATED_XAHAU_PAIRS.map((p) => p.id)).size, CURATED_XAHAU_PAIRS.length, 'no duplicate pairs');
});

test('Protocol X token list matches the AMM / lending definitions and bundled icons', () => {
  const defi = readFileSync(new URL('../src/dex/xahau-defi.ts', import.meta.url), 'utf8');
  const icons = readFileSync(new URL('../src/asset-icon.ts', import.meta.url), 'utf8');
  for (const tok of XAHAU_PROTOCOL_X_TOKENS) {
    assert.equal(WANT[tok.code], tok.issuer, tok.code);
    assert.ok(defi.includes("'" + tok.issuer + "'"), tok.code + ' issuer not in xahau-defi');
    assert.ok(icons.includes("'" + tok.code + '.' + tok.issuer + "'"), tok.code + ' icon missing');
  }
  assert.equal(XAHAU_PROTOCOL_X_TOKENS.length, 8);
});

test('Swap token selector on Xahau offers the tradable Protocol X tokens', () => {
  const panel = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');
  assert.match(panel, /if \(ledger === 'xahau'\) for \(const t of XAHAU_PROTOCOL_X_TOKENS\) if \(!isXahauPoolReceipt/);
});
