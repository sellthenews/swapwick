import './token-picker.css';
import './xapp-style.css';
import { fetchStableUsdCandles, settleStablecoinPick, stableUsdTicker } from './stablecoin-usd';
import { installPullRefresh } from './pull-refresh';
import { currentPullView, pullEnabled } from './pull-scope';
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import './storage';
import { registerPwa } from './pwa';
import {
  CrosshairMode,
  PriceScaleMode,
  createChart,
} from 'lightweight-charts';
import type { IChartApi, ISeriesApi, SeriesType, UTCTimestamp } from 'lightweight-charts';
import { formatTimeTick, interactionOptions, isMagnetModifier, themeChartOptions, themeChartPaint } from './chart-options';
import { crosshairPaint } from './chart-look';
import { THEME_KEY, cssVar, loadTheme, themeColorMeta, type ThemeName } from './theme';
import {
  buildChartView,
  isChartTypeId,
  isSyntheticChartType,
  loadChartType,
  saveChartType,
  viewAllPoints,
  viewLastPoint,
  type ChartTypeId,
  type ChartView,
} from './chart-types';
import { applyPriceSeriesTheme, createPriceSeries, writeBaselinePrice, writeSeriesData, writeSeriesUpdate } from './chart-type-series';
import { initChartTypeMenu, syncChartTypeChrome } from './chart-type-ui';
import { getCachedCandles, setCachedCandles } from './candle-cache';
import { formatOhlcPrice, ohlcLegendHtml, priceDecimals } from './ohlc-legend';
import type { DrawingLayer } from './drawings';
import { createLazyDrawings } from './drawings-lazy';
import { IndicatorHost } from './indicators/host';
import type { PaneMap } from './indicators/host';
import { createInstance, indicatorStorageKey, loadIndicatorSettings, saveIndicatorSettings } from './indicators/settings';
import { IndicatorHud, initIndicatorModal } from './indicators/ui';
import { type IndicatorInstance, type IndicatorKind } from './indicators/types';
import { macd, rsi } from './indicators/math';
import { describeLoadError } from './load-error';
import { BUILTIN_INTERVALS, HISTORY_PAGE, MAX_HISTORY, displayPairName, formatPairLabel, getSource, intervalLabel, intervalSeconds, isIntervalId, loadIntervalFavorites, parseIntervalId, saveIntervalFavorites, sources } from './sources';
import { defaultPairFor, fetchPoolTrades, lookupDexPair, rememberDexPair, searchDexSymbols } from './sources/dex';
import { clipOutlierWicks, filterOutlierWicks, loadHideOutlierWicks, saveHideOutlierWicks, type WickTrade } from './wick-filter';
import { XAHAU_DEFAULT_PAIR, XRPL_DEFAULT_PAIR } from './sources/ledger-tokens';
import { DEX_NETWORKS, getDexNetwork, loadDexNetworkId, saveDexNetworkId, saveDexPairId } from './sources/dex-networks';
import { ledgerUsesSingleProxy, onLedgerRetry } from './sources/ledger-rpc';
import { snapshotRawMid } from './dex/market-snapshot';
import { beginCandleLoad, endCandleLoad, releaseLiveBookShell } from './sources/candle-priority';
import { bucketStart, isValidCandle } from './sources/aggregate';
import { lookupSymbol } from './sources/catalog';
import type { Candle, CandleQuery, IntervalId, PairId } from './sources';
import { assetIconHtml, hydrateAssetIcons } from './asset-icon';
import { initSymbolSearch } from './symbol-search';
import { initChartMenu } from './chart-menu';
import { askConfirm } from './confirm-dialog';
import { initBackupUi } from './backup';
import { fibExtOptionsOf, fibOptionsOf } from './fib-settings';
import { fibExtensionPrice, fibRetracementPrice } from './drawings-math';
import { paintPhoneWheel } from './phone-wheel';
import { loadLayout, saveLayout } from './layout';
import { isKeptMarket } from './state-version';
import { MiniChart } from './minichart';
import type { MiniState } from './minichart';
import { alertLabel, checkAlert, createAlert, loadAlerts, notifyAlert, requestAlertPermission, saveAlerts, trendPriceAt } from './alerts';
import type { PriceAlert } from './alerts';
type LiveStatus = 'off' | 'connecting' | 'live';
import { mergeLiveCandle } from './live/merge';
import { WatchlistPanel } from './watchlist';
import { initAmmPools } from './amm-pools';
import type { WatchState } from './watchlist';
import { EditorHistory } from './history';
import { initShortcuts, parseIntervalInput } from './shortcuts';
import { initComparePanel } from './compare';
import { loadAllSymbols } from './sources/catalog';
import type { SymbolInfo } from './sources/catalog';
import type { Tool } from './drawings-types';
import { initLang, localeOf, onLangChange, t } from './i18n';
import { initIntro } from './intro';
import { initChartGate } from './chart-gate';
import { initSideTabs } from './side-tabs';
import { initLandingAsk } from './landing-ask';
import { initVisits } from './visits';
import { initDialogA11y } from './dialog-a11y';
import { chartTimeZone, initChartTimeZone, isChartTimeZone, setChartTimeZone } from './timezone';
import { initDexPanel, type DexPanelApi } from './dex/panel';
import { initWatchWallet, syncWalletChartNow } from './dex/wallet-ui';
import { initWalletMenu } from './dex/wallets';
import { initXappChrome, xappActive } from './dex/xapp';
import { initMobileLike } from './mobile-like';
import { accountScope, setAccountScope } from './dex/account-scope';
import { onXamanChange, onXappLedger, currentXappLedger } from './dex/xaman';
import { prepareApiBase } from './config';
import { initChartMenuDismiss } from './menu-dismiss';

declare global {
  interface Window {
    __opencharts: {
      getDrawings: () => ReturnType<DrawingLayer['getDrawings']>;
      getSelectedId: () => string | null;
      fibLevelPrice: (k: number) => number | null;
      fibExtensionLevelPrice: (k: number) => number | null;
      getAbcdScreen: () => ReturnType<DrawingLayer['getAbcdScreen']>;
      exportDrawings: () => string;
      importDrawings: (raw: string) => void;
      getIndicators: () => IndicatorInstance[];
      undo: () => boolean;
      redo: () => boolean;
      getInterval: () => IntervalId;
      getTool: () => Tool;
      getAlerts: () => PriceAlert[];
      lastApplyInfo: () => { mode: 'full' | 'patch'; ms: number };
      requestFullApply: () => void;
      tickLastCandle: () => void;
      seedIndicators: (kinds: string[]) => void;
      parseInterval: (raw: string) => IntervalId | null;
      checkAlert: typeof checkAlert;
      trendPriceAt: typeof trendPriceAt;
      getWatchState: () => WatchState;
      applySelection: (sourceId: string, pairId: PairId) => void;
      getVisibleLogicalRange: () => { from: number; to: number } | null;
      getCandles: () => { time: number; open: number; high: number; low: number; close: number }[];
      loadOlderHistory: () => Promise<number>;
      timePriceToPage: (time: number, price: number) => { x: number; y: number } | null;
      handlePage: (handle: string, drawingId?: string | null) => { x: number; y: number } | null;
      getPriceRange: () => { from: number; to: number } | null;
      getBarSpacing: () => number;
      getCrosshair: () => { time: number; price: number } | null;
      isIndicatorsHidden: () => boolean;
      setIndicatorsHidden: (hidden: boolean) => void;
      getChartType: () => ChartTypeId;
      setChartType: (type: ChartTypeId) => void;
      priceToCoordinate: (price: number) => number | null;
    };
  }
}

void boot();

async function boot(): Promise<void> {
  await prepareApiBase();

initChartTimeZone();
const PREPOST_KEY = 'opencharts:prepost';
const POLL_MS = 15_000;
let includePrePost = localStorage.getItem(PREPOST_KEY) === 'on';
let feedError = false;
let feedRetrying = false;
let wsStatus: LiveStatus = 'off';

const DEFAULT_SOURCE = 'dex';
const DEFAULT_PAIR: PairId = XRPL_DEFAULT_PAIR.id;
const DEFAULT_INTERVAL: IntervalId = '1h';
const SIDEBAR_KEY = 'opencharts:sidebar';
const CURSOR_MODE_KEY = 'opencharts:cursor-mode';
const MAGNET_KEY = 'opencharts:magnet';
const IND_HIDDEN_KEY = 'opencharts:indicators-hidden';
type CursorMode = 'cross' | 'dot' | 'arrow';

let theme: ThemeName = loadTheme();

function applyTheme(name: ThemeName): void {
  theme = name;
  document.documentElement.dataset.theme = name;
  localStorage.setItem(THEME_KEY, name);
  persistLayout();
  const metaTheme = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (metaTheme) metaTheme.content = themeColorMeta(name);
}

initLang();
initIntro();
initVisits();
if (!xappActive()) registerPwa();
else {
  const later = (): void => { window.setTimeout(registerPwa, 1600); };
  if (document.readyState === 'complete') later();
  else window.addEventListener('load', later, { once: true });
}

const appEl = document.querySelector<HTMLDivElement>('#app')!;
try { localStorage.removeItem(SIDEBAR_KEY); } catch { /* ignore */ }
appEl.dataset.sidebar = 'on';
const sourceEl = document.querySelector<HTMLSelectElement>('#source')!;
const networkEl = document.querySelector<HTMLSelectElement>('#dex-network')!;
const pairEl = document.querySelector<HTMLSelectElement>('#pair')!;
const intervalsEl = document.querySelector<HTMLDivElement>('#intervals')!;
const statusEl = document.querySelector<HTMLDivElement>('#status')!;
const chartEl = document.querySelector<HTMLDivElement>('#chart')!;
const wrapEl = document.querySelector<HTMLDivElement>('#chart-wrap')!;
const overlayEl = document.querySelector<HTMLCanvasElement>('#draw-overlay')!;
const importFile = document.querySelector<HTMLInputElement>('#import-file')!;
let toolRail: { refreshHistory(): void; refreshActions(): void; setActive(tool: Tool): void } | null = null;

let sourceId = DEFAULT_SOURCE;
let pairId: PairId = DEFAULT_PAIR;
let intervalId: IntervalId = DEFAULT_INTERVAL;
let intervalFavs = loadIntervalFavorites();
let historyKey = '';
let historyExhausted = false;
let historyLoading = false;
const HISTORY_LEFT_EDGE = 80;

let paneCount: 1 | 2 | 4 = 1;
const defaultExtras: MiniState[] = [
  { sourceId: 'dex', pairId: XRPL_DEFAULT_PAIR.id, intervalId: '1h' },
  { sourceId: 'dex', pairId: XAHAU_DEFAULT_PAIR.id, intervalId: '1h' },
  { sourceId: 'dex', pairId: XRPL_DEFAULT_PAIR.id, intervalId: '4h' },
];
let extras: MiniState[] = defaultExtras.map((e) => ({ ...e }));
const miniCharts: MiniChart[] = [];

function persistLayout(): void {
  saveLayout({ sourceId, pairId, intervalId, theme, paneCount, extras });
}

function isSavedLedgerPair(source: string, pair: string): boolean {
  return isKeptMarket(source, pair);
}

const savedLayout = loadLayout();
if (savedLayout && isSavedLedgerPair(savedLayout.sourceId, savedLayout.pairId)) {
  sourceId = savedLayout.sourceId;
  pairId = savedLayout.pairId;
  intervalId = savedLayout.intervalId;
  theme = 'swapwick';
  if (savedLayout.paneCount === 2 || savedLayout.paneCount === 4) paneCount = savedLayout.paneCount;
  if (savedLayout.extras?.length) {
    extras = defaultExtras.map((e, i) => {
      const extra = savedLayout.extras?.[i];
      if (extra && isKeptMarket(extra.sourceId, extra.pairId)) return { ...e, ...extra };
      return { ...e };
    });
  }
}
let loadSeq = 0;
let lastCandles: Candle[] = [];

let alerts: PriceAlert[] = loadAlerts();
const alertListEl = document.querySelector<HTMLDivElement>('#alert-list');
const ALERT_LIST_COLLAPSE_KEY = 'opencharts:alerts-list-collapsed';
let alertListCollapsed = localStorage.getItem(ALERT_LIST_COLLAPSE_KEY) === 'on';
if (
  localStorage.getItem(ALERT_LIST_COLLAPSE_KEY) == null &&
  window.matchMedia('(max-width: 900px), (max-height: 500px) and (orientation: landscape)').matches
) {
  alertListCollapsed = true;
}

function syncAlertListCollapse(): void {
  const panel = document.querySelector('#alerts-panel');
  const btn = document.querySelector<HTMLButtonElement>('#alert-list-toggle');
  panel?.classList.toggle('is-list-collapsed', alertListCollapsed);
  if (btn) {
    const label = alertListCollapsed ? t('alerts.expandList') : t('alerts.collapseList');
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('aria-expanded', alertListCollapsed ? 'false' : 'true');
    btn.textContent = alertListCollapsed ? '▸' : '▾';
  }
}
const alertForm = document.querySelector<HTMLFormElement>('#alert-form');
const alertToast = document.querySelector<HTMLDivElement>('#alert-toast');
let toastTimer: number | null = null;
let editingAlertId: string | null = null;

function renderAlerts(): void {
  if (!alertListEl) return;
  if (!alerts.length) {
    alertListEl.innerHTML = `<p class="watch-empty">${t('alerts.none')}</p>`;
    syncAlertListCollapse();
    return;
  }
  alertListEl.innerHTML = alerts
    .map((a) => {
      const src = getSource(a.sourceId);
      const fired = a.enabled ? '' : ' is-fired';
      const iconLabel = (a.sourceId === 'dex' ? lookupDexPair(a.pairId)?.label : undefined) ?? a.pairId;
      return `<div class="alert-item${fired}" data-alert-id="${a.id}">
        <span class="alert-pair">${assetIconHtml(a.sourceId, a.pairId, iconLabel)}<span>${alertLabel(a, src?.name ?? a.sourceId)}</span></span>
        <span class="alert-item-actions">
          <button type="button" data-alert-edit="${a.id}" title="${t('alerts.editTitle')}">${t('alerts.edit')}</button>
          <button type="button" class="btn-danger" data-alert-del="${a.id}" title="${t('alerts.removeTitle')}">×</button>
        </span>
      </div>`;
    })
    .join('');
  hydrateAssetIcons(alertListEl);
  syncAlertListCollapse();
}

function showAlertToast(text: string): void {
  if (!alertToast) return;
  alertToast.hidden = false;
  alertToast.textContent = text;
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    alertToast.hidden = true;
  }, 8000);
}

function lineAlertContext(): NonNullable<Parameters<typeof checkAlert>[2]> {
  return {
    lines: drawings.getDrawings().map((d) => ({
      id: d.id,
      type: d.type,
      price: 'price' in d ? d.price : undefined,
      p1: 'p1' in d ? d.p1 : undefined,
      p2: 'p2' in d ? d.p2 : undefined,
    })),
  };
}

function evaluateAlerts(source: string, pair: PairId, last: number): void {
  let changed = false;
  const prev = lastCandles.length >= 2 ? lastCandles[lastCandles.length - 2] : undefined;
  const r = lastCandles.length ? rsi(lastCandles, 14) : [];
  const m = lastCandles.length ? macd(lastCandles, 12, 26, 9) : [];
  const ctx = {
    ...lineAlertContext(),
    time: lastCandles[lastCandles.length - 1]?.time,
    prev: prev?.close,
    prevTime: prev?.time,
    rsi: r.length >= 2 ? { prev: r[r.length - 2]!.value, last: r[r.length - 1]!.value } : undefined,
    macd:
      m.length >= 2
        ? {
            prev: m[m.length - 2]!.macd,
            last: m[m.length - 1]!.macd,
            prevSignal: m[m.length - 2]!.signal,
            lastSignal: m[m.length - 1]!.signal,
          }
        : undefined,
  };
  for (const a of alerts) {
    if (a.sourceId !== source || a.pairId !== pair || !a.enabled) continue;
    if (!checkAlert(a, last, ctx)) continue;
    a.enabled = false;
    changed = true;
    const src = getSource(a.sourceId);
    const label = t('alerts.toast', { label: alertLabel(a, src?.name ?? a.sourceId) });
    showAlertToast(label);
    setStatus(label);
    notifyAlert('Swapwick alert', label);
  }
  if (changed) {
    saveAlerts(alerts);
    renderAlerts();
  }
}
const loadedIndicators = loadIndicatorSettings(sourceId, pairId);
let indicatorItems = loadedIndicators.items;
let paneStretches = loadedIndicators.panes;
let indicatorScope = `${sourceId}:${pairId}`;
let paneMap: PaneMap = {};
let indicatorHud: IndicatorHud;
let pendingAnchorId: string | null = null;
let pendingVpfr: { id: string; step: 0 | 1 } | null = null;
let watchlist: WatchlistPanel;
let symbolSearch: ReturnType<typeof initSymbolSearch> | undefined;
let dexPanel: DexPanelApi | undefined;
let leavingDexMode: (() => void) | undefined;

applyTheme(theme);

const chart: IChartApi = createChart(chartEl, {
  autoSize: true,
  ...themeChartOptions(),
  ...interactionOptions(),
  localization: { locale: localeOf() },
});
chart.applyOptions({ timeScale: { tickMarkFormatter: formatTimeTick, timeVisible: true } });

let chartType: ChartTypeId = loadChartType();
let lastChartView: ChartView | null = null;
let lastCrosshair: { time: number; price: number } | null = null;
let series: ISeriesApi<SeriesType> = createPriceSeries(chart, chartType);
// Xaman colour style changed (Settings > Colours, or the stored choice arriving late): repaint chart colours only.
document.addEventListener('opencharts:xapp-style', () => {
  chart.applyOptions(themeChartPaint());
  applyPriceSeriesTheme(series, chartType);
});
appEl.dataset.chartType = chartType;

chart.subscribeCrosshairMove((param) => {
  const legend = document.querySelector<HTMLElement>('#ohlc-legend');
  if (legend) legend.dataset.touch = param.point && param.time !== undefined ? '1' : '0';
  if (!param.point || param.time === undefined) {
    showLastOhlc();
    return;
  }
  const raw = param.seriesData.get(series);
  if (raw && 'open' in raw && 'close' in raw) {
    const bar = raw as { open: number; high: number; low: number; close: number };
    const found = barAtTime(param.time);
    showOhlc(bar, found?.index ?? null);
    return;
  }
  const found = barAtTime(param.time);
  if (found) {
    showOhlc(found, found.index);
    return;
  }
  showLastOhlc();
});

const drawings = createLazyDrawings(chart, series, overlayEl, wrapEl);

type EditorSnap = {
  drawings: ReturnType<DrawingLayer['getDrawings']>;
  indicators: IndicatorInstance[];
  panes?: number[];
};
const editorHistory = new EditorHistory<EditorSnap>();
let historyReady = false;
let applyingHistory = false;
let comparePanel: ReturnType<typeof initComparePanel> | null = null;
let compareCatalog: SymbolInfo[] = [];

function currentSnap(): EditorSnap {
  return {
    drawings: drawings.getDrawings(),
    indicators: structuredClone(indicatorItems),
    panes: paneStretches ? [...paneStretches] : undefined,
  };
}

function applySnap(snap: EditorSnap): void {
  applyingHistory = true;
  drawings.replaceDrawings(snap.drawings);
  indicatorItems = structuredClone(snap.indicators);
  paneStretches = snap.panes;
  saveIndicatorSettings(indicatorItems, sourceId, pairId, paneStretches);
  applyIndicators();
  applyingHistory = false;
}

function recordHistory(): void {
  if (applyingHistory || !historyReady) return;
  editorHistory.record(currentSnap());
  toolRail?.refreshHistory();
}

function resetHistory(): void {
  editorHistory.reset(currentSnap());
  historyReady = true;
  toolRail?.refreshHistory();
}

function undoEditor(): boolean {
  const snap = editorHistory.undo();
  if (!snap) return false;
  applySnap(snap);
  toolRail?.refreshHistory();
  setStatus(t('status.undo'));
  return true;
}

function redoEditor(): boolean {
  const snap = editorHistory.redo();
  if (!snap) return false;
  applySnap(snap);
  toolRail?.refreshHistory();
  setStatus(t('status.redo'));
  return true;
}

function activateTool(tool: Tool): void {
  drawings.setTool(tool);
  toolRail?.setActive(tool);
  appEl.dataset.tool = tool;
}

function setChartInterval(id: IntervalId): void {
  if (!isIntervalId(id) || id === intervalId) return;
  intervalId = id;
  // Show the newest candles of the new interval at the default zoom. Keeping the
  // previous logical range could land past the end of a shorter series (e.g. 1h -> 1W).
  fitNextLoad = true;
  persistLayout();
  fillIntervals();
  void loadChart();
}

function refreshLangChrome(): void {
  applyTheme(theme);
  setLiveStatus(wsStatus);
  chart.applyOptions({ localization: { locale: localeOf() }, timeScale: { tickMarkFormatter: formatTimeTick, timeVisible: true } });
  document.querySelectorAll<HTMLOptionElement>('#draw-width option').forEach((opt) => {
    opt.textContent = t('draw.px', { n: opt.value });
  });
  placeDrawBar();
  renderAlerts();
  const submit = alertForm?.querySelector<HTMLButtonElement>('[type="submit"]');
  if (submit) submit.textContent = editingAlertId ? t('alerts.save') : t('alerts.add');
  if (lastCandles.length) setStatus('');
  fillIntervals();
  try {
    syncIndVisibilityChrome();
  } catch {
    /* host may not exist yet during first lang init */
  }
}

onLangChange(() => refreshLangChrome());

function renderDrawList(): void {
  const rows = document.querySelector<HTMLElement>('#draw-list-rows');
  const empty = document.querySelector<HTMLElement>('#draw-list-empty');
  if (!rows) return;
  const list = drawings.getDrawings();
  if (empty) empty.hidden = list.length > 0;
  rows.replaceChildren(
    ...list.map((d) => {
      const row = document.createElement('div');
      row.className = 'draw-row';
      if (d.style?.hidden) row.classList.add('is-off');
      const name = document.createElement('span');
      const label = t(`tool.${d.type}`);
      name.textContent = label === `tool.${d.type}` ? d.type : label;
      const eye = document.createElement('button');
      eye.type = 'button';
      eye.dataset.drawEye = d.id;
      eye.textContent = d.style?.hidden ? '◌' : '●';
      eye.title = d.style?.hidden ? t('ind.show') : t('ind.hide');
      const del = document.createElement('button');
      del.type = 'button';
      del.dataset.drawDel = d.id;
      del.textContent = '×';
      del.title = t('ind.remove');
      row.append(name, eye, del);
      return row;
    }),
  );
}

drawings.setOnList(() => renderDrawList());
drawings.setOnPersist(() => recordHistory());
const indicators = new IndicatorHost(chart, series);
try {
  if (localStorage.getItem(IND_HIDDEN_KEY) === 'on') indicators.setGlobalHidden(true);
} catch {
  /* ignore */
}
indicators.setChartInterval(intervalId);
indicators.setPaneStretches(paneStretches);
const pendingHtf = new Set<string>();
indicators.setOnNeedTimeframe((tf) => {
  void loadHigherTf(tf);
});

async function loadHigherTf(tf: string): Promise<void> {
  if (!isIntervalId(tf) || pendingHtf.has(`${sourceId}:${pairId}:${tf}`)) return;
  const interval = tf as IntervalId;
  const key = `${sourceId}:${pairId}:${interval}`;
  pendingHtf.add(key);
  try {
    const src = currentSource();
    const cached = getCachedCandles(sourceId, pairId, interval, cacheVariant());
    if (cached?.length) {
      indicators.setHigherTf(interval, cached);
      applyIndicators();
    }
    const candles = await chartCandles(src, pairId, interval, candleOpts());
    if (candles.length) {
      setCachedCandles(sourceId, pairId, interval, candles, cacheVariant());
      indicators.setHigherTf(interval, candles);
      applyIndicators();
    }
  } catch (err) {
    console.error(err);
  } finally {
    pendingHtf.delete(key);
  }
}
const vpOverlay = document.querySelector<HTMLCanvasElement>('#vp-overlay');
if (vpOverlay) indicators.setOverlay(vpOverlay, wrapEl);
indicators.setOnPaneResize((stretches) => {
  const view = captureChartView();
  if (view.logical && view.barSpacing > 0) lastGoodView = view;
  paneStretches = stretches;
  requestAnimationFrame(() => {
    if (view.logical && view.barSpacing > 0) restoreChartView(view);
    drawings.syncSize();
    indicatorHud?.relayout();
  });
  if (localStorage.getItem(indicatorStorageKey(sourceId, pairId)) == null) return;
  saveIndicatorSettings(indicatorItems, sourceId, pairId, paneStretches);
});

function cacheVariant(): string {
  const stable = stableUsdTicker(sourceId, pairId);
  if (stable) return `stable-usd-${stable}`;
  return sourceId === 'yahoo' && includePrePost ? 'pre' : '';
}

function candleOpts(extra: { before?: number; limit?: number } = {}) {
  return sourceId === 'yahoo' ? { ...extra, includePrePost } : extra;
}

function priceFormatFor(price: number): { type: 'price'; precision: number; minMove: number } {
  const precision = priceDecimals(price);
  return { type: 'price', precision, minMove: 10 ** -precision };
}

function setStatus(text: string, error = false): void {
  statusEl.textContent = text;
  statusEl.hidden = !text;
  statusEl.classList.toggle('is-error', error);
}

initBackupUi({ setStatus });
initChartGate();
initSideTabs();
initLandingAsk();

function currentSource() {
  const src = getSource(sourceId) ?? sources[0];
  if (!src) throw new Error('No data sources');
  return src;
}

function fillSources(): void {
  sourceEl.innerHTML = sources
    .map((s) => `<option value="${s.id}"${s.id === sourceId ? ' selected' : ''}>${s.name}</option>`)
    .join('');
}

function fillNetworks(): void {
  const current = loadDexNetworkId();
  networkEl.innerHTML = DEX_NETWORKS.map(
    (n) => `<option value="${n.id}"${n.id === current ? ' selected' : ''}>${n.name}</option>`,
  ).join('');
  networkEl.value = current;
}

function syncNetworkField(): void {
  if (sourceId === 'dex') fillNetworks();
}

function rememberCurrentDexPair(): void {
  if (sourceId !== 'dex') return;
  const ref = lookupDexPair(pairId);
  if (!ref) return;
  rememberDexPair(ref);
  saveDexNetworkId(ref.networkId);
  saveDexPairId(ref.networkId, ref.id);
}

async function switchDexNetwork(id: string): Promise<void> {
  const network = getDexNetwork(id);
  if (!network) return;
  saveDexNetworkId(id);
  sourceId = 'dex';
  sourceEl.value = 'dex';
  fillNetworks();
  syncNetworkField();
  let next = defaultPairFor(id);
  if (!next) {
    setStatus('');
    try {
      const hits = await searchDexSymbols(id, '');
      next = hits[0];
    } catch (err) {
      setStatus(describeLoadError('dex', 'DEX', err), true);
      fillPairs();
      persistLayout();
      return;
    }
  }
  if (!next) {
    fillPairs();
    persistLayout();
    setStatus(t('status.dexPickPool', { network: network.name }));
    return;
  }
  rememberDexPair(next);
  saveDexPairId(id, next.id);
  applySelection('dex', next.id, true);
}

function ensurePairOption(id: string, label: string): void {
  if (![...pairEl.options].some((o) => o.value === id)) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = label;
    pairEl.append(opt);
  }
  pairEl.value = id;
}

function fillPairs(): void {
  const src = currentSource();
  pairEl.innerHTML = src.pairs
    .map((p) => `<option value="${p.id}"${p.id === pairId ? ' selected' : ''}>${displayPairName(p.label)}</option>`)
    .join('');
  const stored = src.pairs.find((p) => p.id === pairId)?.label;
  const label = stored ? displayPairName(stored) : formatPairLabel(sourceId, pairId);
  ensurePairOption(pairId, label);
  symbolSearch?.setCurrent(sourceId, pairId);
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function closeIntervalMenu(): void {
  const menu = document.querySelector<HTMLElement>('#interval-menu');
  const btn = document.querySelector<HTMLButtonElement>('#interval-menu-btn');
  if (menu) menu.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function toggleIntervalFav(id: string): void {
  if (!isIntervalId(id)) return;
  intervalFavs = intervalFavs.includes(id) ? intervalFavs.filter((x) => x !== id) : [...intervalFavs, id];
  saveIntervalFavorites(intervalFavs);
  fillIntervals();
}

function applyCustomInterval(raw: string): void {
  const id = parseIntervalId(raw);
  if (!id) return;
  setChartInterval(id);
  closeIntervalMenu();
}

function fillIntervals(): void {
  const menuWasOpen = document.querySelector<HTMLElement>('#interval-menu') ? !document.querySelector<HTMLElement>('#interval-menu')!.hidden : false;
  const groups: { id: 'minutes' | 'hours' | 'days'; label: string }[] = [
    { id: 'minutes', label: t('interval.minutes') },
    { id: 'hours', label: t('interval.hours') },
    { id: 'days', label: t('interval.days') },
  ];
  const rows = groups
    .map((group) => {
      const items = BUILTIN_INTERVALS.filter((d) => d.group === group.id)
        .map((d) => {
          const starred = intervalFavs.includes(d.id);
          const active = d.id === intervalId ? ' is-active' : '';
          const starLabel = starred ? t('interval.removeFav') : t('interval.addFav');
          return `<div class="interval-row">
            <button type="button" class="interval-item${active}" data-pick-interval="${d.id}" role="option" aria-selected="${d.id === intervalId ? 'true' : 'false'}">${escapeAttr(intervalLabel(d.id))}</button>
            <button type="button" class="interval-star${starred ? ' is-on' : ''}" data-fav="${d.id}" aria-pressed="${starred ? 'true' : 'false'}" title="${escapeAttr(starLabel)}" aria-label="${escapeAttr(starLabel)}">${starred ? '★' : '☆'}</button>
          </div>`;
        })
        .join('');
      return `<div class="interval-group-label">${escapeAttr(group.label)}</div>${items}`;
    })
    .join('');
  const customActive = !BUILTIN_INTERVALS.some((d) => d.id === intervalId)
    ? `<div class="interval-row"><button type="button" class="interval-item is-active" data-pick-interval="${escapeAttr(intervalId)}" role="option" aria-selected="true">${escapeAttr(intervalLabel(intervalId))}</button></div>`
    : '';
  const phoneIntervals: { id: IntervalId; label: string; aria: string }[] = [
    { id: '1m', label: '1m', aria: 'phone.iv.1m' },
    { id: '5m', label: '5m', aria: 'phone.iv.5m' },
    { id: '15m', label: '15m', aria: 'phone.iv.15m' },
    { id: '30m', label: '30m', aria: 'phone.iv.30m' },
    { id: '1h', label: 'H1', aria: 'phone.iv.1h' },
    { id: '4h', label: 'H4', aria: 'phone.iv.4h' },
    { id: '1D', label: 'D1', aria: 'phone.iv.1D' },
    { id: '1W', label: 'W1', aria: 'phone.iv.1W' },
    { id: '1M', label: 'M1', aria: 'phone.iv.1M' },
  ];
  const phoneIv = document.querySelector<HTMLElement>('#phone-intervals');
  if (phoneIv) {
    const shown = phoneIntervals.some((d) => d.id === intervalId)
      ? phoneIntervals
      : [...phoneIntervals, { id: intervalId, label: intervalLabel(intervalId), aria: intervalLabel(intervalId) }];
    paintPhoneWheel(
      phoneIv,
      shown.map((d) => ({ id: d.id, label: d.label, aria: t(d.aria) === d.aria ? d.label : t(d.aria) })),
      intervalId,
      (id) => setChartInterval(id as IntervalId),
    );
  }
  const phoneTools = document.querySelector<HTMLElement>('#phone-tool-list');
  if (phoneTools) {
    const rows: { id: string; key: string }[] = [
      { id: 'trend', key: 'tool.trend' },
      { id: 'hline', key: 'tool.hline' },
      { id: 'rect', key: 'tool.rect' },
      { id: 'fib', key: 'tool.fib' },
      { id: 'text', key: 'tool.text' },
      { id: 'erase', key: 'phone.eraser' },
    ];
    phoneTools.innerHTML = rows
      .map((row) => `<button type="button" role="menuitem" data-phone-tool="${row.id}">${escapeAttr(t(row.key))}</button>`)
      .join('');
  }
  const strip = document.querySelector<HTMLElement>('#interval-strip');
  if (strip) {
    strip.innerHTML = BUILTIN_INTERVALS.map((d) => {
      const active = d.id === intervalId ? ' is-active' : '';
      return `<button type="button" class="strip-chip${active}" data-interval="${escapeAttr(d.id)}">${escapeAttr(intervalLabel(d.id))}</button>`;
    }).join('');
  }
  document.querySelectorAll<HTMLButtonElement>('#tf-chips [data-interval]').forEach((btn) => {
    btn.classList.toggle('is-on', btn.dataset.interval === intervalId);
  });
  intervalsEl.innerHTML = `<div class="interval-picker">
      <button type="button" id="interval-menu-btn" class="interval-menu-btn" aria-expanded="${menuWasOpen ? 'true' : 'false'}" aria-haspopup="listbox" aria-controls="interval-menu" title="${escapeAttr(t('interval.list'))}" aria-label="${escapeAttr(t('interval.list'))}">${escapeAttr(intervalLabel(intervalId))} <span aria-hidden="true">▾</span></button>
      <div id="interval-menu" class="interval-menu" role="listbox" aria-label="${escapeAttr(t('interval.list'))}" ${menuWasOpen ? '' : 'hidden'}>
        ${rows}
        ${customActive}
        <div class="interval-custom">
          <label for="interval-custom">${escapeAttr(t('interval.custom'))}</label>
          <input id="interval-custom" type="text" spellcheck="false" autocomplete="off" placeholder="${escapeAttr(t('interval.customPlaceholder'))}" aria-label="${escapeAttr(t('interval.customPrompt'))}" />
        </div>
      </div>
    </div>`;
}

function setReady(ready: boolean): void {
  appEl.dataset.ready = ready ? 'true' : 'false';
}

document.addEventListener('opencharts:open-pair', (ev) => {
  const id = (ev as CustomEvent<string>).detail;
  if (typeof id === 'string' && id) applySelection('dex', id as PairId, true);
});

function applySelection(nextSource: string, nextPair: PairId, reload = true): void {
  settleStablecoinPick(nextSource, nextPair);
  const symbolChanged = nextSource !== sourceId || nextPair !== pairId;
  sourceId = nextSource;
  pairId = nextPair;
  if (sourceId === 'dex') rememberCurrentDexPair();
  fillPairs();
  sourceEl.value = sourceId;
  pairEl.value = pairId;
  syncNetworkField();
  if (symbolChanged && reload) fitNextLoad = true;
  persistLayout();
  watchlist?.highlight(sourceId, pairId);
  if (document.documentElement.dataset.mode === 'dex' && !isDexLedgerPair(sourceId, pairId)) leavingDexMode?.();
  dexPanel?.setPair(sourceId, pairId);
  paintSheetCard();
  if (reload) void loadChart();
}

function isDexLedgerPair(src: string, pair: string): boolean {
  if (src !== 'dex') return false;
  const ref = lookupDexPair(pair);
  return ref?.networkId === 'xrpl' || ref?.networkId === 'xahau';
}


function selectedAlertSpec(): { kind: PriceAlert['kind']; price: number; direction: PriceAlert['direction']; indicatorKind?: string } | null {
  const type = document.querySelector<HTMLSelectElement>('#alert-kind')?.value ?? 'price';
  if (type === 'rsi-70' || type === 'rsi-30' || type === 'rsi-level') {
    const level = type === 'rsi-level' ? Number(document.querySelector<HTMLInputElement>('#alert-price')?.value) : type === 'rsi-70' ? 70 : 30;
    if (type === 'rsi-level' && !Number.isFinite(level)) return null;
    return { kind: 'indicator', price: level, direction: 'cross', indicatorKind: 'rsi' };
  }
  if (type === 'macd-signal') {
    return { kind: 'indicator', price: 0, direction: 'cross', indicatorKind: 'macd' };
  }
  const price = Number(document.querySelector<HTMLInputElement>('#alert-price')?.value);
  const direction = document.querySelector<HTMLSelectElement>('#alert-dir')?.value === 'below' ? 'below' : 'above';
  if (!Number.isFinite(price) || price <= 0) return null;
  return { kind: 'price', price, direction };
}

alertForm?.addEventListener('submit', (ev) => {
  ev.preventDefault();
  if (!xappActive()) requestAlertPermission();
  const spec = selectedAlertSpec();
  if (!spec) return;
  if (editingAlertId) {
    alerts = alerts.map((a) =>
      a.id === editingAlertId
        ? { ...a, price: spec.price, direction: spec.direction, kind: spec.kind, indicatorKind: spec.indicatorKind, enabled: true, drawingId: undefined, p1: undefined, p2: undefined }
        : a,
    );
    editingAlertId = null;
  } else {
    alerts.push(createAlert(sourceId, pairId, spec.price, spec.direction, { kind: spec.kind, indicatorKind: spec.indicatorKind }));
  }
  saveAlerts(alerts);
  renderAlerts();
  const input = document.querySelector<HTMLInputElement>('#alert-price');
  if (input) input.value = '';
  const submit = alertForm.querySelector('button[type="submit"]');
  if (submit) submit.textContent = t('alerts.add');
});

alertListEl?.addEventListener('click', (ev) => {
  const edit = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-alert-edit]');
  if (edit) {
    const id = edit.getAttribute('data-alert-edit');
    const item = alerts.find((a) => a.id === id);
    if (!item) return;
    editingAlertId = item.id;
    const priceEl = document.querySelector<HTMLInputElement>('#alert-price');
    const dirEl = document.querySelector<HTMLSelectElement>('#alert-dir');
    const kindEl = document.querySelector<HTMLSelectElement>('#alert-kind');
    if (priceEl) priceEl.value = String(item.price);
    if (dirEl) dirEl.value = item.direction === 'below' ? 'below' : 'above';
    if (kindEl) {
      kindEl.value =
        item.kind === 'indicator' && item.indicatorKind === 'macd'
          ? 'macd-signal'
          :         item.kind === 'indicator' && item.indicatorKind === 'rsi' && item.price === 30
            ? 'rsi-30'
            : item.kind === 'indicator' && item.indicatorKind === 'rsi' && item.price === 70
              ? 'rsi-70'
              : item.kind === 'indicator' && item.indicatorKind === 'rsi'
                ? 'rsi-level'
                : 'price';
    }
    const submit = alertForm?.querySelector('button[type="submit"]');
    if (submit) submit.textContent = t('alerts.save');
    priceEl?.focus();
    return;
  }
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-alert-del]');
  if (!btn) return;
  const id = btn.getAttribute('data-alert-del');
  alerts = alerts.filter((a) => a.id !== id);
  if (editingAlertId === id) editingAlertId = null;
  saveAlerts(alerts);
  renderAlerts();
});

document.querySelector('#draw-list-rows')?.addEventListener('click', (ev) => {
  const eye = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-draw-eye]');
  if (eye?.dataset.drawEye) {
    const id = eye.dataset.drawEye;
    const hidden = drawings.getDrawings().find((d) => d.id === id)?.style?.hidden === true;
    drawings.setDrawingHidden(id, !hidden);
    return;
  }
  const del = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-draw-del]');
  if (del?.dataset.drawDel) drawings.deleteById(del.dataset.drawDel);
});

document.querySelector('#alert-list-toggle')?.addEventListener('click', () => {
  alertListCollapsed = !alertListCollapsed;
  try {
    localStorage.setItem(ALERT_LIST_COLLAPSE_KEY, alertListCollapsed ? 'on' : 'off');
  } catch {
    /* quota */
  }
  syncAlertListCollapse();
});

document.querySelector('#alert-notify-btn')?.addEventListener('click', () => {
  if (!xappActive()) requestAlertPermission();
  setStatus(
    typeof Notification === 'undefined'
      ? t('status.notificationsUnavailable')
      : Notification.permission === 'denied'
        ? t('status.notificationsBlocked')
        : t('status.notificationsEnabled'),
  );
});

renderAlerts();

function visibleKinds(): Set<string> {
  return new Set(indicatorItems.filter((i) => i.visible).map((i) => i.kind));
}

function updateLegendValues(): void {
  const time = lastCrosshair?.time ?? lastCandles[lastCandles.length - 1]?.time ?? null;
  indicatorHud?.setValues(indicators.valuesAt(time));
  indicatorHud?.setCaptions(indicators.captions());
}

function syncIndVisibilityChrome(): void {
  const hidden = indicators.isGlobalHidden();
  appEl.dataset.indicators = hidden ? 'off' : 'on';
  const btn = document.querySelector<HTMLButtonElement>('#ind-visibility-btn');
  const cue = document.querySelector<HTMLElement>('#ind-hidden-cue');
  if (btn) {
    btn.setAttribute('aria-pressed', hidden ? 'true' : 'false');
    btn.classList.toggle('is-off', hidden);
    const title = hidden ? t('ind.showAllTitle') : t('ind.hideAllTitle');
    btn.title = title;
    btn.setAttribute('aria-label', title);
    const full = btn.querySelector('.toolbar-label-full');
    if (full) full.textContent = hidden ? t('ind.showAll') : t('ind.hideAll');
    /* short label renders SVG eye-on / eye-off via .is-off */
  }
  if (cue) cue.hidden = !hidden;
}

function setIndicatorsHidden(hidden: boolean, announce = true): void {
  indicators.setGlobalHidden(hidden);
  try {
    localStorage.setItem(IND_HIDDEN_KEY, hidden ? 'on' : 'off');
  } catch {
    /* quota */
  }
  if (!hidden) indicatorItems = indicatorItems.map((item) => (item.visible ? item : { ...item, visible: true }));
  applyIndicators();
  if (!hidden) saveIndicatorSettings(indicatorItems, sourceId, pairId, paneStretches);
  if (announce) setStatus(hidden ? t('status.indicatorsHidden') : t('status.indicatorsShown'));
}

function applyIndicators(): void {
  try {
    indicators.setChartInterval(intervalId);
    indicators.setMarketName(getSource(sourceId)?.name ?? sourceId);
    indicators.setPaneStretches(paneStretches);
    paneMap = indicators.apply(indicatorSourceBars(), indicatorItems);
  } catch (err) {
    console.error(err);
    return;
  }
  syncIndVisibilityChrome();
  const kinds = indicators.isGlobalHidden() ? new Set<string>() : visibleKinds();
  appEl.dataset.rsi = kinds.has('rsi') ? 'on' : 'off';
  appEl.dataset.macd = kinds.has('macd') ? 'on' : 'off';
  indicatorHud?.setOscHidden(indicators.isGlobalHidden());
  indicatorHud?.setPaneMap(paneMap);
  indicatorHud?.setItems(indicatorItems);
  updateLegendValues();
  requestAnimationFrame(() => {
    drawings.syncSize();
    indicatorHud?.relayout();
    requestAnimationFrame(() => {
      drawings.syncSize();
      indicatorHud?.relayout();
    });
  });
}

function persistIndicators(items: IndicatorInstance[]): void {
  indicatorItems = items;
  paneStretches = indicators.getPaneStretches();
  saveIndicatorSettings(indicatorItems, sourceId, pairId, paneStretches);
  applyIndicators();
  recordHistory();
}

function syncIndicatorContext(): void {
  const scope = `${sourceId}:${pairId}`;
  if (scope === indicatorScope) return;
  indicatorScope = scope;
  const stored = loadIndicatorSettings(sourceId, pairId);
  indicatorItems = stored.items;
  paneStretches = stored.panes;
  indicators.clearHigherTf();
  indicators.setChartInterval(intervalId);
  indicators.setPaneStretches(paneStretches);
  pendingAnchorId = null;
  pendingVpfr = null;
  applyIndicators();
}

function onIndicatorAdded(item: IndicatorInstance): void {
  if (item.kind === 'vwapAnchor' && item.params.anchor == null) {
    pendingAnchorId = item.id;
    setStatus(t('status.clickVwapAnchor'));
  } else if (item.kind === 'vpfr' && (item.params.anchor == null || item.params.end == null)) {
    pendingVpfr = { id: item.id, step: 0 };
    setStatus(t('status.clickVpfrStart'));
  }
}

type ChartViewSnapshot = {
  logical: { from: number; to: number } | null;
  barSpacing: number;
  rightOffset: number;
  autoScale: boolean;
  price: { from: number; to: number } | null;
};

function captureChartView(): ChartViewSnapshot {
  const logical = chart.timeScale().getVisibleLogicalRange();
  const ts = chart.timeScale().options();
  const scale = series.priceScale();
  return {
    logical: logical ? { from: Number(logical.from), to: Number(logical.to) } : null,
    barSpacing: ts.barSpacing,
    rightOffset: ts.rightOffset,
    autoScale: scale.options().autoScale,
    price: scale.getVisibleRange(),
  };
}

let lastGoodView: ChartViewSnapshot | null = null;
let restoringView = false;

function rememberChartView(): void {
  if (restoringView) return;
  const view = captureChartView();
  if (view.logical && view.barSpacing > 0) lastGoodView = view;
}

function restoreChartView(view: ChartViewSnapshot): void {
  // Keep candle width and the right-edge offset. Restoring the
  // logical range would change the zoom when the wrap width changes.
  restoringView = true;
  chart.timeScale().applyOptions({ barSpacing: view.barSpacing, rightOffset: view.rightOffset });
  if (!view.autoScale && view.price) {
    series.priceScale().setAutoScale(false);
    series.priceScale().setVisibleRange(view.price);
  }
  restoringView = false;
}

function resizeCharts(): void {
  const view = lastGoodView;
  // autoSize already tracks #chart-wrap; a manual chart.resize() fights it and jumps the scale.
  for (const mini of miniCharts) mini?.resize();
  indicatorHud?.setPaneMap(paneMap);
  requestAnimationFrame(() => {
    if (view?.logical && view.barSpacing > 0) restoreChartView(view);
    drawings.syncSize();
    indicatorHud?.relayout();
    for (const mini of miniCharts) mini?.resize();
  });
}

const PHONE_MQ = window.matchMedia('(max-width: 900px), (max-height: 500px) and (orientation: landscape)');
const PORTRAIT_MQ = window.matchMedia('(max-width: 500px)');
const NARROW_MQ = window.matchMedia('(max-width: 430px)');
const MORE_ITEM_SELECTORS = ['#chart-type-wrap', '#candle-eta', '#ind-btn'] as const;
const NARROW_MORE_SELECTORS = ['.connect-wallet'] as const;
const moreHomes = new Map<string, Comment>();

function isPhoneLayout(): boolean {
  return PHONE_MQ.matches;
}

const SIDE_W_KEY = 'opencharts:sidebar-width';
const SIDE_MIN = 280;

function initSideSplit(): void {
  const sidebar = document.querySelector<HTMLElement>('#sidebar');
  const body = document.querySelector<HTMLElement>('.workspace-body');
  if (!sidebar || !body || document.querySelector('#side-split')) return;
  const split = document.createElement('div');
  split.id = 'side-split';
  split.setAttribute('role', 'separator');
  split.setAttribute('aria-orientation', 'vertical');
  split.tabIndex = 0;
  split.setAttribute('aria-label', 'Resize panel');
  sidebar.before(split);

  const apply = (px: number | null): void => {
    if (isPhoneLayout()) {
      sidebar.style.removeProperty('--side-w');
      return;
    }
    if (px == null || !Number.isFinite(px)) {
      sidebar.style.removeProperty('--side-w');
    } else {
      const width = Math.round(Math.min(window.innerWidth * 0.6, Math.max(SIDE_MIN, px)));
      sidebar.style.setProperty('--side-w', `${width}px`);
    }
    const wrap = document.querySelector<HTMLElement>('#chart-wrap');
    if (wrap && wrap.clientWidth > 0 && wrap.clientHeight > 0) chart.resize(wrap.clientWidth, wrap.clientHeight);
    resizeCharts();
  };

  const saved = Number(localStorage.getItem(SIDE_W_KEY));
  if (saved > 0) apply(saved);

  split.addEventListener('pointerdown', (ev) => {
    if (isPhoneLayout() || ev.button !== 0) return;
    ev.preventDefault();
    split.setPointerCapture(ev.pointerId);
    const anchor = sidebar.getBoundingClientRect().right;
    const move = (e: PointerEvent): void => {
      const width = anchor - e.clientX;
      apply(width);
      try {
        localStorage.setItem(SIDE_W_KEY, String(Math.round(Math.min(window.innerWidth * 0.6, Math.max(SIDE_MIN, width)))));
      } catch {
        /* ignore */
      }
    };
    const end = (e: PointerEvent): void => {
      if (split.hasPointerCapture(e.pointerId)) split.releasePointerCapture(e.pointerId);
      split.removeEventListener('pointermove', move);
      split.removeEventListener('pointerup', end);
      split.removeEventListener('pointercancel', end);
    };
    split.addEventListener('pointermove', move);
    split.addEventListener('pointerup', end);
    split.addEventListener('pointercancel', end);
  });

  split.addEventListener('dblclick', () => {
    try {
      localStorage.removeItem(SIDE_W_KEY);
    } catch {
      /* ignore */
    }
    apply(null);
  });

  PHONE_MQ.addEventListener('change', () => apply(Number(localStorage.getItem(SIDE_W_KEY)) || null));
}

initSideSplit();

function isPortraitPhone(): boolean {
  return PORTRAIT_MQ.matches;
}

function setMoreOpen(open: boolean): void {
  const pop = document.querySelector<HTMLElement>('#more-pop');
  const btn = document.querySelector<HTMLButtonElement>('#more-btn');
  if (!pop || !btn) return;
  pop.hidden = !open;
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function overflowSelectors(): string[] {
  if (!isPhoneLayout()) return [];
  const items = ['#candle-eta', ...MORE_ITEM_SELECTORS];
  if (!xappActive()) items.unshift('#watch-wallet');
  if (!xappActive() && (isPortraitPhone() || NARROW_MQ.matches)) items.push(...NARROW_MORE_SELECTORS);
  return items;
}

function parkToolbarOverflow(): void {
  const body = document.querySelector<HTMLElement>('#more-body');
  if (!body) return;
  const parked = new Set(overflowSelectors());
  for (const sel of ['#watch-wallet', ...MORE_ITEM_SELECTORS, ...NARROW_MORE_SELECTORS]) {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) continue;
    if (!moreHomes.has(sel)) {
      const mark = document.createComment(`toolbar-home:${sel}`);
      el.parentElement?.insertBefore(mark, el);
      moreHomes.set(sel, mark);
    }
    const home = moreHomes.get(sel)!;
    if (parked.has(sel)) body.append(el);
    else home.parentNode?.insertBefore(el, home.nextSibling);
  }
  if (!parked.size) setMoreOpen(false);
}

function sidebarIsOn(): boolean {
  if (isPhoneLayout()) return appEl.classList.contains('phone-panel');
  return true;
}

const TRADE_MQ = window.matchMedia('(max-width: 430px)');
let tradeHome: Comment | null = null;

function placeTradePanel(): void {
  const panel = document.querySelector<HTMLElement>('#dex-panel');
  const body = document.querySelector<HTMLElement>('.workspace-body');
  if (!panel || !body) return;
  if (!tradeHome) {
    tradeHome = document.createComment('dex-home');
    panel.parentElement?.insertBefore(tradeHome, panel);
  }
  const inXapp = document.documentElement.classList.contains('xapp');
  if (!inXapp && TRADE_MQ.matches) {
    if (panel.parentElement !== body) body.append(panel);
  } else if (tradeHome.parentNode && panel.parentElement !== tradeHome.parentNode) {
    tradeHome.parentNode.insertBefore(panel, tradeHome.nextSibling);
  }
}

function syncPhoneLayout(): void {
  placeTradePanel();
  document.documentElement.dataset.layout = isPhoneLayout() ? 'phone' : 'desktop';
  parkToolbarOverflow();
  if (!isPhoneLayout()) {
    appEl.classList.remove('phone-panel');
    appEl.dataset.sidebar = 'on';
    try { localStorage.removeItem(SIDEBAR_KEY); } catch { /* ignore */ }
  }
  resizeCharts();
}

function setSidebar(on: boolean): void {
  const view = captureChartView();
  if (view.logical && view.barSpacing > 0) lastGoodView = view;
  if (isPhoneLayout()) {
    appEl.classList.toggle('phone-panel', on);
    resizeCharts();
    return;
  }
  appEl.classList.remove('phone-panel');
  appEl.dataset.sidebar = 'on';
  try { localStorage.removeItem(SIDEBAR_KEY); } catch { /* ignore */ }
  resizeCharts();
}


function barAtTime(time: unknown): { open: number; high: number; low: number; close: number; index: number } | null {
  let ts: number | null = null;
  if (typeof time === 'number') ts = time;
  else if (time && typeof time === 'object' && 'year' in (time as object)) {
    const d = time as { year: number; month: number; day: number };
    ts = Date.UTC(d.year, d.month - 1, d.day) / 1000;
  }
  if (ts === null) return null;
  const index = lastCandles.findIndex((c) => c.time === ts);
  if (index < 0) return null;
  const c = lastCandles[index]!;
  return { open: c.open, high: c.high, low: c.low, close: c.close, index };
}

function showOhlc(bar: { open: number; high: number; low: number; close: number }, index: number | null): void {
  const el = document.querySelector<HTMLElement>('#ohlc-legend');
  if (!el) return;
  const prev = index !== null && index > 0 ? lastCandles[index - 1]!.close : lastCandles.length > 1 ? lastCandles[lastCandles.length - 2]!.close : null;
  const narrow = window.matchMedia('(max-width: 430px)').matches;
  if (narrow) {
    el.classList.add('is-compact');
    const change = prev && prev !== 0 ? ((bar.close - prev) / prev) * 100 : null;
    const dir = change === null ? (bar.close >= bar.open ? 'up' : 'down') : change >= 0 ? 'up' : 'down';
    const pct = change === null ? '' : `${change >= 0 ? '+' : ''}${change.toFixed(2)}%`;
    const chg = `<span class="ohlc-chg" data-dir="${dir}">${pct}</span>`;
    if (el.dataset.touch === '1') {
      el.innerHTML = `<span class="ohlc-line">O ${formatOhlcPrice(bar.open)} H ${formatOhlcPrice(bar.high)} L ${formatOhlcPrice(bar.low)} C ${formatOhlcPrice(bar.close)} ${chg}</span>`;
    } else {
      el.innerHTML = `<span class="ohlc-price">${formatOhlcPrice(bar.close)}</span>${chg}`;
    }
    el.hidden = false;
    return;
  }
  el.classList.remove('is-compact');
  el.innerHTML = ohlcLegendHtml(bar, prev);
  el.hidden = false;
}

function showLastOhlc(): void {
  const last = lastCandles[lastCandles.length - 1];
  paintSheetCard();
  if (!last) {
    const el = document.querySelector<HTMLElement>('#ohlc-legend');
    if (el) el.hidden = true;
    return;
  }
  showOhlc(last, lastCandles.length - 1);
}

function paintSheetCard(): void {
  const sym = document.querySelector<HTMLElement>('#sheet-sym');
  const px = document.querySelector<HTMLElement>('#sheet-px');
  const chg = document.querySelector<HTMLElement>('#sheet-chg');
  const icon = document.querySelector<HTMLElement>('#sheet-icon');
  if (!sym || !px || !chg || !icon) return;
  const ref = sourceId === 'dex' ? lookupDexPair(pairId) : null;
  const raw = ref?.label || pairId;
  const stableUsd = stableUsdTicker(sourceId, pairId);
  const name = stableUsd ?? displayPairName(raw);
  sym.textContent = name;
  icon.innerHTML = assetIconHtml(sourceId, pairId, name);
  hydrateAssetIcons(icon);
  const last = lastCandles[lastCandles.length - 1];
  const unit = stableUsd ? 'USD' : !ref || ref.quote === 'XRP' || ref.quote === 'XAH' ? (ref?.networkId === 'xahau' || ref?.quote === 'XAH' ? 'XAH' : 'XRP') : ref.quote;
  px.textContent = last ? `${formatOhlcPrice(last.close)} ${unit}` : '—';
  const move = change24hPct();
  if (move == null) {
    chg.hidden = true;
    chg.textContent = '';
    return;
  }
  chg.hidden = false;
  chg.textContent = `${move >= 0 ? '+' : ''}${move.toFixed(2)}%`;
  chg.classList.toggle('up', move >= 0);
  chg.classList.toggle('down', move < 0);
}

function change24hPct(): number | null {
  const last = lastCandles[lastCandles.length - 1];
  if (!last || !(last.close > 0)) return null;
  const cutoff = last.time - 86_400;
  let base: Candle | null = null;
  for (const candle of lastCandles) {
    if (candle.time <= cutoff) base = candle;
    else break;
  }
  if (!base || !(base.close > 0) || base.time === last.time) return null;
  return ((last.close - base.close) / base.close) * 100;
}

function indicatorSourceBars(): Candle[] {
  if (isSyntheticChartType(chartType) && lastChartView?.bars.length) return lastChartView.bars;
  return lastCandles;
}

function paintPriceSeries(candles: Candle[]): ChartView {
  const view = buildChartView(chartType, candles);
  lastChartView = view;
  const mid = view.bars[Math.floor(view.bars.length / 2)] ?? candles[Math.floor(candles.length / 2)];
  if (mid) series.applyOptions({ priceFormat: priceFormatFor(mid.close) });
  if (view.points.kind === 'baseline') writeBaselinePrice(series, view.points.basePrice);
  writeSeriesData(series, viewAllPoints(view));
  syncWalletChartNow();
  return view;
}

function setChartType(next: ChartTypeId): void {
  if (!isChartTypeId(next)) return;
  const prev = chartType;
  if (next === prev) {
    syncChartTypeChrome(prev);
    return;
  }
  const created = createPriceSeries(chart, next);
  const old = series;
  series = created;
  drawings.setSeries(created);
  indicators.setPriceSeries(created);
  chart.removeSeries(old);
  chartType = next;
  saveChartType(next);
  appEl.dataset.chartType = next;
  syncChartTypeChrome(next);
  if (lastCandles.length) {
    const fit = isSyntheticChartType(next) || isSyntheticChartType(prev);
    applyPriceData(lastCandles, fit);
  } else {
    lastChartView = null;
    writeSeriesData(series, []);
  }
}

/* "Hide outlier wicks": optional, off by default. See wick-filter.ts. */
let hideOutlierWicks = loadHideOutlierWicks();
const wickTrades = new Map<string, { trades: WickTrade[]; at: number }>();
const wickTradesPending = new Set<string>();

function wickTradesKey(): string {
  return `${sourceId}|${pairId}`;
}

async function ensureWickTrades(): Promise<void> {
  if (!hideOutlierWicks || sourceId !== 'dex') return;
  const key = wickTradesKey();
  const hit = wickTrades.get(key);
  if ((hit && Date.now() - hit.at < 5 * 60_000) || wickTradesPending.has(key)) return;
  wickTradesPending.add(key);
  try {
    const trades = await fetchPoolTrades(pairId);
    wickTrades.set(key, { trades, at: Date.now() });
  } catch {
    wickTrades.set(key, { trades: hit?.trades ?? [], at: Date.now() - 4 * 60_000 });
  } finally {
    wickTradesPending.delete(key);
  }
  if (hideOutlierWicks && wickTradesKey() === key && lastCandles.length) applyPriceData(lastCandles, false);
}

/** Candles as painted: true data unless the outlier-wick toggle is on and pool trades are known. */
function displayCandles(candles: Candle[]): Candle[] {
  if (!hideOutlierWicks || sourceId !== 'dex' || candles.length < 2) return candles;
  // Automated browsers get the synthetic sine candles; leave those untouched.
  if (typeof navigator !== 'undefined' && navigator.webdriver === true) return candles;
  const hit = wickTrades.get(wickTradesKey());
  if (!hit || Date.now() - hit.at >= 5 * 60_000) void ensureWickTrades();
  // Dust filter where pool trades are known, then neighbour-based clipping on every candle.
  const dedusted = hit?.trades.length ? filterOutlierWicks(candles, hit.trades) : candles;
  return clipOutlierWicks(dedusted);
}

function applyPriceData(candles: Candle[], fit: boolean, shift = 0): void {
  const range = !fit ? chart.timeScale().getVisibleLogicalRange() : null;
  candles = candles.filter(isValidCandle);
  lastCandles = candles;
  restoringView = true;
  candles = displayCandles(candles);
  if (!candles.length) {
    lastChartView = null;
    writeSeriesData(series, []);
    applyIndicators();
    restoringView = false;
    // Without candles the header must not keep the previous symbol's price.
    showLastOhlc();
    return;
  }
  const view = paintPriceSeries(candles);
  applyIndicators();
  const step = candles.length >= 2 ? candles[candles.length - 1]!.time - candles[candles.length - 2]!.time : 86400;
  drawings.setTimeInfo(candles[candles.length - 1]!.time, step);
  const magnet = isSyntheticChartType(chartType) && view.bars.length ? view.bars : candles;
  drawings.setPriceData(magnet.map((c) => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close })));
  if (fit) {
    // A new symbol must not keep the previous price range or time window.
    series.priceScale().applyOptions({ autoScale: true });
    series.priceScale().setAutoScale(true);
    chart.timeScale().applyOptions({ rightOffset: 6, barSpacing: 8 });
    const count = candles.length;
    const to = count + 6;
    const from = Math.max(0, to - Math.min(count, 180));
    try {
      chart.timeScale().setVisibleLogicalRange({ from, to });
    } catch {
      chart.timeScale().fitContent();
    }
  } else if (range) {
    const next = { from: range.from + shift, to: range.to + shift };
    chart.timeScale().setVisibleLogicalRange(next);
    if (shift && lastGoodView?.logical) {
      lastGoodView = {
        ...lastGoodView,
        logical: { from: lastGoodView.logical.from + shift, to: lastGoodView.logical.to + shift },
      };
    }
  }
  restoringView = false;
  if (fit) lastGoodView = captureChartView();
  else rememberChartView();
  evaluateAlerts(sourceId, pairId, candles[candles.length - 1]!.close);
  showLastOhlc();
}

function chartHistoryKey(): string {
  return `${sourceId}:${pairId}:${intervalId}`;
}

function mergeCandleLists(a: Candle[], b: Candle[]): Candle[] {
  const map = new Map<number, Candle>();
  for (const c of a) map.set(c.time, c);
  for (const c of b) map.set(c.time, c); // later list wins on overlap
  return [...map.values()].sort((x, y) => x.time - y.time);
}

function capHistory(candles: Candle[]): Candle[] {
  if (candles.length <= MAX_HISTORY) return candles;
  return candles.slice(candles.length - MAX_HISTORY);
}

function resetHistoryPaging(): void {
  const key = chartHistoryKey();
  if (historyKey === key) return;
  historyKey = key;
  historyExhausted = false;
  historyLoading = false;
}

async function loadOlderHistory(announce = false): Promise<number> {
  if (historyLoading || historyExhausted || !lastCandles.length) return 0;
  if (lastCandles.length >= MAX_HISTORY) {
    historyExhausted = true;
    return 0;
  }
  const key = chartHistoryKey();
  const first = lastCandles[0]!.time;
  const prevCount = lastCandles.length;
  historyLoading = true;
  const seq = loadSeq;
  try {
    const src = currentSource();
    const older = await chartCandles(src, pairId, intervalId, candleOpts({ before: first, limit: HISTORY_PAGE }));
    if (seq !== loadSeq || chartHistoryKey() !== key) return 0;
    const added = older.filter((c) => c.time < first);
    if (!added.length) {
      historyExhausted = true;
      if (announce && src.id === 'kraken') setStatus(t('status.krakenHistoryEnd'));
      return 0;
    }
    const merged = capHistory(mergeCandleLists(added, lastCandles));
    const shift = merged.filter((c) => c.time < first).length - Math.max(0, prevCount + added.length - merged.length);
    setCachedCandles(sourceId, pairId, intervalId, merged, cacheVariant());
    applyPriceData(merged, false, Math.max(0, shift));
    queueMicrotask(() => maybeLoadOlderHistory());
    return Math.max(0, shift);
  } catch (err) {
    console.error(err);
    return 0;
  } finally {
    if (chartHistoryKey() === key) historyLoading = false;
  }
}

function isAtHistoryLeftEdge(): boolean {
  const range = chart.timeScale().getVisibleLogicalRange();
  if (range && range.from <= HISTORY_LEFT_EDGE) return true;
  const timeRange = chart.timeScale().getVisibleRange();
  const first = lastCandles[0];
  if (!timeRange || !first) return false;
  const from = typeof timeRange.from === 'number' ? timeRange.from : Number(timeRange.from);
  return Number.isFinite(from) && from <= first.time + 1;
}

function maybeLoadOlderHistory(): void {
  if (historyLoading || historyExhausted || wrapEl.dataset.loading === 'full') return;
  if (isAtHistoryLeftEdge()) void loadOlderHistory(true);
}

type LoaderMode = 'off' | 'full' | 'refresh';

function setChartLoading(mode: LoaderMode): void {
  wrapEl.dataset.loading = mode;
  const loader = document.querySelector<HTMLElement>('#chart-loader');
  if (loader) loader.hidden = mode === 'off';
}

function setLiveStatus(status: LiveStatus): void {
  wsStatus = status;
  const el = document.querySelector<HTMLElement>('#live-status');
  const mode = feedRetrying ? 'retry' : feedError ? 'error' : 'delayed';
  const label = feedRetrying ? t('toolbar.retrying') : feedError ? t('toolbar.error') : t('toolbar.delayed');
  if (el) {
    el.dataset.live = mode;
    el.textContent = label;
    el.title = label;
  }
  appEl.dataset.live = mode;
}

onLedgerRetry(() => {
  feedRetrying = true;
  feedError = false;
  setLiveStatus(wsStatus);
  setStatus(t('toolbar.retrying'));
});

const live = {
  setChart(_pair: string | null, _interval: string | null) {},
  setTickers(_pairs: string[]) {},
};

function syncLiveChart(): void {
  live.setChart(null, null);
}

let fitNextLoad = false;


/** Chart candles; a stablecoin picked in Szukaj symbolu loads its own USD candles instead of the XRP pair. */
async function chartCandles(src: { fetchCandles: (pair: PairId, interval: IntervalId, opts?: CandleQuery) => Promise<Candle[]> }, pair: PairId, interval: IntervalId, opts?: CandleQuery): Promise<Candle[]> {
  const stable = stableUsdTicker(sourceId, pair);
  if (stable) return fetchStableUsdCandles(stable, interval, opts);
  return src.fetchCandles(pair, interval, opts);
}

async function loadChart(): Promise<void> {
  const seq = ++loadSeq;
  const resetView = fitNextLoad;
  fitNextLoad = false;
  resetHistoryPaging();
  syncIndicatorContext();
  indicators.setSession(sourceId === 'yahoo' ? 'us-rth' : 'utc-day');
  syncSymbolChrome();
  const src = currentSource();
  const hadData = lastCandles.length > 0;
  const variant = cacheVariant();
  const cached = getCachedCandles(sourceId, pairId, intervalId, variant);

  if (cached?.length) {
    applyPriceData(cached, resetView || !hadData);
    drawings.setContext(src.id, pairId);
    setStatus('');
    setReady(true);
    setChartLoading('refresh');
  } else {
    setChartLoading('full');
    if (!hadData) setReady(false);
    setStatus('');
  }

  const holdBook = !cached?.length && sourceId === 'dex' && ledgerUsesSingleProxy();
  if (holdBook) beginCandleLoad();
  let releasedBook = false;
  const releaseBook = (): void => {
    if (!holdBook || releasedBook) return;
    releasedBook = true;
    endCandleLoad();
  };
  const freshPromise = chartCandles(src, pairId, intervalId, candleOpts());
  let paintedSnap = false;
  if (!cached?.length && sourceId === 'dex' && !stableUsdTicker(sourceId, pairId)) {
    const pair = lookupDexPair(pairId);
      const mid = pair ? await snapshotRawMid(pair) : null;
    if (seq === loadSeq && mid != null && mid > 0 && !lastCandles.length) {
      // Bucket of the current interval (Monday for 1W, the 1st for 1M), so the
      // placeholder lines up with the candles that replace it.
      const time = bucketStart(Math.floor(Date.now() / 1000), intervalId);
      applyPriceData([{ time, open: mid, high: mid, low: mid, close: mid, volume: 0 }], true);
      drawings.setContext(src.id, pairId);
      setReady(true);
      setChartLoading('refresh');
      paintedSnap = true;
    }
  }

  try {
    const fresh = await freshPromise;
    if (seq !== loadSeq) {
      releaseBook();
      return;
    }
    if (!fresh.length) throw new Error('No candles in the API response');
    const candles = capHistory(mergeCandleLists(cached ?? [], fresh));
    setCachedCandles(sourceId, pairId, intervalId, candles, variant);
    applyPriceData(candles, resetView || !(cached?.length || hadData));
    drawings.setContext(src.id, pairId);
    syncLiveChart();
    feedRetrying = false;
    feedError = false;
    setLiveStatus(wsStatus);
    setStatus('');
    setReady(true);
    setChartLoading('off');
    if (holdBook && fresh.length <= 1) {
      queueMicrotask(() => {
        void loadOlderHistory().finally(releaseBook);
      });
    } else {
      releaseBook();
      queueMicrotask(() => maybeLoadOlderHistory());
    }
    watchlist?.highlight(sourceId, pairId);
    resetHistory();
    void comparePanel?.reload();
    requestAnimationFrame(() => drawings.syncSize());
  } catch (err) {
    releaseBook();
    if (seq !== loadSeq) return;
    if (!cached?.length && !paintedSnap) {
      applyPriceData([], false);
      drawings.setContext(src.id, pairId);
      setReady(false);
    }
    syncLiveChart();
    feedRetrying = false;
    feedError = true;
    setLiveStatus(wsStatus);
    setStatus(describeLoadError(sourceId, src.name, err), true);
    setChartLoading('off');
  }
}

let pollTimer = 0;

async function refreshOpenCandle(): Promise<void> {
  if (document.hidden || sourceId === 'kraken' || wrapEl.dataset.loading === 'full') return;
  const seq = loadSeq;
  const key = chartHistoryKey();
  const src = currentSource();
  try {
    const fresh = await chartCandles(src, pairId, intervalId, candleOpts({ limit: 3 }));
    if (seq !== loadSeq || chartHistoryKey() !== key || !fresh.length || !lastCandles.length) return;
    let merged = lastCandles;
    for (const candle of fresh.slice(-2)) merged = mergeLiveCandle(merged, candle, intervalId);
    const last = merged[merged.length - 1];
    const prev = lastCandles[lastCandles.length - 1];
    if (!last || !prev) return;
    const changed =
      last.time !== prev.time ||
      last.close !== prev.close ||
      last.high !== prev.high ||
      last.low !== prev.low ||
      last.open !== prev.open ||
      last.volume !== prev.volume ||
      last.takerBuyBase !== prev.takerBuyBase;
    lastCandles = merged;
    if (changed) {
      if (isSyntheticChartType(chartType) || chartType === 'heikin') {
        applyPriceData(merged, false);
      } else {
        const view = buildChartView(chartType, displayCandles(merged));
        lastChartView = view;
        writeSeriesUpdate(series, viewLastPoint(view));
        applyIndicators();
      }
      evaluateAlerts(sourceId, pairId, last.close);
      setCachedCandles(sourceId, pairId, intervalId, merged, cacheVariant());
    }
    feedRetrying = false;
    feedError = false;
    setLiveStatus(wsStatus);
    if (!statusEl.classList.contains('is-error')) {
      setStatus('');
    }
  } catch (err) {
    if (seq !== loadSeq) return;
    feedRetrying = false;
    feedError = true;
    setLiveStatus(wsStatus);
    setStatus(describeLoadError(sourceId, src.name, err), true);
  }
}

function startCandlePoll(): void {
  window.clearInterval(pollTimer);
  pollTimer = window.setInterval(() => void refreshOpenCandle(), POLL_MS);
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  void refreshOpenCandle();
});

sourceEl.addEventListener('change', () => {
  const prevKey = `${sourceId}:${pairId}`;
  sourceId = sourceEl.value;
  if (sourceId === 'dex') {
    const net = loadDexNetworkId();
    const ref = lookupDexPair(pairId);
    if (!ref || ref.networkId !== net) {
      void switchDexNetwork(net);
      return;
    }
  }
  const src = getSource(sourceId);
  if (src && !src.pairs.some((p) => p.id === pairId) && !lookupSymbol(src.id, pairId)) {
    pairId = src.pairs[0]?.id ?? pairId;
  }
  fillPairs();
  syncNetworkField();
  persistLayout();
  watchlist?.highlight(sourceId, pairId);
  if (`${sourceId}:${pairId}` !== prevKey) fitNextLoad = true;
  void loadChart();
});

networkEl.addEventListener('change', () => {
  void switchDexNetwork(networkEl.value);
});

pairEl.addEventListener('change', () => {
  const nextPair = pairEl.value as PairId;
  if (nextPair !== pairId) fitNextLoad = true;
  pairId = nextPair;
  if (sourceId === 'dex') rememberCurrentDexPair();
  persistLayout();
  watchlist?.highlight(sourceId, pairId);
  void loadChart();
});

intervalsEl.addEventListener('click', (ev) => {
  const fav = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-fav]');
  if (fav?.dataset.fav) {
    ev.preventDefault();
    ev.stopPropagation();
    const menu = document.querySelector<HTMLElement>('#interval-menu');
    const wasOpen = menu ? !menu.hidden : false;
    toggleIntervalFav(fav.dataset.fav);
    if (wasOpen) {
      const next = document.querySelector<HTMLElement>('#interval-menu');
      const btn = document.querySelector<HTMLButtonElement>('#interval-menu-btn');
      if (next) next.hidden = false;
      if (btn) btn.setAttribute('aria-expanded', 'true');
    }
    return;
  }
  const menuBtn = (ev.target as HTMLElement).closest('#interval-menu-btn');
  if (menuBtn) {
    ev.preventDefault();
    const menu = document.querySelector<HTMLElement>('#interval-menu');
    if (!menu) return;
    const open = menu.hidden;
    menu.hidden = !open;
    menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) document.querySelector<HTMLInputElement>('#interval-custom')?.focus();
    return;
  }
  const pick = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-pick-interval], [data-interval]');
  const id = pick?.dataset.pickInterval ?? pick?.dataset.interval;
  if (!id) return;
  setChartInterval(id as IntervalId);
  closeIntervalMenu();
});

intervalsEl.addEventListener('keydown', (ev) => {
  const input = ev.target as HTMLElement;
  if (input.id !== 'interval-custom' || ev.key !== 'Enter') return;
  ev.preventDefault();
  applyCustomInterval((input as HTMLInputElement).value);
});

document.addEventListener('pointerdown', (ev) => {
  if (!intervalsEl.contains(ev.target as Node)) closeIntervalMenu();
});

document.querySelector('#tf-chips')?.addEventListener('click', (ev) => {
  const pick = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-interval]');
  if (!pick?.dataset.interval) return;
  setChartInterval(pick.dataset.interval as IntervalId);
});

document.querySelector('#interval-strip')?.addEventListener('click', (ev) => {
  const pick = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-interval]');
  if (!pick?.dataset.interval) return;
  setChartInterval(pick.dataset.interval as IntervalId);
});

document.querySelector('#phone-undo')?.addEventListener('click', () => {
  undoEditor();
});

document.querySelector('#phone-redo')?.addEventListener('click', () => {
  redoEditor();
});

function closePhoneTools(): void {
  const menu = document.querySelector<HTMLElement>('#phone-tools-menu');
  const btn = document.querySelector('#phone-tools-btn');
  if (menu) menu.hidden = true;
  btn?.setAttribute('aria-expanded', 'false');
}

document.querySelector('#phone-tools-btn')?.addEventListener('click', (ev) => {
  ev.stopPropagation();
  const menu = document.querySelector<HTMLElement>('#phone-tools-menu');
  const btn = document.querySelector('#phone-tools-btn');
  if (!menu || !btn) return;
  const open = menu.hidden;
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
});

document.querySelector('#phone-tools-menu')?.addEventListener('click', (ev) => {
  const pick = (ev.target as HTMLElement).closest<HTMLElement>('[data-phone-tool]');
  const tool = pick?.getAttribute('data-phone-tool');
  closePhoneTools();
  if (!tool) return;
  if (tool === 'erase') {
    if (!drawings.deleteSelected()) setStatus(t('phone.eraserNeed'));
    return;
  }
  activateTool(tool as Tool);
});

document.addEventListener('click', (ev) => {
  const menu = document.querySelector<HTMLElement>('#phone-tools-menu');
  if (!menu || menu.hidden) return;
  const target = ev.target;
  if (target instanceof Node && document.querySelector('.phone-tools')?.contains(target)) return;
  closePhoneTools();
});

document.querySelector('#phone-add-asset')?.addEventListener('click', () => {
  closePhoneTools();
  symbolSearch?.open();
});

document.querySelector('#tools-toggle')?.addEventListener('click', () => {
  const open = document.documentElement.dataset.tools === 'open';
  document.documentElement.dataset.tools = open ? 'closed' : 'open';
  const btn = document.querySelector('#tools-toggle');
  btn?.setAttribute('aria-pressed', open ? 'false' : 'true');
  resizeCharts();
});

function exportDrawingsFile(): void {
  const blob = new Blob([drawings.exportJson()], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `opencharts-drawings-${sourceId}-${pairId}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

importFile.addEventListener('change', async () => {
  const file = importFile.files?.[0];
  importFile.value = '';
  if (!file) return;
  try {
    drawings.importJson(await file.text());
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    setStatus(t('status.drawingImportFailed', { message }), true);
  }
});

fillSources();
fillNetworks();
syncNetworkField();
fillPairs();
fillIntervals();
drawings.setContext(sourceId, pairId);

symbolSearch = initSymbolSearch({
  modal: document.querySelector('#sym-modal')!,
  input: document.querySelector('#sym-search')!,
  results: document.querySelector('#sym-results')!,
  tabs: document.querySelector('#sym-cats')!,
  source: document.querySelector('#sym-source')!,
  clearBtn: document.querySelector('#sym-clear')!,
  pairBtn: document.querySelector('#pair-btn')!,
  pairSrc: document.querySelector<HTMLElement>('#pair-src'),
  closeBtn: document.querySelector('#sym-modal-close')!,
  onSelect: (src, pair) => applySelection(src, pair, true),
  onAdd: (src, pair) => {
    const added = watchlist.addItem(src, pair);
    const label = formatPairLabel(src, pair);
    setStatus(added ? t('status.addedWatch', { name: label }) : t('status.alreadyWatch', { name: label }));
  },
});
symbolSearch.setCurrent(sourceId, pairId);
void symbolSearch.ready.then(() => symbolSearch?.setCurrent(sourceId, pairId));

const watchRoot = document.querySelector<HTMLElement>('#watchlist')!;
watchlist = new WatchlistPanel(
  watchRoot,
  (src, pair) => {
    if (xappActive()) {
      document.querySelector<HTMLButtonElement>('[data-xapp-panel="trade"]')?.click();
    } else if (isPhoneLayout()) {
      setSidebar(false);
    }
    applySelection(src, pair, true);
  },
  (pairs) => live.setTickers(pairs),
  () => symbolSearch?.open('', 'add'),
);
initAmmPools();
watchlist.highlight(sourceId, pairId);

/* ---------- DEX mode: XRPL and Xahau only, with the trading panel ---------- */
const DEX_MODE_KEY = 'opencharts:mode';
const PRE_DEX_KEY = 'opencharts:pre-dex';
const dexPanelEl = document.querySelector<HTMLElement>('#dex-panel');

function dexLedger(): 'xrpl' | 'xahau' {
  if (xappActive()) return currentXappLedger() ?? 'xrpl';
  return loadDexNetworkId() === 'xahau' ? 'xahau' : 'xrpl';
}

function readPreDex(): { sourceId?: string; pairId?: string } | null {
  try {
    return JSON.parse(localStorage.getItem(PRE_DEX_KEY) ?? 'null') as { sourceId?: string; pairId?: string } | null;
  } catch {
    return null;
  }
}

function setDexMode(on: boolean, restore = true, reveal = false): void {
  document.documentElement.dataset.mode = on ? 'dex' : 'charts';
  localStorage.setItem(DEX_MODE_KEY, on ? 'dex' : 'charts');
  if (dexPanelEl) {
    const side = document.querySelector('#sidebar')?.getAttribute('data-side');
    dexPanelEl.hidden = !on || (side != null && side !== 'trade');
  }
  const sideTitle = document.querySelector<HTMLElement>('#sidebar-head h2');
  if (sideTitle) {
    sideTitle.dataset.i18n = on ? 'dex.mode' : 'toolbar.panel';
    sideTitle.textContent = t(on ? 'dex.mode' : 'toolbar.panel');
  }
  if (on) {
    if (!isDexLedgerPair(sourceId, pairId)) {
      localStorage.setItem(PRE_DEX_KEY, JSON.stringify({ sourceId, pairId }));
      const net = dexLedger();
      const ref = defaultPairFor(net);
      saveDexNetworkId(net);
      if (ref) applySelection('dex', ref.id, true);
    }
    if (!isPhoneLayout() && !sidebarIsOn()) setSidebar(true);
    else if (reveal && isPhoneLayout() && !sidebarIsOn()) setSidebar(true);
  } else if (restore) {
    const prev = readPreDex();
    localStorage.removeItem(PRE_DEX_KEY);
    if (prev?.sourceId && prev.pairId && getSource(prev.sourceId)) applySelection(prev.sourceId, prev.pairId, true);
    if (isPhoneLayout() && sidebarIsOn()) setSidebar(false);
  }
  dexPanel?.setPair(sourceId, pairId);
  dexPanel?.setVisible(on);
  resizeCharts();
}

function setDock(id: string): void {
  document.documentElement.dataset.dock = id;
  document.querySelectorAll<HTMLButtonElement>('[data-dock]').forEach((btn) => {
    const on = btn.dataset.dock === id;
    btn.classList.toggle('is-on', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  if (id === 'market' || id === 'stars') {
    document.dispatchEvent(new CustomEvent('opencharts:list-mode', { detail: id === 'stars' ? 'stars' : 'all' }));
    if (!sidebarIsOn()) setSidebar(true);
    return;
  }
  document.dispatchEvent(new CustomEvent('opencharts:show-account', { detail: id === 'activity' ? 'history' : 'tokens' }));
  if (sidebarIsOn()) setSidebar(false);
}

document.querySelector('#mobile-nav')?.addEventListener('click', (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-dock]');
  if (!btn?.dataset.dock) return;
  setDock(btn.dataset.dock);
});

  onXappLedger((id) => {
    saveDexNetworkId(id);
    document.dispatchEvent(new CustomEvent('opencharts:dex-network', { detail: id }));
    if (lookupDexPair(pairId)?.networkId === id) return;
    const ref = defaultPairFor(id);
    if (ref) applySelection('dex', ref.id, true);
  });
  let chartStarted = false;
  const startChart = (): void => {
    if (chartStarted) return;
    chartStarted = true;
    void loadChart();
  };
  releaseLiveBookShell();
  if (!xappActive() || document.documentElement.dataset.xappTab === 'chart') startChart();
  else {
    const onChartTab = (ev: Event): void => {
      const target = ev.target;
      if (!(target instanceof Element)) return;
      if (!target.closest('[data-xapp-panel="chart"]')) return;
      document.removeEventListener('click', onChartTab, true);
      startChart();
    };
    document.addEventListener('click', onChartTab, true);
    window.setTimeout(startChart, 1600);
  }
  if (dexPanelEl) {
  dexPanel = initDexPanel(dexPanelEl, {
    onNetwork: (id) => {
      const ref = defaultPairFor(id);
      saveDexNetworkId(id);
      document.dispatchEvent(new CustomEvent('opencharts:dex-network', { detail: id }));
      if (ref) applySelection('dex', ref.id, true);
    },
  });
  leavingDexMode = () => {
    localStorage.removeItem(PRE_DEX_KEY);
    setDexMode(false, false);
  };
}
{
  const wanted = new URLSearchParams(location.search).get('dex');
  if (wanted === 'xrpl' || wanted === 'xahau') {
    if (!isDexLedgerPair(sourceId, pairId) || lookupDexPair(pairId)?.networkId !== wanted) {
      localStorage.setItem(PRE_DEX_KEY, JSON.stringify({ sourceId, pairId }));
      saveDexNetworkId(wanted);
      const ref = defaultPairFor(wanted);
      if (ref) applySelection('dex', ref.id, true);
    }
  }
  setDexMode(true, false);
}
// Market data comes from XRPL and Xahau nodes. Leave the Kraken socket unstarted.
syncLiveChart();

function setPaneCount(count: 1 | 2 | 4): void {
  paneCount = count;
  const grid = document.querySelector<HTMLElement>('#charts');
  if (grid) grid.dataset.panes = String(count);
  document.querySelectorAll('#layout-btns [data-panes]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-panes') === String(count));
  });
  persistLayout();
  ensureMiniCharts();
  resizeCharts();
}

document.querySelector('#layout-btns')?.addEventListener('click', (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-panes]');
  if (!btn) return;
  const n = Number(btn.dataset.panes);
  if (n === 1 || n === 2 || n === 4) setPaneCount(n);
});

function ensureMiniCharts(): void {
  const needed = paneCount === 4 ? 3 : paneCount === 2 ? 1 : 0;
  document.querySelectorAll<HTMLElement>('.extra-cell').forEach((cell, i) => {
    if (i >= needed) return;
    if (miniCharts[i]) return;
    miniCharts[i] = new MiniChart(
      cell,
      extras[i] ?? defaultExtras[i]!,
      sources.map((s) => ({ id: s.id, name: s.name })),
      (state) => {
        extras[i] = state;
        persistLayout();
      },
    );
  });
}

setPaneCount(paneCount);

initIndicatorModal({
  modal: document.querySelector('#ind-modal')!,
  search: document.querySelector('#ind-search')!,
  catalog: document.querySelector('#ind-catalog')!,
  closeBtn: document.querySelector('#ind-modal-close')!,
});
indicatorHud = new IndicatorHud(
  indicatorItems,
  {
    onChange: persistIndicators,
    paneOffset: (index) => indicators.paneOffset(index),
    onAdded: onIndicatorAdded,
  },
  document.querySelector('#ind-labels')!,
  document.querySelector('#ind-btn')!,
);

syncPhoneLayout();
if (!isPhoneLayout()) setSidebar(sidebarIsOn());
document.querySelector('#sidebar-close')?.addEventListener('click', () => setSidebar(false));
document.querySelector('#watch-load-btn')?.addEventListener('click', (ev) => {
  ev.stopPropagation();
  const menu = document.querySelector<HTMLElement>('#watch-load-menu');
  const btn = ev.currentTarget as HTMLButtonElement;
  if (!menu) return;
  const open = menu.hidden;
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
});
document.addEventListener('click', () => {
  const menu = document.querySelector<HTMLElement>('#watch-load-menu');
  const btn = document.querySelector<HTMLButtonElement>('#watch-load-btn');
  if (menu) menu.hidden = true;
  btn?.setAttribute('aria-expanded', 'false');
});
document.querySelector('#more-btn')?.addEventListener('click', (ev) => {
  ev.stopPropagation();
  const pop = document.querySelector<HTMLElement>('#more-pop');
  setMoreOpen(Boolean(pop?.hidden));
});
document.querySelector('#more-close')?.addEventListener('click', (ev) => {
  ev.stopPropagation();
  setMoreOpen(false);
});
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') setMoreOpen(false);
});
PHONE_MQ.addEventListener('change', () => syncPhoneLayout());
TRADE_MQ.addEventListener('change', () => syncPhoneLayout());
PORTRAIT_MQ.addEventListener('change', () => syncPhoneLayout());
NARROW_MQ.addEventListener('change', () => syncPhoneLayout());
window.addEventListener('resize', () => resizeCharts());
window.addEventListener('opencharts-resize', () => resizeCharts());

chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
  rememberChartView();
  maybeLoadOlderHistory();
});
chart.timeScale().subscribeVisibleTimeRangeChange((range) => {
  if (!range) return;
  const from = typeof range.from === 'number' ? range.from : Number(range.from);
  const to = typeof range.to === 'number' ? range.to : Number(range.to);
  if (Number.isFinite(from) && Number.isFinite(to)) {
    indicators.setVisibleTimeRange(from, to);
    comparePanel?.setVisibleFrom(from);
  }
});

document.querySelector('#ind-visibility-btn')?.addEventListener('click', () => {
  setIndicatorsHidden(!indicators.isGlobalHidden());
});
document.querySelector('#ind-hidden-cue')?.addEventListener('click', (ev) => {
  ev.stopPropagation();
  setIndicatorsHidden(false);
});

chart.subscribeClick((param) => {
  const time = typeof param.time === 'number' ? param.time : null;
  if (time !== null && pendingAnchorId) {
    const id = pendingAnchorId;
    pendingAnchorId = null;
    indicatorItems = indicatorItems.map((item) =>
      item.id === id ? { ...item, params: { ...item.params, anchor: time } } : item,
    );
    persistIndicators(indicatorItems);
    setStatus(t('status.vwapSet'));
    return;
  }
  if (time !== null && pendingVpfr) {
    const { id, step } = pendingVpfr;
    if (step === 0) {
      indicatorItems = indicatorItems.map((item) =>
        item.id === id ? { ...item, params: { ...item.params, anchor: time } } : item,
      );
      pendingVpfr = { id, step: 1 };
      persistIndicators(indicatorItems);
      setStatus(t('status.clickVpfrEnd'));
      return;
    }
    pendingVpfr = null;
    indicatorItems = indicatorItems.map((item) =>
      item.id === id ? { ...item, params: { ...item.params, end: time } } : item,
    );
    persistIndicators(indicatorItems);
    setStatus(t('status.vpfrSet'));
  }
});

let openFibSettings: () => void = () => {};

chart.subscribeCrosshairMove((param) => {
  if (param.time === undefined || !param.point) {
    lastCrosshair = null;
    return;
  }
  const driven = drawings.getDrivenCrosshair();
  const price = driven?.price ?? series.coordinateToPrice(param.point.y);
  lastCrosshair = price === null ? null : { time: param.time as number, price };
  updateLegendValues();
});

window.__opencharts = {
  getDrawings: () => drawings.getDrawings(),
  getSelectedId: () => drawings.getSelectedId(),
  fibLevelPrice: (k) => {
    const list = drawings.getDrawings();
    const selected = drawings.getSelected();
    const d = selected?.type === 'fib' ? selected : list.find((x) => x.type === 'fib');
    if (!d || d.type !== 'fib') return null;
    const opts = fibOptionsOf(d);
    return fibRetracementPrice(d.p1, d.p2, k, opts.reverse, series.priceScale().options().mode === PriceScaleMode.Logarithmic);
  },
  fibExtensionLevelPrice: (k) => {
    const list = drawings.getDrawings();
    const selected = drawings.getSelected();
    const d = selected?.type === 'fibext' ? selected : list.find((x) => x.type === 'fibext');
    if (!d || d.type !== 'fibext') return null;
    const opts = fibExtOptionsOf(d);
    return fibExtensionPrice(d.a, d.b, d.c, k, opts.reverse, series.priceScale().options().mode === PriceScaleMode.Logarithmic);
  },
  getAbcdScreen: () => drawings.getAbcdScreen(),
  exportDrawings: () => drawings.exportJson(),
  importDrawings: (raw) => drawings.importJson(raw),
  getIndicators: () => indicatorItems,
  undo: () => undoEditor(),
  redo: () => redoEditor(),
  getInterval: () => intervalId,
  getTool: () => drawings.getTool(),
  getAlerts: () => alerts,
  lastApplyInfo: () => indicators.lastApplyInfo(),
  requestFullApply: () => indicators.requestFullApply(),
  tickLastCandle: () => {
    const last = lastCandles[lastCandles.length - 1];
    if (!last) return;
    const next = { ...last, close: last.close * 1.0001, high: Math.max(last.high, last.close * 1.0001) };
    lastCandles = [...lastCandles.slice(0, -1), next];
    applyIndicators();
  },
  seedIndicators: (kinds) => {
    persistIndicators(kinds.map((k) => createInstance(k as IndicatorKind)));
  },
  parseInterval: (raw) => parseIntervalInput(raw),
  checkAlert,
  trendPriceAt,
  getWatchState: () => watchlist.getState(),
  applySelection: (src, pair) => applySelection(src, pair, true),
  getVisibleLogicalRange: () => {
    const range = chart.timeScale().getVisibleLogicalRange();
    return range ? { from: range.from, to: range.to } : null;
  },
  getCandles: () => lastCandles.map((c) => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close })),
  loadOlderHistory: () => loadOlderHistory(),
  timePriceToPage: (time, price) => {
    const ts = chart.timeScale();
    let x: number | null = ts.timeToCoordinate(time as import('lightweight-charts').Time);
    if (x === null && lastCandles.length) {
      let lo = 0;
      let hi = lastCandles.length - 1;
      if (time <= lastCandles[0]!.time) x = ts.timeToCoordinate(lastCandles[0]!.time as UTCTimestamp);
      else if (time >= lastCandles[hi]!.time) x = ts.timeToCoordinate(lastCandles[hi]!.time as UTCTimestamp);
      else {
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          if (lastCandles[mid]!.time <= time) lo = mid;
          else hi = mid;
        }
        const a = lastCandles[lo]!;
        const b = lastCandles[hi]!;
        const xa = ts.timeToCoordinate(a.time as UTCTimestamp);
        const xb = ts.timeToCoordinate(b.time as UTCTimestamp);
        const t = b.time === a.time ? 0 : (time - a.time) / (b.time - a.time);
        if (xa !== null && xb !== null) x = xa + (xb - xa) * t;
      }
    }
    const y = series.priceToCoordinate(price);
    if (x === null || y === null) return null;
    const rect = wrapEl.getBoundingClientRect();
    return { x: rect.left + x, y: rect.top + y };
  },
  handlePage: (handle, drawingId) => drawings.handlePage(handle, drawingId),
  getPriceRange: () => series.priceScale().getVisibleRange(),
  getBarSpacing: () => chart.timeScale().options().barSpacing,
  getCrosshair: () => {
    const driven = drawings.getDrivenCrosshair();
    if (driven) return driven;
    return lastCrosshair;
  },
  priceToCoordinate: (price) => drawings.priceToCoordinate(price),
  isIndicatorsHidden: () => indicators.isGlobalHidden(),
  setIndicatorsHidden: (hidden: boolean) => setIndicatorsHidden(hidden, false),
  getChartType: () => chartType,
  setChartType: (type) => setChartType(type),
};

initChartTypeMenu({ getType: () => chartType, setType: setChartType });
syncChartTypeChrome(chartType);

initChartMenu(
  wrapEl,
  document.querySelector('#chart-menu')!,
  (_x, y) => {
    const rect = wrapEl.getBoundingClientRect();
    return series.coordinateToPrice(y - rect.top);
  },
  {
    resetView: () => {
      chart.timeScale().applyOptions({ rightOffset: 6, barSpacing: 8 });
      chart.timeScale().fitContent();
      chart.timeScale().scrollToRealTime();
      series.priceScale().applyOptions({ autoScale: true });
      setStatus(t('status.chartReset'));
    },
    copyPrice: (price) => {
      const text = String(price);
      void navigator.clipboard?.writeText(text).then(
        () => setStatus(t('status.copiedPrice', { price: text })),
        () => setStatus(t('status.couldNotCopy', { price: text }), true),
      );
    },
    addAlert: (price) => {
      if (!xappActive()) requestAlertPermission();
      const selected = drawings.getSelected();
      const last = lastCandles[lastCandles.length - 1]?.close;
      if (selected?.type === 'hline' || selected?.type === 'orderline') {
        alerts.push(createAlert(sourceId, pairId, selected.price, 'cross', { kind: 'hline', drawingId: selected.id }));
        setStatus(t('status.alertHline', { price: selected.price }));
      } else if (selected?.type === 'trend') {
        alerts.push(
          createAlert(sourceId, pairId, selected.p2.price, 'cross', {
            kind: 'trend',
            drawingId: selected.id,
            p1: selected.p1,
            p2: selected.p2,
          }),
        );
        setStatus(t('status.alertTrend'));
      } else {
        const direction = last !== undefined && price < last ? 'below' : 'above';
        alerts.push(createAlert(sourceId, pairId, price, direction));
        setStatus(t('status.alertAt', { price }));
      }
      saveAlerts(alerts);
      renderAlerts();
    },
    alertMenuLabel: (price) => {
      const selected = drawings.getSelected();
      if (selected?.type === 'hline' || selected?.type === 'orderline') return t('menu.alertOnHline', { price: selected.price });
      if (selected?.type === 'trend') return t('menu.alertOnTrend');
      if (price === null) return t('menu.addAlert');
      const label = Math.abs(price) >= 1000 ? price.toFixed(2) : Math.abs(price) >= 1 ? price.toFixed(4) : price.toFixed(6);
      return t('menu.addAlertAt', { price: label });
    },
    clearDrawings: () => {
      drawings.clearAll();
      setStatus(t('status.removedAll'));
    },
    exportDrawings: () => exportDrawingsFile(),
    importDrawings: () => importFile.click(),
    canOpenSettings: () => {
      const t = drawings.getSelected()?.type;
      return t === 'fib' || t === 'fibext';
    },
    openSettings: () => openFibSettings(),
    canRemove: () => drawings.getSelected() !== null,
    canLongPress: () => drawings.getTool() === 'cursor',
    removeDrawing: () => {
      if (drawings.deleteSelected()) setStatus(t('status.removedDrawing'));
    },
    watchlistLabel: () => formatPairLabel(sourceId, pairId),
    isOnWatchlist: () => watchlist.hasItem(sourceId, pairId),
    hideWicksOn: () => hideOutlierWicks,
    toggleHideWicks: () => {
      hideOutlierWicks = !hideOutlierWicks;
      saveHideOutlierWicks(hideOutlierWicks);
      if (hideOutlierWicks) void ensureWickTrades();
      if (lastCandles.length) applyPriceData(lastCandles, false);
    },
    toggleWatchlist: () => {
      const label = formatPairLabel(sourceId, pairId);
      if (watchlist.hasItem(sourceId, pairId)) {
        watchlist.removeItem(sourceId, pairId);
        setStatus(t('status.removedWatch', { name: label }));
      } else {
        watchlist.addItem(sourceId, pairId);
        setStatus(t('status.addedWatch', { name: label }));
      }
    },
  },
);


type CursorModeState = CursorMode;

function loadCursorMode(): CursorMode {
  const v = localStorage.getItem(CURSOR_MODE_KEY);
  return v === 'dot' || v === 'arrow' || v === 'cross' ? v : 'cross';
}

let cursorMode: CursorMode = loadCursorMode();
let magnetOn = localStorage.getItem(MAGNET_KEY) === 'on';
let magnetModifierHeld = false;

const cursorDot = document.querySelector<HTMLElement>('#cursor-dot');
const drawBar = document.querySelector<HTMLElement>('#draw-bar');
const drawColor = document.querySelector<HTMLInputElement>('#draw-color');
const drawWidth = document.querySelector<HTMLSelectElement>('#draw-width');
const drawLineStyle = document.querySelector<HTMLSelectElement>('#draw-linestyle');
const drawLock = document.querySelector<HTMLButtonElement>('#draw-lock');
const drawSettings = document.querySelector<HTMLButtonElement>('#draw-settings');
const drawPrice = document.querySelector<HTMLInputElement>('#draw-price');
const drawPriceWrap = document.querySelector<HTMLElement>('#draw-price-wrap');
const drawDelete = document.querySelector<HTMLButtonElement>('#draw-delete');

function applyCursorAppearance(): void {
  const look = crosshairPaint();
  const line = look.color;
  const labelBg = cssVar('--btn', '#1f2937');
  const magnetActive = magnetModifierHeld ? !magnetOn : magnetOn;
  const magnetMode = magnetActive ? CrosshairMode.MagnetOHLC : CrosshairMode.Normal;
  const stroke = { labelBackgroundColor: labelBg, color: line, style: look.style, width: look.width };
  if (cursorMode === 'arrow') {
    chart.applyOptions({
      crosshair: {
        mode: CrosshairMode.Hidden,
        vertLine: { visible: false, labelVisible: false },
        horzLine: { visible: false, labelVisible: false },
      },
    });
    if (cursorDot) cursorDot.hidden = true;
  } else if (cursorMode === 'dot') {
    chart.applyOptions({
      crosshair: {
        mode: magnetMode,
        vertLine: { visible: false, labelVisible: true, ...stroke },
        horzLine: { visible: false, labelVisible: true, ...stroke },
      },
    });
  } else {
    chart.applyOptions({
      crosshair: {
        mode: magnetMode,
        vertLine: { visible: true, labelVisible: true, ...stroke },
        horzLine: { visible: true, labelVisible: true, ...stroke },
      },
    });
    if (cursorDot) cursorDot.hidden = true;
  }
  drawings.setMagnet(magnetOn);
  toolRail?.refreshActions();
  localStorage.setItem(CURSOR_MODE_KEY, cursorMode);
  localStorage.setItem(MAGNET_KEY, magnetOn ? 'on' : 'off');
}

function syncMagnetModifier(ev: Event): void {
  const held = ev instanceof KeyboardEvent ? isMagnetModifier(ev) : false;
  if (held === magnetModifierHeld) return;
  magnetModifierHeld = held;
  applyCursorAppearance();
}

window.addEventListener('keydown', syncMagnetModifier);
window.addEventListener('keyup', syncMagnetModifier);
window.addEventListener('blur', syncMagnetModifier);
wrapEl.addEventListener('mousedown', (ev) => {
  if (isMagnetModifier(ev)) ev.preventDefault();
});

function setCursorMode(mode: CursorModeState): void {
  cursorMode = mode;
  applyCursorAppearance();
}

const DRAW_BAR_POS_KEY = 'opencharts:draw-bar-pos';
let drawBarCollapsed = localStorage.getItem('opencharts:draw-bar-collapsed') === 'on';
let drawBarPos = { x: 8, y: 8 };
try {
  const raw = localStorage.getItem(DRAW_BAR_POS_KEY);
  if (raw) {
    const p = JSON.parse(raw) as { x?: number; y?: number };
    if (typeof p.x === 'number' && typeof p.y === 'number') drawBarPos = { x: p.x, y: p.y };
  }
} catch {
  /* ignore */
}

function saveDrawBarPos(): void {
  try {
    localStorage.setItem(DRAW_BAR_POS_KEY, JSON.stringify(drawBarPos));
  } catch {
    /* quota */
  }
}

function applyDrawBarPos(): void {
  if (!drawBar) return;
  const maxX = Math.max(0, wrapEl.clientWidth - drawBar.offsetWidth);
  const maxY = Math.max(0, wrapEl.clientHeight - drawBar.offsetHeight);
  drawBarPos = { x: Math.min(maxX, Math.max(0, drawBarPos.x)), y: Math.min(maxY, Math.max(0, drawBarPos.y)) };
  drawBar.style.left = `${drawBarPos.x}px`;
  drawBar.style.top = `${drawBarPos.y}px`;
  drawBar.style.right = 'auto';
  drawBar.style.transform = 'none';
}

function syncDrawBarLayout(): void {
  wrapEl.classList.remove('is-draw-open');
  if (drawBar) drawBar.classList.toggle('is-collapsed', drawBarCollapsed);
  const collapseBtn = document.querySelector<HTMLButtonElement>('#draw-collapse');
  if (collapseBtn) {
    collapseBtn.textContent = drawBarCollapsed ? '▸' : '▾';
    const label = drawBarCollapsed ? t('draw.expandBar') : t('draw.collapseBar');
    collapseBtn.title = label;
    collapseBtn.setAttribute('aria-label', label);
    collapseBtn.setAttribute('aria-expanded', drawBarCollapsed ? 'false' : 'true');
  }
}

function placeDrawBar(): void {
  if (!drawBar) return;
  const d = drawings.getSelected();
  if (!d) {
    drawBar.hidden = true;
    syncDrawBarLayout();
    return;
  }
  drawBar.hidden = false;
  const color = d.style?.color ?? '#5b9cf6';
  if (drawColor) drawColor.value = color.length === 7 ? color : '#5b9cf6';
  if (drawWidth) drawWidth.value = String(d.style?.width ?? 1);
  if (drawLineStyle) drawLineStyle.value = d.style?.lineStyle ?? 'solid';
  if (drawLock) {
    const locked = Boolean(d.style?.locked);
    drawLock.textContent = locked ? t('draw.unlock') : t('draw.lock');
    drawLock.title = drawLock.textContent;
  }
  if (drawSettings) drawSettings.hidden = d.type !== 'fib' && d.type !== 'fibext';
  const priceValue = d.type === 'hline' || d.type === 'orderline' ? d.price : d.type === 'hray' ? d.p1.price : null;
  if (drawPriceWrap) drawPriceWrap.hidden = priceValue === null;
  if (drawPrice && priceValue !== null && document.activeElement !== drawPrice) {
    drawPrice.value = String(priceValue);
  }
  const labelWrap = document.querySelector<HTMLElement>('#draw-label-wrap');
  const labelInput = document.querySelector<HTMLInputElement>('#draw-label');
  if (labelWrap) labelWrap.hidden = d.type !== 'orderline';
  if (labelInput && d.type === 'orderline' && document.activeElement !== labelInput) labelInput.value = d.text;
  applyDrawBarPos();
  syncDrawBarLayout();
}

function activateCursorTool(): void {
  drawings.setTool('cursor');
  toolRail?.setActive('cursor');
  appEl.dataset.tool = 'cursor';
}

drawings.setOnToolDone(() => activateCursorTool());
drawings.setOnSelect(() => placeDrawBar());

let fibDialog: { open: (opts: ReturnType<typeof fibOptionsOf>, kind?: 'fib' | 'fibext') => void } | null = null;
function openFibDialog(kind: 'fib' | 'fibext', opts: ReturnType<typeof fibOptionsOf>): void {
  const show = () => fibDialog?.open(opts, kind);
  if (fibDialog) {
    show();
    return;
  }
  void import('./fib-dialog').then(({ initFibDialog }) => {
    fibDialog = initFibDialog(document.querySelector('#fib-modal')!, {
      apply: (next, persist) => {
        drawings.applyFibOptions(next, persist);
      },
      onStatus: (text) => setStatus(text),
    });
    show();
  });
}

openFibSettings = (): void => {
  const d = drawings.getSelected();
  if (d?.type === 'fib') {
    openFibDialog('fib', fibOptionsOf(d));
    return;
  }
  if (d?.type === 'fibext') {
    openFibDialog('fibext', fibExtOptionsOf(d));
    return;
  }
  setStatus(t('status.selectFibSettings'));
};

drawings.setOnEdit((d) => {
  if (d.type === 'fib') openFibDialog('fib', fibOptionsOf(d));
  else if (d.type === 'fibext') openFibDialog('fibext', fibExtOptionsOf(d));
});

void import('./tool-rail').then(({ initToolRail }) => {
const rail = initToolRail({
  rail: document.querySelector('#tool-rail')!,
  flyout: document.querySelector('#rail-flyout')!,
  favBar: document.querySelector('#fav-bar')!,
  onTool: (tool) => {
    activateTool(tool);
  },
  getCursorMode: () => cursorMode,
  setCursorMode: (mode) => setCursorMode(mode),
  getMagnet: () => magnetOn,
  setMagnet: (on) => {
    magnetOn = on;
    applyCursorAppearance();
  },
  onLockAll: () => {
    drawings.setAllLocked(!drawings.areAllLocked());
    toolRail?.refreshActions();
  },
  onHideAll: () => {
    drawings.setHidden(!drawings.isHidden());
    toolRail?.refreshActions();
  },
  onUndo: () => {
    undoEditor();
  },
  onRedo: () => {
    redoEditor();
  },
  canUndo: () => editorHistory.canUndo(),
  canRedo: () => editorHistory.canRedo(),
  onClearAll: () => {
    void askConfirm(t('menu.confirmRemoveAll'), t('menu.remove')).then((ok) => {
      if (!ok) return;
      drawings.clearAll();
      setStatus(t('status.removedAll'));
    });
  },
  onZoomIn: () => {
    const ts = chart.timeScale();
    const current = ts.options().barSpacing ?? 8;
    ts.applyOptions({ barSpacing: Math.min(48, current * 1.25) });
  },
  onZoomOut: () => {
    const ts = chart.timeScale();
    const current = ts.options().barSpacing ?? 8;
    ts.applyOptions({ barSpacing: Math.max(2, current / 1.25) });
  },
  onFit: () => {
    chart.timeScale().fitContent();
    series.priceScale().applyOptions({ autoScale: true });
  },
  isLockedAll: () => drawings.areAllLocked(),
  isHidden: () => drawings.isHidden(),
});
toolRail = rail;
rail.refreshHistory();
});

drawColor?.addEventListener('input', () => {
  if (drawColor) drawings.patchStyle({ color: drawColor.value });
});
drawWidth?.addEventListener('change', () => {
  if (drawWidth) drawings.patchStyle({ width: Number(drawWidth.value) });
});
drawLineStyle?.addEventListener('change', () => {
  if (drawLineStyle) drawings.patchStyle({ lineStyle: drawLineStyle.value as 'solid' | 'dashed' | 'dotted' });
});
drawLock?.addEventListener('click', () => {
  const d = drawings.getSelected();
  drawings.patchStyle({ locked: !d?.style?.locked });
});
drawSettings?.addEventListener('click', () => openFibSettings());
const applyDrawPrice = (): void => {
  if (!drawPrice) return;
  const price = Number(drawPrice.value);
  if (!Number.isFinite(price)) return;
  drawings.setSelectedPrice(price);
};
drawPrice?.addEventListener('change', applyDrawPrice);
drawPrice?.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') {
    ev.preventDefault();
    applyDrawPrice();
    drawPrice.blur();
  }
});
drawDelete?.addEventListener('click', () => {
  drawings.deleteSelected();
});
document.querySelector('#draw-collapse')?.addEventListener('click', (ev) => {
  ev.stopPropagation();
  drawBarCollapsed = !drawBarCollapsed;
  try {
    localStorage.setItem('opencharts:draw-bar-collapsed', drawBarCollapsed ? 'on' : 'off');
  } catch {
    /* quota */
  }
  syncDrawBarLayout();
});

function syncScaleButtons(): void {
  const scale = series.priceScale();
  const mode = scale.options().mode;
  const mark = (kind: string, on: boolean, titleKey: string): void => {
    const btn = document.querySelector<HTMLButtonElement>(`#scale-btns [data-scale="${kind}"]`);
    if (!btn) return;
    btn.classList.toggle('is-on', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.title = t(titleKey);
  };
  mark('log', mode === PriceScaleMode.Logarithmic, 'scale.logTitle');
  mark('pct', mode === PriceScaleMode.Percentage, 'scale.percentTitle');
  mark('indexed', mode === PriceScaleMode.IndexedTo100, 'scale.indexedTitle');
  mark('invert', scale.options().invertScale, 'scale.invertTitle');
  const autoBtn = document.querySelector<HTMLButtonElement>('#scale-btns [data-scale="auto"]');
  if (autoBtn) autoBtn.title = t('scale.autoTitle');  syncScaleModeDropdown();
}

function toggleScaleMode(mode: PriceScaleMode): void {
  const scale = series.priceScale();
  const next = scale.options().mode === mode ? PriceScaleMode.Normal : mode;
  scale.applyOptions({ mode: next, autoScale: true });
}

/** Price scale mode as a compact dropdown: the button shows the active mode, the list holds every option. */
function scaleModeButtons(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('#scale-btns > [data-scale]'));
}

function closeScaleModeMenu(): void {
  const menu = document.querySelector<HTMLElement>('#scale-mode-menu');
  if (menu) menu.hidden = true;
  document.querySelector('#scale-mode-btn')?.setAttribute('aria-expanded', 'false');
}

function syncScaleModeDropdown(): void {
  const label = document.querySelector<HTMLElement>('#scale-mode-label');
  const menu = document.querySelector<HTMLElement>('#scale-mode-menu');
  const buttons = scaleModeButtons();
  if (!label || !menu || !buttons.length) return;
  const modeBtn = buttons.find((b) => b.dataset.scale !== 'invert' && b.dataset.scale !== 'auto' && b.getAttribute('aria-pressed') === 'true');
  const autoBtn = buttons.find((b) => b.dataset.scale === 'auto');
  label.textContent = (modeBtn ?? autoBtn)?.textContent?.trim() || 'A';
  const invertOn = buttons.find((b) => b.dataset.scale === 'invert')?.getAttribute('aria-pressed') === 'true';
  menu.innerHTML = buttons
    .map((b) => {
      const kind = b.dataset.scale ?? '';
      const on = kind === 'auto' ? !modeBtn : kind === 'invert' ? invertOn : b === modeBtn;
      const role = kind === 'invert' ? 'menuitemcheckbox' : 'menuitemradio';
      return `<button type="button" role="${role}" data-scale-pick="${kind}" aria-checked="${on ? 'true' : 'false'}" class="${on ? 'is-on' : ''}"><span>${b.innerHTML}</span><span class="scale-mode-check" aria-hidden="true">${on ? '✓' : ''}</span></button>`;
    })
    .join('');
}

document.querySelector('#scale-mode-btn')?.addEventListener('click', (ev) => {
  ev.stopPropagation();
  const menu = document.querySelector<HTMLElement>('#scale-mode-menu');
  if (!menu) return;
  const open = menu.hidden;
  if (open) syncScaleModeDropdown();
  menu.hidden = !open;
  (ev.currentTarget as HTMLElement).setAttribute('aria-expanded', open ? 'true' : 'false');
});

document.querySelector('#scale-mode-menu')?.addEventListener('click', (ev) => {
  const pick = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-scale-pick]');
  const kind = pick?.dataset.scalePick;
  if (!kind) return;
  ev.stopPropagation();
  closeScaleModeMenu();
  document.querySelector<HTMLButtonElement>(`#scale-btns > [data-scale="${kind}"]`)?.click();
});

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') closeScaleModeMenu();
});

document.querySelector('#scale-btns')?.addEventListener('click', (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-scale]');
  if (btn?.closest('#scale-mode-menu')) return;
  const kind = btn?.dataset.scale;
  if (!kind) return;
  const scale = series.priceScale();
  if (kind === 'log') toggleScaleMode(PriceScaleMode.Logarithmic);
  else if (kind === 'pct') toggleScaleMode(PriceScaleMode.Percentage);
  else if (kind === 'indexed') toggleScaleMode(PriceScaleMode.IndexedTo100);
  else if (kind === 'invert') scale.applyOptions({ invertScale: !scale.options().invertScale });
  else if (kind === 'auto') {
    scale.applyOptions({ autoScale: true });
    scale.setAutoScale(true);
    chart.timeScale().scrollToRealTime();
  }
  drawings.redraw();
  syncScaleButtons();
});
syncScaleButtons();

let drawBarDrag: { x: number; y: number; left: number; top: number } | null = null;
drawBar?.addEventListener('mousedown', (ev) => {
  if ((ev.target as HTMLElement).closest('input, select, button')) return;
  if (!drawBar) return;
  ev.preventDefault();
  drawBarDrag = { x: ev.clientX, y: ev.clientY, left: drawBar.offsetLeft, top: drawBar.offsetTop };
});
window.addEventListener('mousemove', (ev) => {
  if (!drawBarDrag || !drawBar) return;
  drawBar.style.transform = 'none';
  drawBar.style.left = `${drawBarDrag.left + ev.clientX - drawBarDrag.x}px`;
  drawBar.style.top = `${drawBarDrag.top + ev.clientY - drawBarDrag.y}px`;
});
window.addEventListener('mouseup', () => {
  if (drawBarDrag && drawBar) {
    drawBarPos = { x: drawBar.offsetLeft, y: drawBar.offsetTop };
    saveDrawBarPos();
  }
  drawBarDrag = null;
});

chart.subscribeCrosshairMove((param) => {
  if (cursorMode === 'dot' && cursorDot && param.point) {
    cursorDot.hidden = false;
    cursorDot.style.left = `${param.point.x}px`;
    cursorDot.style.top = `${param.point.y}px`;
  } else if (cursorDot && cursorMode !== 'dot') {
    cursorDot.hidden = true;
  } else if (cursorDot && !param.point) {
    cursorDot.hidden = true;
  }
});

applyCursorAppearance();

const intervalHint = document.querySelector<HTMLElement>('#interval-hint');
if (intervalHint) {
  initShortcuts({
    hint: intervalHint,
    setTool: (tool) => activateTool(tool),
    undo: () => undoEditor(),
    redo: () => redoEditor(),
    applyInterval: (id) => {
      setChartInterval(id);
      setStatus(t('status.interval', { id }));
    },
  });
}

void loadAllSymbols().then((loaded) => {
  compareCatalog = loaded.items;
});
const compareBtn = document.querySelector<HTMLElement>('#compare-btn');
const comparePop = document.querySelector<HTMLElement>('#compare-pop');
const compareSearch = document.querySelector<HTMLInputElement>('#compare-search');
const compareResults = document.querySelector<HTMLElement>('#compare-results');
const compareList = document.querySelector<HTMLElement>('#compare-list');
const compareLegend = document.querySelector<HTMLElement>('#compare-legend');
if (compareBtn && comparePop && compareSearch && compareResults && compareList && compareLegend) {
  comparePanel = initComparePanel({
    btn: compareBtn,
    pop: comparePop,
    search: compareSearch,
    results: compareResults,
    list: compareList,
    legend: compareLegend,
    chart,
    getContext: () => ({ sourceId, pairId, intervalId }),
    getCatalog: () => compareCatalog,
  });
}


let settingsExtras = false;
function mountSettingsExtras(): void {
  if (settingsExtras) return;
  settingsExtras = true;
  void import('./templates').then(({ initTemplatesUi }) => initTemplatesUi({
    getIndicators: () => indicatorItems,
    getPanes: () => paneStretches,
    applyIndicators: (items, panes) => {
      if (panes) paneStretches = panes;
      persistIndicators(items);
    },
    getLineStyle: () => drawings.getDefaultStyle(),
    setLineStyle: (style) => drawings.setDefaultStyle(style),
    setStatus,
  }));
}
document.querySelector('#settings-btn')?.addEventListener('click', () => mountSettingsExtras());

function syncSymbolChrome(): void {
  const pre = document.querySelector<HTMLButtonElement>('#prepost-btn');
  if (pre) {
    pre.hidden = sourceId !== 'yahoo';
    pre.classList.toggle('is-on', includePrePost);
    pre.setAttribute('aria-pressed', includePrePost ? 'true' : 'false');
  }
  const tz = document.querySelector<HTMLSelectElement>('#tz-select');
  if (tz && document.activeElement !== tz) tz.value = chartTimeZone();
}

function paintCountdown(): void {
  const el = document.querySelector<HTMLElement>('#candle-eta');
  const last = lastCandles[lastCandles.length - 1];
  if (!el) return;
  if (!last) {
    el.textContent = '';
    return;
  }
  const sec = intervalSeconds(intervalId);
  let closeAt: number | null = null;
  if (sec && sec > 0) closeAt = last.time + sec;
  else if (intervalId === '1M') {
    const d = new Date(last.time * 1000);
    closeAt = Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000);
  }
  if (closeAt === null) {
    el.textContent = '';
    return;
  }
  const left = Math.max(0, closeAt - Math.floor(Date.now() / 1000));
  const h = Math.floor(left / 3600);
  const m = Math.floor((left % 3600) / 60);
  const s = left % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  el.textContent = h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
}

async function exportChartPng(mode: 'file' | 'copy'): Promise<void> {
  try {
    const vp = document.querySelector<HTMLCanvasElement>('#vp-overlay');
    const overlays = [overlayEl, vp].filter((c): c is HTMLCanvasElement => c instanceof HTMLCanvasElement);
    const { chartPngBlob, copyBlob, downloadBlob } = await import('./snapshot');
    const blob = await chartPngBlob(chart, overlays);
    if (mode === 'file') {
      downloadBlob(blob, `opencharts-${pairId}-${intervalId}.png`);
      setStatus(t('status.pngSaved'));
    } else {
      await copyBlob(blob);
      setStatus(t('status.pngCopied'));
    }
  } catch (err) {
    console.error(err);
    setStatus(t('status.pngFailed'), true);
  }
}

function initChartChrome(): void {
  syncSymbolChrome();
  document.querySelector<HTMLSelectElement>('#tz-select')?.addEventListener('change', (ev) => {
    const value = (ev.target as HTMLSelectElement).value;
    if (!isChartTimeZone(value)) return;
    setChartTimeZone(value);
    chart.applyOptions({ timeScale: { tickMarkFormatter: formatTimeTick, timeVisible: true } });
    if (lastCandles.length) setStatus('');
  });
  document.querySelector('#prepost-btn')?.addEventListener('click', () => {
    includePrePost = !includePrePost;
    localStorage.setItem(PREPOST_KEY, includePrePost ? 'on' : 'off');
    syncSymbolChrome();
    void loadChart();
  });
  document.querySelector('#settings-png')?.addEventListener('click', () => void exportChartPng('file'));
  document.querySelector('#settings-png-copy')?.addEventListener('click', () => void exportChartPng('copy'));
  document.querySelector<HTMLInputElement>('#draw-label')?.addEventListener('change', (ev) => {
    drawings.setSelectedLabel((ev.target as HTMLInputElement).value);
  });
  drawings.setOnStorageIssue((kind) => {
    setStatus(kind === 'cap' ? t('status.drawingsTooLarge') : t('status.drawingsQuota'), true);
  });
  initDialogA11y();
  startCandlePoll();
  window.setInterval(paintCountdown, 1000);
  paintCountdown();
  setLiveStatus(wsStatus);
}

initChartChrome();
initXappChrome();
initMobileLike();
// The Xaman user store restored saved data after this page read localStorage: re-read what can change in place.
document.addEventListener('opencharts:xapp-hydrated', (ev) => {
  if (!xappActive() || (ev as CustomEvent<{ restored?: boolean }>).detail?.restored !== true) return;
  drawings.setContext(sourceId, pairId);
  indicatorScope = '';
  syncIndicatorContext();
  watchlist?.reloadFromStorage();
  document.dispatchEvent(new CustomEvent('opencharts:stars-changed'));
});
onXamanChange((next) => {
  if (!xappActive() || !next.account || accountScope() === next.account) return;
  setAccountScope(next.account);
  drawings.setContext(sourceId, pairId);
  indicatorScope = '';
  syncIndicatorContext();
});
initWalletMenu();
initWatchWallet({
  getSeries: () => series,
  getCandles: () => lastCandles,
  getIntervalSec: () => intervalSeconds(intervalId) ?? 3600,
  getPair: () => {
    if (sourceId !== 'dex') return null;
    const ref = lookupDexPair(pairId);
    if (!ref || ref.networkId !== 'xrpl') return null;
    const native = { currency: 'XRP', issuer: '' };
    const leg = (currency: string, issuer?: string) => (!issuer && (currency === 'XRP' || currency === 'XAH') ? native : { currency, issuer: issuer ?? '' });
    return { label: ref.label, base: leg(ref.base, ref.baseIssuer), quote: leg(ref.quote, ref.quoteIssuer) };
  },
  onLayout: () => resizeCharts(),
});

async function checkFreshBuild(): Promise<void> {
  if (!import.meta.env.PROD) return;
  try {
    const res = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return;
    const info = (await res.json()) as { js?: string };
    const current = document.querySelector<HTMLScriptElement>('script[src*="assets/index-"]')?.getAttribute('src') ?? '';
    if (!info.js || current.includes(info.js)) return;
    const key = 'opencharts:reloaded-build';
    if (sessionStorage.getItem(key) === info.js) return;
    sessionStorage.setItem(key, info.js);
    location.reload();
  } catch {
    /* offline or old host without version.json */
  }
}

// Pull to refresh (touch only): balances only, and only on the trade tabs.
installPullRefresh({
  enabled: () => pullEnabled(currentPullView()),
  refresh: async () => {
    if (dexPanel) await dexPanel.refreshForPull();
  },
});

void checkFreshBuild();
}

initChartMenuDismiss();
