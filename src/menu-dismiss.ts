// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Chart dropdowns and menus close on a tap or click outside them, including on the chart canvas.
 * Runs in the capture phase, so it also sees events that the chart or drawing layer stops later.
 * When the outside tap lands on the chart, that tap is swallowed: it only closes the menu and does
 * not start a drawing, a long-press menu or any other chart action.
 */

export interface MenuPair {
  menu: string;
  trigger: string[];
}

export const CHART_MENUS: MenuPair[] = [
  { menu: '#interval-menu', trigger: ['#interval-menu-btn'] },
  { menu: '#chart-type-menu', trigger: ['#chart-type-btn', '#chart-type-wrap'] },
  { menu: '#chart-menu', trigger: [] },
  { menu: '#rail-flyout', trigger: ['#tool-rail'] },
  { menu: '#phone-tools-menu', trigger: ['.phone-tools'] },
  { menu: '#lang-menu', trigger: ['#lang-btn'] },
  { menu: '#watch-load-menu', trigger: ['#watch-load-btn'] },
  { menu: '#scale-mode-menu', trigger: ['#scale-mode-btn'] },
];

const CHART_AREA = '#chart-wrap, #chart, #draw-overlay, #vp-overlay';

/** Menus from the list that are open and contain neither the target nor sit under their own trigger. */
export function menusToClose(target: Element | null, pairs: { menu: Element; triggers: Element[]; open: boolean }[]): Element[] {
  return pairs
    .filter((p) => p.open)
    .filter((p) => !(target && (p.menu.contains(target) || p.triggers.some((t) => t.contains(target)))))
    .map((p) => p.menu);
}

function closeMenu(menu: HTMLElement): void {
  menu.hidden = true;
  for (const pair of CHART_MENUS) {
    if (!menu.matches(pair.menu)) continue;
    for (const sel of pair.trigger) document.querySelector(sel)?.setAttribute('aria-expanded', 'false');
  }
}

let swallowClickUntil = 0;

export function initChartMenuDismiss(): void {
  document.addEventListener(
    'pointerdown',
    (ev) => {
      const target = ev.target instanceof Element ? ev.target : null;
      const pairs = CHART_MENUS.map((pair) => {
        const menu = document.querySelector<HTMLElement>(pair.menu);
        const triggers = pair.trigger.map((s) => document.querySelector(s)).filter((e): e is Element => !!e);
        return { menu: menu as Element, triggers, open: !!menu && !menu.hidden };
      }).filter((p) => p.menu);
      const closing = menusToClose(target, pairs) as HTMLElement[];
      if (!closing.length) return;
      for (const menu of closing) closeMenu(menu);
      if (target?.closest(CHART_AREA)) {
        ev.preventDefault();
        ev.stopPropagation();
        swallowClickUntil = Date.now() + 700;
      }
    },
    true,
  );
  // The click that follows the swallowed tap must not reach the chart or open something else.
  document.addEventListener(
    'click',
    (ev) => {
      if (Date.now() > swallowClickUntil) return;
      swallowClickUntil = 0;
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target?.closest(CHART_AREA)) return;
      ev.preventDefault();
      ev.stopPropagation();
    },
    true,
  );
}
