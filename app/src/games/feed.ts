// Live prices for the games (Nov 24, Base). One poll every 1.5 s reads the signed Pyth Pro prices posted on Base (the
// Clashy relay decodes them from Base blocks, about every 0.4 s: BTC, ETH, US stocks, the euro and whatever else apps
// post there) and Coinbase Exchange's public 24 h stats (the last trade and the 24 h open of every USD market), through
// the relay's cache. Every few seconds it also reads the Coinbase tokenized stocks' busiest Base pools on GeckoTerminal,
// for the stocks Pyth on Base doesn't cover and for their 24 h change. Every game screen shares that one stream, and
// each market keeps the last 20 minutes of ticks so a chart starts full.
//
// Pyth on Base leads where it has a fresh price; Coinbase Exchange then prices crypto; GeckoTerminal the tokenized
// stocks, and DexScreener's deepest pool any Veranta-listed coin that none of those price (CASHCAT). Nothing here fills in a price it didn't receive: a market that stops answering goes stale (a Pyth price
// carries its own age), and the games refuse to start or settle on a stale price.
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  BASE_STOCKS, mktGet, coinbaseNames, coinbaseStats, dexPrices, geckoPools, geckoTokens, loadVeranta, pythMarks, pythRecent, pythSym, type VenueMarket,
} from '@/chain/venues';

import { GAME_ALIAS, POOLS, eligiblePool, gameMarkets, type CatalogPair, type PoolKey, type GameMarket } from './pools';
export { GAME_ALIAS, POOLS, type PoolKey } from './pools';

export type Tick = { t: number; p: number };
export type Mark = { p: number; t: number; ch24?: number };

/** Veranta's (and Pyth's) names for markets the games call something else. */
const POLL_MS = 1500;
/** The tokenized stocks' pools on GeckoTerminal: every fourth poll (6 s), as its rate limit allows. */
const GECKO_EVERY = 4;
/** A price older than this can't start or settle a round. */
export const STALE_MS = 8000;
const KEEP_MS = 20 * 60_000;

const marks = new Map<string, Mark>();
const hist = new Map<string, Tick[]>();
let error: string | undefined;
let version = 0;
const subs = new Set<() => void>();
let users = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let polls = 0;

const emit = () => { version += 1; subs.forEach((f) => f()); };
function push(sym: string, p: number, t: number, ch24?: number) {
  const prev = marks.get(sym);
  // an older price never replaces a newer one (a Pyth price that hasn't moved on Base keeps its own time)
  if (prev && t < prev.t) { if (ch24 !== undefined) marks.set(sym, { ...prev, ch24 }); return; }
  marks.set(sym, { p, t, ch24: ch24 ?? prev?.ch24 });
  const h = hist.get(sym) ?? [];
  if (!h.length || h[h.length - 1]!.p !== p || t - h[h.length - 1]!.t > 4000) h.push({ t, p });
  while (h.length && t - h[0]!.t > KEEP_MS) h.shift();
  hist.set(sym, h);
}
const gameSym = (s: string) => GAME_ALIAS[s] ?? s;
/** Our symbol for a Pyth price on Base: Veranta's name for that feed when it lists it, else the feed's own. */
let listed: GameMarket[] = [];
export const gamePool = (keys: string | readonly string[], snapshot: readonly GameMarket[] = listed) => eligiblePool(keys, snapshot);
let byFeed = new Map<string, string>();
const tapeSym = (symbol: string) => gameSym(byFeed.get(symbol) ?? pythSym(symbol) ?? '');
/** Symbols Coinbase must never price: its ticker for a stock or a commodity names some other coin (DASH, STX, ANT…). */
const NOT_COINBASE = () => new Set<string>([...POOLS.stocks, ...POOLS.indexes, ...POOLS.commodities, ...POOLS.fx, ...BASE_STOCKS.map((s) => s.symbol)]);
/** The stocks' busiest Base pools, found once (GeckoTerminal's own ranking). */
let stockPools: Promise<{ pool: string; token: string; sym: string }[]> | null = null;
const findStockPools = () => {
  stockPools ??= geckoTokens(BASE_STOCKS.map((s) => s.token)).then((r) => BASE_STOCKS.flatMap((s) => {
    const pool = r[s.token]?.topPool;
    return pool ? [{ pool, token: s.token, sym: s.symbol }] : [];
  }));
  stockPools.catch(() => { stockPools = null; });
  return stockPools;
};

async function poll() {
  void loadInfo().catch(() => {});
  const now = Date.now();
  const gecko = polls++ % GECKO_EVERY === 0;
  const [tape, cb, pools] = await Promise.all([
    pythMarks().catch((e: Error) => e),
    coinbaseStats().catch((e: Error) => e),
    gecko ? findStockPools().then((ps) => geckoPools(ps).then((r) => ps.flatMap((p) => (r[p.token] ? [{ sym: p.sym, ...r[p.token]! }] : [])))).catch((e: Error) => e) : null,
  ]);
  const errs: string[] = [];
  const pyth = new Set<string>(), onTape = new Set<string>();
  if (tape instanceof Error) errs.push(tape.message);
  else for (const m of tape) {
    const sym = tapeSym(m.symbol);
    if (!sym) continue;
    push(sym, m.price, now - m.age);
    onTape.add(sym);
    if (m.age < STALE_MS) pyth.add(sym);
  }
  if (cb instanceof Error) errs.push(cb.message);
  else {
    const skip = NOT_COINBASE();
    for (const [sym, q] of Object.entries(cb)) {
      if (skip.has(sym)) continue;
      const ch = q.open ? (q.last / q.open - 1) * 100 : undefined;
      // Pyth on Base leads where it has a fresh price; Coinbase adds the 24 h change, and every coin Pyth doesn't post
      if (pyth.has(sym)) { const m = marks.get(sym); if (m && ch !== undefined) marks.set(sym, { ...m, ch24: ch }); }
      else push(sym, q.last, now, ch);
    }
  }
  // Veranta-listed coins that neither Pyth on Base nor Coinbase priced just now: their deepest DEX pool, every other poll
  const unpriced = polls % 2 === 0 && !(cb instanceof Error) ? listed.filter((m) => m.assetClass === 'crypto' && !pyth.has(m.sym) && !cb[m.sym]).map((m) => m.sym) : [];
  if (unpriced.length) {
    const dex = await dexPrices(unpriced).catch((e: Error) => e);
    if (dex instanceof Error) errs.push(dex.message);
    else for (const [sym, q] of Object.entries(dex)) push(sym, q.price, q.at, q.change24h);
  }
  if (pools instanceof Error) errs.push(pools.message);
  else for (const p of pools ?? []) {
    // A stock on the tape keeps Pyth's price even while it is stale: a tokenized share can stand for several shares
    // (SNDKc trades near 8× Pyth's SNDK), so mixing the two in one history would invent a move.
    if (onTape.has(p.sym)) { const m = marks.get(p.sym); if (m && p.change24h !== undefined) marks.set(p.sym, { ...m, ch24: p.change24h }); }
    else push(p.sym, p.price, p.at, p.change24h);
  }
  // an error only when no source answered: one being down leaves the others' markets live
  error = !(tape instanceof Error) || !(cb instanceof Error) ? undefined : errs[0];
  emit();
}

/** Once per session: the relay's last 5 minutes of signed Pyth prices go in ahead of the live ticks, so a game that
 *  looks back over recent moves (Leader Lag) opens on real history instead of collecting it for minutes. */
let seeded = false;
async function seedRecent() {
  if (seeded) return;
  seeded = true;
  const feeds = await pythRecent().catch(() => { seeded = false; return []; });
  for (const f of feeds) {
    const sym = tapeSym(f.symbol);
    if (!sym) continue;
    const h = hist.get(sym) ?? [];
    const first = h[0]?.t ?? Infinity;
    const older = f.points.filter(([t]) => t < first && Date.now() - t < KEEP_MS).map(([t, p]) => ({ t, p }));
    if (older.length) hist.set(sym, [...older, ...h]);
  }
  if (feeds.length) emit();
}

function loop() {
  timer = setTimeout(async () => {
    try { await poll(); } catch (e) { error = (e as Error).message; emit(); }
    if (users > 0) loop();
  }, POLL_MS);
}
function start() {
  users += 1;
  if (users === 1) { void loadInfo()?.catch(() => {}); void seedRecent(); void poll().catch((e: Error) => { error = e.message; emit(); }); loop(); }
  return () => { users -= 1; if (users <= 0 && timer) { clearTimeout(timer); timer = undefined; } };
}

const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const snap = () => version;
/** Subscribes to the live stream while the screen is open; re-renders on every tick. The object it returns is new on
 *  every tick (same methods), so anything derived from it, including what React Compiler memoizes, is worked out again
 *  on fresh prices instead of being cached against an object that never changed. */
export function useFeed(): Feed {
  useEffect(start, []);
  const v = useSyncExternalStore(subscribe, snap, snap);
  return useMemo(() => ({ ...feed, v, markets: listed }), [v]);
}

export const feed = {
  mark: (sym: string) => marks.get(sym),
  price: (sym: string) => marks.get(sym)?.p,
  fresh: (sym: string) => { const m = marks.get(sym); return !!m && Date.now() - m.t < STALE_MS; },
  /** Ticks since `from` (ms), oldest first. */
  since: (sym: string, from = 0) => (hist.get(sym) ?? []).filter((x) => x.t >= from),
  error: () => error,
  /** Has the market moved at all in the last few minutes? US stocks barely move outside market hours. */
  moving: (sym: string, ms = 180_000) => {
    const h = (hist.get(sym) ?? []).filter((x) => Date.now() - x.t < ms);
    if (h.length < 3) return true;
    const lo = Math.min(...h.map((x) => x.p)), hi = Math.max(...h.map((x) => x.p));
    return hi / lo - 1 > 0.00005;
  },
};
export type Feed = typeof feed & { v?: number; markets?: readonly GameMarket[] };

/* ---------- names and logos ---------- */
export type Info = { sym: string; name: string; icon?: string; assetClass?: string; maxLev: number };
let infoP: Promise<Map<string, Info>> | null = null;
let infoAt = 0;
/** Names and leverage caps: Veranta's markets (the perps on Base), Coinbase's names for its coins, and the tokenized
 *  stocks' names and logos on Base. */
function loadInfo() {
  if (infoP && Date.now() - infoAt < 10 * 60_000) return infoP;
  infoAt = Date.now();
  infoP = Promise.all([
    loadVeranta().catch(() => [] as VenueMarket[]),
    coinbaseNames().catch(() => new Map<string, string>()),
    geckoTokens(BASE_STOCKS.map((s) => s.token)).catch(() => ({} as Awaited<ReturnType<typeof geckoTokens>>)),
    mktGet<{ data: CatalogPair[] }>('/veranta/v2/pairs', 'Veranta'),
  ]).then(([vrt, names, stocks, pairs]) => {
    const m = new Map<string, Info>();
    listed = gameMarkets(pairs.data);
    emit();
    byFeed = new Map([...vrt.flatMap((v) => (v.pyth ? [[v.pyth, v.sym] as [string, string]] : [])), ...listed.map((v): [string, string] => [`pyth-pro:${v.lazer}`, v.sym])]);
    for (const v of vrt) {
      const sym = gameSym(v.sym);
      m.set(sym, { sym, name: (v.assetClass === 'crypto' ? names.get(v.sym) : undefined) ?? v.sym, assetClass: v.assetClass, maxLev: v.maxLev });
    }
    for (const s of BASE_STOCKS) {
      const g = stocks[s.token];
      m.set(s.symbol, { ...m.get(s.symbol), sym: s.symbol, name: s.name, icon: g?.icon, assetClass: 'equity', maxLev: m.get(s.symbol)?.maxLev ?? 1 });
    }
    for (const [sym, name] of names) if (!m.has(sym)) m.set(sym, { sym, name, assetClass: 'crypto', maxLev: 1 });
    if (!m.size) { infoP = null; throw new Error("Can't load the market list from Veranta or Coinbase Exchange right now."); }
    return m;
  }).catch((e) => { infoP = null; throw e; });
  return infoP;
}

const NICE: Record<string, string> = {
  BONK: 'Bonk', PEPE: 'Pepe', SHIB: 'Shiba Inu', FARTCOIN: 'Fartcoin', PUMP: 'Pump', WIF: 'dogwifhat', PENGU: 'Pudgy Penguins',
  TRUMP: 'Official Trump', DEGEN: 'Degen', TOSHI: 'Toshi', KEYCAT: 'Keyboard Cat', AERO: 'Aerodrome', SOL: 'Solana', BTC: 'Bitcoin', ETH: 'Ethereum',
  GOLD: 'Gold', SILVER: 'Silver', WTIOIL: 'Crude oil', BRENT: 'Brent crude', SPY: 'S&P 500', QQQ: 'Nasdaq 100', EURUSD: 'Euro / dollar', GBPUSD: 'Pound / dollar', USDJPY: 'Dollar / yen',
};
/** The display name and logo of each symbol, loaded once and shared. */
export function useInfo(): { info: Map<string, Info> | null; error?: string } {
  const [state, set] = useState<{ info: Map<string, Info> | null; error?: string }>({ info: null });
  useEffect(() => {
    let alive = true;
    loadInfo().then((info) => alive && set({ info })).catch((e: Error) => alive && set({ info: null, error: e.message }));
    return () => { alive = false; };
  }, []);
  return state;
}
export const nameOf = (info: Map<string, Info> | null, sym: string) => NICE[sym] ?? info?.get(sym)?.name ?? sym;
/** What a symbol is shown as (every game symbol is already its plain ticker). */
export const tickerOf = (sym: string) => sym;

/** The pools games roll from. Coins: Coinbase Exchange's USD markets (Base's own memes first). Stocks: the Coinbase
 *  tokenized stocks on Base and the stocks Veranta lists, live whenever their price is on Base. Indexes, commodities and
 *  FX: Veranta's markets, live whenever their Pyth price is posted on Base. */
export const poolOf = (k: PoolKey | readonly string[], snapshot?: readonly GameMarket[]): string[] => gamePool(k, snapshot);

/** Symbols in the pool that have a fresh price right now, so a game never rolls a market that isn't answering. */
export function useLivePool(keys: PoolKey | PoolKey[] | readonly string[]) {
  const f = useFeed();
  const list = poolOf(keys as PoolKey | readonly string[], f.markets);
  return list.filter((s) => f.fresh(s));
}

/** A sensible volatility (per √second) before a market has ten minutes of ticks: majors calmest, memecoins wildest. */
export function fallbackSigma(sym: string) {
  const inP = (k: PoolKey) => (POOLS[k] as readonly string[]).includes(sym);
  if (inP('memes')) return 3e-4;
  if (inP('alts')) return 1.6e-4;
  if (inP('stocks') || inP('indexes')) return 1e-4;
  if (inP('commodities')) return 6e-5;
  if (inP('fx')) return 3e-5;
  return 9e-5;
}
