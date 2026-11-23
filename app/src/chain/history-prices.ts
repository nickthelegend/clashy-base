// Price history recorded by the Clashy relay from the signed Pyth Pro prices posted on Base (the relay's Pyth-on-Base
// tape): one sample a minute, served read-only at GET /history. Nothing is backfilled or interpolated: before the
// relay's first sample there is no history, and the app says so.
import { useEffect, useState } from 'react';
import { COIN_SYMBOLS, NET } from './client';

export type PriceRange = '1h' | '24h' | '7d';
/** t: unix seconds; p: USD price per symbol (BTC, ETH, NVDA, AAPL…, as in HISTORY_SYMS). */
export type PricePoint = { t: number; p: Record<string, number> };
export type PriceHistory = {
  range: PriceRange;
  points: PricePoint[];
  /** The oldest sample the relay still keeps (unix seconds), across all ranges; null when there is none. */
  first: number | null;
  /** Seconds between samples. */
  every: number;
};

export async function readPriceHistory(range: PriceRange): Promise<PriceHistory> {
  const r = await fetch(`${NET.sponsor}/history?range=${range}`).catch((e: Error) => {
    throw new Error(`Price history: the relay at ${NET.sponsor} is unreachable (${e.message})`);
  });
  const j = (await r.json().catch(() => null)) as (Partial<PriceHistory> & { error?: string }) | null;
  if (r.status === 404) throw new Error('Price history: this relay has no /history yet. Restart packages/relay.');
  if (!r.ok) throw new Error(j?.error ?? `Price history: the relay answered HTTP ${r.status}`);
  if (!j || !Array.isArray(j.points)) throw new Error('Price history: the relay sent an unreadable answer');
  const points = j.points.filter((x): x is PricePoint => typeof x?.t === 'number' && !!x.p && typeof x.p === 'object');
  return { range, points, first: typeof j.first === 'number' ? j.first : null, every: typeof j.every === 'number' ? j.every : 60 };
}

/** The symbols the relay records: the arena's coins (client.ts), sampled from its Pyth-on-Base tape. */
export const HISTORY_SYMS: readonly string[] = COIN_SYMBOLS;
/** The recorded symbol for a market symbol: NVDAc → NVDA, BTC-PERP → BTC, cbBTC → BTC, WETH → ETH; null when the
 *  relay doesn't record it. */
export function historySym(sym: string): string | null {
  const raw = sym.replace(/-PERP$/i, '');
  const known = (s: string) => HISTORY_SYMS.includes(s);
  const s = raw.toUpperCase();
  if (known(s)) return s;
  // a Coinbase tokenized share (NVDAc: its ticker ends in a lowercase c), and the Base tokens for BTC and ETH
  const base = /[A-Z]c$/.test(raw) ? raw.slice(0, -1) : raw === 'cbBTC' ? 'BTC' : s === 'WETH' ? 'ETH' : s;
  return known(base) ? base : null;
}

/** The relay's history for one range; refetched every minute (one new sample a minute) and reset on a range change. */
export function usePriceHistory(range: PriceRange | null) {
  const [s, setS] = useState<{ range: PriceRange | null; data?: PriceHistory; error?: string }>({ range });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!range) return;
    let alive = true;
    setS((p) => (p.range === range ? p : { range }));
    const run = () => readPriceHistory(range)
      .then((data) => alive && setS({ range, data }))
      .catch((e: Error) => alive && setS((p) => ({ range, data: p.range === range ? p.data : undefined, error: e.message })));
    run();
    const h = setInterval(run, 60_000);
    return () => { alive = false; clearInterval(h); };
  }, [range, n]);
  return { ...(s.range === range ? s : { range }), reload: () => setN((x) => x + 1) };
}
