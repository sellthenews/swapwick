// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Xaman xApp detection. The running xApp session itself lives in xaman.ts,
 * on the vendored Xumm SDK.
 */

import { XAPP_STYLE_KEY, parseChoice, resolveStyle, type StyleChoice } from '../xapp-style';
import { t } from '../i18n';

export interface XappGate {
  search: string;
  userAgent: string;
  /** True when the Xaman webview bridge is present. */
  webview?: boolean;
}

/** Xaman's `xAppStyle` is ignored. Swapwick has one theme. */
export function xappTheme(_style: string | null | undefined): null {
  return null;
}

/** True inside the Xaman xApp webview, the builder, or an explicit `?xapp=1` launch URL. */
export function detectXapp(gate: XappGate): boolean {
  const params = new URLSearchParams(gate.search.startsWith('?') ? gate.search.slice(1) : gate.search);
  if (params.get('xapp') === '1' || params.has('xAppToken')) return true;
  if (/xumm\/xapp|xAppBuilder|Xaman\/xapp/i.test(gate.userAgent)) return true;
  return gate.webview === true;
}

export function xappActive(): boolean {
  if (typeof window === 'undefined') return false;
  const view = window as Window & { ReactNativeWebView?: unknown };
  return detectXapp({
    search: window.location.search,
    userAgent: navigator.userAgent || '',
    webview: typeof view.ReactNativeWebView !== 'undefined',
  });
}

function openLegalOverlay(title: string, href: string): void {
  const root = document.querySelector<HTMLElement>('#legal-overlay');
  const frame = document.querySelector<HTMLIFrameElement>('#legal-overlay-frame');
  const label = document.querySelector('#legal-overlay-title');
  if (!root || !frame) return;
  if (label) label.textContent = title;
  frame.src = href;
  root.hidden = false;
}

/** Legal pages leave the xApp. The website still opens them in the overlay. */
const XAPP_LEGAL_PATH: Record<string, string> = {
  support: 'support/',
  privacy: 'privacy.html',
  terms: 'terms.html',
};

/**
 * Legal pages live on the same host as the app.
 * Falls back to https://swapwick.com when the origin is missing or not http(s).
 */
export function legalPageUrl(kind: string, origin: string | undefined = typeof location !== 'undefined' ? location.origin : undefined): string {
  const path = XAPP_LEGAL_PATH[kind];
  if (!path) return '';
  const base = origin && /^https?:\/\/[^/]+$/i.test(origin) ? origin : 'https://swapwick.com';
  return `${base}/${path}`;
}

function legalKind(url: URL): keyof typeof XAPP_LEGAL_PATH | null {
  if (url.pathname.endsWith('/privacy.html')) return 'privacy';
  if (url.pathname.endsWith('/terms.html')) return 'terms';
  if (url.pathname.endsWith('/support') || url.pathname.endsWith('/support/')) return 'support';
  return null;
}

function openLegalInBrowser(kind: string): void {
  const url = legalPageUrl(kind);
  if (!url) return;
  void import('./xaman').then(({ openXappBrowser }) => openXappBrowser(url));
}

const XAPP_TAB_KEY = 'opencharts:xapp-tab';
type XappPanel = 'trade' | 'chart' | 'tokens' | 'stars' | 'activity';

let tradeStarted = false;

/** The first paint is the Chart tab. A later account hydrate must not pull the user off the tab they chose. */
function startOnChart(): void {
  if (tradeStarted) return;
  tradeStarted = true;
  setXappPanel('chart');
  window.setTimeout(() => {
    if (!xappActive() || document.documentElement.dataset.xappTab !== 'chart') return;
    document.dispatchEvent(new CustomEvent('opencharts:xapp-background'));
  }, 700);
}

function clickControl(selector: string): void {
  document.querySelector<HTMLElement>(selector)?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

function placeXappFrame(): void {
  const toolbar = document.querySelector<HTMLElement>('.toolbar');
  const tabs = document.querySelector<HTMLElement>('#xapp-tabs');
  const top = Math.ceil(toolbar?.getBoundingClientRect().height ?? 0);
  const bottom = Math.ceil(tabs?.getBoundingClientRect().height ?? 0);
  const root = document.documentElement;
  root.style.setProperty('--xapp-top', `${Math.max(0, top)}px`);
  if (bottom > 0) root.style.setProperty('--xapp-bottom', `${bottom}px`);
  // The policy row above the tab bar can wrap to two lines (e.g. pl, ru). Panels stop above its real height.
  const foot = document.querySelector<HTMLElement>('#app .site-foot');
  const footH = foot && getComputedStyle(foot).display !== 'none' ? Math.ceil(foot.getBoundingClientRect().height) : 0;
  root.style.setProperty('--xapp-foot', `${Math.max(0, footH)}px`);
  watchXappFoot(foot);
}

let footWatched: HTMLElement | null = null;
function watchXappFoot(foot: HTMLElement | null): void {
  if (!foot || footWatched === foot || typeof ResizeObserver === 'undefined') return;
  footWatched = foot;
  new ResizeObserver(() => {
    const h = getComputedStyle(foot).display !== 'none' ? Math.ceil(foot.getBoundingClientRect().height) : 0;
    if (h >= 0) document.documentElement.style.setProperty('--xapp-foot', `${h}px`);
  }).observe(foot);
}

function activeScroller(panel: XappPanel): HTMLElement | null {
  const sel = panel === 'chart' ? '.chart-column' : panel === 'tokens' || panel === 'stars' ? '#side-watch' : '#dex-panel';
  return document.querySelector<HTMLElement>(sel);
}

function scrollXappTop(panel: XappPanel): void {
  const scroller = activeScroller(panel);
  if (scroller) scroller.scrollTop = 0;
  const workspace = document.querySelector<HTMLElement>('#workspace');
  if (workspace) workspace.scrollTop = 0;
  window.scrollTo(0, 0);
}

/** One xApp section at a time. The last choice is stored for the Xaman user store. */
export function setXappPanel(panel: XappPanel): void {
  document.documentElement.dataset.xappTab = panel;
  document.querySelectorAll<HTMLButtonElement>('#xapp-tabs [data-xapp-panel]').forEach((btn) => {
    const on = btn.dataset.xappPanel === panel;
    btn.classList.toggle('is-on', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  try {
    localStorage.setItem(XAPP_TAB_KEY, panel);
  } catch {
    /* ignore */
  }
  if (panel === 'trade') {
    clickControl('#side-tab-trade');
    clickControl('[data-dex-tab="trade"]');
  } else if (panel === 'tokens' || panel === 'stars') {
    clickControl('#side-tab-tokens');
    document.dispatchEvent(new CustomEvent('opencharts:list-mode', { detail: panel === 'stars' ? 'stars' : 'all' }));
  } else if (panel === 'activity') {
    clickControl('#side-tab-trade');
    clickControl('[data-dex-tab="account"]');
    document.dispatchEvent(new CustomEvent('opencharts:show-account', { detail: 'tokens' }));
  }
  placeXappFrame();
  requestAnimationFrame(() => {
    placeXappFrame();
    scrollXappTop(panel);
    if (panel === 'chart') window.dispatchEvent(new Event('opencharts-resize'));
  });
}

function liftFocusedField(): void {
  const el = document.activeElement;
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
  if (el.closest('#xaman-sign, #confirm-modal, #settings-menu, #more-pop')) return;
  window.setTimeout(() => {
    const vv = window.visualViewport;
    const rect = el.getBoundingClientRect();
    const bottom = (vv ? vv.offsetTop + vv.height : window.innerHeight) - 12;
    const top = (vv ? vv.offsetTop : 0) + 8;
    if (rect.bottom > bottom || rect.top < top) el.scrollIntoView({ block: 'center', inline: 'nearest' });
  }, 60);
}

export function initXappChrome(): void {
  document.querySelector('#legal-overlay-close')?.addEventListener('click', () => {
    const root = document.querySelector<HTMLElement>('#legal-overlay');
    const frame = document.querySelector<HTMLIFrameElement>('#legal-overlay-frame');
    if (root) root.hidden = true;
    if (frame) frame.src = 'about:blank';
  });
  for (const [id, title, href] of [
    ['#settings-privacy', 'Privacy', './privacy.html'],
    ['#settings-terms', 'Terms', './terms.html'],
  ] as const) {
    document.querySelector(id)?.addEventListener('click', (ev) => {
      ev.preventDefault();
      openLegalOverlay(title, new URL(href, location.href).href);
    });
  }
  if (!xappActive()) return;
  const root = document.documentElement;
  document.querySelector('#xapp-chart-search')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    document.querySelector<HTMLButtonElement>('#pair-btn')?.click();
  });
  document.querySelector('#xapp-pair-search')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    document.querySelector<HTMLButtonElement>('#pair-btn')?.click();
  });
  root.classList.add('xapp');
  document.querySelector('#sheet-card')?.addEventListener('click', () => {
    if (document.documentElement.dataset.xappTab !== 'chart') return;
    document.querySelector<HTMLButtonElement>('#pair-btn')?.click();
  });
  const more = document.querySelector<HTMLElement>('#more-pop');
  if (more) document.body.append(more);
  // Settings sits inside the toolbar, which clips overflow on phones. When the toolbar becomes the
  // containing block for fixed layers, the full-screen Settings sheet is cut to the toolbar height
  // (only the header and close button show). Moving it to <body> keeps it full screen.
  const settings = document.querySelector<HTMLElement>('#settings-menu');
  if (settings) document.body.append(settings);
  // Mateusz 21.12: everything from the More sheet moves into Settings in the xApp (independence note,
  // Support / Privacy / Terms, and the parked chart type, countdown and indicators). The source-code
  // link is already in Settings, so the copy in More stays behind with the hidden More sheet.
  if (settings) {
    const legal = document.querySelector<HTMLElement>('#xapp-more-legal');
    const moreBody = document.querySelector<HTMLElement>('#more-body');
    const anchor = settings.querySelector('#live-status') ?? settings.querySelector('#settings-source');
    if (anchor) {
      if (legal) anchor.before(legal);
      if (moreBody) anchor.before(moreBody);
    }
  }
  root.dataset.theme = 'swapwick';
  document.querySelector('#xapp-tabs')?.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-xapp-panel]');
    const panel = btn?.dataset.xappPanel;
    if (panel === 'trade' || panel === 'chart' || panel === 'tokens' || panel === 'stars' || panel === 'activity') setXappPanel(panel);
  });
  document.addEventListener('opencharts:xapp-hydrated', () => {
    if (xappActive()) startOnChart();
  });
  initXappStyleChoice();
  document.addEventListener('focusin', liftFocusedField);
  window.visualViewport?.addEventListener('resize', liftFocusedField);
  window.addEventListener('resize', placeXappFrame);
  startOnChart();
  document.addEventListener('click', (ev) => {
    if (!xappActive()) return;
    const hit = (ev.target as HTMLElement).closest<HTMLElement>('[data-xapp-legal]');
    const kind = hit?.dataset.xappLegal;
    if (!kind) return;
    ev.preventDefault();
    openLegalInBrowser(kind);
  });
  document.addEventListener(
    'click',
    (ev) => {
      if (!xappActive()) return;
      const link = (ev.target as HTMLElement).closest<HTMLAnchorElement>('a[href]');
      if (!link) return;
      let url: URL;
      try {
        url = new URL(link.href);
      } catch {
        return;
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
      const kind = legalKind(url);
      if (kind) {
        ev.preventDefault();
        openLegalInBrowser(kind);
        return;
      }
      const sameHost = url.host === location.host;
      if (sameHost && link.target !== '_blank') return;
      ev.preventDefault();
      void import('./xaman').then(({ openXappBrowser }) => openXappBrowser(url.href));
    },
    true,
  );
}

function readStyleChoice(): StyleChoice {
  try {
    return parseChoice(localStorage.getItem(XAPP_STYLE_KEY));
  } catch {
    return 'swapwick';
  }
}

function applyStyleChoice(choice: StyleChoice): void {
  const root = document.documentElement;
  const style = resolveStyle(xappActive(), choice, new URLSearchParams(location.search).get('xAppStyle'));
  const before = root.dataset.xappStyle ?? '';
  if (style) root.dataset.xappStyle = style;
  else delete root.dataset.xappStyle;
  if ((root.dataset.xappStyle ?? '') !== before) document.dispatchEvent(new CustomEvent('opencharts:xapp-style'));
}

/** Settings row (xApp only): Swapwick's own theme (default) or Xaman's colours from xAppStyle. */
function initXappStyleChoice(): void {
  if (!xappActive()) return;
  applyStyleChoice(readStyleChoice());
  document.addEventListener('opencharts:xapp-hydrated', () => {
    applyStyleChoice(readStyleChoice());
    const sel = document.querySelector<HTMLSelectElement>('#xapp-style-select');
    if (sel) sel.value = readStyleChoice();
  });
  const menu = document.querySelector<HTMLElement>('#settings-menu');
  if (!menu || menu.querySelector('#xapp-style-field')) return;
  const label = document.createElement('label');
  label.className = 'field settings-row';
  label.id = 'xapp-style-field';
  const span = document.createElement('span');
  span.dataset.i18n = 'settings.colors';
  span.textContent = t('settings.colors');
  const sel = document.createElement('select');
  sel.id = 'xapp-style-select';
  for (const [value, key] of [['swapwick', 'settings.colorsSwapwick'], ['xaman', 'settings.colorsXaman']] as const) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.dataset.i18n = key;
    opt.textContent = t(key);
    sel.append(opt);
  }
  sel.value = readStyleChoice();
  sel.addEventListener('change', () => {
    const choice = parseChoice(sel.value);
    try {
      localStorage.setItem(XAPP_STYLE_KEY, choice);
    } catch {
      /* private mode */
    }
    applyStyleChoice(choice);
  });
  label.append(span, sel);
  const tz = menu.querySelector('#tz-field');
  if (tz) tz.after(label);
  else menu.append(label);
}
