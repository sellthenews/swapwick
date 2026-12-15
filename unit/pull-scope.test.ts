// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pullEnabled } from '../src/pull-scope.ts';
import { pullBlocked, type PullStart } from '../src/pull-refresh.ts';

const xapp = (xappTab: string, tab: string) => pullEnabled({ xappTab, tab, dock: '' });
const mobile = (dock: string, tab: string) => pullEnabled({ xappTab: '', tab, dock });

test('xApp Trade view: Trade (Market and Limit), Swap and AMM allow the pull', () => {
  assert.equal(xapp('trade', 'trade'), true);
  assert.equal(xapp('trade', 'swap'), true);
  assert.equal(xapp('trade', 'amm'), true);
});

test('xApp Trade view: Book and Account tabs do not', () => {
  assert.equal(xapp('trade', 'book'), false);
  assert.equal(xapp('trade', 'account'), false);
});

test('xApp Chart, Tokens, Favourites and Activity: the gesture is off', () => {
  for (const view of ['chart', 'tokens', 'stars', 'activity']) {
    for (const tab of ['trade', 'swap', 'amm', 'account']) assert.equal(xapp(view, tab), false, view + ' ' + tab);
  }
});

test('mobile browser Market dock: Trade, Swap and AMM allow the pull; Book and Account do not', () => {
  assert.equal(mobile('market', 'trade'), true);
  assert.equal(mobile('market', 'swap'), true);
  assert.equal(mobile('market', 'amm'), true);
  assert.equal(mobile('market', 'book'), false);
  assert.equal(mobile('market', 'account'), false);
  assert.equal(mobile('', 'trade'), true, 'desktop-width layout without a dock');
});

test('mobile browser Tokens, Favourites and Activity docks: the gesture is off', () => {
  for (const dock of ['tokens', 'stars', 'activity']) assert.equal(mobile(dock, 'trade'), false, dock);
});

test('a view where the gesture is off blocks the pull before it starts, so no indicator shows', () => {
  const ok: PullStart = { scrollTop: 0, startedInField: false, fieldFocused: false, inChart: false, overlayOpen: false, busy: false };
  assert.equal(pullBlocked(ok), null);
  assert.equal(pullBlocked({ ...ok, viewOff: true }), 'view');
  assert.equal(pullBlocked({ ...ok, viewOff: false }), null);
});
