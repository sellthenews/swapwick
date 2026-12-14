// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Where pull to refresh works: only the trade tabs (Trade with Market or Limit, Swap, AMM),
 * in the xApp Trade view and in the mobile browser's Market dock panel. Everywhere else the
 * gesture is off. A pull reloads only the balances. Pure, so it can be tested without a browser.
 */
export interface PullView {
  /** html[data-xapp-tab] in the xApp: trade, chart, tokens, stars, activity. Empty outside the xApp. */
  xappTab: string;
  /** Panel tab: book, trade, swap, amm, account. */
  tab: string;
  /** Mobile bottom bar in the browser: market, stars, tokens, activity. Empty on desktop. */
  dock: string;
}

const TRADE_TABS = new Set(['trade', 'swap', 'amm']);

export function pullEnabled(v: PullView): boolean {
  if (!TRADE_TABS.has(v.tab)) return false;
  if (v.xappTab) return v.xappTab === 'trade';
  return v.dock === '' || v.dock === 'market';
}

/** Reads the current view from the page. */
export function currentPullView(): PullView {
  const html = document.documentElement;
  const active = document.querySelector<HTMLElement>('#dex-panel [data-dex-tab].is-active');
  return {
    xappTab: html.classList.contains('xapp') ? html.dataset.xappTab ?? '' : '',
    tab: active?.dataset.dexTab ?? '',
    dock: html.dataset.dock ?? '',
  };
}
