// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const ui = readFileSync(new URL('../src/indicators/ui.ts', import.meta.url), 'utf8');

/** Bodies of every @media block whose prelude matches, with nested braces kept. */
function mediaBlocks(source: string, prelude: RegExp): string[] {
  const out: string[] = [];
  const re = /@media([^{]+)\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    let depth = 1;
    let i = re.lastIndex;
    while (i < source.length && depth > 0) {
      if (source[i] === '{') depth++;
      else if (source[i] === '}') depth--;
      i++;
    }
    if (prelude.test(m[1])) out.push(source.slice(re.lastIndex, i - 1));
    re.lastIndex = i;
  }
  return out;
}

function ruleZIndex(source: string, selectorTest: (selector: string) => boolean): number | null {
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  let z: number | null = null;
  while ((m = re.exec(source))) {
    if (!selectorTest(m[1].trim())) continue;
    const zm = /z-index:\s*(\d+)/.exec(m[2]);
    if (zm) z = Number(zm[1]);
  }
  return z;
}

test('phones (<= 430px) keep the indicator labels, which carry the remove buttons', () => {
  const blocks = mediaBlocks(css, /max-width:\s*430px/);
  assert.ok(blocks.length > 0);
  let hidFooter = false;
  for (const body of blocks) {
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(body))) {
      const selectors = m[1].split(',').map((s) => s.trim());
      if (selectors.includes('.site-foot') && /display:\s*none/.test(m[2])) hidFooter = true;
      if (/display:\s*none/.test(m[2])) {
        assert.equal(selectors.includes('#ind-labels'), false, 'the <=430px rules must not hide #ind-labels');
      }
    }
  }
  assert.ok(hidFooter, 'expected the phone rule that hides the long footer');
  assert.doesNotMatch(css, /#ind-labels[^{}]*\{[^}]*display:\s*none/);
});

test('in the xApp the Indicators window stacks above the fixed chart panel, policy row and tab bar', () => {
  const chart = ruleZIndex(css, (s) => s.includes('html.xapp[data-xapp-tab="chart"] #app .chart-column') && !s.includes('#charts'));
  const modal = ruleZIndex(css, (s) => s === 'html.xapp #ind-modal');
  const base = ruleZIndex(css, (s) => s === '#ind-modal');
  assert.equal(chart, 30);
  assert.ok(modal !== null && modal > 60, `xApp #ind-modal z-index ${modal} must be above the tab bar (60)`);
  assert.equal(base, 30);
});

test('the Indicators window lists the active indicators with a remove button', () => {
  assert.match(html, /id="ind-active"/);
  const modalStart = html.indexOf('id="ind-modal"');
  const active = html.indexOf('id="ind-active"');
  const search = html.indexOf('id="ind-search"');
  assert.ok(modalStart < active && active < search, 'the active list sits at the top of the Indicators window');
  assert.match(ui, /data-ind-active-remove=/);
  assert.match(ui, /aria-label="\$\{removeLabel\}"/);
  assert.match(ui, /t\('ind\.remove'\)/);
});

test('removing from the chart labels and from the Indicators window uses the same removal path', () => {
  assert.match(ui, /if \(act === 'remove'\) \{\s*this\.removeById\(id\);/);
  assert.match(ui, /\(id\) => this\.removeById\(id\)/);
  assert.match(ui, /removeById\(id: string\): void \{\s*this\.openSettingsId = null;\s*this\.commit\(this\.items\.filter\(\(i\) => i\.id !== id\)\);/);
  // The list follows every change of the indicator set and hides itself when nothing is active.
  assert.match(ui, /root\.hidden = true;/);
  assert.match(ui, /renderIndicatorActiveList\(\);\s*modalEls\.search\.focus\(\);/);
});
