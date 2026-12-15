// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PullGesture, PULL_THRESHOLD, pullBlocked, type PullStart } from '../src/pull-refresh.ts';

const ok: PullStart = { scrollTop: 0, startedInField: false, fieldFocused: false, inChart: false, overlayOpen: false, busy: false };

test('a pull may start only at the top, away from fields, the chart, overlays and a running refresh', () => {
  assert.equal(pullBlocked(ok), null);
  assert.equal(pullBlocked({ ...ok, scrollTop: 12 }), 'scrolled');
  assert.equal(pullBlocked({ ...ok, startedInField: true }), 'field');
  assert.equal(pullBlocked({ ...ok, fieldFocused: true }), 'field');
  assert.equal(pullBlocked({ ...ok, inChart: true }), 'chart');
  assert.equal(pullBlocked({ ...ok, overlayOpen: true }), 'overlay');
  assert.equal(pullBlocked({ ...ok, busy: true }), 'busy');
});

test('a clear downward pull past the threshold refreshes; a short one does not', () => {
  const g = new PullGesture();
  g.begin(100, 100, false);
  g.move(101, 140, 0);
  assert.equal(g.armed, false, 'finger travel 40 px is below the threshold');
  g.move(100, 100 + PULL_THRESHOLD + 2, 0);
  assert.equal(g.armed, true);
  assert.equal(g.end(), true);
  const short = new PullGesture();
  short.begin(100, 100, false);
  short.move(100, 150, 0);
  assert.equal(short.end(), false);
});

test('resistance: the indicator moves half of the finger travel', () => {
  const g = new PullGesture();
  g.begin(100, 100, false);
  assert.equal(g.move(100, 180, 0), 40);
});

test('sideways swipes, upward moves and a scrolled container do not pull', () => {
  const side = new PullGesture();
  side.begin(100, 100, false);
  side.move(160, 115, 0);
  side.move(100, 300, 0);
  assert.equal(side.end(), false);
  const up = new PullGesture();
  up.begin(100, 300, false);
  up.move(100, 200, 0);
  up.move(100, 400, 0);
  assert.equal(up.end(), false);
  const scrolled = new PullGesture();
  scrolled.begin(100, 100, false);
  scrolled.move(100, 260, 30);
  assert.equal(scrolled.end(), false);
});

test('a blocked start never pulls', () => {
  const g = new PullGesture();
  g.begin(100, 100, true);
  g.move(100, 300, 0);
  assert.equal(g.end(), false);
});

test('no double trigger: one gesture fires once, and the next one starts fresh', () => {
  const g = new PullGesture();
  g.begin(100, 100, false);
  g.move(100, 300, 0);
  assert.equal(g.end(), true);
  assert.equal(g.end(), false);
  g.begin(100, 100, false);
  assert.equal(g.end(), false);
});
