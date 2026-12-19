// Fetch the top XRPL tokens by AMM TVL and write public/amm-rank.json.
// GitHub Actions runs this. The Worker cannot reach api.xrpl.to.
// Each ranked token also gets feePct (and live ammXrp) from amm_info, so the Pule AMM list
// can render liquidity and fee straight from the snapshot without client-side amm_info calls.

import { readFile, writeFile } from 'node:fs/promises';

const SOURCE = 'https://api.xrpl.to/v1/tokens?sort=tvl&limit=100&sortType=desc';
const OUT = 'public/amm-rank.json';
const NODES = ['https://xrplcluster.com/', 'https://s1.ripple.com:51234/', 'https://s2.ripple.com:51234/', 'https://xrpl.ws/', 'https://honeycluster.io/'];
const CONCURRENCY = 8;
const RPC_TIMEOUT_MS = 6000;

/** Standard 3-char codes stay as they are; longer codes (RLUSD, CRYPTO, ...) go as 40-char hex. */
function rpcCurrency(code) {
  if (/^[0-9A-Fa-f]{40}$/.test(code)) return code.toUpperCase();
  if (/^[A-Za-z0-9]{3}$/.test(code)) return code.toUpperCase();
  const bytes = new TextEncoder().encode(code);
  if (!bytes.length || bytes.length > 20) return code;
  return (Buffer.from(bytes).toString('hex') + '00'.repeat(20 - bytes.length)).toUpperCase();
}

async function ammInfo(token) {
  const body = JSON.stringify({
    method: 'amm_info',
    params: [{ asset: { currency: rpcCurrency(token.currency), issuer: token.issuer }, asset2: { currency: 'XRP' }, ledger_index: 'validated' }],
  });
  for (const node of NODES) {
    try {
      const res = await fetch(node, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body,
        signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
      });
      if (!res.ok) continue;
      const json = await res.json();
      const result = json && json.result;
      if (!result || result.error || !result.amm) {
        // A definitive "no such pool" answer is not retried on other nodes.
        if (result && (result.error === 'actNotFound' || result.error === 'entryNotFound')) return null;
        continue;
      }
      const amm = result.amm;
      const xrpSide = [amm.amount, amm.amount2].find((v) => typeof v === 'string');
      const drops = xrpSide !== undefined ? Number(xrpSide) : NaN;
      const fee = Number(amm.trading_fee);
      return {
        feePct: Number.isFinite(fee) && fee >= 0 ? fee / 1000 : null,
        ammXrp: Number.isFinite(drops) && drops > 0 ? (drops / 1e6) * 2 : null,
      };
    } catch {
      /* try the next node */
    }
  }
  return null;
}

async function mapLimit(items, limit, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i], i);
    }
  });
  await Promise.all(workers);
}

async function previousFees() {
  try {
    const prev = JSON.parse(await readFile(OUT, 'utf8'));
    const map = new Map();
    for (const row of Array.isArray(prev.tokens) ? prev.tokens : []) {
      if (row && typeof row.feePct === 'number' && Number.isFinite(row.feePct)) map.set(`${String(row.currency).toUpperCase()}.${row.issuer}`, row.feePct);
    }
    return map;
  } catch {
    return new Map();
  }
}

const res = await fetch(SOURCE, {
  headers: {
    Accept: 'application/json',
    'User-Agent': 'Swapwick/1.0 (+https://swapwick.com)',
  },
});
if (!res.ok) {
  console.error(`api.xrpl.to HTTP ${res.status}`);
  process.exit(1);
}
const body = await res.json();
const rows = Array.isArray(body.tokens) ? body.tokens : [];
const tokens = [];
for (const row of rows) {
  const currency = String(row.currency ?? '');
  const issuer = String(row.issuer ?? '');
  const ammXrp = Number(row.tvl);
  const volumeXrp = Number(row.vol24hxrp);
  if (!currency || !/^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(issuer) || !(ammXrp > 0)) continue;
  tokens.push({ currency, issuer, ammXrp, volumeXrp: Number.isFinite(volumeXrp) && volumeXrp > 0 ? volumeXrp : 0 });
}
tokens.sort((a, b) => b.ammXrp - a.ammXrp);
if (tokens.length < 5) {
  console.error(`only ${tokens.length} ranked tokens`);
  process.exit(1);
}

const prev = await previousFees();
let live = 0;
let kept = 0;
await mapLimit(tokens, CONCURRENCY, async (token) => {
  const info = await ammInfo(token);
  if (info && info.feePct != null) {
    token.feePct = Math.round(info.feePct * 1000) / 1000;
    if (info.ammXrp != null) token.ammXrp = info.ammXrp;
    live++;
    return;
  }
  const old = prev.get(`${token.currency.toUpperCase()}.${token.issuer}`);
  if (old !== undefined) {
    token.feePct = old;
    kept++;
  }
});
tokens.sort((a, b) => b.ammXrp - a.ammXrp);

const file = { updatedAt: new Date().toISOString(), tokens };
await writeFile(OUT, `${JSON.stringify(file)}\n`);
const withFee = tokens.filter((t) => typeof t.feePct === 'number').length;
console.log(`wrote ${tokens.length} tokens, feePct live ${live}, kept from previous ${kept}, with feePct ${withFee}/${tokens.length}, top ${tokens.slice(0, 5).map((row) => `${row.currency.slice(0, 8)}:${Math.round(row.ammXrp)}`).join(', ')}`);
