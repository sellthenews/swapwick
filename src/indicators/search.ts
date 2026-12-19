// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import { CATALOG_BY_KIND, INDICATOR_CATALOG, INDICATOR_PRESETS } from './types';
import type { IndicatorKind } from './types';

export type IndicatorBrowseId = 'trend' | 'momentum' | 'volatility' | 'volume' | 'bands' | 'swapwick';

export interface IndicatorSearchEntry {
  kind: IndicatorKind;
  presetId?: string;
  short: string;
  name: string;
  browse: IndicatorBrowseId;
  terms: string[];
}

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

/** Polish names and descriptions, so a Polish query finds the indicator too (matched without diacritics). */
const POLISH_TERMS: Partial<Record<IndicatorKind, string[]>> = {
  sma: ['prosta średnia krocząca', 'średnia krocząca', 'średnia', 'średnie kroczące'],
  ema: ['wykładnicza średnia krocząca', 'średnia krocząca', 'średnia', 'średnie kroczące'],
  wma: ['ważona średnia krocząca', 'średnia krocząca', 'średnia', 'średnie kroczące'],
  ribbon: ['wstęga średnich', 'wstęga', 'wstęgi', 'średnie kroczące'],
  ichimoku: ['chmura ichimoku', 'chmura'],
  supertrend: ['supertrend', 'trend'],
  pivots: ['punkty pivot', 'punkty zwrotne'],
  autoFib: ['zniesienia fibonacciego', 'fibonacci'],
  autoTrend: ['automatyczne linie trendu', 'linia trendu', 'trend'],
  aroon: ['aroon', 'trend'],
  adx: ['siła trendu', 'trend'],
  rsi: ['wskaźnik siły względnej', 'siła względna', 'oscylator'],
  stochRsi: ['stochastyczny rsi', 'oscylator'],
  macd: ['oscylator', 'zbieżność i rozbieżność średnich'],
  stoch: ['oscylator stochastyczny', 'stochastyk', 'oscylator'],
  momentum: ['momentum', 'pęd', 'oscylator'],
  roc: ['wskaźnik zmiany', 'tempo zmian', 'oscylator'],
  willr: ['williams', 'oscylator'],
  cci: ['oscylator'],
  chop: ['indeks konsolidacji', 'konsolidacja'],
  bb: ['wstęgi bollingera', 'wstęga bollingera', 'wstęgi', 'wstęga'],
  keltner: ['kanały keltnera', 'kanał keltnera', 'kanały', 'kanał'],
  donchian: ['kanały donchiana', 'kanał donchiana', 'kanały', 'kanał'],
  atr: ['średni zakres rzeczywisty', 'zmienność'],
  sar: ['paraboliczny sar', 'parabola'],
  volume: ['wolumen', 'obrót'],
  cumVol: ['wolumen skumulowany', 'wolumen', 'skumulowany'],
  cmf: ['przepływ pieniędzy chaikina', 'wolumen'],
  mfi: ['indeks przepływu pieniędzy', 'wolumen'],
  obv: ['wolumen równowagi', 'wolumen'],
  vwap: ['średnia cena ważona wolumenem', 'wolumen'],
  vwapAnchor: ['zakotwiczony vwap', 'vwap', 'wolumen'],
  vpvr: ['profil wolumenu', 'profil wolumenowy', 'wolumen'],
  vpfr: ['profil wolumenu', 'profil wolumenowy', 'wolumen'],
  cvd: ['skumulowana delta wolumenu', 'delta', 'wolumen'],
  swapwickCvd: ['skumulowana delta wolumenu', 'delta', 'wolumen'],
  footprint: ['wolumen'],
  maOf: ['średnia krocząca wskaźnika', 'średnia'],
};

/** Category names in English and Polish (the tabs above the list). */
const CATEGORY_TERMS: Record<IndicatorBrowseId, string[]> = {
  trend: ['trend', 'moving averages', 'średnie kroczące'],
  momentum: ['momentum', 'oscillators', 'oscylatory'],
  volatility: ['volatility', 'zmienność'],
  volume: ['volume', 'wolumen'],
  bands: ['bands', 'channels', 'bands & channels', 'wstęgi', 'kanały', 'wstęgi i kanały'],
  swapwick: ['swapwick'],
};

export function indicatorBrowseOf(kind: IndicatorKind): IndicatorBrowseId {
  if (BAND_KINDS.has(kind)) return 'bands';
  const group = CATALOG_BY_KIND[kind].group as string;
  return group === 'swapwick' ? 'swapwick' : (group as IndicatorBrowseId);
}

export function indicatorCatalogEntries(): IndicatorSearchEntry[] {
  const extra = (kind: IndicatorKind, browse: IndicatorBrowseId): string[] => [
    ...(EXTRA_TERMS[kind] ?? []),
    ...(POLISH_TERMS[kind] ?? []),
    ...CATEGORY_TERMS[browse],
  ];
  const base = INDICATOR_CATALOG.map((meta) => {
    const browse = indicatorBrowseOf(meta.kind);
    return {
      kind: meta.kind,
      short: meta.short,
      name: meta.name,
      browse,
      terms: [meta.name, meta.short, meta.kind, ...meta.aliases, ...extra(meta.kind, browse)],
    };
  });
  const presets = INDICATOR_PRESETS.map((preset) => {
    const browse = indicatorBrowseOf(preset.kind);
    return {
      kind: preset.kind,
      presetId: preset.id,
      short: preset.short,
      name: preset.name,
      browse,
      terms: [preset.name, preset.short, preset.id, preset.kind, ...(preset.aliases ?? []), ...extra(preset.kind, browse)],
    };
  });
  return [...base, ...presets];
}

/** Lowercase, drop diacritics (ś→s, ę→e, ł→l …) and collapse whitespace, so "Wstega" finds "wstęga". */
export function foldIndicatorText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'l')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Every query word must appear in one of the entry's terms. Words of 1–2 letters match the start of a word
 * (so "r" already narrows the list to RSI, Aroon, …, and "bb" still means Bollinger, not a "bb" inside a word).
 * Longer words match anywhere inside a term.
 */
export function indicatorEntryMatches(entry: Pick<IndicatorSearchEntry, 'terms'>, query: string): boolean {
  const q = foldIndicatorText(query);
  if (!q) return true;
  const terms = entry.terms.map(foldIndicatorText);
  const words = terms.flatMap((term) => term.split(/[^a-z0-9%+]+/).filter(Boolean));
  return q.split(' ').every((part) => {
    if (part.length <= 2) return words.some((word) => word.startsWith(part)) || terms.some((term) => term === part);
    return terms.some((term) => term.includes(part));
  });
}

export function indicatorSearchRank(entry: Pick<IndicatorSearchEntry, 'short' | 'name' | 'presetId'>, query: string): number {
  const q = foldIndicatorText(query);
  const short = foldIndicatorText(entry.short);
  const name = foldIndicatorText(entry.name);
  if (short === q || name === q) return entry.presetId ? 1 : 0;
  if (short.startsWith(q) || name.startsWith(q)) return entry.presetId ? 3 : 2;
  return entry.presetId ? 5 : 4;
}
