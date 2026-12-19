// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const panel = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');
const fn = panel.slice(panel.indexOf('function ensureQuoteAmm'), panel.indexOf('function hybridOut'));

test('lazy AMM quote fetch waits for resolved issuers (default RLUSD has none at start)', () => {
  assert.match(fn, /const unresolved = \(a: Asset\) => !isNative\(a, 'xrpl'\) && !a\.issuer;/);
  assert.match(fn, /if \(unresolved\(base\) \|\| unresolved\(quote\)\) return;/);
  assert.doesNotMatch(fn, /ledgerAmountCurrency/);
  assert.ok(fn.indexOf('unresolved(quote)) return') < fn.indexOf('quoteAmmFlight.add(key)'), 'guard runs before the in-flight flag');
});

test('lazy AMM quote fetch only runs while the DEX panel is visible in Swap or Market', () => {
  assert.match(fn, /if \(!visible\) return;/);
  assert.match(fn, /dataset\.xappTab !== 'trade'\) return;/);
  assert.match(fn, /tab === 'swap' \|\| \(tab === 'trade' && orderType === 'market'\)/);
});
