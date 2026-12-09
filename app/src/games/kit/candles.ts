// Real past candles for the replay games (Nov 21): the last few hours of 1-minute or 5-minute candles of a market, so
// an instant game can show a stretch of real history and ask what came next. Coinbase Exchange's candles for the coins
// it lists in USD; for the Coinbase tokenized stocks on Base, GeckoTerminal's candles of the stock's busiest Base pool.
// Nothing is made up: a market whose candles don't load (or that has none on Base) is skipped, and the game says so.
import { useEffect, useState } from 'react';
import { coinbaseCandles, coinbaseProducts, geckoCandles, stockToken, topPool } from '@/chain/venues';
import { POOLS } from '../feed';
import { sample } from '../odds';

export type GCandle = { t: number; o: number; h: number; l: number; c: number };
export type CandleTf = '1m' | '5m';
const TF_MS: Record<CandleTf, number> = { '1m': 60_000, '5m': 300_000 };
/** Stock, index, commodity and FX tickers: on Coinbase the same letters can name a different coin. */
const NOT_COIN = new Set<string>([...POOLS.stocks, ...POOLS.indexes, ...POOLS.commodities, ...POOLS.fx]);

const cache = new Map<string, { at: number; p: Promise<GCandle[]> }>();
/** The last `n` closed candles of `sym`, oldest first. Throws a readable error when there are none on Base. */
export function loadGameCandles(sym: string, tf: CandleTf, n = 120): Promise<GCandle[]> {
  const key = `${sym}:${tf}:${n}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.p;
  const p = (async () => {
    let out: GCandle[] = [];
    const now = Date.now();
    const token = stockToken(sym);
    if (!NOT_COIN.has(sym) && (await coinbaseProducts()).has(sym)) {
      // Coinbase sends at most 300 a read
      out = await coinbaseCandles(`${sym}-USD`, TF_MS[tf] / 1000, now - Math.min(300, n + 1) * TF_MS[tf], now);
    } else if (token) {
      const pool = await topPool(token);
      out = await geckoCandles(pool.pool, token, 'minute', tf === '1m' ? 1 : 5, n + 1);
    } else {
      throw new Error(`No ${tf} candles for ${sym} on Base right now.`);
    }
    out.sort((a, b) => a.t - b.t);
    // the last candle is still open: drop it, so every candle shown is final
    const closed = out.filter((k) => k.t + TF_MS[tf] <= Date.now());
    if (closed.length < 20) throw new Error(`Not enough ${tf} candles for ${sym} right now.`);
    return closed.slice(-n);
  })();
  cache.set(key, { at: Date.now(), p });
  p.catch(() => cache.delete(key));
  return p;
}

/** A stretch of history: `show` candles you see, then `hide` candles that decide the answer. */
export type Window = { sym: string; tf: CandleTf; seen: GCandle[]; hidden: GCandle[] };
/** A random window of real history inside the last `n` candles. */
export function pickWindow(sym: string, tf: CandleTf, all: GCandle[], show: number, hide: number): Window | null {
  if (all.length < show + hide) return null;
  const start = Math.floor(Math.random() * (all.length - show - hide + 1));
  return { sym, tf, seen: all.slice(start, start + show), hidden: all.slice(start + show, start + show + hide) };
}

/** Candles for several markets at once (the ones that load); `need` is how many must load for the game to start. */
export function useGameCandles(syms: readonly string[] | null, tf: CandleTf, n = 120, need = 1) {
  const [state, set] = useState<{ data: Record<string, GCandle[]> | null; error?: string }>({ data: null });
  const [k, setK] = useState(0);
  const key = syms?.join(',') ?? '';
  useEffect(() => {
    if (!syms?.length) return;
    let alive = true;
    set({ data: null });
    Promise.allSettled(syms.map((s) => loadGameCandles(s, tf, n))).then((rs) => {
      if (!alive) return;
      const data: Record<string, GCandle[]> = {};
      rs.forEach((r, i) => { if (r.status === 'fulfilled') data[syms[i]!] = r.value; });
      const firstErr = rs.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (Object.keys(data).length >= need) set({ data });
      else set({ data: null, error: `${(firstErr?.reason as Error | undefined)?.message ?? 'No candles came back.'} The past prices couldn't load.` });
    });
    return () => { alive = false; };
  }, [key, tf, n, need, k]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, retry: () => setK((x) => x + 1) };
}

/** `k` random symbols from a pool, for a candle game that needs a few markets. */
/** Stocks, indexes, commodities and FX have candles only as a Coinbase stock token on Base; coins have Coinbase's. */
export const hasCandles = (sym: string) => !NOT_COIN.has(sym) || !!stockToken(sym);
export const candleSyms = (pool: readonly string[], k: number) => { const ok = pool.filter(hasCandles); return sample(ok, Math.min(k, ok.length)); };
/** A candle's time as "2:41 PM". */
export const candleTime = (t: number) => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
