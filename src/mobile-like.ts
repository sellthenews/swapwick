// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Regular website on a phone: the same screen layout as the Xaman xApp
 * (bottom tabs Chart, Trade, Tokens, Activity; one panel per tab).
 * Only the layout is shared. The xApp class and xApp behaviour (wallet login,
 * signing, language) are not used: everything is guarded by html:not(.xapp)
 * and the "mlike" class, which is set only outside the xApp at <= 900px.
 * Styles: src/mobile-like.css.
 */

import './mobile-like.css';
import { xappActive } from './dex/xapp';
import { onLangChange, t } from './i18n';

type Panel = 'chart' | 'trade' | 'tokens' | 'activity';
const PANELS: readonly Panel[] = ['chart', 'trade', 'tokens', 'activity'];
const PHONE_MQ = window.matchMedia('(max-width: 900px)');

let tabs: HTMLElement | null = null;
let active = false;
let panel: Panel = 'chart';

function clickControl(selector: string): void {
  document.querySelector<HTMLElement>(selector)?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

function placeFrame(): void {
  if (!active) return;
  const toolbar = document.querySelector<HTMLElement>('.toolbar');
  const top = Math.ceil(toolbar?.getBoundingClientRect().height ?? 0);
  const bottom = Math.ceil(tabs?.getBoundingClientRect().height ?? 0);
  const root = document.documentElement;
  // Like the xApp: on tabs where the toolbar is hidden the panel starts at the top (0px).
  root.style.setProperty('--xapp-top', Math.max(0, top) + 'px');
  if (bottom > 0) root.style.setProperty('--xapp-bottom', bottom + 'px');
  const foot = document.querySelector<HTMLElement>('#app .site-foot');
  const footH = foot && getComputedStyle(foot).display !== 'none' ? Math.ceil(foot.getBoundingClientRect().height) : 0;
  root.style.setProperty('--xapp-foot', Math.max(0, footH) + 'px');
}

function setPanel(next: Panel): void {
  panel = next;
  const root = document.documentElement;
  root.dataset.mlikeTab = next;
  tabs?.querySelectorAll<HTMLButtonElement>('[data-mlike-panel]').forEach((btn) => {
    const on = btn.dataset.mlikePanel === next;
    btn.classList.toggle('is-on', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  if (next === 'trade') {
    clickControl('#side-tab-trade');
    clickControl('[data-dex-tab="trade"]');
  } else if (next === 'tokens') {
    clickControl('#side-tab-tokens');
    document.dispatchEvent(new CustomEvent('opencharts:list-mode', { detail: 'all' }));
  } else if (next === 'activity') {
    clickControl('#side-tab-trade');
    clickControl('[data-dex-tab="account"]');
    document.dispatchEvent(new CustomEvent('opencharts:show-account', { detail: 'tokens' }));
  }
  placeFrame();
  requestAnimationFrame(() => {
    placeFrame();
    const scroller = document.querySelector<HTMLElement>(next === 'chart' ? '.chart-column' : next === 'tokens' ? '#side-watch' : '#dex-panel');
    if (scroller) scroller.scrollTop = 0;
    window.scrollTo(0, 0);
    if (next === 'chart') window.dispatchEvent(new Event('opencharts-resize'));
  });
}

function buildTabs(): HTMLElement {
  const nav = document.createElement('nav');
  nav.id = 'mlike-tabs';
  nav.setAttribute('aria-label', 'Sections');
  const source = document.querySelector<HTMLElement>('#xapp-tabs');
  if (source) {
    nav.innerHTML = source.innerHTML;
    nav.querySelectorAll<HTMLElement>('[data-xapp-panel]').forEach((btn) => {
      btn.dataset.mlikePanel = btn.dataset.xappPanel;
      delete btn.dataset.xappPanel;
      btn.removeAttribute('id');
    });
  }
  nav.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-mlike-panel]');
    const p = btn?.dataset.mlikePanel as Panel | undefined;
    if (p && PANELS.includes(p)) setPanel(p);
  });
  document.body.append(nav);
  return nav;
}


/* ---------- Labels of the Tokeny | Pule AMM switch ---------- */
// The switch is painted once at startup, before the Polish (or other) pack has loaded,
// and its own language listener waits for an event that is never sent. Paint it here
// for the phone website, and again on every language change.
function paintAmmSwitchLabels(): void {
  document.querySelectorAll<HTMLButtonElement>('#amm-pools-switch [data-amm-view]').forEach((b) => {
    const text = b.dataset.ammView === 'pools' ? t('ammPools.pools') : t('nav.tokens');
    if (b.textContent !== text) b.textContent = text;
  });
}

/* ---------- Chart header: K/S marks button, language moved into Settings ---------- */
type Home = { el: HTMLElement; parent: Node; next: Node | null };
const homes: Home[] = [];
function remember(el: HTMLElement): void {
  if (!homes.some((h) => h.el === el) && el.parentNode) homes.push({ el, parent: el.parentNode, next: el.nextSibling });
}
function restoreHomes(): void {
  for (const h of homes) h.parent.insertBefore(h.el, h.next && h.next.parentNode === h.parent ? h.next : null);
  homes.length = 0;
  }

function homeMarker(sel: string): Comment | null {
  const root = document.documentElement;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
  let n: Node | null;
  while ((n = walker.nextNode())) if ((n as Comment).data === 'toolbar-home:' + sel) return n as Comment;
  return null;
}

/** Put #watch-wallet back in the toolbar (the phone website parks it in More), as in the xApp. */
function placeMarksButton(): void {
  if (!active) return;
  const ww = document.querySelector<HTMLElement>('#watch-wallet');
  const mark = homeMarker('#watch-wallet');
  if (!ww || !mark || !mark.parentNode) return;
  if (ww.parentNode !== mark.parentNode || ww.previousSibling !== mark) {
    remember(ww);
    mark.parentNode.insertBefore(ww, mark.nextSibling);
  }
}

let settingsMoved = false;
const settingsHomes: { el: HTMLElement; parent: Node; next: Node | null }[] = [];
/** Settings becomes a full-screen sheet; it must sit on <body> like in the xApp. More content moves into it. */
function arrangeSettings(on: boolean): void {
  const settings = document.querySelector<HTMLElement>('#settings-menu');
  if (!settings) return;
  if (on && !settingsMoved) {
    settingsMoved = true;
    for (const sel of ['#settings-menu', '#more-pop', '.field-lang']) {
      const el = document.querySelector<HTMLElement>(sel);
      if (el && el.parentNode) settingsHomes.push({ el, parent: el.parentNode, next: el.nextSibling });
    }
    document.body.append(settings);
    const legal = document.querySelector<HTMLElement>('#xapp-more-legal');
    const moreBody = document.querySelector<HTMLElement>('#more-body');
    const lang = document.querySelector<HTMLElement>('.field-lang');
    const anchor = settings.querySelector('#live-status') ?? settings.querySelector('#settings-source');
    for (const el of [legal, moreBody]) {
      if (el && el.parentNode) settingsHomes.push({ el, parent: el.parentNode, next: el.nextSibling });
    }
    if (anchor) {
      if (legal) anchor.before(legal);
      if (moreBody) anchor.before(moreBody);
      if (lang) {
        lang.dataset.mlikeMoved = '1';
        (moreBody ?? anchor).before(lang);
      }
    }
  } else if (!on && settingsMoved) {
    settingsMoved = false;
    for (const h of settingsHomes.reverse()) h.parent.insertBefore(h.el, h.next && h.next.parentNode === h.parent ? h.next : null);
    settingsHomes.length = 0;
  }
}

function sync(): void {
  const root = document.documentElement;
  const want = !root.classList.contains('xapp') && !xappActive() && PHONE_MQ.matches;
  if (want === active) return;
  active = want;
  if (want) {
    if (!tabs) tabs = buildTabs();
    tabs.hidden = false;
    root.classList.add('mlike');
    document.querySelector('#app')?.classList.remove('phone-panel');
    arrangeSettings(true);
    placeMarksButton();
    paintAmmSwitchLabels();
    setPanel(panel);
  } else {
    root.classList.remove('mlike');
    arrangeSettings(false);
    restoreHomes();
    delete root.dataset.mlikeTab;
    if (tabs) tabs.hidden = true;
    for (const v of ['--xapp-top', '--xapp-bottom', '--xapp-foot']) root.style.removeProperty(v);
    window.dispatchEvent(new Event('opencharts-resize'));
  }
}

export function initMobileLike(): void {
  const root = document.documentElement;
  if (root.classList.contains('xapp') || xappActive()) return;
  // Search buttons on the chart, same as in the xApp.
  for (const sel of ['#xapp-chart-search', '#xapp-pair-search']) {
    document.querySelector(sel)?.addEventListener('click', (ev) => {
      if (!active) return;
      ev.stopPropagation();
      document.querySelector<HTMLButtonElement>('#pair-btn')?.click();
    });
  }
  PHONE_MQ.addEventListener('change', sync);
  onLangChange(() => {
    if (!active) return;
    paintAmmSwitchLabels();
    window.setTimeout(paintAmmSwitchLabels, 0);
  });
  // Language packs load asynchronously after startup.
  for (const ms of [300, 1000, 2500, 5000]) window.setTimeout(() => active && paintAmmSwitchLabels(), ms);
  const sw = document.querySelector('#amm-pools-switch');
  if (sw) new MutationObserver(() => active && paintAmmSwitchLabels()).observe(sw, { childList: true, subtree: true, characterData: true });
  // The toolbar overflow logic parks #watch-wallet in More again on layout changes.
  window.addEventListener('resize', () => window.setTimeout(placeMarksButton, 0));
  document.addEventListener('click', () => window.setTimeout(placeMarksButton, 0), true);
  window.addEventListener('resize', placeFrame);
  sync();
}
