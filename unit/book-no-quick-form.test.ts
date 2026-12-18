import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const panel = readFileSync(new URL('../src/dex/panel.ts', import.meta.url), 'utf8');

test('Arkusz renders the order book and depth chart without the quick book-limit form', () => {
  const book = panel.slice(panel.indexOf('<section class="book-card">'), panel.indexOf('function paintBook'));
  assert.match(book, /class="dex-book"/);
  assert.match(book, /class="dex-spread"/);
  assert.match(book, /id="dex-depth"/);
  assert.doesNotMatch(book, /<form/);
  assert.doesNotMatch(panel, /book-limit/);
  assert.doesNotMatch(panel, /bookPick/);
  assert.doesNotMatch(panel, /previewBookLimit/);
  assert.doesNotMatch(panel, /Pick a price in the book/);
});

test('the other trade forms stay wired', () => {
  for (const kind of ['trade', 'swap', 'amm-deposit', 'amm-withdraw']) assert.match(panel, new RegExp(`data-dex-form="${kind}"`));
  assert.match(panel, /kind === 'trade'/);
  assert.match(panel, /kind === 'swap'/);
});

test('Arkusz order book rows are plain display divs, not buttons', () => {
  assert.match(panel, /<div class="dex-lvl \$\{kind\} is-empty" data-book-row=/);
  assert.doesNotMatch(panel, /<button[^>]*class="dex-lvl/);
  assert.doesNotMatch(panel, /\.disabled = (true|false);\s*\n\s*el\.(removeAttribute\('data-price'\)|dataset\.price)/);
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /\.dex-lvl[^{]*:hover/);
});
