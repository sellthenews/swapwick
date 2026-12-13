// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/** Above this ask/bid ratio the book mid says little about what the token sells for. */
export const WIDE_SPREAD = 1.1;

/**
 * The price one token is marked at. A tight book: the mid. A wide book: the AMM price, kept between bid and ask;
 * with no AMM, the bid (what a sale gets). One side only: that side.
 */
export function markFromTouch(touch: { bid: number | null; ask: number | null }, amm: number | null): number | null {
  const { bid, ask } = touch;
  let px: number | null;
  if (bid != null && ask != null) {
    if (ask / bid <= WIDE_SPREAD) px = (bid + ask) / 2;
    else if (amm != null && amm > 0 && Number.isFinite(amm)) px = Math.min(ask, Math.max(bid, amm));
    else px = bid;
  } else {
    px = bid ?? ask;
  }
  return px != null && Number.isFinite(px) && px > 0 ? px : null;
}

export function isWideBook(touch: { bid: number | null; ask: number | null }): boolean {
  return touch.bid != null && touch.ask != null && touch.ask / touch.bid > WIDE_SPREAD;
}
