// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Trade / Swap token picker: ordering and search over every token of the current ledger.
 * Pure helpers (no DOM) so unit tests can check pinning, LP exclusion and search.
 */

export interface PickerAsset {
  currency: string;
  issuer?: string;
}

export interface PickerEntry<A extends PickerAsset = PickerAsset> {
  asset: A;
  /** Decoded ticker, e.g. RLUSD. */
  code: string;
  name?: string | null;
  native?: boolean;
  held?: boolean;
  pinned?: boolean;
  frozen?: boolean;
  lowLiquidity?: boolean;
  lookalike?: boolean;
  unverified?: boolean;
}

export function pickerKey(a: PickerAsset, decode: (c: string) => string): string {
  return a.issuer ? `${decode(a.currency).toUpperCase()}.${a.issuer}` : decode(a.currency).toUpperCase();
}

/**
 * Order: native (XRP / XAH) first, then the account's own tokens, then pinned tokens (RLUSD on XRPL),
 * then every other token in the order the network list gives (largest first). Duplicates removed.
 */
export function orderPickerEntries<A extends PickerAsset>(
  entries: ReadonlyArray<PickerEntry<A>>,
  decode: (c: string) => string,
): PickerEntry<A>[] {
  const seen = new Map<string, PickerEntry<A>>();
  const groups: PickerEntry<A>[][] = [[], [], [], []];
  for (const e of entries) {
    const key = e.native ? 'native' : pickerKey(e.asset, decode);
    const first = seen.get(key);
    if (first) {
      // Keep the first position (held, current pair, curated), but carry over every warning.
      if (e.frozen) first.frozen = true;
      if (e.lowLiquidity) first.lowLiquidity = true;
      if (e.lookalike) first.lookalike = true;
      if (e.unverified) first.unverified = true;
      if (!first.name && e.name) first.name = e.name;
      continue;
    }
    const kept = { ...e };
    seen.set(key, kept);
    const g = e.native ? 0 : e.held ? 1 : e.pinned ? 2 : 3;
    groups[g]!.push(kept);
  }
  return groups.flat();
}

/**
 * Add Xahau warning badges onto existing picker rows. Rows, their order and every other
 * field stay exactly as they were; a badge already present is never removed.
 */
export function mergeXahauBadges<A extends PickerAsset>(
  entries: ReadonlyArray<PickerEntry<A>>,
  badges: ReadonlyMap<string, { warning?: 'frozen' | 'liquidity' | 'lookalike'; unverified?: boolean }>,
  decode: (c: string) => string,
): PickerEntry<A>[] {
  return entries.map((e) => {
    if (e.native || !e.asset.issuer) return e;
    const b = badges.get(pickerKey(e.asset, decode));
    if (!b) return e;
    const next = { ...e };
    if (b.warning === 'frozen') next.frozen = true;
    if (b.warning === 'liquidity') next.lowLiquidity = true;
    if (b.warning === 'lookalike') next.lookalike = true;
    if (b.unverified) next.unverified = true;
    return next;
  });
}

function fold(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

/** Search by ticker, name, issuer or a pasted "currency.issuer" / "issuer" address. Empty query keeps the order. */
export function filterPickerEntries<A extends PickerAsset>(
  entries: ReadonlyArray<PickerEntry<A>>,
  query: string,
): PickerEntry<A>[] {
  const raw = query.trim();
  if (!raw) return [...entries];
  const dot = raw.indexOf('.');
  if (dot > 0 && /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(raw.slice(dot + 1))) {
    const cur = fold(raw.slice(0, dot));
    const iss = raw.slice(dot + 1);
    return entries.filter((e) => e.asset.issuer === iss && (fold(e.code) === cur || fold(e.asset.currency) === cur));
  }
  if (/^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(raw)) return entries.filter((e) => e.asset.issuer === raw);
  const q = fold(raw);
  const starts: PickerEntry<A>[] = [];
  const contains: PickerEntry<A>[] = [];
  for (const e of entries) {
    const code = fold(e.code);
    const name = fold(e.name ?? '');
    if (code.startsWith(q) || name.startsWith(q)) starts.push(e);
    else if (code.includes(q) || name.includes(q) || (e.asset.issuer ?? '').toLowerCase().includes(q)) contains.push(e);
  }
  return [...starts, ...contains];
}

/** A token pasted as currency.issuer that is not in the list can still be picked. */
export function pastedPickerAsset(query: string): PickerAsset | null {
  const raw = query.trim();
  const dot = raw.indexOf('.');
  if (dot <= 0) return null;
  const currency = raw.slice(0, dot);
  const issuer = raw.slice(dot + 1);
  if (!/^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(issuer)) return null;
  if (!/^[A-Za-z0-9]{3}$/.test(currency) && !/^[0-9A-Fa-f]{40}$/.test(currency)) return null;
  return { currency, issuer };
}
