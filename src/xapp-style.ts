// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/**
 * Optional Xaman colour styles inside the xApp only.
 * Default: Swapwick's own theme, unchanged. If the user picks "Xaman" in Settings,
 * the xApp follows the xAppStyle query parameter (LIGHT, DARK, MOONLIGHT, ROYAL).
 * The choice is stored under opencharts:xapp-style, which the xApp user store mirrors
 * like the other settings.
 */

export const XAPP_STYLE_KEY = 'opencharts:xapp-style';
export const XAMAN_STYLES = ['light', 'dark', 'moonlight', 'royal'] as const;
export type XamanStyle = (typeof XAMAN_STYLES)[number];
export type StyleChoice = 'swapwick' | 'xaman';

export function parseXamanStyle(raw: string | null | undefined): XamanStyle {
  const v = String(raw ?? '').trim().toLowerCase();
  return (XAMAN_STYLES as readonly string[]).includes(v) ? (v as XamanStyle) : 'light';
}

export function parseChoice(raw: unknown): StyleChoice {
  return raw === 'xaman' ? 'xaman' : 'swapwick';
}

/** The style to apply, or null for Swapwick's own theme. Outside the xApp always null. */
export function resolveStyle(inXapp: boolean, choice: StyleChoice, param: string | null | undefined): XamanStyle | null {
  if (!inXapp || choice !== 'xaman') return null;
  return parseXamanStyle(param);
}

export const XAPP_STYLE_EVENT = 'opencharts:xapp-style';

/**
 * Apply the stored colour choice to <html> right away. Called before the chart is created,
 * so the chart reads the Xaman style colours instead of the default dark ones.
 */
export function applyStoredXappStyle(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (!root.classList.contains('xapp')) return;
  let choice: StyleChoice = 'swapwick';
  try {
    choice = parseChoice(localStorage.getItem(XAPP_STYLE_KEY));
  } catch {
    /* private mode */
  }
  const style = resolveStyle(true, choice, new URLSearchParams(location.search).get('xAppStyle'));
  if (style) root.dataset.xappStyle = style;
  else delete root.dataset.xappStyle;
}
