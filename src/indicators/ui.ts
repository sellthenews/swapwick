// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { onLangChange, t } from '../i18n';

import { clampParams, clampStyle, createInstance, loadIndicatorFavorites, toggleIndicatorFavorite } from './settings';
import {
  CATALOG_BY_KIND,
  INDICATOR_CATALOG,
  INDICATOR_PRESETS,
  STANDARD_COLOR,
  formatIndicatorLabel,
  indicatorPane,
} from './types';
import type { IndicatorInstance, IndicatorKind, IndicatorParams, IndicatorStyle } from './types';
import type { PaneMap } from './host';


const FIELD_KEY: Record<string, string> = {
  Period: 'ind.field.period',
  Timeframe: 'ind.field.tf',
  Chart: 'ind.field.chart',
  Divergences: 'ind.field.divergences',
  'Moving average': 'ind.field.ma',
  'MA Period': 'ind.field.period',
  'Regular and hidden': 'ind.field.regularHidden',
  On: 'ind.field.on',
  Off: 'ind.field.off',
  Tenkan: 'ind.field.tenkan',
  Kijun: 'ind.field.kijun',
  'Senkou B': 'ind.field.senkou',
  Displacement: 'ind.field.shift',
  Multiplier: 'ind.field.multiplier',
  Type: 'ind.field.mode',
  Standard: 'ind.field.standard',
  Fibonacci: 'ind.field.fibonacci',
  Fast: 'ind.field.fast',
  Slow: 'ind.field.slow',
  Overbought: 'ind.field.overbought',
  Oversold: 'ind.field.oversold',
  Middle: 'ind.field.middle',
  Open: 'ind.field.open',
  High: 'ind.field.high',
  Low: 'ind.field.low',
  'MA length': 'ind.field.maLength',
  'MA type': 'ind.field.maType',
  Background: 'ind.field.background',
  'Upper line': 'ind.field.upperLine',
  'Middle line': 'ind.field.middleLine',
  'Lower line': 'ind.field.lowerLine',
  'RSI length': 'ind.field.rsiLength',
  Length: 'ind.field.length',
  Reset: 'ind.field.reset',
  'MACD line': 'ind.field.macdLine',
  'Signal line': 'ind.field.signalLine',
  Histogram: 'ind.field.histogram',
  '%K line': 'ind.field.kLine',
  '%D line': 'ind.field.dLine',
  Lengths: 'ind.field.lengths',
  'Running columns': 'ind.field.running',
  'Bars and sum': 'ind.field.barsSum',
  ADX: 'ind.field.adx',
  '+DI': 'ind.field.plusDi',
  '−DI': 'ind.field.minusDi',
  Signal: 'ind.field.signal',
  'Bands (±σ)': 'ind.field.bands',
  'Session high/low': 'ind.field.highs',
  Rows: 'ind.field.rows',
  Source: 'ind.field.source',
  Close: 'ind.field.close',
  Volume: 'ind.field.volume',
  Method: 'ind.field.method',
  'ATR Period': 'ind.field.atrPeriod',
  Increment: 'ind.field.increment',
  Max: 'ind.field.max',
  Start: 'ind.field.start',
  StdDev: 'ind.field.std',
  '%K': 'ind.field.kPeriod',
  '%D': 'ind.field.dPeriod',
  'Pivot length': 'ind.field.pivotLength',
};

function fieldLabel(label: string, key?: string): string {
  const mapped = FIELD_KEY[label] ?? (key ? `ind.field.${key}` : '');
  if (!mapped) return label;
  const tr = t(mapped);
  return tr === mapped ? label : tr;
}

function optionLabel(label: string, value: string): string {
  if (FIELD_KEY[label]) return fieldLabel(label);
  if (value === 'chart') return t('ind.field.chart');
  if (value === 'on') return t('ind.field.on');
  if (value === 'off' || value === 'none') return t(value === 'none' ? 'ind.field.none' : 'ind.field.off');
  if (value === 'session') return t('ind.field.session');
  if (value === 'week') return t('ind.field.week');
  if (value === 'month') return t('ind.field.month');
  if (value === 'standard') return t('ind.field.standard');
  if (value === 'fib') return t('ind.field.fibonacci');
  return label;
}

type BrowseId = 'trend' | 'momentum' | 'volatility' | 'volume' | 'bands' | 'swapwick';
type IndTab = 'all' | 'favorites' | BrowseId;

interface IndEntry {
  kind: IndicatorKind;
  presetId?: string;
  short: string;
  name: string;
  browse: BrowseId;
  terms: string[];
}

const BROWSE_ORDER: BrowseId[] = ['trend', 'momentum', 'volatility', 'volume', 'bands', 'swapwick'];
const BAND_KINDS = new Set<IndicatorKind>(['bb', 'keltner', 'donchian']);
const EXTRA_TERMS: Partial<Record<IndicatorKind, string[]>> = {
  sma: ['simple moving average', 'moving average'],
  ema: ['exponential moving average'],
  wma: ['weighted moving average'],
  rsi: ['relative strength', 'relative strength index'],
  macd: ['moving average convergence', 'moving average convergence divergence'],
  atr: ['average true range'],
  adx: ['average directional', 'directional movement'],
  bb: ['bollinger bands'],
  cci: ['commodity channel', 'commodity channel index'],
  obv: ['on balance volume', 'on-balance volume'],
  mfi: ['money flow index'],
  stoch: ['stochastic oscillator'],
  sar: ['parabolic sar', 'stop and reverse'],
};

let indTab: IndTab = 'all';
let indActive = 0;
let indVisible: IndEntry[] = [];

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
}

function highlight(text: string, query: string): string {
  const needle = query.trim();
  if (!needle) return escapeHtml(text);
  const at = text.toLowerCase().indexOf(needle.toLowerCase());
  if (at < 0) return escapeHtml(text);
  return `${escapeHtml(text.slice(0, at))}<mark>${escapeHtml(text.slice(at, at + needle.length))}</mark>${escapeHtml(text.slice(at + needle.length))}`;
}

function browseOf(kind: IndicatorKind): BrowseId {
  if (BAND_KINDS.has(kind)) return 'bands';
  return CATALOG_BY_KIND[kind].group;
}

function sectionLabel(id: BrowseId | 'favorites'): string {
  if (id === 'favorites') return t('ind.favorites');
  if (id === 'volatility' || id === 'volume') return t(`ind.group.${id}`);
  return t(`ind.cat.${id}`);
}

function catalogEntries(): IndEntry[] {
  const base = INDICATOR_CATALOG.map((meta) => ({
    kind: meta.kind,
    short: meta.short,
    name: meta.name,
    browse: browseOf(meta.kind),
    terms: [meta.name, meta.short, meta.kind, ...meta.aliases, ...(EXTRA_TERMS[meta.kind] ?? [])],
  }));
  const presets = INDICATOR_PRESETS.map((preset) => ({
    kind: preset.kind,
    presetId: preset.id,
    short: preset.short,
    name: preset.name,
    browse: browseOf(preset.kind),
    terms: [preset.name, preset.short, preset.id, preset.kind, ...(preset.aliases ?? []), ...(EXTRA_TERMS[preset.kind] ?? [])],
  }));
  return [...base, ...presets];
}

function matchesEntry(entry: IndEntry, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return entry.terms.some((term) => {
    const value = term.toLowerCase();
    if (value === q) return true;
    if (q.length <= 2) return value.split(/[^a-z0-9%+]+/).includes(q);
    return value.includes(q);
  });
}

function byName(a: IndEntry, b: IndEntry): number {
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.short.localeCompare(b.short);
}

function searchRank(entry: IndEntry, query: string): number {
  const q = query.trim().toLowerCase();
  const short = entry.short.toLowerCase();
  const name = entry.name.toLowerCase();
  if (short === q || name === q) return entry.presetId ? 1 : 0;
  if (short.startsWith(q) || name.startsWith(q)) return entry.presetId ? 3 : 2;
  return entry.presetId ? 5 : 4;
}

function bySearch(query: string): (a: IndEntry, b: IndEntry) => number {
  return (a, b) => searchRank(a, query) - searchRank(b, query) || byName(a, b);
}

function rowHtml(entry: IndEntry, index: number, query: string, favs: Set<string>): string {
  const on = !entry.presetId && favs.has(entry.kind);
  const active = index === indActive ? ' is-active' : '';
  const preset = entry.presetId ? ` data-ind-preset="${escapeHtml(entry.presetId)}"` : '';
  const star = entry.presetId
    ? ''
    : `<button type="button" class="ind-fav${on ? ' is-on' : ''}" data-ind-fav="${entry.kind}" title="${on ? t('ind.removeFav') : t('ind.addFav')}" aria-label="${on ? t('ind.removeFav') : t('ind.addFav')}" aria-pressed="${on ? 'true' : 'false'}">★</button>`;
  const full = entry.name.toLowerCase() === entry.short.toLowerCase() ? '' : `<span class="sym-name">${highlight(entry.name, query)}</span>`;
  return (
    `<div class="ind-row">` +
    `<button type="button" class="sym-row ind-add${active}" role="option" id="ind-opt-${index}" data-ind-index="${index}" data-ind-add="${entry.kind}"${preset}>` +
    `<span class="sym-label"><span class="sym-ticker">${highlight(entry.short, query)}</span>${full}</span>` +
    `<span class="sym-type">${escapeHtml(sectionLabel(entry.browse))}</span>` +
    `</button>${star}</div>`
  );
}

function groupBlock(title: string, rows: IndEntry[], query: string, favs: Set<string>, start: number): string {
  const body = rows.map((entry, i) => rowHtml(entry, start + i, query, favs)).join('');
  return `<div class="ind-group"><div class="sym-section"><h3>${escapeHtml(title)}</h3></div>${body}</div>`;
}

export function renderIndicatorCatalog(catalogEl: HTMLElement, query: string, favorites?: IndicatorKind[]): void {
  const favs = new Set(favorites ?? loadIndicatorFavorites());
  const q = query.trim();
  const all = catalogEntries().filter((entry) => matchesEntry(entry, q));
  const inTab = (entry: IndEntry): boolean => {
    if (indTab === 'all') return true;
    if (indTab === 'favorites') return !entry.presetId && favs.has(entry.kind);
    return entry.browse === indTab;
  };
  document.querySelectorAll<HTMLButtonElement>('#ind-cats [data-ind-cat]').forEach((btn) => {
    const on = btn.dataset.indCat === indTab;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  queueMicrotask(() => revealActiveCategory());
  const clear = document.querySelector<HTMLButtonElement>('#ind-clear');
  if (clear) clear.hidden = query.length === 0;

  if (!q && indTab === 'all') {
    const parts: string[] = [];
    const favRows = sortFav(all.filter((entry) => !entry.presetId && favs.has(entry.kind)));
    let count = 0;
    if (favRows.length) {
      parts.push(groupBlock(sectionLabel('favorites'), favRows, q, favs, count));
      count += favRows.length;
    }
    for (const id of BROWSE_ORDER) {
      const rows = all.filter((entry) => entry.browse === id).sort(byName);
      if (!rows.length) continue;
      parts.push(groupBlock(sectionLabel(id), rows, q, favs, count));
      count += rows.length;
    }
    indVisible = [
      ...favRows,
      ...BROWSE_ORDER.flatMap((id) => all.filter((entry) => entry.browse === id).sort(byName)),
    ];
    if (indActive >= indVisible.length) indActive = 0;
    catalogEl.innerHTML = parts.join('') || `<p class="sym-empty">${escapeHtml(t('ind.noResults'))}</p>`;
    return;
  }

  indVisible = all.filter(inTab).sort(q ? bySearch(q) : byName);
  if (indActive >= indVisible.length) indActive = 0;
  if (!indVisible.length) {
    catalogEl.innerHTML = `<p class="sym-empty">${escapeHtml(t('ind.noResults'))}</p>`;
    return;
  }
  const title = indTab === 'all' ? '' : sectionLabel(indTab === 'favorites' ? 'favorites' : indTab);
  const rows = indVisible.map((entry, i) => rowHtml(entry, i, q, favs)).join('');
  catalogEl.innerHTML = title ? `<div class="ind-group"><div class="sym-section"><h3>${escapeHtml(title)}</h3></div>${rows}</div>` : rows;
}

function sortFav(rows: IndEntry[]): IndEntry[] {
  return [...rows].sort(byName);
}

interface IndicatorModalEls {
  modal: HTMLElement;
  search: HTMLInputElement;
  catalog: HTMLElement;
  closeBtn: HTMLButtonElement;
}

let modalEls: IndicatorModalEls | null = null;
let modalAdd: ((kind: IndicatorKind, presetId?: string) => void) | null = null;
let modalBound = false;

function paintActive(): void {
  if (!modalEls) return;
  modalEls.catalog.querySelectorAll<HTMLElement>('[data-ind-index]').forEach((el, i) => {
    el.classList.toggle('is-active', i === indActive);
    if (i === indActive) modalEls?.search.setAttribute('aria-activedescendant', el.id);
  });
}

function moveActive(delta: number): void {
  if (!indVisible.length || !modalEls) return;
  indActive = (indActive + delta + indVisible.length) % indVisible.length;
  paintActive();
  modalEls.catalog.querySelectorAll<HTMLElement>('[data-ind-index]')[indActive]?.scrollIntoView({ block: 'nearest' });
}

function choose(index = indActive): void {
  const entry = indVisible[index];
  if (!entry) return;
  modalAdd?.(entry.kind, entry.presetId);
}

let revealActiveCategory = (): void => {};

function bindCategoryScroller(root: ParentNode): void {
  const scroller = root.querySelector<HTMLElement>('#ind-cats');
  if (!scroller || scroller.dataset.scrollBound === '1') return;
  scroller.dataset.scrollBound = '1';
  const prev = root.querySelector<HTMLButtonElement>('[data-ind-cat-dir="-1"]');
  const next = root.querySelector<HTMLButtonElement>('[data-ind-cat-dir="1"]');
  const edge = (): void => {
    const max = scroller.scrollWidth - scroller.clientWidth;
    const overflow = max > 2;
    scroller.classList.toggle('is-overflow-left', overflow && scroller.scrollLeft > 2);
    scroller.classList.toggle('is-overflow-right', overflow && scroller.scrollLeft < max - 2);
    if (prev) prev.hidden = !(overflow && scroller.scrollLeft > 2);
    if (next) next.hidden = !(overflow && scroller.scrollLeft < max - 2);
  };
  revealActiveCategory = (): void => {
    const active = scroller.querySelector<HTMLElement>('.is-active');
    if (active) {
      const box = scroller.getBoundingClientRect();
      const item = active.getBoundingClientRect();
      if (item.left < box.left - 1 || item.right > box.right + 1) {
        active.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      }
    }
    edge();
  };
  scroller.addEventListener('scroll', () => edge(), { passive: true });
  scroller.addEventListener(
    'wheel',
    (ev) => {
      const horizontal = Math.abs(ev.deltaX) > Math.abs(ev.deltaY);
      const delta = horizontal ? ev.deltaX : ev.deltaY;
      if (!delta || scroller.scrollWidth <= scroller.clientWidth + 1) return;
      ev.preventDefault();
      scroller.scrollLeft += delta;
    },
    { passive: false },
  );
  const step = (): number => Math.max(140, Math.round(scroller.clientWidth * 0.8));
  prev?.addEventListener('click', () => {
    scroller.scrollLeft -= step();
  });
  next?.addEventListener('click', () => {
    scroller.scrollLeft += step();
  });
  const ro = new ResizeObserver(() => edge());
  ro.observe(scroller);
}

export function initIndicatorModal(els: IndicatorModalEls): void {
  modalEls = els;
  if (modalBound) return;
  modalBound = true;
  bindCategoryScroller(els.modal);
  els.closeBtn.addEventListener('click', closeIndicatorModal);
  els.modal.querySelector('.ind-modal-backdrop')?.addEventListener('click', closeIndicatorModal);
  els.search.addEventListener('input', () => {
    indActive = 0;
    if (modalEls) renderIndicatorCatalog(modalEls.catalog, modalEls.search.value);
  });
  els.search.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      moveActive(1);
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      moveActive(-1);
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      choose();
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      closeIndicatorModal();
    }
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && modalEls && !modalEls.modal.hidden) {
      ev.preventDefault();
      closeIndicatorModal();
    }
  });
  onLangChange(() => {
    if (modalEls && !modalEls.modal.hidden) renderIndicatorCatalog(modalEls.catalog, modalEls.search.value);
  });
  els.modal.querySelector('#ind-cats')?.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-ind-cat]');
    if (!btn?.dataset.indCat) return;
    indTab = btn.dataset.indCat as IndTab;
    indActive = 0;
    if (modalEls) renderIndicatorCatalog(modalEls.catalog, modalEls.search.value);
    modalEls?.search.focus();
  });
  els.modal.querySelector('#ind-clear')?.addEventListener('click', () => {
    if (!modalEls) return;
    modalEls.search.value = '';
    indActive = 0;
    renderIndicatorCatalog(modalEls.catalog, '');
    modalEls.search.focus();
  });
  els.catalog.addEventListener('mousemove', (ev) => {
    const row = (ev.target as HTMLElement).closest<HTMLElement>('[data-ind-index]');
    if (!row) return;
    const index = Number(row.dataset.indIndex);
    if (index !== indActive) {
      indActive = index;
      paintActive();
    }
  });
  els.catalog.addEventListener('click', (ev) => {
    const favBtn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-ind-fav]');
    if (favBtn) {
      ev.preventDefault();
      ev.stopPropagation();
      const kind = favBtn.dataset.indFav as IndicatorKind;
      toggleIndicatorFavorite(kind);
      renderIndicatorCatalog(els.catalog, els.search.value);
      return;
    }
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-ind-index]');
    if (!btn) return;
    choose(Number(btn.dataset.indIndex));
  });
}

export function closeIndicatorModal(): void {
  if (!modalEls) return;
  modalEls.modal.hidden = true;
}

/** Active-indicator list at the top of the Indicators window: lets phones remove an indicator without the chart labels. */
let activeSource: (() => IndicatorInstance[]) | null = null;
let activeRemove: ((id: string) => void) | null = null;

export function bindIndicatorActiveList(source: () => IndicatorInstance[], remove: (id: string) => void): void {
  activeSource = source;
  activeRemove = remove;
  const root = modalEls?.modal.querySelector<HTMLElement>('#ind-active');
  if (!root || root.dataset.bound === '1') return;
  root.dataset.bound = '1';
  root.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-ind-active-remove]');
    const id = btn?.dataset.indActiveRemove;
    if (!id) return;
    ev.preventDefault();
    activeRemove?.(id);
    renderIndicatorActiveList();
  });
}

export function renderIndicatorActiveList(): void {
  const root = modalEls?.modal.querySelector<HTMLElement>('#ind-active');
  if (!root) return;
  const items = activeSource?.() ?? [];
  if (!items.length) {
    root.hidden = true;
    root.innerHTML = '';
    return;
  }
  const removeLabel = escapeHtml(t('ind.remove'));
  root.innerHTML = items
    .map(
      (item) =>
        `<div class="ind-active-row" data-ind-active-id="${escapeHtml(item.id)}" data-kind="${escapeHtml(item.kind)}">` +
        `<span class="ind-active-name">${escapeHtml(formatIndicatorLabel(item))}</span>` +
        `<button type="button" class="ind-active-remove btn-danger" data-ind-active-remove="${escapeHtml(item.id)}" title="${removeLabel}" aria-label="${removeLabel}">×</button>` +
        `</div>`,
    )
    .join('');
  root.hidden = false;
}

export function openIndicatorModal(onAdd: (kind: IndicatorKind, presetId?: string) => void): void {
  if (!modalEls) return;
  modalAdd = onAdd;
  const more = document.querySelector<HTMLElement>('#more-pop');
  if (more && !more.hidden) {
    more.hidden = true;
    document.querySelector('#more-btn')?.setAttribute('aria-expanded', 'false');
  }
  modalEls.modal.hidden = false;
  modalEls.search.value = '';
  indTab = 'all';
  indActive = 0;
  renderIndicatorCatalog(modalEls.catalog, '');
  renderIndicatorActiveList();
  modalEls.search.focus();
}

export class IndicatorHud {
  private paneMap: PaneMap = {};
  private popoverLocked = false;
  private openSettingsId: string | null = null;
  private lastValues: Record<string, string> = {};
  /** Oscillator panes are hidden, but the saved list stays complete. */
  private oscHidden = false;
  private labelsCollapsed = false;

  constructor(
    private items: IndicatorInstance[],
    private readonly hooks: {
      onChange: (items: IndicatorInstance[]) => void;
      paneOffset: (index: number) => number;
      onAdded?: (item: IndicatorInstance) => void;
    },
    private readonly labelsRoot: HTMLElement,
    openBtn: HTMLButtonElement,
  ) {
    openBtn.addEventListener('click', () => openIndicatorModal((kind, presetId) => this.add(kind, presetId)));
    bindIndicatorActiveList(
      () => this.items,
      (id) => this.removeById(id),
    );
    try {
      this.labelsCollapsed = localStorage.getItem('opencharts:indicator-labels') === 'off';
    } catch {
      /* ignore */
    }
    this.labelsRoot.addEventListener('click', (ev) => this.onLabelClick(ev));
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape' || !this.openSettingsId) return;
      this.openSettingsId = null;
      this.labelsRoot.querySelector('.ind-popover')?.remove();
    });
    this.renderLabels();
    onLangChange(() => this.renderLabels());
    document.addEventListener('pointerdown', (ev) => {
      if (!this.openSettingsId) return;
      const pop = this.labelsRoot.querySelector('.ind-popover');
      if (!pop) return;
      const target = ev.target as HTMLElement | null;
      if (pop.contains(target)) return;
      if (target?.closest('[data-ind-act="settings"]')) return;
      this.popoverLocked = true;
      this.openSettingsId = null;
      pop.remove();
      this.popoverLocked = false;
    });
  }

  add(kind: IndicatorKind, presetId?: string): void {
    const preset = INDICATOR_PRESETS.find((p) => p.id === presetId);
    const item = createInstance(kind, preset?.params);
    if (preset) {
      item.style = { color: preset.color };
    } else if (kind === 'sma' || kind === 'ema') {
      const used = this.items.filter((i) => i.kind === kind);
      const periods = [20, 50, 200];
      const period = periods.find((n) => !used.some((i) => i.params.period === n)) ?? 20;
      const colors =
        kind === 'ema' ? ['#42a5f5', '#7e57c2', '#ffa726'] : ['#f5d76e', '#26a69a', '#ef5350'];
      item.params = { ...item.params, period };
      item.style = { ...item.style, color: colors[used.length % colors.length] };
    } else if (STANDARD_COLOR[kind]) {
      item.style = { color: STANDARD_COLOR[kind] };
    }
    this.commit([...this.items, item]);
    renderIndicatorActiveList();
    this.hooks.onAdded?.(item);
  }

  private lastCaptions: Record<string, { text: string; title: string }> = {};

  setValues(values: Record<string, string>): void {
    this.lastValues = values;
    this.applyValues();
  }

  setCaptions(captions: Record<string, { text: string; title: string }>): void {
    this.lastCaptions = captions;
    this.applyCaptions();
  }

  private applyValues(): void {
    for (const el of this.labelsRoot.querySelectorAll<HTMLElement>('.ind-label')) {
      const id = el.dataset.indId;
      const span = el.querySelector('.ind-value');
      if (!span || !id) continue;
      const value = this.lastValues[id];
      span.textContent = value ? ` ${value}` : '';
    }
    this.applyCaptions();
  }

  private applyCaptions(): void {
    for (const [id, caption] of Object.entries(this.lastCaptions)) {
      const el = this.labelsRoot.querySelector<HTMLElement>(`.ind-label[data-ind-id="${id}"]`);
      if (!el) continue;
      const text = el.querySelector('.ind-label-text');
      if (text) text.textContent = caption.text;
      el.title = caption.title;
    }
  }

  setItems(items: IndicatorInstance[]): void {
    this.items = items;
    if (this.openSettingsId && !items.some((i) => i.id === this.openSettingsId)) this.openSettingsId = null;
    renderIndicatorActiveList();
    if (!this.openSettingsId) this.renderLabels();
  }

  setOscHidden(hidden: boolean): void {
    this.oscHidden = hidden;
    if (this.openSettingsId) {
      const open = this.items.find((item) => item.id === this.openSettingsId);
      if (open && hidden && indicatorPane(open) === 'osc') this.openSettingsId = null;
    }
    if (!this.openSettingsId) this.renderLabels();
  }

  setPaneMap(map: PaneMap): void {
    this.paneMap = map;
    if (!this.openSettingsId) this.renderLabels();
  }

  relayout(): void {
    if (this.openSettingsId) {
      for (const el of this.labelsRoot.querySelectorAll<HTMLElement>('.ind-label-stack')) {
        const pane = Number(el.dataset.pane ?? 0);
        el.style.top = `${this.hooks.paneOffset(pane) + 6}px`;
      }
      return;
    }
    this.renderLabels();
  }

  removeById(id: string): void {
    this.openSettingsId = null;
    this.commit(this.items.filter((i) => i.id !== id));
    this.renderLabels();
    renderIndicatorActiveList();
  }

  private commit(items: IndicatorInstance[]): void {
    this.items = items;
    this.hooks.onChange(items);
  }

  renderLabels(): void {
    const keepOpen = this.openSettingsId;
    const groups = new Map<number, IndicatorInstance[]>();
    const visibleItems = (this.oscHidden ? this.items.filter((item) => indicatorPane(item) !== 'osc') : this.items).filter((item) => item.kind !== 'volume');
    for (const item of visibleItems) {
      const pane = this.paneMap[item.id] ?? 0;
      const list = groups.get(pane) ?? [];
      list.push(item);
      groups.set(pane, list);
    }
    const html: string[] = [];
    const collapsed = this.labelsCollapsed;
    const chevron = collapsed
      ? '<path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>'
      : '<path d="M10 3.5 5.5 8 10 12.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>';
    const labelsTitle = t(collapsed ? 'ind.show' : 'ind.hide');
    for (const [pane, list] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
      const top = this.hooks.paneOffset(pane);
      html.push(`<div class="ind-label-stack${collapsed ? ' is-collapsed' : ''}" data-pane="${pane}" style="top:${top + 6}px">`);
      html.push(
        `<button type="button" class="ind-ico ind-labels-toggle" data-ind-act="labels" title="${labelsTitle}" aria-label="${labelsTitle}" aria-expanded="${collapsed ? 'false' : 'true'}"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">${chevron}</svg></button>`,
      );
      if (collapsed) {
        html.push('</div>');
        continue;
      }
      for (const item of list) {
        const label = formatIndicatorLabel(item);
        const vis = item.visible ? 'on' : 'off';
        const gearSvg = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M6.5 1.2h3l.35 1.7c.42.16.81.39 1.16.67l1.65-.7 1.5 2.6-1.35 1.15c.08.4.12.8.12 1.22s-.04.82-.12 1.22l1.35 1.15-1.5 2.6-1.65-.7a5.3 5.3 0 0 1-1.16.67L9.5 14.8h-3l-.35-1.7a5.3 5.3 0 0 1-1.16-.67l-1.65.7-1.5-2.6 1.35-1.15A5.4 5.4 0 0 1 3 8.94c0-.42.04-.82.12-1.22L1.77 6.57l1.5-2.6 1.65.7c.35-.28.74-.51 1.16-.67L6.5 1.2ZM8 6.4A1.6 1.6 0 1 0 8 9.6 1.6 1.6 0 0 0 8 6.4Z"/></svg>';
        const eyeSvg = item.visible
          ? '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8s-2.5 4.5-6.5 4.5S1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/></svg>'
          : '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8s-2.5 4.5-6.5 4.5S1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/><path d="M2.5 13.5 13.5 2.5"/></svg>';
        const closeSvg = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
        const gear = `<button type="button" class="ind-ico" data-ind-act="settings" data-ind-id="${item.id}" title="${t('ind.settings')}" aria-label="${t('ind.settings')}">${gearSvg}</button>`;
        const eyeTitle = item.visible ? t('ind.hide') : t('ind.show');
        html.push(
          `<div class="ind-label" data-ind-id="${item.id}" data-kind="${item.kind}" data-visible="${vis}">` +
            `<span class="ind-label-text">${label}</span><span class="ind-value"></span>` +
            gear +
            `<button type="button" class="ind-ico" data-ind-act="toggle" data-ind-id="${item.id}" title="${eyeTitle}" aria-label="${eyeTitle}">${eyeSvg}</button>` +
            `<button type="button" class="ind-ico btn-danger" data-ind-act="remove" data-ind-id="${item.id}" title="${t('ind.remove')}" aria-label="${t('ind.remove')}">${closeSvg}</button>` +
            `</div>`,
        );
      }
      html.push('</div>');
    }
    this.labelsRoot.innerHTML = html.join('');
    this.applyValues();
    this.applyCaptions();
    if (keepOpen && this.items.some((i) => i.id === keepOpen)) this.showPopover(keepOpen);
  }

  private onLabelClick(ev: MouseEvent): void {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-ind-act]');
    if (!btn) return;
    const act = btn.dataset.indAct;
    if (act === 'labels') {
      this.labelsCollapsed = !this.labelsCollapsed;
      this.openSettingsId = null;
      try {
        localStorage.setItem('opencharts:indicator-labels', this.labelsCollapsed ? 'off' : 'on');
      } catch {
        /* quota */
      }
      this.renderLabels();
      return;
    }
    const id = btn.dataset.indId;
    if (!id || !act) return;
    if (act === 'remove') {
      this.removeById(id);
      return;
    }
    if (act === 'toggle') {
      this.openSettingsId = null;
      this.commit(this.items.map((i) => (i.id === id ? { ...i, visible: !i.visible } : i)));
      this.renderLabels();
      return;
    }
    if (act === 'settings') {
      if (this.openSettingsId === id) {
        this.openSettingsId = null;
        this.labelsRoot.querySelector('.ind-popover')?.remove();
        return;
      }
      this.showPopover(id);
    }
  }

  private showPopover(id: string): void {
    this.labelsRoot.querySelector('.ind-popover')?.remove();
    const item = this.items.find((i) => i.id === id);
    if (!item) return;
    const meta = CATALOG_BY_KIND[item.kind];
    this.openSettingsId = id;
    const params = { ...meta.defaults, ...item.params };
    const color = item.style?.color ?? STANDARD_COLOR[item.kind] ?? '';
    const width = item.style?.width ?? 1;
    const labelEl = this.labelsRoot.querySelector(`.ind-label[data-ind-id="${id}"]`);
    const pop = document.createElement('div');
    pop.className = 'ind-popover';
    const fieldHtml = meta.fields
      .map((f) => {
        if (f.type === 'toggle') {
          const on = String(params[f.key] ?? 'off') === 'on';
          return `<label class="ind-toggle"><input type="checkbox" data-ind-field="${f.key}" data-ind-toggle="1"${on ? ' checked' : ''} /> ${fieldLabel(f.label, f.key)}</label>`;
        }
        if (f.type === 'select') {
          const val = String(params[f.key] ?? '');
          const opts = (f.options ?? []).map((o) => `<option value="${o.value}"${o.value === val ? ' selected' : ''}>${optionLabel(o.label, o.value)}</option>`).join('');
          return `<label>${fieldLabel(f.label, f.key)}<select data-ind-field="${f.key}">${opts}</select></label>`;
        }
        if (f.type === 'text') {
          const val = String(params[f.key] ?? '').replaceAll('"', '&quot;');
          return `<label>${fieldLabel(f.label, f.key)}<input type="text" data-ind-field="${f.key}" value="${val}" /></label>`;
        }
        const val = params[f.key] ?? '';
        return `<label>${fieldLabel(f.label, f.key)}<input type="number" data-ind-field="${f.key}" min="${f.min ?? ''}" max="${f.max ?? ''}" step="${f.step ?? 1}" value="${val}" /></label>`;
      })
      .join('');
    const extraColor = (key: 'maColor' | 'upperColor' | 'midColor' | 'lowerColor', label: string, fallback: string): string => {
      const value = item.style?.[key] || fallback;
      return `<label>${label}<input type="color" data-ind-style="${key}" value="${value}" /></label>`;
    };
    const lineColors =
      item.kind === 'rsi'
        ? extraColor('maColor', t('ind.maColor'), '#f5d76e') +
          extraColor('upperColor', t('ind.field.upperLine'), '#787b86') +
          extraColor('midColor', t('ind.field.middleLine'), '#787b86') +
          extraColor('lowerColor', t('ind.field.lowerLine'), '#787b86')
        : item.kind === 'macd'
          ? extraColor('maColor', t('ind.field.signal'), '#ff9800')
          : item.kind === 'stoch'
            ? extraColor('maColor', '%D', '#ef5350')
            : item.kind === 'bb' || item.kind === 'adx'
              ? extraColor('upperColor', t('ind.field.upperLine'), '#26a69a') + extraColor('lowerColor', t('ind.field.lowerLine'), '#ef5350')
              : item.kind === 'cumVol'
                ? extraColor('maColor', t('ind.field.barsSum'), '#f5d76e')
                : '';
    const showOn = String(params.showOn ?? 'all');
    const showOptions = [
      ['all', t('ind.field.allIntervals')],
      ['1h', '1h'],
      ['4h', '4h'],
      ['1D', '1D'],
      ['1h,1D', t('ind.field.hours1d')],
    ]
      .map(([value, label]) => `<option value="${value}"${value === showOn ? ' selected' : ''}>${label}</option>`)
      .join('');
    pop.innerHTML =
      `<label>${item.kind === 'volume' ? t('ind.maColor') : t('ind.color')}<input type="color" data-ind-style="color" value="${color || '#5b9cf6'}" /></label>` +
      `<label>${t('ind.width')}<select data-ind-style="width">${[1, 2, 3, 4].map((w) => `<option value="${w}"${w === width ? ' selected' : ''}>${t('draw.px', { n: w })}</option>`).join('')}</select></label>` +
      lineColors +
      fieldHtml +
      `<label>${t('ind.field.showOn')}<select data-ind-field="showOn">${showOptions}</select></label>`;
    if (labelEl) labelEl.append(pop);
    else this.labelsRoot.append(pop);
    requestAnimationFrame(() => {
      const rect = pop.getBoundingClientRect();
      if (rect.bottom > window.innerHeight - 8) {
        pop.style.top = 'auto';
        pop.style.bottom = '0';
      }
    });
    const applyForm = (): void => {
      if (this.popoverLocked || !pop.isConnected) return;
      const next: IndicatorParams = { ...item.params };
      for (const input of pop.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-ind-field]')) {
        const key = input.dataset.indField as keyof IndicatorParams;
        const field = meta.fields.find((f) => f.key === key);
        if (input instanceof HTMLInputElement && input.dataset.indToggle === '1') {
          (next as Record<string, string | number | undefined>)[key] = input.checked ? 'on' : 'off';
        } else if (field?.type === 'text' || field?.type === 'select' || key === 'showOn') {
          (next as Record<string, string | number | undefined>)[key] = input.value;
        } else {
          (next as Record<string, string | number | undefined>)[key] = Number(input.value);
        }
      }
      const style: IndicatorStyle = { ...item.style };
      const colorEl = pop.querySelector<HTMLInputElement>('[data-ind-style="color"]');
      const widthEl = pop.querySelector<HTMLSelectElement>('[data-ind-style="width"]');
      if (colorEl) style.color = colorEl.value;
      if (widthEl) style.width = Number(widthEl.value);
      for (const key of ['maColor', 'upperColor', 'midColor', 'lowerColor'] as const) {
        const el = pop.querySelector<HTMLInputElement>(`[data-ind-style="${key}"]`);
        if (el) style[key] = el.value;
      }
      const clamped = clampParams(item.kind, next);
      const nextStyle = clampStyle(style);
      this.items = this.items.map((i) => (i.id === id ? { ...i, params: clamped, style: nextStyle } : i));
      const current = this.items.find((i) => i.id === id)!;
      const text = this.labelsRoot.querySelector(`.ind-label[data-ind-id="${id}"] .ind-label-text`);
      if (text) text.textContent = formatIndicatorLabel(current);
      this.hooks.onChange(this.items);
    };
    pop.addEventListener('input', applyForm);
    pop.addEventListener('change', applyForm);
  }
}
