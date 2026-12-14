// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Starred (favourite) pairs. One list for the token column and the symbol search.
 * A pair starred from search may not be in the token list, so its ref is kept too.
 */

import type { DexPairRef } from './sources/ledger-tokens';

const WATCH_KEY = 'opencharts:watchlists';
const STAR_KEY = 'opencharts:starred-pairs';
const STAR_REFS_KEY = 'opencharts:starred-pair-refs';
export const STARS_CHANGED_EVENT = 'opencharts:stars-changed';

function watchlistPairIds(): string[] {
  try {
    const raw = localStorage.getItem(WATCH_KEY);
    if (!raw) return [];
    const state = JSON.parse(raw) as { lists?: { items?: { pairId?: string }[]; sections?: { items?: { pairId?: string }[] }[] }[] };
    const ids: string[] = [];
    for (const list of state.lists ?? []) {
      for (const item of list.items ?? []) if (item.pairId) ids.push(item.pairId);
      for (const section of list.sections ?? []) for (const item of section.items ?? []) if (item.pairId) ids.push(item.pairId);
    }
    return [...new Set(ids)];
  } catch {
    return [];
  }
}

export function loadStarredPairs(): string[] {
  try {
    const raw = localStorage.getItem(STAR_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) return parsed.filter((id): id is string => typeof id === 'string');
    }
  } catch {
    /* migrate below */
  }
  const migrated = watchlistPairIds();
  try {
    localStorage.setItem(STAR_KEY, JSON.stringify(migrated));
  } catch {
    /* private mode */
  }
  return migrated;
}

export function saveStarredPairs(ids: string[]): void {
  try {
    localStorage.setItem(STAR_KEY, JSON.stringify(ids));
  } catch {
    /* private mode */
  }
}

function loadRefs(): Record<string, DexPairRef> {
  try {
    const raw = localStorage.getItem(STAR_REFS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, DexPairRef>) : {};
  } catch {
    return {};
  }
}

function saveRefs(refs: Record<string, DexPairRef>): void {
  try {
    localStorage.setItem(STAR_REFS_KEY, JSON.stringify(refs));
  } catch {
    /* private mode */
  }
}

/** The saved ref of a starred pair, for rows that are not in the loaded token list. */
export function starredPairRef(id: string): DexPairRef | undefined {
  const ref = loadRefs()[id];
  return ref && ref.id === id && typeof ref.networkId === 'string' && typeof ref.base === 'string' ? ref : undefined;
}

export function isStarredPair(id: string): boolean {
  return loadStarredPairs().includes(id);
}

/** Star or unstar a pair. Returns true when the pair is starred afterwards. */
export function toggleStarredPair(id: string, ref?: DexPairRef): boolean {
  const ids = loadStarredPairs();
  const on = !ids.includes(id);
  const next = on ? [id, ...ids] : ids.filter((star) => star !== id);
  saveStarredPairs(next);
  const refs = loadRefs();
  if (on && ref) refs[id] = ref;
  else if (!on) delete refs[id];
  saveRefs(refs);
  try {
    document.dispatchEvent(new CustomEvent(STARS_CHANGED_EVENT, { detail: next }));
  } catch {
    /* no DOM (unit tests) */
  }
  return on;
}
