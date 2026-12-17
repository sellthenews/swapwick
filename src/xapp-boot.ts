// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

import './xapp-style.css';
import { applyStoredXappStyle } from './xapp-style';
import { initLang } from './i18n';
import { initDexPanel } from './dex/panel';
import { currentDexNetwork, defaultPairFor } from './sources/dex';
import { saveDexNetworkId } from './sources/dex-networks';
import type { LedgerId } from './dex/tx';

/** Paint the trade form before the chart bundle finishes downloading. */
export function startXappTrade(): void {
  applyStoredXappStyle();
  initLang();
  try { localStorage.setItem('opencharts:dex-tab', 'trade'); } catch { /* ignore */ }
  const root = document.querySelector<HTMLElement>('#dex-panel');
  if (!root || (root as HTMLElement & { __dexApi?: unknown }).__dexApi) return;
  const api = initDexPanel(root, {
    onNetwork(id: LedgerId) {
      saveDexNetworkId(id);
      const ref = defaultPairFor(id);
      if (ref) api.setPair('dex', ref.id);
    },
  });
  api.setVisible(true);
  const ref = defaultPairFor(currentDexNetwork().id);
  if (ref) api.setPair('dex', ref.id);
}
