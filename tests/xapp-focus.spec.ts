// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { expect, test, type Page } from '@playwright/test';

/**
 * Phone keypad stays open. A live book refresh, a window resize (keypad opening) and a scroll must not replace
 * the focused field, drop its focus or overwrite what was typed. Covers Market, Limit, Swap and AMM fields.
 */
async function openTrade(page: Page): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?xapp=1');
  await expect(page.locator('#app')).toHaveAttribute('data-ready', 'true');
  await page.locator('#xapp-tabs [data-xapp-panel="trade"]').evaluate((b: HTMLButtonElement) => b.click());
  await page.locator('[data-dex-tab="trade"]').evaluate((b: HTMLButtonElement) => b.click());
  await expect(page.locator('[data-dex-form="trade"]')).toBeVisible();
}

async function refreshCycles(page: Page, cycles: number): Promise<number> {
  let fetched = 0;
  const onDone = (): void => {
    fetched += 1;
  };
  page.on('requestfinished', onDone);
  for (let i = 0; i < cycles; i++) {
    await page.evaluate(() => {
      window.dispatchEvent(new Event('resize'));
      window.visualViewport?.dispatchEvent(new Event('resize'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.mouse.wheel(0, 30);
    await page.waitForTimeout(3500);
  }
  page.off('requestfinished', onDone);
  return fetched;
}

async function holdFocus(page: Page, selector: string, typed: string): Promise<void> {
  const field = page.locator(selector).first();
  await field.focus();
  if (typed) await page.keyboard.type(typed);
  await page.evaluate(() => {
    (window as unknown as { __kept: Element | null }).__kept = document.activeElement;
  });
  const before = await field.inputValue();
  const fetched = await refreshCycles(page, 3);
  expect(fetched, 'the live book refreshed while the field was focused').toBeGreaterThan(0);
  const after = await page.evaluate(() => {
    const w = window as unknown as { __kept: HTMLInputElement | null };
    return { same: document.activeElement === w.__kept, connected: !!w.__kept?.isConnected, value: w.__kept?.value };
  });
  expect(after.connected).toBe(true);
  expect(after.same).toBe(true);
  expect(after.value).toBe(before);
}

test('Market: focused amount keeps focus and value across live refreshes', async ({ page }) => {
  await openTrade(page);
  await page.locator('[data-otype="market"]').evaluate((b: HTMLButtonElement) => b.click());
  await holdFocus(page, '[data-dex-form="trade"] [name="pay"]', '12');
});

test('Limit: amount, total and price keep focus; the price the user typed is not overwritten', async ({ page }) => {
  await openTrade(page);
  await page.locator('[data-otype="limit"]').evaluate((b: HTMLButtonElement) => b.click());
  await holdFocus(page, '[data-dex-form="trade"] [name="pay"]', '3');
  await holdFocus(page, '[data-dex-form="trade"] [name="receive"]', '4');
  await holdFocus(page, '[data-dex-form="trade"] [name="price"]', '');
  const price = page.locator('[data-dex-form="trade"] [name="price"]');
  await price.fill('');
  await page.keyboard.type('0.5');
  await holdFocus(page, '[data-dex-form="trade"] [name="price"]', '');
  await page.locator('[data-dex-form="trade"] [name="pay"]').focus();
  await refreshCycles(page, 2);
  await expect(price).toHaveValue('0.5');
});

test('Swap: focused amount keeps focus and value across live refreshes', async ({ page }) => {
  await openTrade(page);
  await page.locator('[data-dex-tab="swap"]').evaluate((b: HTMLButtonElement) => b.click());
  await expect(page.locator('[data-dex-form="swap"]')).toBeVisible();
  await holdFocus(page, '[data-dex-form="swap"] [name="pay"]', '5');
});

test('AMM: focused deposit field keeps focus', async ({ page }) => {
  await openTrade(page);
  await page.locator('[data-dex-tab="amm"]').evaluate((b: HTMLButtonElement) => b.click());
  const field = page.locator('[data-dex-form="amm"] input[name="a"], [data-dex-form] input[name="a"]').first();
  await expect(field).toBeVisible();
  await holdFocus(page, '[data-dex-form] input[name="a"]', '1');
});

test('numeric fields ask for the decimal keypad', async ({ page }) => {
  await openTrade(page);
  for (const name of ['pay', 'receive']) {
    await expect(page.locator(`[data-dex-form="trade"] [name="${name}"]`)).toHaveAttribute('inputmode', 'decimal');
  }
  await page.locator('[data-otype="limit"]').evaluate((b: HTMLButtonElement) => b.click());
  await expect(page.locator('[data-dex-form="trade"] [name="price"]')).toHaveAttribute('inputmode', 'decimal');
});
