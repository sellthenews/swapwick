// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { t } from './i18n';
import { askConfirm } from './confirm-dialog';

export interface ChartMenuHandlers {
  resetView: () => void;
  copyPrice: (price: number) => void;
  addAlert: (price: number) => void;
  alertMenuLabel?: (price: number | null) => string;
  clearDrawings: () => void;
  exportDrawings?: () => void;
  importDrawings?: () => void;
  watchlistLabel?: () => string;
  isOnWatchlist?: () => boolean;
  toggleWatchlist?: () => void;
  canOpenSettings?: () => boolean;
  openSettings?: () => void;
  canRemove?: () => boolean;
  removeDrawing?: () => void;
  openChartLook?: () => void;
  /** Touch long-press opens the menu only when this says yes (cursor tool, no drawing in progress). */
  canLongPress?: () => boolean;
  /** "Hide outlier wicks" toggle (DEX charts). */
  hideWicksOn?: () => boolean;
  toggleHideWicks?: () => void;
}

const LONG_PRESS_MS = 600;
const LONG_PRESS_SLOP_PX = 10;

function formatPrice(price: number): string {
  if (Math.abs(price) >= 1000) return price.toFixed(2);
  if (Math.abs(price) >= 1) return price.toFixed(4);
  return price.toFixed(6);
}

export function initChartMenu(
  wrap: HTMLElement,
  menu: HTMLElement,
  priceAt: (clientX: number, clientY: number) => number | null,
  handlers: ChartMenuHandlers,
): { close: () => void } {
  let lastPrice: number | null = null;

  function close(): void {
    menu.hidden = true;
  }

  /** Hide a separator when the group before or after it has nothing visible. */
  function tidySeparators(): void {
    const kids = [...menu.children] as HTMLElement[];
    let seenItem = false;
    let pending: HTMLElement | null = null;
    for (const el of kids) {
      if (el.classList.contains('chart-menu-sep')) {
        el.hidden = true;
        if (seenItem) pending = el;
        continue;
      }
      if (el.hidden) continue;
      if (pending) {
        pending.hidden = false;
        pending = null;
      }
      seenItem = true;
    }
  }

  function open(ev: { clientX: number; clientY: number; preventDefault: () => void }): void {
    ev.preventDefault();
    lastPrice = priceAt(ev.clientX, ev.clientY);
    const removeItem = menu.querySelector<HTMLElement>('[data-chart-menu="remove"]');
    if (removeItem) {
      const can = handlers.canRemove?.() ?? false;
      removeItem.hidden = !can;
    }
    const priceItem = menu.querySelector<HTMLElement>('[data-chart-menu="copy-price"]');
    const alertItem = menu.querySelector<HTMLElement>('[data-chart-menu="add-alert"]');
    const label = lastPrice === null ? '—' : formatPrice(lastPrice);
    if (priceItem) {
      priceItem.textContent = lastPrice === null ? t('menu.copyPrice') : t('menu.copyPriceAt', { price: label });
      priceItem.toggleAttribute('disabled', lastPrice === null);
    }
    if (alertItem) {
      alertItem.textContent = handlers.alertMenuLabel?.(lastPrice) ?? (lastPrice === null ? t('menu.addAlert') : t('menu.addAlertAt', { price: label }));
      const disabled = lastPrice === null && !handlers.alertMenuLabel?.(lastPrice);
      alertItem.toggleAttribute('disabled', disabled);
    }
    const watchItem = menu.querySelector<HTMLElement>('[data-chart-menu="watchlist"]');
    if (watchItem) {
      const symbol = handlers.watchlistLabel?.() ?? 'symbol';
      const onList = handlers.isOnWatchlist?.() ?? false;
      watchItem.textContent = onList ? t('menu.removeWatch', { symbol }) : t('menu.addWatch', { symbol });
      watchItem.classList.toggle('btn-danger', onList);
    }
    const settingsItem = menu.querySelector<HTMLElement>('[data-chart-menu="settings"]');
    const fibSelected = handlers.canOpenSettings?.() ?? false;
    if (settingsItem) settingsItem.hidden = !fibSelected;
    const wicksItem = menu.querySelector<HTMLElement>('[data-chart-menu="hide-wicks"]');
    if (wicksItem) {
      const on = handlers.hideWicksOn?.() ?? false;
      wicksItem.hidden = !handlers.toggleHideWicks;
      wicksItem.setAttribute('aria-checked', on ? 'true' : 'false');
      wicksItem.textContent = (on ? '✓ ' : '') + t('menu.hideWicks');
    }
    tidySeparators();
    menu.hidden = false;
    const pad = 8;
    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    const x = Math.min(ev.clientX, window.innerWidth - w - pad);
    const y = Math.min(ev.clientY, window.innerHeight - h - pad);
    menu.style.left = `${Math.max(pad, x)}px`;
    menu.style.top = `${Math.max(pad, y)}px`;
  }

  // Touch long-press. iOS (and the Xaman xApp web view) never sends contextmenu.
  let pressTimer = 0;
  let pressStart: { x: number; y: number; id: number } | null = null;
  let suppressUntil = 0;
  const cancelPress = (): void => {
    window.clearTimeout(pressTimer);
    pressTimer = 0;
    pressStart = null;
  };
  wrap.addEventListener('pointerdown', (ev) => {
    if (ev.pointerType !== 'touch') return;
    if (pressStart) {
      cancelPress(); // second finger: pinch, not a press
      return;
    }
    if (handlers.canLongPress && !handlers.canLongPress()) return;
    pressStart = { x: ev.clientX, y: ev.clientY, id: ev.pointerId };
    pressTimer = window.setTimeout(() => {
      const at = pressStart;
      cancelPress();
      if (!at) return;
      suppressUntil = Date.now() + 900;
      open({ clientX: at.x, clientY: at.y, preventDefault: () => undefined });
    }, LONG_PRESS_MS);
  });
  wrap.addEventListener('pointermove', (ev) => {
    if (!pressStart || ev.pointerId !== pressStart.id) return;
    if (Math.hypot(ev.clientX - pressStart.x, ev.clientY - pressStart.y) > LONG_PRESS_SLOP_PX) cancelPress();
  });
  wrap.addEventListener('pointerup', cancelPress);
  wrap.addEventListener('pointercancel', cancelPress);
  // The tap that ends a long-press must not reach the chart or close the menu.
  wrap.addEventListener(
    'click',
    (ev) => {
      if (Date.now() < suppressUntil) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    },
    true,
  );

  wrap.addEventListener('contextmenu', (ev) => {
    // Android sends contextmenu after our own long-press opened the menu.
    if (Date.now() < suppressUntil && !menu.hidden) {
      ev.preventDefault();
      return;
    }
    open(ev);
  });

  menu.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-chart-menu]');
    if (!btn || btn.hasAttribute('disabled')) return;
    const action = btn.dataset.chartMenu;
    if (action === 'reset') handlers.resetView();
    else if (action === 'copy-price' && lastPrice !== null) handlers.copyPrice(lastPrice);
    else if (action === 'add-alert' && lastPrice !== null) handlers.addAlert(lastPrice);
    else if (action === 'remove') handlers.removeDrawing?.();
    else if (action === 'clear-drawings') {
      close();
      void askConfirm(t('menu.confirmRemoveAll'), t('menu.deleteAll')).then((ok) => {
        if (ok) handlers.clearDrawings();
      });
      return;
    } else if (action === 'export') handlers.exportDrawings?.();
    else if (action === 'import') handlers.importDrawings?.();
    else if (action === 'watchlist') handlers.toggleWatchlist?.();
    else if (action === 'settings') handlers.openSettings?.();
    else if (action === 'hide-wicks') handlers.toggleHideWicks?.();
    else if (action === 'chart-look') handlers.openChartLook?.();
    close();
  });

  document.addEventListener('mousedown', (ev) => {
    if (menu.hidden || Date.now() < suppressUntil) return;
    if (!menu.contains(ev.target as Node)) close();
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && !menu.hidden) {
      ev.preventDefault();
      close();
    }
  });

  window.addEventListener('blur', () => close());
  window.addEventListener('resize', () => close());

  return { close };
}
