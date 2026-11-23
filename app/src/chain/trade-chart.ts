// The candles behind one trade, over the time it was open (with a little before and after).
//   Crypto with a Coinbase Exchange market (Veranta perps and spot coins alike): Coinbase Exchange's own candles, its
//   real trade prices. Veranta marks crypto with Pyth's oracle price, which the biggest exchanges' books track closely.
//   Everything else on Base (the Coinbase tokenized stocks, trending Base tokens, stock perps): GeckoTerminal's USD
//   candles for the token's busiest Base pool.
//   The chart always names the source it drew. A market with neither has no candles on Base, and says so.
// Reads go through the Clashy relay's shared cache (/mkt/…), so every player shares one stream of reads. A window with
// no candles says so; nothing is filled in or smoothed.
import { useEffect, useState } from 'react';
import { BOOK_VENUE, coinbaseCandles, geckoCandles, stockToken, topPool, type Candle } from './venues';
import type { Market } from './practice';

export type ChartTf = '1m' | '5m' | '15m' | '1h' | '4h' | '6h' | '1d';
export const CHART_TF_MS: Record<ChartTf, number> = { '1m': 60_000, '5m': 300_000, '15m': 900_000, '1h': 3_600_000, '4h': 14_400_000, '6h': 21_600_000, '1d': 86_400_000 };
/** The steps a window picks from (6h is only what Coinbase draws in place of 4h, which it doesn't have). */
const TFS: ChartTf[] = ['1m', '5m', '15m', '1h', '4h', '1d'];
const MINUTE = 60_000;

/** The span to draw: the trade takes about 60% of it, on candles small enough to see the moves (at most ~90). */
export function tradeWindow(openedAt: number, closedAt: number | undefined, now = Date.now()) {
  const end = Math.min(now, closedAt ?? now);
  const held = Math.max(MINUTE, end - openedAt);
  const tf = TFS.find((t) => (held * 1.7) / CHART_TF_MS[t] <= 90) ?? '1d';
  const step = CHART_TF_MS[tf];
  const pad = Math.max(held * 0.35, 6 * step);
  const from = Math.floor((openedAt - pad) / step) * step;
  // the end rounds to the minute so polls repeat the relay's cache key
  const to = Math.min(Math.ceil(now / MINUTE) * MINUTE, Math.ceil((end + pad) / MINUTE) * MINUTE);
  return { tf, from, to, n: Math.min(200, Math.ceil((to - from) / step) + 1) };
}

export type TradeCandles = { candles: Candle[]; tf: ChartTf; from: number; to: number; source: string };

class ChartError extends Error {}
const clean = (ks: Candle[], from: number, to: number) =>
  ks.filter((k) => [k.o, k.h, k.l, k.c].every((x) => Number.isFinite(x) && x > 0) && k.t >= from - 1 && k.t <= to).sort((a, b) => a.t - b.t);
const say = (e: unknown, what: string) => {
  const s = (e as { status?: number }).status;
  if (s === 429) return new ChartError(`${what} is rate limiting reads. Try again in a minute.`);
  if (s === 404) return new ChartError(`${what} has no chart for this market.`);
  return e instanceof Error ? e : new ChartError(String(e));
};
const GECKO_TF: Record<ChartTf, [string, number]> = { '1m': ['minute', 1], '5m': ['minute', 5], '15m': ['minute', 15], '1h': ['hour', 1], '4h': ['hour', 4], '6h': ['hour', 4], '1d': ['day', 1] };
/** Coinbase Exchange has no 4h candles: a 4h window draws on its 6h candles. */
const CB_TF: Record<ChartTf, ChartTf> = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1h', '4h': '6h', '6h': '6h', '1d': '1d' };

export async function loadTradeCandles(m: Market, openedAt: number, closedAt?: number): Promise<TradeCandles> {
  const w = tradeWindow(openedAt, closedAt);
  const { from, to } = w;
  if (m.cb) {
    const tf = CB_TF[w.tf];
    const ks = await coinbaseCandles(`${m.cb}-USD`, CHART_TF_MS[tf] / 1000, from, to).catch((e) => { throw say(e, `${BOOK_VENUE.name} candles`); });
    return { candles: clean(ks, from, to), tf, from, to, source: `${BOOK_VENUE.name}'s own ${tf} candles` };
  }
  const token = m.token ?? (m.kind === 'perp' && m.venueSym ? stockToken(m.venueSym) : undefined);
  if (!token) throw new ChartError(`No candles for ${m.venueSym ?? m.symbol} on Base yet.`);
  const pool = await topPool(token).catch((e) => { throw say(e, 'GeckoTerminal'); });
  const [unit, agg] = GECKO_TF[w.tf];
  const ks = await geckoCandles(pool.pool, token, unit, agg, w.n, to).catch((e) => { throw say(e, 'GeckoTerminal'); });
  return { candles: clean(ks, from, to), tf: w.tf, from, to, source: `${w.tf} candles · ${pool.name}${pool.dex ? ` on ${pool.dex}` : ''} · GeckoTerminal` };
}

/** The trade's candles; an open trade's chart refreshes every 30 s so its last candle stays live. */
export function useTradeCandles(m: Market | null | undefined, openedAt: number | undefined, closedAt: number | undefined) {
  const [s, setS] = useState<{ data?: TradeCandles; error?: string }>({});
  const [n, setN] = useState(0);
  const key = m ? `${m.id}|${openedAt}|${closedAt}` : '';
  useEffect(() => {
    if (!m || !openedAt) return;
    let alive = true;
    setS({});
    const run = () => loadTradeCandles(m, openedAt, closedAt)
      .then((data) => alive && setS({ data }))
      .catch((e: Error) => alive && setS((p) => ({ data: p.data, error: `${e.message} The chart couldn't load.` })));
    run();
    const h = closedAt ? undefined : setInterval(run, 30_000);
    return () => { alive = false; if (h) clearInterval(h); };
  }, [key, n]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...s, reload: () => setN((x) => x + 1) };
}
