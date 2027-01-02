import { lookalikeWarning } from './issuers';
import { verifyToken } from './token-verification';
import { mergeXahauBadges, type PickerEntry } from './token-picker';
import { decodeXrplCurrency, type DexPairRef } from '../sources/ledger-tokens';

export type ChartWarning = 'frozen' | 'liquidity' | 'lookalike' | 'unverified';
type Asset = { currency: string; issuer?: string };
type BadgeMap = ReadonlyMap<string, { warning?: 'frozen' | 'liquidity' | 'lookalike'; unverified?: boolean }>;

export interface ChartBadgeContext {
  xahauBadges?: BadgeMap | null;
  xahauKnown?: (currency: string, issuer: string) => { warning?: 'frozen' | 'liquidity' | 'lookalike'; unverified?: boolean } | undefined;
  isFrozen?: (network: string, issuer: string) => boolean;
}

export function chartPairAssets(ref: DexPairRef | undefined, network: string): Asset[] {
  if (!ref || (network !== 'xrpl' && network !== 'xahau') || ref.networkId !== network) return [];
  const out: Asset[] = [];
  if (ref.baseIssuer) out.push({ currency: ref.base, issuer: ref.baseIssuer });
  if (ref.quoteIssuer) out.push({ currency: ref.quote, issuer: ref.quoteIssuer });
  return out;
}

/** Same warning rules as the Trade/Swap picker. Pure: reads the pair, never changes it. */
export function chartPairWarnings(ref: DexPairRef | undefined, network: string, name: string | undefined, ctx: ChartBadgeContext): ChartWarning[] {
  const assets = chartPairAssets(ref, network);
  const first: PickerEntry<Asset>[] = assets.map((a, index) => {
    if (network === 'xrpl') {
      const status = verifyToken({ currencyCode: a.currency, issuer: a.issuer, name: index === 0 && name ? name : undefined });
      return {
        asset: a,
        code: decodeXrplCurrency(a.currency),
        lookalike: status === 'impersonation' || lookalikeWarning(a.currency, a.issuer!),
      };
    }
    const tk = ctx.xahauKnown?.(a.currency, a.issuer!);
    return {
      asset: a,
      code: decodeXrplCurrency(a.currency),
      frozen: tk?.warning === 'frozen',
      lowLiquidity: tk?.warning === 'liquidity',
      lookalike: tk?.warning === 'lookalike',
      unverified: Boolean(tk?.unverified),
    };
  });
  const entries = network === 'xahau' && ctx.xahauBadges ? mergeXahauBadges(first, ctx.xahauBadges, decodeXrplCurrency) : first;
  const set = new Set<ChartWarning>();
  for (const e of entries) {
    if (e.frozen || ctx.isFrozen?.(network, e.asset.issuer!)) set.add('frozen');
    if (e.lowLiquidity) set.add('liquidity');
    if (e.lookalike) set.add('lookalike');
    else if (e.unverified) set.add('unverified');
  }
  return (['frozen', 'liquidity', 'lookalike', 'unverified'] as ChartWarning[]).filter((w) => set.has(w));
}


/** Append or update only the badge container inside an existing row. The row itself stays in place. */
export function applyChartBadgeHtml(row: HTMLElement, html: string): void {
  const existing = row.querySelector<HTMLElement>('.sym-warn-badges');
  if (!html) {
    if (existing) {
      existing.remove();
      row.querySelector<HTMLElement>('.sym-label')?.classList.remove('has-warn-badges');
    }
    return;
  }
  if (existing) {
    if (existing.innerHTML !== html) existing.innerHTML = html;
    return;
  }
  const label = row.querySelector<HTMLElement>('.sym-label');
  if (!label) return;
  const holder = row.ownerDocument.createElement('span');
  holder.className = 'sym-warn-badges';
  holder.innerHTML = html;
  label.appendChild(holder);
  label.classList.add('has-warn-badges');
}
