// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import {
  AreaSeries,
  BarSeries,
  BaselineSeries,
  CandlestickSeries,
  HistogramSeries,
  LineSeries,
  LineType,
  customSeriesDefaultOptions,
} from 'lightweight-charts';
import type {
  CustomData,
  CustomSeriesOptions,
  CustomSeriesWhitespaceData,
  IChartApi,
  ICustomSeriesPaneRenderer,
  ICustomSeriesPaneView,
  AutoscaleInfo,
  ISeriesApi,
  PaneRendererCustomData,
  PriceToCoordinateConverter,
  SeriesType,
  Time,
} from 'lightweight-charts';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import { candleSeriesOptions } from './chart-options';
import { candlePaint } from './chart-look';
import type { ChartTypeId } from './chart-types';
import { HLC_CLAMP_WINDOW, clampHlcBand, type HlcBandRow } from './hlc-clamp';

export { clampHlcBand } from './hlc-clamp';

function upColor(): string {
  return candlePaint().upColor;
}

function downColor(): string {
  return candlePaint().downColor;
}

function withAlpha(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  if (h.length !== 6) return `rgba(38, 166, 154, ${alpha})`;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function commonSeries(): {
  lastValueVisible: boolean;
  priceLineVisible: boolean;
  priceLineWidth: 1;
  priceLineColor: string;
} {
  return {
    lastValueVisible: true,
    priceLineVisible: true,
    priceLineWidth: 1,
    priceLineColor: candlePaint().priceLineColor,
  };
}

type MediaScope = { context: CanvasRenderingContext2D };

function ctxOf(target: CanvasRenderingTarget2D, fn: (ctx: CanvasRenderingContext2D) => void): void {
  target.useMediaCoordinateSpace((scope) => {
    fn((scope as MediaScope).context);
  });
}

/** HLC band fill. On the light Xaman style a stronger teal fill keeps the band clearly visible on white. */
function hlcBandFill(): string {
  const light = typeof document !== 'undefined' && document.documentElement.dataset.xappStyle === 'light';
  return light ? 'rgba(15, 118, 110, 0.38)' : 'rgba(38, 166, 154, 0.22)';
}

function barColor(up: boolean): string {
  return up ? upColor() : downColor();
}

interface HlcDatum extends CustomData<Time> {
  high: number;
  low: number;
  close: number;
}

class HlcAreaRenderer implements ICustomSeriesPaneRenderer {
  data: PaneRendererCustomData<Time, HlcDatum> | null = null;
  options: CustomSeriesOptions | null = null;

  update(data: PaneRendererCustomData<Time, HlcDatum>, options: CustomSeriesOptions): void {
    this.options = options;
    if (!data) {
      this.data = data;
      return;
    }
    // Draw the band with outlier wicks clamped; the series data itself stays raw.
    const bars = data.bars as unknown as { originalData: HlcDatum }[];
    const clamped = clampHlcBand(bars.map((b) => b.originalData ?? { high: NaN, low: NaN, close: NaN }));
    const nextBars = bars.map((b, i) => (b.originalData && Number.isFinite(clamped[i]!.close) ? { ...b, originalData: { ...b.originalData, high: clamped[i]!.high, low: clamped[i]!.low } } : b));
    this.data = { ...data, bars: nextBars } as unknown as PaneRendererCustomData<Time, HlcDatum>;
  }

  draw(target: CanvasRenderingTarget2D, priceToY: PriceToCoordinateConverter): void {
    const data = this.data;
    const range = data?.visibleRange;
    if (!data || !range) return;
    ctxOf(target, (ctx) => {
      const highs: { x: number; y: number }[] = [];
      const lows: { x: number; y: number }[] = [];
      const closes: { x: number; y: number }[] = [];
      for (let i = range.from; i <= range.to; i++) {
        const bar = data.bars[i];
        if (!bar) continue;
        const d = bar.originalData;
        const yH = priceToY(d.high);
        const yL = priceToY(d.low);
        const yC = priceToY(d.close);
        if (yH === null || yL === null || yC === null) continue;
        highs.push({ x: bar.x, y: yH as number });
        lows.push({ x: bar.x, y: yL as number });
        closes.push({ x: bar.x, y: yC as number });
      }
      if (highs.length < 2) return;
      ctx.beginPath();
      ctx.moveTo(highs[0]!.x, highs[0]!.y);
      for (const p of highs) ctx.lineTo(p.x, p.y);
      for (let i = lows.length - 1; i >= 0; i--) ctx.lineTo(lows[i]!.x, lows[i]!.y);
      ctx.closePath();
      ctx.fillStyle = hlcBandFill();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(closes[0]!.x, closes[0]!.y);
      for (const p of closes) ctx.lineTo(p.x, p.y);
      ctx.strokeStyle = this.options?.color ?? upColor();
      ctx.lineWidth = 2;
      ctx.stroke();
    });
  }
}

export class HlcAreaSeriesView implements ICustomSeriesPaneView<Time, HlcDatum, CustomSeriesOptions> {
  private readonly _renderer = new HlcAreaRenderer();

  renderer(): ICustomSeriesPaneRenderer {
    return this._renderer;
  }

  update(data: PaneRendererCustomData<Time, HlcDatum>, options: CustomSeriesOptions): void {
    this._renderer.update(data, options);
  }

  priceValueBuilder(plotRow: HlcDatum): number[] {
    return [plotRow.low, plotRow.high, plotRow.close];
  }

  isWhitespace(data: HlcDatum | CustomSeriesWhitespaceData<Time>): data is CustomSeriesWhitespaceData<Time> {
    return (data as HlcDatum).close === undefined || (data as HlcDatum).high === undefined;
  }

  defaultOptions(): CustomSeriesOptions {
    return { ...customSeriesDefaultOptions, color: upColor() };
  }
}

interface HighLowDatum extends CustomData<Time> {
  open: number;
  high: number;
  low: number;
  close: number;
}

class HighLowRenderer implements ICustomSeriesPaneRenderer {
  data: PaneRendererCustomData<Time, HighLowDatum> | null = null;

  update(data: PaneRendererCustomData<Time, HighLowDatum>): void {
    this.data = data;
  }

  draw(target: CanvasRenderingTarget2D, priceToY: PriceToCoordinateConverter): void {
    const data = this.data;
    const range = data?.visibleRange;
    if (!data || !range) return;
    const half = Math.max(1, Math.min(data.barSpacing * 0.15, 3));
    ctxOf(target, (ctx) => {
      ctx.lineWidth = Math.max(1.25, Math.min(data.barSpacing * 0.18, 2.5));
      ctx.lineCap = 'round';
      for (let i = range.from; i <= range.to; i++) {
        const bar = data.bars[i];
        if (!bar) continue;
        const d = bar.originalData;
        const yH = priceToY(d.high);
        const yL = priceToY(d.low);
        const yC = priceToY(d.close);
        if (yH === null || yL === null) continue;
        ctx.strokeStyle = barColor(d.close >= d.open);
        ctx.beginPath();
        ctx.moveTo(bar.x, yH as number);
        ctx.lineTo(bar.x, yL as number);
        ctx.stroke();
        if (yC !== null) {
          ctx.beginPath();
          ctx.moveTo(bar.x, yC as number);
          ctx.lineTo(bar.x + half * 2, yC as number);
          ctx.stroke();
        }
      }
    });
  }
}

export class HighLowSeriesView implements ICustomSeriesPaneView<Time, HighLowDatum, CustomSeriesOptions> {
  private readonly _renderer = new HighLowRenderer();

  renderer(): ICustomSeriesPaneRenderer {
    return this._renderer;
  }

  update(data: PaneRendererCustomData<Time, HighLowDatum>, _options: CustomSeriesOptions): void {
    this._renderer.update(data);
  }

  priceValueBuilder(plotRow: HighLowDatum): number[] {
    return [plotRow.low, plotRow.high, plotRow.close];
  }

  isWhitespace(data: HighLowDatum | CustomSeriesWhitespaceData<Time>): data is CustomSeriesWhitespaceData<Time> {
    return (data as HighLowDatum).high === undefined || (data as HighLowDatum).low === undefined;
  }

  defaultOptions(): CustomSeriesOptions {
    return { ...customSeriesDefaultOptions, color: upColor() };
  }
}

interface KagiDatum extends CustomData<Time> {
  price: number;
  yang: boolean;
  value?: number;
}

class KagiRenderer implements ICustomSeriesPaneRenderer {
  data: PaneRendererCustomData<Time, KagiDatum> | null = null;

  update(data: PaneRendererCustomData<Time, KagiDatum>): void {
    this.data = data;
  }

  draw(target: CanvasRenderingTarget2D, priceToY: PriceToCoordinateConverter): void {
    const data = this.data;
    const range = data?.visibleRange;
    if (!data || !range || data.bars.length < 2) return;
    // Draw from one bar before the visible range so incoming horizontals connect.
    const from = Math.max(1, range.from);
    const to = Math.min(data.bars.length - 1, range.to);
    ctxOf(target, (ctx) => {
      ctx.lineJoin = 'miter';
      ctx.lineCap = 'butt';
      for (let i = from; i <= to; i++) {
        const prev = data.bars[i - 1];
        const cur = data.bars[i];
        if (!prev || !cur) continue;
        const y0 = priceToY(prev.originalData.price);
        const y1 = priceToY(cur.originalData.price);
        if (y0 === null || y1 === null) continue;
        ctx.strokeStyle = barColor(cur.originalData.yang);
        ctx.lineWidth = cur.originalData.yang ? 3 : 1.25;
        ctx.beginPath();
        ctx.moveTo(prev.x, y0 as number);
        ctx.lineTo(cur.x, y0 as number);
        ctx.lineTo(cur.x, y1 as number);
        ctx.stroke();
      }
    });
  }
}

export class KagiSeriesView implements ICustomSeriesPaneView<Time, KagiDatum, CustomSeriesOptions> {
  private readonly _renderer = new KagiRenderer();

  renderer(): ICustomSeriesPaneRenderer {
    return this._renderer;
  }

  update(data: PaneRendererCustomData<Time, KagiDatum>, _options: CustomSeriesOptions): void {
    this._renderer.update(data);
  }

  priceValueBuilder(plotRow: KagiDatum): number[] {
    return [plotRow.price];
  }

  isWhitespace(data: KagiDatum | CustomSeriesWhitespaceData<Time>): data is CustomSeriesWhitespaceData<Time> {
    return (data as KagiDatum).price === undefined;
  }

  defaultOptions(): CustomSeriesOptions {
    return { ...customSeriesDefaultOptions, color: upColor() };
  }
}

interface PnfDatum extends CustomData<Time> {
  dir: 1 | -1;
  low: number;
  high: number;
  box: number;
}

class PnfRenderer implements ICustomSeriesPaneRenderer {
  data: PaneRendererCustomData<Time, PnfDatum> | null = null;

  update(data: PaneRendererCustomData<Time, PnfDatum>): void {
    this.data = data;
  }

  draw(target: CanvasRenderingTarget2D, priceToY: PriceToCoordinateConverter): void {
    const data = this.data;
    const range = data?.visibleRange;
    if (!data || !range) return;
    const half = Math.max(3, Math.min(data.barSpacing * 0.35, 8));
    ctxOf(target, (ctx) => {
      ctx.lineWidth = 1.25;
      for (let i = range.from; i <= range.to; i++) {
        const bar = data.bars[i];
        if (!bar) continue;
        const d = bar.originalData;
        const up = d.dir > 0;
        ctx.strokeStyle = barColor(up);
        const start = d.low;
        const end = d.high;
        if (!(d.box > 0)) continue;
        // Walk each box in the column. X columns stack upward; O columns downward.
        const step = d.box;
        if (up) {
          for (let px = start; px < end - step * 0.25; px += step) {
            const y1 = priceToY(px);
            const y2 = priceToY(px + step);
            if (y1 === null || y2 === null) continue;
            ctx.beginPath();
            ctx.moveTo(bar.x - half, y1 as number);
            ctx.lineTo(bar.x + half, y2 as number);
            ctx.moveTo(bar.x + half, y1 as number);
            ctx.lineTo(bar.x - half, y2 as number);
            ctx.stroke();
          }
        } else {
          for (let px = start; px < end - step * 0.25 || px === start; px += step) {
            if (px >= end && px !== start) break;
            const top = Math.min(px + step, end);
            if (top <= px) break;
            const y1 = priceToY(px);
            const y2 = priceToY(top);
            if (y1 === null || y2 === null) continue;
            const cy = ((y1 as number) + (y2 as number)) / 2;
            const rx = half;
            const ry = Math.abs((y2 as number) - (y1 as number)) / 2;
            ctx.beginPath();
            ctx.ellipse(bar.x, cy, rx, Math.max(ry, 2), 0, 0, Math.PI * 2);
            ctx.stroke();
            if (px + step > end) break;
          }
        }
      }
    });
  }
}

export class PnfSeriesView implements ICustomSeriesPaneView<Time, PnfDatum, CustomSeriesOptions> {
  private readonly _renderer = new PnfRenderer();

  renderer(): ICustomSeriesPaneRenderer {
    return this._renderer;
  }

  update(data: PaneRendererCustomData<Time, PnfDatum>, _options: CustomSeriesOptions): void {
    this._renderer.update(data);
  }

  priceValueBuilder(plotRow: PnfDatum): number[] {
    const current = plotRow.dir > 0 ? plotRow.high : plotRow.low;
    return [plotRow.low, plotRow.high, current];
  }

  isWhitespace(data: PnfDatum | CustomSeriesWhitespaceData<Time>): data is CustomSeriesWhitespaceData<Time> {
    return (data as PnfDatum).box === undefined || (data as PnfDatum).high === undefined;
  }

  defaultOptions(): CustomSeriesOptions {
    return { ...customSeriesDefaultOptions, color: upColor() };
  }
}


export function priceSeriesThemeOptions(type: ChartTypeId): Record<string, unknown> {
  const up = upColor();
  const down = downColor();
  switch (type) {
    case 'hollow':
      return {
        ...candleSeriesOptions(),
        ...commonSeries(),
        upColor: 'rgba(0,0,0,0)',
        downColor: down,
        borderVisible: true,
        borderUpColor: up,
        borderDownColor: down,
        wickUpColor: up,
        wickDownColor: down,
      };
    case 'bars':
      return { ...commonSeries(), upColor: up, downColor: down, thinBars: false, openVisible: true };
    case 'line':
      return { ...commonSeries(), color: up, lineWidth: 2, lineType: LineType.Simple, pointMarkersVisible: false };
    case 'line-markers':
      return {
        ...commonSeries(),
        color: up,
        lineWidth: 2,
        lineType: LineType.Simple,
        pointMarkersVisible: true,
        pointMarkersRadius: 3,
      };
    case 'stepline':
      return { ...commonSeries(), color: up, lineWidth: 2, lineType: LineType.WithSteps, pointMarkersVisible: false };
    case 'area':
      return {
        ...commonSeries(),
        lineColor: up,
        topColor: withAlpha(up, 0.28),
        bottomColor: withAlpha(up, 0.02),
        lineWidth: 2,
        lineType: LineType.Simple,
      };
    case 'baseline':
      return {
        ...commonSeries(),
        topLineColor: up,
        bottomLineColor: down,
        topFillColor1: withAlpha(up, 0.28),
        topFillColor2: withAlpha(up, 0.05),
        bottomFillColor1: withAlpha(down, 0.28),
        bottomFillColor2: withAlpha(down, 0.05),
        baseValue: { type: 'price', price: 0 },
        lineWidth: 2,
      };
    case 'columns':
      return { ...commonSeries(), color: up };
    case 'hlc-area':
    case 'high-low':
    case 'kagi':
    case 'pnf':
      return { ...commonSeries(), color: up };
    case 'renko':
    case 'linebreak':
    case 'range':
      return {
        ...candleSeriesOptions(),
        ...commonSeries(),
        borderVisible: true,
        borderUpColor: up,
        borderDownColor: down,
        wickVisible: false,
      };
    default:
      return { ...candleSeriesOptions(), ...commonSeries() };
  }
}

export function applyPriceSeriesTheme(series: ISeriesApi<SeriesType>, type: ChartTypeId): void {
  series.applyOptions(priceSeriesThemeOptions(type) as never);
}

interface OhlcBar {
  o: number;
  h: number;
  l: number;
  c: number;
}

function barPrices(bar: unknown): OhlcBar | null {
  if (!bar || typeof bar !== 'object') return null;
  const row = bar as { open?: number; high?: number; low?: number; close?: number; value?: number };
  if (typeof row.open === 'number' && typeof row.close === 'number' && Number.isFinite(row.open) && Number.isFinite(row.close)) {
    const o = row.open;
    const c = row.close;
    const h = typeof row.high === 'number' && Number.isFinite(row.high) ? row.high : Math.max(o, c);
    const l = typeof row.low === 'number' && Number.isFinite(row.low) ? row.low : Math.min(o, c);
    return { o, h, l, c };
  }
  if (typeof row.close === 'number' && Number.isFinite(row.close) && typeof row.high === 'number' && typeof row.low === 'number') {
    const c = row.close;
    return { o: c, h: Number.isFinite(row.high) ? row.high : c, l: Number.isFinite(row.low) ? row.low : c, c };
  }
  if (typeof row.value === 'number' && Number.isFinite(row.value)) return { o: row.value, h: row.value, l: row.value, c: row.value };
  return null;
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Visible price range that keeps every body on screen and drops wick spikes. */
export function robustPriceBounds(bars: OhlcBar[]): { min: number; max: number } | null {
  if (!bars.length) return null;
  let bodyMin = Infinity;
  let bodyMax = -Infinity;
  const ranges: number[] = [];
  for (const bar of bars) {
    const top = Math.max(bar.o, bar.c);
    const bot = Math.min(bar.o, bar.c);
    if (top > bodyMax) bodyMax = top;
    if (bot < bodyMin) bodyMin = bot;
    const span = bar.h - bar.l;
    if (span > 0 && Number.isFinite(span)) ranges.push(span);
  }
  if (!Number.isFinite(bodyMin) || !Number.isFinite(bodyMax)) return null;
  const cap = 3 * median(ranges);
  const capHi = bodyMax + cap;
  const capLo = bodyMin - cap;
  let maxV = bodyMax;
  let minV = bodyMin;
  for (const bar of bars) {
    const hi = Math.min(bar.h, capHi);
    const lo = Math.max(bar.l, capLo);
    if (hi > maxV) maxV = hi;
    if (lo < minV) minV = lo;
  }
  if (bodyMax > maxV) maxV = bodyMax;
  if (bodyMin < minV) minV = bodyMin;
  let pad = (maxV - minV) * 0.08;
  if (!(pad > 0)) pad = Math.abs(bodyMax) * 0.02 || 1e-12;
  let lo = minV - pad;
  let hi = maxV + pad;
  if (lo <= 0 && minV > 0) lo = minV * 0.98;
  if (!(hi > lo)) hi = lo + pad;
  return { min: lo, max: hi };
}

function robustAutoscale(chart: IChartApi, series: ISeriesApi<SeriesType>): { priceRange: { minValue: number; maxValue: number } } | null {
  const data = series.data();
  if (!data.length) return null;
  const range = chart.timeScale().getVisibleLogicalRange();
  let from = 0;
  let to = data.length - 1;
  if (range) {
    from = Math.max(0, Math.floor(range.from));
    to = Math.min(data.length - 1, Math.ceil(range.to));
  }
  const bars: OhlcBar[] = [];
  for (let i = from; i <= to; i++) {
    const bar = barPrices(data[i]);
    if (bar) bars.push(bar);
  }
  const bounds = robustPriceBounds(bars);
  if (!bounds) return null;
  return { priceRange: { minValue: bounds.min, maxValue: bounds.max } };
}

function withRobustScale(chart: IChartApi, series: ISeriesApi<SeriesType>): ISeriesApi<SeriesType> {
  series.applyOptions({
    autoscaleInfoProvider: (base: () => AutoscaleInfo | null) => robustAutoscale(chart, series) ?? base(),
  } as never);
  return series;
}

export function createPriceSeries(chart: IChartApi, type: ChartTypeId): ISeriesApi<SeriesType> {
  const opts = priceSeriesThemeOptions(type);
  let series: ISeriesApi<SeriesType>;
  switch (type) {
    case 'hollow':
    case 'renko':
    case 'linebreak':
    case 'range':
    case 'candles':
    case 'heikin':
      series = chart.addSeries(CandlestickSeries, opts as never);
      break;
    case 'bars':
      series = chart.addSeries(BarSeries, opts as never);
      break;
    case 'line':
    case 'line-markers':
    case 'stepline':
      series = chart.addSeries(LineSeries, opts as never);
      break;
    case 'area':
      series = chart.addSeries(AreaSeries, opts as never);
      break;
    case 'baseline':
      series = chart.addSeries(BaselineSeries, opts as never);
      break;
    case 'columns':
      series = chart.addSeries(HistogramSeries, opts as never);
      break;
    case 'hlc-area':
      series = chart.addCustomSeries(new HlcAreaSeriesView(), opts as never);
      hlcSeries.add(series as object);
      break;
    case 'high-low':
      series = chart.addCustomSeries(new HighLowSeriesView(), opts as never);
      break;
    case 'kagi':
      series = chart.addCustomSeries(new KagiSeriesView(), opts as never);
      break;
    case 'pnf':
      series = chart.addCustomSeries(new PnfSeriesView(), opts as never);
      break;
    default:
      series = chart.addSeries(CandlestickSeries, opts as never);
  }
  return withRobustScale(chart, series);
}

/** Series that draw the HLC area: their data is stored with outlier wicks clamped (display only). */
const hlcSeries = new WeakSet<object>();

function isHlcRow(row: unknown): boolean {
  if (!row || typeof row !== 'object') return false;
  const r = row as { open?: unknown; high?: unknown; low?: unknown; close?: unknown };
  return r.open === undefined && typeof r.high === 'number' && typeof r.low === 'number' && typeof r.close === 'number';
}

export function writeSeriesData(series: ISeriesApi<SeriesType>, data: unknown[]): void {
  const rows = hlcSeries.has(series as object) && data.some(isHlcRow) ? clampHlcBand(data as HlcBandRow[]) : data;
  (series as ISeriesApi<'Line'>).setData(rows as never);
}

export function writeSeriesUpdate(series: ISeriesApi<SeriesType>, point: unknown): void {
  if (point == null) return;
  let next = point;
  if (hlcSeries.has(series as object) && isHlcRow(point)) {
    // Re-clamp the recent window so the updated bar uses the same neighbour reference.
    const prev = (series.data() as unknown[]).filter(isHlcRow) as HlcBandRow[];
    const time = (point as { time?: unknown }).time;
    const withoutSame = prev.filter((r) => (r as { time?: unknown }).time !== time);
    const windowRows = [...withoutSame.slice(-(HLC_CLAMP_WINDOW + 2)), point as HlcBandRow];
    const clamped = clampHlcBand(windowRows);
    next = { ...(point as object), high: clamped[clamped.length - 1]!.high, low: clamped[clamped.length - 1]!.low };
  }
  (series as ISeriesApi<'Line'>).update(next as never);
}

export function writeBaselinePrice(series: ISeriesApi<SeriesType>, price: number): void {
  (series as ISeriesApi<'Baseline'>).applyOptions({ baseValue: { type: 'price', price } });
}
