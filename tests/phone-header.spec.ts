// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { expect, test } from '@playwright/test';

async function headerOverlaps(page: import('@playwright/test').Page): Promise<string[]> {
  return page.evaluate(() => {
    const bar = document.querySelector('header.toolbar');
    if (!bar) return ['missing toolbar'];
    const nodes = [...bar.querySelectorAll('button, input, a')].filter((el) => {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2 && r.bottom > 0 && r.top < bar.getBoundingClientRect().bottom + 2;
    });
    const hits: string[] = [];
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i]!;
        const b = nodes[j]!;
        if (a.contains(b) || b.contains(a)) continue;
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
        const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (w > 4 && h > 4) hits.push(`${a.id || a.className} overlaps ${b.id || b.className}`);
      }
    }
    return hits;
  });
}

for (const width of [360, 390, 430]) {
  for (const xapp of [false, true]) {
    test(`header does not overlap at ${width}px${xapp ? ' in the xApp' : ''}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(xapp ? '/?xapp=1' : '/');
      await expect(page.locator('#app')).toHaveAttribute('data-ready', 'true', { timeout: 45_000 });
      await expect(page.locator('#more-btn')).toBeVisible();
      if (xapp) {
        // The watch form shows only its K/S button; the address field and load menu stay hidden.
        await expect(page.locator('#watch-wallet-marks')).toBeVisible();
        await expect(page.locator('#watch-wallet-addr')).toBeHidden();
        await expect(page.locator('#watch-load-btn')).toBeHidden();
      }
      else await expect(page.locator('#more-body #watch-wallet')).toBeAttached();
      expect(await headerOverlaps(page)).toEqual([]);
      await page.locator('#more-btn').click();
      await expect(page.locator('#more-pop')).toBeVisible();
      const box = await page.locator('#more-pop').boundingBox();
      expect(box && box.height).toBeGreaterThan(300);
      if (!xapp) await expect(page.locator('#more-body #watch-wallet')).toBeVisible();
    });
  }
}

test('the desktop header keeps the watch field in the bar', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.locator('#app')).toHaveAttribute('data-ready', 'true', { timeout: 45_000 });
  await expect(page.locator('#more-btn')).toBeHidden();
  await expect(page.locator('header.toolbar #watch-wallet')).toBeVisible();
  await expect(page.locator('#more-body #watch-wallet')).toHaveCount(0);
  const gap = await page.evaluate(() => {
    const panel = document.querySelector('#ind-btn')?.getBoundingClientRect();
    const connect = document.querySelector('#connect-wallet-btn')?.getBoundingClientRect();
    if (!panel || !connect) return null;
    return { panelRight: panel.right, connectX: connect.x };
  });
  expect(gap && gap.panelRight <= gap.connectX + 2, JSON.stringify(gap)).toBeTruthy();
});
