// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import type { IPriceLine, ISeriesApi, ISeriesMarkersPluginApi, SeriesMarker, SeriesType, Time, UTCTimestamp } from 'lightweight-charts';
import { assetIconHtml, hydrateAssetIcons, ledgerTokenIconId, type IconLedger } from '../asset-icon';
import { escapeHtml } from '../html';
import { t } from '../i18n';
import { pinNativeFirst, isNativeCode } from './native-first';
import { decodeXrplCurrency } from '../sources/ledger-tokens';
import { isLpCurrency, LP_LABEL_EVENT, lpTokenLabel } from './lp-label';
import { getLang } from '../i18n';
import { drawFlexCard, flexCaption, xIntentUrl, type FlexCard } from './share-card';
import { openXappBrowser } from './xaman';
import { clearWatchedAddresses } from './account-scope';
import {
  DEMO_WHALE_WALLET,
  fillsFromTransactions,
  isClassicAddress,
  loadWalletTransactions,
  pairTrades,
  slicePnlCurve,
  subscribe,
  type AssetRef,
  type PnlCurvePoint,
  type PnlRange,
  type ChartMark,
  type PnlReport,
  type TradeFill,
} from './wallet-pnl';

const MARKS_KEY = 'opencharts:wallet-marks';

let latestReport: PnlReport | null = null;
const pnlWatchers = new Set<(report: PnlReport | null) => void>();

let pnlLedger: () => IconLedger = () => 'xrpl';

/** The DEX panel tells the PnL card which ledger is active, so token icons use Xahau ids on Xahau. */
export function setPnlLedgerSource(fn: () => IconLedger): void {
  pnlLedger = fn;
}

/** Icon id for a PnL token row on the given ledger (native row gives XRP / XAH). */
export function pnlTokenIconId(ledger: IconLedger, currency: string, issuer?: string | null): string {
  return ledgerTokenIconId(ledger, currency, issuer || null);
}

export function latestPnlReport(): PnlReport | null {
  return latestReport;
}

export function onPnlReport(fn: (report: PnlReport | null) => void): () => void {
  pnlWatchers.add(fn);
  return () => pnlWatchers.delete(fn);
}

let pnlStart: ((address: string) => void) | null = null;
let pnlQueued = '';

/** Start a full-history PnL report for this address. Does not wait for another panel to open. */
export function ensureWalletPnl(address: string): void {
  const addr = address.trim();
  if (!addr) return;
  if (pnlStart) pnlStart(addr);
  else pnlQueued = addr;
}

function publishPnl(report: PnlReport | null): void {
  latestReport = report;
  for (const fn of pnlWatchers) fn(report);
}

export interface WatchPair {
  label: string;
  base: AssetRef;
  quote: AssetRef;
}

export function initWatchWallet(opts: {
  getSeries: () => ISeriesApi<SeriesType>;
  getCandles: () => Array<{ time: number }>;
  getIntervalSec: () => number;
  getPair: () => WatchPair | null;
  onLayout?: () => void;
}): void {
  const form = document.querySelector<HTMLFormElement>('#watch-wallet');
  const input = document.querySelector<HTMLInputElement>('#watch-wallet-addr');
  const demo = document.querySelector<HTMLButtonElement>('#watch-wallet-demo');
  const marksBtn = document.querySelector<HTMLButtonElement>('#watch-wallet-marks');
  const panel = document.querySelector<HTMLElement>('#wallet-pnl');
  const toggle = document.querySelector<HTMLButtonElement>('#wallet-pnl-toggle');
  const body = document.querySelector<HTMLElement>('#wallet-pnl-body');
  if (!form || !input || !panel || !toggle || !body) return;
  const pnlBody = body;
  const pnlToggle = toggle;
  clearWatchedAddresses();
  const walletForm = form;
  const walletInput = input;
  const walletPanel = panel;
  walletInput.value = '';

  window.addEventListener(LP_LABEL_EVENT, () => {
    const status = document.querySelector('#wallet-pnl-note');
    render(status?.textContent ?? '');
  });
  let showMarks = localStorage.getItem(MARKS_KEY) !== 'off';
  let pnlRange: PnlRange = '30d';
  walletPanel.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-pnl-range]');
    const next = btn?.dataset.pnlRange;
    if (next !== '7d' && next !== '30d' && next !== '90d' && next !== 'all') return;
    pnlRange = next;
    const status = document.querySelector('#wallet-pnl-note');
    render(status?.textContent ?? '');
  });
  let fills: TradeFill[] = [];
  let engine: PnlReport | null = null;
  let subscription: { unsubscribe(): void } | null = null;
  let inFlightAddr = '';
  let markers: ISeriesMarkersPluginApi<Time> | null = null;
  let markerSeries: ISeriesApi<SeriesType> | null = null;
  let priceLine: IPriceLine | null = null;
  let lineSeries: ISeriesApi<SeriesType> | null = null;
  let seq = 0;
  let pnlNet: IconLedger = pnlLedger();
  const nativeUnit = (): string => (pnlNet === 'xahau' ? 'XAH' : 'XRP');

  function paintMarksButton(): void {
    if (!marksBtn) return;
    marksBtn.setAttribute('aria-pressed', showMarks ? 'true' : 'false');
    marksBtn.classList.toggle('is-on', showMarks);
  }

  function snap(time: number): number | null {
    const candles = opts.getCandles();
    if (!candles.length) return null;
    let best: number | null = null;
    for (const candle of candles) {
      if (candle.time <= time && (best == null || candle.time > best)) best = candle.time;
    }
    const interval = opts.getIntervalSec();
    if (best == null) return candles[0]!.time <= time + interval ? candles[0]!.time : null;
    if (time - best > interval * 2 && best !== candles[candles.length - 1]!.time) return null;
    return best;
  }

  function syncChart(): void {
    let series: ISeriesApi<SeriesType>;
    try {
      series = opts.getSeries();
    } catch {
      return;
    }
    void import('lightweight-charts').then((lib) => paintMarks(series, lib.LineStyle, lib.createSeriesMarkers));
  }

  function paintMarks(
    series: ISeriesApi<SeriesType>,
    LineStyle: typeof import('lightweight-charts').LineStyle,
    createSeriesMarkers: typeof import('lightweight-charts').createSeriesMarkers,
  ): void {
    if (markerSeries !== series) {
      markers = createSeriesMarkers(series, []);
      markerSeries = series;
      priceLine = null;
      lineSeries = series;
    }
    const clearLine = () => {
      if (priceLine && lineSeries) {
        try {
          lineSeries.removePriceLine(priceLine);
        } catch {
          /* series already replaced */
        }
      }
      priceLine = null;
    };
    const pair = opts.getPair();
    if (!showMarks || !pair || !fills.length) {
      markers?.setMarkers([]);
      clearLine();
      return;
    }
    const { marks, avgEntry } = pairTrades(fills, pair.base, pair.quote);
    const drawn: SeriesMarker<Time>[] = [];
    for (const mark of marks) {
      const time = snap(mark.time);
      if (time == null) continue;
      drawn.push(markerOf(mark, time));
    }
    markers?.setMarkers(drawn);
    clearLine();
    if (avgEntry != null && avgEntry > 0) {
      try {
        priceLine = series.createPriceLine({
          price: avgEntry,
          color: '#5b9cf6',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: 'Avg Entry',
        });
        lineSeries = series;
      } catch {
        priceLine = null;
      }
    }
  }

  function render(note: string): void {
    const kpis = document.querySelector('#wallet-kpis');
    const best = document.querySelector('#wallet-best');
    const worst = document.querySelector('#wallet-worst');
    const table = document.querySelector('#wallet-assets');
    const status = document.querySelector('#wallet-pnl-note');
    if (status) status.textContent = note;
    if (!engine || !kpis || !best || !worst || !table) {
      if (kpis) kpis.innerHTML = '';
      if (best) best.innerHTML = '';
      if (worst) worst.innerHTML = '';
      if (table) table.innerHTML = '';
      return;
    }
    const report = engine;
    const toneOf = (n: number) => (n >= 0 ? 'up' : 'down');
    const ranges: PnlRange[] = ['7d', '30d', '90d', 'all'];
    const chips = ranges.map((id) => `<button type="button" data-pnl-range="${id}" class="${id === pnlRange ? 'is-on' : ''}">${escapeHtml(t(id === 'all' ? 'acct.rangeAll' : `acct.range.${id}`))}</button>`).join('');
    const tokens = pinNativeFirst(
      [...report.tokens].sort((a, b) => (b.realizedXrp + b.unrealizedXrp) - (a.realizedXrp + a.unrealizedXrp)),
      (row) => isNativeCode(row.currency, row.issuer, row.currency.toUpperCase() === 'XAH' ? 'XAH' : 'XRP'),
    );
    const rows = tokens.map((row) => {
      const pnl = row.realizedXrp + row.unrealizedXrp;
      const decoded = /^[0-9A-Fa-f]{40}$/.test(row.currency) ? decodeXrplCurrency(row.currency) : row.currency;
      const code = isLpCurrency(row.currency) || isLpCurrency(decoded)
        ? lpTokenLabel(pnlNet === 'xahau' ? 'xahau' : 'xrpl', row.issuer)
        : decoded;
      const id = pnlTokenIconId(pnlLedger(), row.currency, row.issuer);
      return `<div class="pnl-token"><span class="pnl-token-name">${assetIconHtml('dex', id, code)}<strong>${escapeHtml(code)}</strong></span><strong class="${toneOf(pnl)}">${signed(pnl)} ${nativeUnit()}</strong></div>`;
    }).join('');
    kpis.innerHTML = `<section class="pnl-card">
      <p class="pnl-k">${escapeHtml(t('acct.totalPnl'))}</p>
      <p class="pnl-total ${toneOf(report.totalPnlXrp)}">${signed(report.totalPnlXrp)} ${nativeUnit()}</p>
      <div class="pnl-split">
        <div><span>${escapeHtml(t('acct.realized'))}</span><strong class="${toneOf(report.realizedXrp)}">${signed(report.realizedXrp)} ${nativeUnit()}</strong></div>
        <div><span>${escapeHtml(t('acct.unrealized'))}</span><strong class="${toneOf(report.unrealizedXrp)}">${signed(report.unrealizedXrp)} ${nativeUnit()}</strong></div>
      </div>
      <p class="pnl-count">${escapeHtml(t('acct.txCount', { n: report.transactions }))}</p>
      <canvas id="pnl-curve" class="pnl-curve" width="320" height="140"></canvas>
      <div class="pnl-ranges">${chips}</div>
      <h3>${escapeHtml(t('acct.byToken'))}</h3>
      <div class="pnl-tokens">${rows || `<p class="dex-muted">${escapeHtml(t('dex.none'))}</p>`}</div>
    </section>`;
    hydrateAssetIcons(kpis);
    const canvas = kpis.querySelector<HTMLCanvasElement>('#pnl-curve');
    if (canvas) drawPnlCurve(canvas, slicePnlCurve(report.curve ?? [], pnlRange, Math.floor(Date.now() / 1000)));
    best.innerHTML = '';
    worst.innerHTML = '';
    table.innerHTML = '';
  }

  function showPanel(): void {
    walletPanel.hidden = false;
    walletPanel.classList.remove('is-collapsed');
    pnlBody.hidden = false;
    pnlToggle.setAttribute('aria-expanded', 'true');
  }

  function renderError(message: string, address: string): void {
    showPanel();
    const status = document.querySelector('#wallet-pnl-note');
    if (!status) return;
    status.replaceChildren(document.createTextNode(`${message} `));
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'wallet-retry';
    retry.textContent = t('wallet.retry');
    retry.addEventListener('click', () => void load(address));
    status.append(retry);
  }

  async function load(address: string, reveal = true): Promise<void> {
    const addr = address.trim();
    if (addr && addr === inFlightAddr) {
      if (reveal) showPanel();
      return;
    }
    inFlightAddr = addr;
    if (reveal) showPanel();
    if (!(await isClassicAddress(addr))) {
      inFlightAddr = '';
      subscription?.unsubscribe();
      subscription = null;
      engine = null;
      fills = [];
      render('Enter a classic r-address with a valid checksum.');
      syncChart();
      return;
    }
    walletInput.value = addr;
    const ticket = ++seq;
    subscription?.unsubscribe();
    engine = null;
    const bar = document.querySelector<HTMLElement>('#wallet-pnl-bar');
    if (bar) bar.style.width = '8%';
    render('Loading the first page of history…');
    subscription = subscribe(
      addr,
      (progress) => {
        if (ticket !== seq) return;
        const width = progress.historyComplete ? '100%' : `${Math.min(92, 12 + progress.pages * 10)}%`;
        if (bar) bar.style.width = width;
        if (!engine) render(`Reading ${progress.phase}… ${progress.transactions} transactions`);
      },
      (next) => {
        if (ticket !== seq) return;
        engine = next;
        publishPnl(next);
        const pl = getLang() === 'pl';
        const tail = next.partial ? (pl ? ' Starsza historia jeszcze się wczytuje.' : ' Older history is still loading.') : '';
        const est = next.usdEstimated ? (pl ? ' Część kwot w USD jest szacowana z kursu XRP/RLUSD w ledgerze.' : ' Some USD figures are estimated from the on-ledger XRP/RLUSD rate.') : '';
        render(pl
          ? `${next.transactions} transakcji.${tail}${est} Tylko odczyt.`
          : `${next.transactions} transactions.${tail}${est} Read-only.`);
        opts.onLayout?.();
      },
      {
        mode: 'inline',
        network: pnlNet,
        onError(err) {
          if (ticket !== seq) return;
          inFlightAddr = '';
          engine = null;
          renderError(err.message, addr);
        },
      },
    );
    void loadMarks(addr, ticket);
  }

  async function loadMarks(addr: string, ticket: number): Promise<void> {
    try {
      const history = await loadWalletTransactions(addr);
      if (ticket !== seq) return;
      fills = fillsFromTransactions(history.txs, addr);
      syncChart();
    } catch {
      if (ticket !== seq) return;
      fills = [];
      syncChart();
    }
  }

  // Switching XRPL <-> Xahau: drop the other ledger's PnL and recompute on the new ledger.
  document.addEventListener('opencharts:dex-network', (ev) => {
    const id = (ev as CustomEvent<string>).detail;
    if (id !== 'xrpl' && id !== 'xahau') return;
    if (id === pnlNet) return;
    pnlNet = id;
    const addr = inFlightAddr || walletInput.value.trim();
    seq += 1;
    subscription?.unsubscribe();
    subscription = null;
    inFlightAddr = '';
    engine = null;
    fills = [];
    publishPnl(null);
    render('');
    syncChart();
    if (addr) void load(addr, !walletPanel.hidden);
  });

  walletForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    void load(walletInput.value);
  });
  walletForm.dataset.watchReady = '1';
  const pendingWatch = walletForm.dataset.pendingWatch || '';
  if (pendingWatch) {
    delete walletForm.dataset.pendingWatch;
    walletInput.value = pendingWatch;
    void load(pendingWatch);
  }
  demo?.addEventListener('click', () => {
    walletInput.value = DEMO_WHALE_WALLET;
    void load(DEMO_WHALE_WALLET);
  });
  marksBtn?.addEventListener('click', () => {
    showMarks = !showMarks;
    try {
      localStorage.setItem(MARKS_KEY, showMarks ? 'on' : 'off');
    } catch {
      /* ignore */
    }
    paintMarksButton();
    syncChart();
  });
  walletPanel.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLElement>('[data-share]');
    if (!btn || !engine) return;
    const kind = btn.dataset.share === 'worst' ? 'worst' : 'best';
    const token = kind === 'best' ? engine.bestToken : engine.worstToken;
    const trade = kind === 'best' ? engine.bestTrade : engine.worstTrade;
    const code = token && /^[0-9A-Fa-f]{40}$/.test(token.currency) ? decodeXrplCurrency(token.currency) : token?.currency ?? null;
    const card: FlexCard = {
      kind,
      token: code,
      tokenPnlXrp: token?.pnlXrp ?? null,
      tradePnlXrp: trade?.pnlXrp ?? null,
      totalPnlXrp: engine.totalPnlXrp,
    };
    const caption = flexCaption(card);
    const canvas = document.createElement('canvas');
    const logo = new Image();
    logo.onload = () => finishShare(canvas, card, logo);
    logo.onerror = () => finishShare(canvas, card, null);
    logo.src = './icons/logo-32.png';
    void openXappBrowser(xIntentUrl(caption));
  });
  toggle.addEventListener('click', () => {
    const open = body.hidden;
    body.hidden = !open;
    walletPanel.classList.toggle('is-collapsed', !open);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    opts.onLayout?.();
  });
  paintMarksButton();
  syncWalletChart = syncChart;
  pnlStart = (addr) => {
    void load(addr, false);
  };
  if (pnlQueued) {
    const queued = pnlQueued;
    pnlQueued = '';
    void load(queued, false);
  }
}

let syncWalletChart = (): void => {};

export function syncWalletChartNow(): void {
  syncWalletChart();
}

function markerOf(mark: ChartMark, time: number): SeriesMarker<Time> {
  const buy = mark.side === 'buy';
  return {
    time: time as UTCTimestamp,
    position: buy ? 'belowBar' : 'aboveBar',
    shape: buy ? 'arrowUp' : 'arrowDown',
    color: buy ? '#26a69a' : '#ef5350',
    text: buy ? 'B' : 'S',
  };
}

function finishShare(canvas: HTMLCanvasElement, card: FlexCard, logo: CanvasImageSource | null): void {
  drawFlexCard(canvas, card, logo);
  canvas.toBlob((blob) => {
    if (!blob) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `swapwick-${card.kind}.png`;
    link.click();
    URL.revokeObjectURL(link.href);
  });
}

function fmt(n: number): string {
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 4 : 6;
  return n.toLocaleString('en-US', { maximumFractionDigits: digits });
}

function drawPnlCurve(canvas: HTMLCanvasElement, points: PnlCurvePoint[]): void {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 320;
  const h = canvas.clientHeight || 140;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx || points.length < 2) return;
  ctx.scale(dpr, dpr);
  const values = points.map((point) => point.pnlXrp);
  let lo = Math.min(0, ...values);
  let hi = Math.max(0, ...values);
  if (hi - lo < 1e-9) hi = lo + 1;
  const pad = (hi - lo) * 0.12;
  lo -= pad;
  hi += pad;
  const x = (time: number) => {
    const a = points[0]!.time;
    const b = points[points.length - 1]!.time;
    return b === a ? w / 2 : 8 + ((time - a) / (b - a)) * (w - 16);
  };
  const y = (value: number) => 12 + ((hi - value) / (hi - lo)) * (h - 28);
  ctx.beginPath();
  points.forEach((point, i) => {
    const px = x(point.time);
    const py = y(point.pnlXrp);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.lineTo(x(points[points.length - 1]!.time), h - 16);
  ctx.lineTo(x(points[0]!.time), h - 16);
  ctx.closePath();
  const fill = ctx.createLinearGradient(0, 12, 0, h);
  fill.addColorStop(0, 'rgba(45, 212, 191, 0.35)');
  fill.addColorStop(1, 'rgba(45, 212, 191, 0)');
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.beginPath();
  points.forEach((point, i) => {
    const px = x(point.time);
    const py = y(point.pnlXrp);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.strokeStyle = '#2dd4bf';
  ctx.lineWidth = 2;
  ctx.stroke();
  const end = points[points.length - 1]!;
  ctx.fillStyle = '#2dd4bf';
  ctx.beginPath();
  ctx.arc(x(end.time), y(end.pnlXrp), 3, 0, Math.PI * 2);
  ctx.fill();
}

function signed(n: number): string {
  const text = fmt(n);
  return n > 0 ? `+${text}` : text;
}

