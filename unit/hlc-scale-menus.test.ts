// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { HLC_CLAMP_K, clampHlcBand } from '../src/hlc-clamp.ts';
import { menusToClose } from '../src/menu-dismiss.ts';

function series(n: number, close = 0.75) {
  return Array.from({ length: n }, (_, i) => {
    const c = close + Math.sin(i / 5) * 0.01;
    return { time: i, high: c + 0.004, low: c - 0.004, close: c };
  });
}

test('HLC band: an outlier high and an outlier low are clamped near Close, normal bars stay', () => {
  assert.equal(HLC_CLAMP_K, 3);
  const rows = series(80);
  rows[40] = { ...rows[40]!, high: 19.48 };
  rows[55] = { ...rows[55]!, low: 0.0185 };
  const out = clampHlcBand(rows);
  assert.ok(out[40]!.high < 0.85, 'high ' + out[40]!.high);
  assert.ok(out[40]!.high >= out[40]!.close);
  assert.ok(out[55]!.low > 0.65, 'low ' + out[55]!.low);
  assert.ok(out[55]!.low <= out[55]!.close);
  assert.equal(out[10]!.high, rows[10]!.high);
  assert.equal(out[10]!.low, rows[10]!.low);
  for (let i = 0; i < rows.length; i++) assert.equal(out[i]!.close, rows[i]!.close);
  // input untouched
  assert.equal(rows[40]!.high, 19.48);
});

test('HLC band: the clamped low never reaches 0', () => {
  const rows = series(40).map((r) => ({ ...r, close: 0.0001, high: 0.00011, low: 0.00009 }));
  rows[20] = { ...rows[20]!, low: 0 };
  const out = clampHlcBand(rows, 3, 30);
  assert.ok(out[20]!.low >= 0);
});

test('outside tap closes open menus unless it lands in the menu or on its trigger', () => {
  const menu = { contains: (n: unknown) => n === 'inside' } as unknown as Element;
  const trigger = { contains: (n: unknown) => n === 'trigger' } as unknown as Element;
  const outside = { contains: () => false } as unknown as Element;
  const pairs = [{ menu, triggers: [trigger], open: true }];
  assert.deepEqual(menusToClose('inside' as unknown as Element, pairs), []);
  assert.deepEqual(menusToClose('trigger' as unknown as Element, pairs), []);
  assert.deepEqual(menusToClose(outside, pairs), [menu]);
  assert.deepEqual(menusToClose(outside, [{ menu, triggers: [trigger], open: false }]), []);
});

test('price scale mode is a compact dropdown and the timeframe chips are unchanged', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="scale-mode-btn"/);
  assert.match(html, /id="scale-mode-menu"/);
  for (const k of ['log', 'pct', 'indexed', 'invert', 'auto']) assert.match(html, new RegExp('data-scale="' + k + '"'));
  const chips = html.slice(html.indexOf('id="tf-chips"'));
  assert.equal((chips.slice(0, chips.indexOf('</div>')).match(/data-interval=/g) ?? []).length, 5);
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.match(css, /#scale-btns > \[data-scale\] \{\s*display: none !important;/);
  assert.match(css, /#scale-btns \.scale-mode-btn::before/);
  const dismiss = readFileSync(new URL('../src/menu-dismiss.ts', import.meta.url), 'utf8');
  assert.match(dismiss, /pointerdown[\s\S]*true,\s*\);/);
});
