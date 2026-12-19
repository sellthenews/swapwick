// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/xapp-style.css', import.meta.url), 'utf8');

function block(selector: string): Record<string, string> {
  const start = css.indexOf(selector + ' {');
  assert.ok(start >= 0, selector);
  const body = css.slice(start, css.indexOf('}', start));
  const vars: Record<string, string> = {};
  for (const m of body.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6})/g)) vars[m[1]!] = m[2]!;
  return vars;
}

function lum(hex: string): number {
  const ch = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const themes = ['light', 'dark', 'moonlight', 'royal'] as const;

for (const theme of themes) {
  test(`Xaman ${theme}: text and muted text meet WCAG AA 4.5:1 on the theme surfaces`, () => {
    const v = block(`html.xapp[data-xapp-style="${theme}"]`);
    for (const fg of ['--text', '--muted']) {
      for (const bg of ['--bg', '--panel', '--bar']) {
        assert.ok(v[fg] && v[bg], `${theme} ${fg} ${bg}`);
        const ratio = contrast(v[fg]!, v[bg]!);
        assert.ok(ratio >= 4.5, `${theme}: ${fg} ${v[fg]} on ${bg} ${v[bg]} = ${ratio.toFixed(2)}`);
      }
    }
  });
}

test('Xaman light: darkened up/down/accent colours meet WCAG AA on white and the panel', () => {
  const base = block('html.xapp[data-xapp-style="light"]');
  const light = { ...base, ...block('html.xapp[data-xapp-style="light"]') };
  const overrides = css.slice(css.indexOf('/* LIGHT: teal, green and red'));
  const up = /--up:\s*(#[0-9a-fA-F]{6})/.exec(overrides)?.[1];
  const down = /--down:\s*(#[0-9a-fA-F]{6})/.exec(overrides)?.[1];
  assert.ok(up && down, 'light overrides');
  for (const fg of [up!, down!]) {
    for (const bg of [light['--bg']!, light['--panel']!]) {
      const ratio = contrast(fg, bg);
      assert.ok(ratio >= 4.5, `light: ${fg} on ${bg} = ${ratio.toFixed(2)}`);
    }
  }
});

test('generated letter icons: white letter meets WCAG AA for every hue after the Xaman darkening', () => {
  assert.match(css, /\.asset-icon:not\(\.has-img\)\s*\{[^}]*color-mix\(in srgb, var\(--asset-icon-bg, var\(--btn\)\) 82%, #000000\)/);
  for (let h = 0; h < 360; h++) {
    // hsl(h 42% 38%), then mixed 82% with black.
    const rgb = hsl(h, 0.42, 0.38).map((v) => Math.round(v * 255 * 0.82));
    const hex = '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
    const ratio = contrast('#ffffff', hex);
    assert.ok(ratio >= 4.5, `hue ${h}: ${hex} = ${ratio.toFixed(2)}`);
  }
});

function hsl(h: number, s: number, l: number): number[] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const t = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return t.map((v) => v + m);
}

// Account summary card (.acct-card) in Aktywność: it hard-codes the dark Swapwick #121826, so every Xaman style must repaint it.
test('Xaman styles: the Aktywność summary card follows the chosen style surface', () => {
  const rule = /html\.xapp\[data-xapp-style\] #sheet-card,[^{]*\.acct-card,[^{]*\{([^}]*)\}/.exec(css);
  assert.ok(rule, '.acct-card is in the shared Xaman surface rule');
  assert.match(rule![1]!, /background:\s*var\(--panel\)/);
  assert.match(rule![1]!, /border-color:\s*var\(--border\)/);
  const base = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.match(base, /\.acct-card,\s*\.hold-card\s*\{[^}]*background:\s*#121826/, 'Swapwick default keeps its dark card');
});

test('Xaman light: profit, loss and muted account text meet WCAG AA 4.5:1 on the light panel', () => {
  const light = block('html.xapp[data-xapp-style="light"]');
  const tail = css.slice(css.indexOf('/* LIGHT: account summary card'));
  const pick = (name: string) => new RegExp(name + ':\\s*(#[0-9a-fA-F]{6})').exec(tail)?.[1];
  const profit = pick('--hold-profit');
  const loss = pick('--hold-loss');
  assert.ok(profit && loss, 'light hold colours');
  assert.match(tail, /\.pnl-total\.up[^{]*\{[^}]*color:\s*#0f766e/);
  assert.match(tail, /\.pnl-total\.down[^{]*\{[^}]*color:\s*#b91c1c/);
  for (const fg of [profit!, loss!, '#0f766e', '#b91c1c', light['--muted']!, light['--text']!]) {
    for (const bg of [light['--panel']!, light['--bg']!]) {
      const ratio = contrast(fg, bg);
      assert.ok(ratio >= 4.5, 'light: ' + fg + ' on ' + bg + ' = ' + ratio.toFixed(2));
    }
  }
});

test('Xaman dark styles: account profit/loss colours stay readable on each style panel', () => {
  for (const theme of ['dark', 'moonlight', 'royal'] as const) {
    const v = block('html.xapp[data-xapp-style="' + theme + '"]');
    for (const fg of ['#2dd4bf', '#ff6b6e', '#a3e635']) {
      const ratio = contrast(fg, v['--panel']!);
      assert.ok(ratio >= 4.5, theme + ': ' + fg + ' on ' + v['--panel'] + ' = ' + ratio.toFixed(2));
    }
  }
});

test('Xaman light: holdings value, PnL heading and order labels use the readable light colours', () => {
  assert.match(css, /html\.xapp\[data-xapp-style="light"\] \.hold-main span\.hold-worth,[^{]*\{[^}]*color:\s*#0f766e/);
  assert.match(css, /html\.xapp\[data-xapp-style="light"\] \.pnl-k,[^{]*\{[^}]*color:\s*var\(--muted\)/);
});
