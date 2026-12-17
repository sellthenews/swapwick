// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { directoryWindow } from '../src/watchlist-window.ts';

const watchlist = readFileSync(new URL('../src/watchlist.ts', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');

function methodBody(name: string): string {
  const at = watchlist.indexOf(`private ${name}(`);
  assert.ok(at >= 0, `${name} exists`);
  const next = watchlist.indexOf('\n  private ', at + 1);
  return watchlist.slice(at, next < 0 ? undefined : next);
}

test('Tokeny directory window is positioned by CSS from --dir-start and --dir-row', () => {
  const rule = css.match(/\.watch-dir-window\s*\{([^}]*)\}/);
  assert.ok(rule, '.watch-dir-window rule exists');
  assert.match(rule![1]!, /top:\s*calc\(\s*var\(--dir-start\)\s*\*\s*var\(--dir-row/);
  const dir = css.match(/\.watch-dir\s*\{([^}]*)\}/);
  assert.ok(dir, '.watch-dir rule exists');
  assert.match(dir![1]!, /height:\s*calc\(\s*var\(--dir-count\)\s*\*\s*var\(--dir-row/);
});

test('measuring a non-48px Tokeny row never pins the window with an inline top', () => {
  const measure = methodBody('measureDirectoryRow');
  assert.match(measure, /--dir-row/);
  assert.doesNotMatch(measure, /setProperty\(\s*['"]top['"]/);
  assert.doesNotMatch(measure, /\.style\.top\s*=/);
  const scroll = methodBody('bindDirectoryScroll');
  assert.match(scroll, /setProperty\(\s*['"]--dir-start['"]/);
  assert.doesNotMatch(scroll, /setProperty\(\s*['"]top['"]/);
});

test('with a 51.8px mobile row the window stays over the viewport at every scroll position', () => {
  const rowPx = 51.8;
  const count = 300;
  const viewport = 700;
  for (const scrollTop of [0, 1500, 3000, 5000, count * rowPx - viewport]) {
    const { start, end } = directoryWindow(count, scrollTop, rowPx);
    const windowTop = start * rowPx; // CSS: calc(var(--dir-start) * var(--dir-row))
    const windowBottom = end * rowPx;
    const viewBottom = Math.min(count * rowPx, scrollTop + viewport);
    assert.ok(windowTop <= scrollTop, `window starts above scroll ${scrollTop}`);
    assert.ok(windowBottom >= viewBottom, `window ends below viewport at scroll ${scrollTop}`);
    // The old bug: an inline top: 0px kept the window at the top of the list.
    if (scrollTop >= 30 * rowPx) assert.ok(windowTop > 0, `window moved down at scroll ${scrollTop}`);
  }
});
