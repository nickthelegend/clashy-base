// Perps and market data on Base for Practice. Veranta (formerly Avantis) is the perps venue: oracle-priced perps on Base
// mainnet, every market it lists with its real leverage cap, fees, funding, borrow and open interest. Veranta has no
// order book (every fill uses the oracle price), so the live L2 book Practice fills against is Coinbase Exchange's, for
// the crypto markets it lists: paper orders walk that real book level by level, so the price you get and the slippage
// you pay are what that size would really cost there right now. A market with no book on Base (stocks, FX, metals)
// says so and fills at the oracle price. Nothing here signs or sends anything.
//
// Where each number comes from:
//   prices      the signed Pyth Pro prices posted on Base (decoded from Base blocks by the Clashy relay), then Coinbase
//               Exchange's last trade for crypto, then GeckoTerminal for tokens on Base (the Coinbase tokenized stocks),
//               then DexScreener's deepest pool for a listed coin no exchange here prices (CASHCAT)
//   books       Coinbase Exchange's L2 book over its public WebSocket, with relay snapshots every 2 s if the stream drops
//   candles     Coinbase Exchange's candles for crypto, GeckoTerminal OHLCV of the busiest Base pool for Base tokens
//   fees, funding, borrow, open interest, leverage: Veranta's own
//
// REST reads go through the Clashy relay's shared cache (packages/relay/src/mkt.ts, /mkt/…); the order-book stream
// connects straight to Coinbase. A source that can't be reached shows its error; it is never filled in.
import { useEffect, useRef, useState } from 'react';
import type { Fill, L2, Level } from './book-math';
import { NET } from './client';

export type { L2, Level } from './book-math';

export type Venue = 'veranta';
/** A venue whose markets open the order-book screen (all of Veranta's perps). */
export type BookVenue = Venue;
export const VENUES: Record<Venue, { name: string; how: string; site: string }> = {
  veranta: { name: 'Veranta', how: 'Perps on Base · oracle price', site: 'veranta.xyz' },
};
export const isBookVenue = (v?: Venue): v is BookVenue => v === 'veranta';
/** Where the live L2 books (and crypto candles and trades) come from. */
export const BOOK_VENUE = { name: 'Coinbase Exchange', site: 'exchange.coinbase.com' } as const;
/** What a market with no book on Base says, everywhere the book would be. */
export const noBookText = (sym: string) => `No order book for ${sym} on Base yet · fills at the oracle price`;

const MKT = `${NET.sponsor}/mkt`;
const WS_URL = 'wss://ws-feed.exchange.coinbase.com';

export class VenueError extends Error {
  status?: number;
  constructor(msg: string, status?: number) { super(msg); this.status = status; }
}
const responseTimes = new WeakMap<object, number>();
const observedAt = (value: object) => responseTimes.get(value) ?? Date.now();
async function get<T>(path: string, what: string): Promise<T> {
  let r: Response;
  try { r = await fetch(`${MKT}${path}`, { headers: { accept: 'application/json' } }); } catch { throw new VenueError(`Can't reach ${what}. Check your connection.`); }
  if (r.status === 429) throw new VenueError(`${what} is rate limiting reads.`, 429);
  if (!r.ok) throw new VenueError(`${what} answered ${r.status}.`, r.status);
  try { const value = (await r.json()) as T; if (value && typeof value === 'object') responseTimes.set(value, Date.now() - Math.max(0, Number(r.headers.get('Age')) || 0) * 1000); return value; } catch { throw new VenueError(`${what} sent an answer we couldn't read.`); }
}
const num = (v: unknown) => { const n = typeof v === 'number' ? v : Number(v); return Number.isFinite(n) ? n : undefined; };
/** A read through the relay's market cache, for modules that need an endpoint this file doesn't wrap. */
export const mktGet = <T,>(path: string, what: string) => get<T>(path, what);

/** One shared promise per key for `ms`; a failure is forgotten at once so the next ask retries. */
const memo = new Map<string, { at: number; p: Promise<unknown> }>();
function cached<T>(key: string, ms: number, fn: () => Promise<T>): Promise<T> {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < ms) return hit.p as Promise<T>;
  const p = fn();
  memo.set(key, { at: Date.now(), p });
  p.catch(() => { if (memo.get(key)?.p === p) memo.delete(key); });
  return p;
}

/* ---------- the Coinbase tokenized stocks on Base ---------- */
/** B20 tokens, 8 decimals, checked on Base mainnet (research/base-stocksmaxxing/gorak-venues.md). Their prices and
 *  candles come from their busiest Base DEX pool on GeckoTerminal when no Pyth price on Base covers them. */
export const BASE_STOCKS: { symbol: string; ticker: string; name: string; token: string }[] = [
  { symbol: 'NVDA', ticker: 'NVDAc', name: 'NVIDIA', token: '0xb20000000000000000000078ee7ce2fe4908108c' },
  { symbol: 'TSLA', ticker: 'TSLAc', name: 'Tesla', token: '0xb2000000000000000000001e800a7f5189430cd0' },
  { symbol: 'AAPL', ticker: 'AAPLc', name: 'Apple', token: '0xb200000000000000000000c2e324d24d7eecd1fb' },
  { symbol: 'AMZN', ticker: 'AMZNc', name: 'Amazon', token: '0xb200000000000000000000d9192b6b456483c2e8' },
  { symbol: 'GOOGL', ticker: 'GOOGLc', name: 'Alphabet', token: '0xb2000000000000000000002d0ba3164cc74f58b7' },
  { symbol: 'META', ticker: 'METAc', name: 'Meta', token: '0xb2000000000000000000008bc8786b856e61707c' },
  { symbol: 'MSFT', ticker: 'MSFTc', name: 'Microsoft', token: '0xb200000000000000000000ab99cfa739e253872b' },
  { symbol: 'MSTR', ticker: 'MSTRc', name: 'Strategy', token: '0xb2000000000000000000004884b426556b92883d' },
  { symbol: 'SNDK', ticker: 'SNDKc', name: 'Sandisk', token: '0xb200000000000000000000397293cb8cda9a10c5' },
  { symbol: 'SPCX', ticker: 'SPCXc', name: 'SpaceX', token: '0xb2000000000000000000007b9fcbd005511acbd5' },
  { symbol: 'ANT', ticker: 'ANTc', name: 'Anthropic', token: '0xb20000000000000000000016e38fd364d271ba28' },
];
export const stockToken = (sym: string) => BASE_STOCKS.find((s) => s.symbol === sym)?.token;

/* ---------- Veranta's markets ---------- */
export type VenueMarket = {
  venue: BookVenue;
  /** Veranta's symbol for the market: BTC, NVDA, US500, XAU; FX pairs joined (EURUSD, USDJPY). */
  sym: string;
  /** Veranta's pair index (every Veranta trading request uses it). */
  index: number;
  name: string;
  icon?: string;
  /** Veranta's asset class (from its Pyth feed): crypto, equity, fx, metal, commodity. */
  assetClass?: string;
  maxLev: number;
  /** Veranta's open fee, percent of the notional: taker adds to the heavier side of open interest, maker evens it. */
  takerPct: number;
  makerPct: number;
  /** Veranta's smallest position, in USD of notional. */
  minUsd?: number;
  /** The Pyth Pro (Lazer) feed and the Pyth symbol Veranta prices this market with. */
  lazer?: number;
  pyth?: string;
};

type VrtPair = {
  index: number; from: string; to: string; symbol: string; groupIndex?: number; isPairListed?: boolean; closeOnly?: boolean;
  leverages?: { maxLeverage?: number }; pairMinLevPosUSDC?: number;
  lazerFeed?: { feedId?: number }; feed?: { feedId?: string; attributes?: { symbol?: string; assetType?: string } };
};
type VrtData = {
  pairInfos?: Record<string, {
    openFeeP?: number; additionalPairParams2?: { openTakerFeeP?: number; openMakerFeeP?: number };
    fundingRate?: { long?: number; short?: number }; marginFee?: { long?: number; short?: number };
    openInterest?: { long?: number; short?: number }; minLevPosUSDC?: number;
  }>;
};
/** Veranta's symbol: the base for USD markets (SK HYNIX → SKHYNIX), both legs for FX (EUR/USD → EURUSD). */
const vrtSym = (p: Pick<VrtPair, 'from' | 'to'>, fx: boolean) => (fx ? `${p.from}${p.to}` : p.from).replace(/[^A-Za-z0-9]/g, '').toUpperCase();

/** Veranta's listed perps: no close-only pairs, no Upside twins (they charge a share of profit instead of fees, which
 *  Practice doesn't model) and no KRW-quoted stocks. Fees come from Veranta's data service; a pair it has no fees for
 *  is left out rather than shown at a made-up fee. */
export function loadVeranta(): Promise<VenueMarket[]> {
  return cached('veranta', 60_000, async () => {
    const [pairs, data] = await Promise.all([
      get<{ ok?: boolean; data?: VrtPair[] }>('/veranta/v2/pairs', 'Veranta'),
      get<VrtData>('/veranta-data/v2/trading', "Veranta's fees"),
    ]);
    if (!Array.isArray(pairs.data)) throw new VenueError("Veranta sent a market list we couldn't read.");
    const info = data.pairInfos ?? {};
    const seen = new Set<string>();
    return pairs.data.flatMap((p): VenueMarket[] => {
      const d = info[String(p.index)];
      const maxLev = num(p.leverages?.maxLeverage);
      const cls = p.feed?.attributes?.assetType || undefined;
      const fx = cls === 'fx';
      if (!p.isPairListed || p.closeOnly || /_UPSIDE/i.test(`${p.from}${p.symbol}`) || !maxLev || !d) return [];
      if (p.to !== 'USD' && !fx) return [];
      const taker = num(d.additionalPairParams2?.openTakerFeeP ?? d.openFeeP), maker = num(d.additionalPairParams2?.openMakerFeeP ?? d.openFeeP);
      if (taker === undefined || maker === undefined) return [];
      const sym = vrtSym(p, fx);
      if (seen.has(sym)) return [];
      seen.add(sym);
      return [{
        venue: 'veranta', sym, index: p.index, name: sym, assetClass: cls, maxLev, takerPct: taker, makerPct: maker,
        minUsd: num(p.pairMinLevPosUSDC ?? d.minLevPosUSDC), lazer: num(p.lazerFeed?.feedId), pyth: p.feed?.attributes?.symbol,
      }];
    });
  });
}

/** Veranta's live numbers for one market. fundingPctHr: its funding rate for longs, percent of the notional per hour
 *  (positive: longs pay). netPctHr: what each side pays per hour, funding plus Veranta's borrow fee (negative: that side
 *  is paid). oi: open interest in USD, and each side's. */
export type VerantaStats = { fundingPctHr?: number; netPctHr?: { long: number; short: number }; oi?: number; oiLong?: number; oiShort?: number };
export async function verantaStats(): Promise<Record<string, VerantaStats>> {
  const [ms, data] = await Promise.all([loadVeranta(), cached('veranta-data', 10_000, () => get<VrtData>('/veranta-data/v2/trading', "Veranta's funding"))]);
  const out: Record<string, VerantaStats> = {};
  for (const m of ms) {
    const d = data.pairInfos?.[String(m.index)];
    if (!d) continue;
    const fl = num(d.fundingRate?.long), fs = num(d.fundingRate?.short), bl = num(d.marginFee?.long) ?? 0, bs = num(d.marginFee?.short) ?? 0;
    const ol = num(d.openInterest?.long), os = num(d.openInterest?.short);
    out[m.sym] = {
      fundingPctHr: fl,
      netPctHr: fl !== undefined && fs !== undefined ? { long: fl + bl, short: fs + bs } : undefined,
      oi: ol !== undefined && os !== undefined ? ol + os : undefined, oiLong: ol, oiShort: os,
    };
  }
  return out;
}
/** The hourly funding rate now for longs, in percent (positive: longs pay shorts): Veranta's. */
export async function fundingNow(_venue: BookVenue, sym: string): Promise<number> {
  const s = (await verantaStats())[sym];
  if (s?.fundingPctHr === undefined) throw new VenueError("Veranta didn't send a funding rate.");
  return s.fundingPctHr;
}

/* ---------- live prices: Pyth on Base, Coinbase Exchange, GeckoTerminal ---------- */
/** Our symbol for a Pyth symbol: "Crypto.BTC/USD" → BTC, "Equity.Index.NVDA/USD" → NVDA, "FX.Index.EUR/USD" → EURUSD.
 *  Undefined for a quote other than USD (outside FX) or an id the tape knows only by number. */
export function pythSym(symbol: string): string | undefined {
  const m = /^([A-Za-z]+)\.(?:[A-Za-z]+\.)*([A-Z0-9]+)\/([A-Z]{3})/.exec(symbol);
  if (!m) return undefined;
  const [, cls, base, quote] = m as unknown as [string, string, string, string];
  if (/^fx$/i.test(cls)) return `${base}${quote}`;
  return quote === 'USD' ? base : undefined;
}
export type PythMark = { id: string; symbol: string; price: number; ts: number; /** ms between Pyth's stamp and the relay's last read of Base */ age: number };
/** The latest signed Pyth Pro price per feed on Base, about every 0.4 s, from the relay's tape. Each mark carries how
 *  old it was when the relay last read Base, so a feed nobody posted lately reads as old, not live. */
export function pythMarks(): Promise<PythMark[]> {
  return cached('pyth', 700, async () => {
    const r = await get<{ ok?: boolean; at?: number; marks?: Record<string, { symbol?: string; price?: number; ts?: number }> }>('/pyth/marks', 'Pyth on Base');
    if (!r.ok || typeof r.at !== 'number') throw new VenueError("Pyth on Base sent an answer we couldn't read.");
    return Object.entries(r.marks ?? {}).flatMap(([id, x]): PythMark[] => {
      const price = num(x.price), ts = num(x.ts);
      return price && price > 0 && ts && x.symbol ? [{ id, symbol: x.symbol, price, ts, age: Math.max(0, r.at! - ts) }] : [];
    });
  });
}

/** The last 5 minutes of signed Pyth Pro prices per feed on Base, from the relay's tape: [ms, price] pairs, oldest first. */
export async function pythRecent(): Promise<{ symbol: string; points: [number, number][] }[]> {
  const r = await get<{ ok?: boolean; feeds?: Record<string, { symbol?: string; points?: unknown }> }>('/pyth/recent', 'Pyth on Base');
  if (!r.ok) throw new VenueError("Pyth on Base sent an answer we couldn't read.");
  return Object.values(r.feeds ?? {}).flatMap((f) => {
    const points = Array.isArray(f.points) ? f.points.filter((x): x is [number, number] => Array.isArray(x) && num(x[0]) !== undefined && (num(x[1]) ?? 0) > 0) : [];
    return f.symbol && points.length ? [{ symbol: f.symbol, points }] : [];
  });
}

export type CoinbaseStat = { last: number; open?: number; vol24h?: number };
/** Coinbase Exchange's 24 h stats for every USD market (last trade, the open 24 h ago, volume), keyed by base: BTC. */
export function coinbaseStats(): Promise<Record<string, CoinbaseStat>> {
  return cached('cb-stats', 1500, async () => {
    const r = await get<Record<string, { stats_24hour?: { last?: string; open?: string; volume?: string } }>>('/coinbase/products/stats', 'Coinbase Exchange');
    const out: Record<string, CoinbaseStat> = {};
    for (const [id, v] of Object.entries(r ?? {})) {
      if (!id.endsWith('-USD')) continue;
      const last = num(v.stats_24hour?.last), open = num(v.stats_24hour?.open), vol = num(v.stats_24hour?.volume);
      if (last && last > 0) out[id.slice(0, -4)] = { last, open: open && open > 0 ? open : undefined, vol24h: vol !== undefined ? vol * last : undefined };
    }
    return out;
  });
}
/** The bases of Coinbase Exchange's online USD markets (BTC, ETH, DEGEN…). */
export function coinbaseProducts(): Promise<Set<string>> {
  return cached('cb-products', 10 * 60_000, async () => {
    const r = await get<{ id: string; base_currency: string; quote_currency: string; status?: string; trading_disabled?: boolean }[]>('/coinbase/products', 'Coinbase Exchange');
    if (!Array.isArray(r)) throw new VenueError("Coinbase Exchange sent a market list we couldn't read.");
    return new Set(r.filter((p) => p.quote_currency === 'USD' && p.status === 'online' && !p.trading_disabled).map((p) => p.base_currency));
  });
}
/** Coinbase's names for its currencies: BTC → Bitcoin, DEGEN → Degen. */
export function coinbaseNames(): Promise<Map<string, string>> {
  return cached('cb-names', 60 * 60_000, async () => {
    const r = await get<{ id?: string; name?: string }[]>('/coinbase/currencies', 'Coinbase Exchange');
    return new Map((Array.isArray(r) ? r : []).flatMap((c) => (c.id && c.name ? [[c.id, c.name] as [string, string]] : [])));
  });
}

export type GeckoToken = { at: number; token: string; symbol: string; name: string; price: number; mcap?: number; liquidity?: number; icon?: string; topPool?: string };
/** GeckoTerminal's live facts for up to 30 Base tokens per read (price from their pools, market cap, liquidity, logo),
 *  keyed by lowercase address. */
export async function geckoTokens(tokens: string[]): Promise<Record<string, GeckoToken>> {
  const out: Record<string, GeckoToken> = {};
  const list = [...new Set(tokens.map((t) => t.toLowerCase()))];
  for (let i = 0; i < list.length; i += 30) {
    const chunk = list.slice(i, i + 30);
    const r = await get<{ data?: { attributes?: { address?: string; symbol?: string; name?: string; price_usd?: string; market_cap_usd?: string | null; fdv_usd?: string; total_reserve_in_usd?: string; image_url?: string | null }; relationships?: { top_pools?: { data?: { id?: string }[] } } }[] }>(
      `/gecko/networks/base/tokens/multi/${chunk.join(',')}`, 'GeckoTerminal');
    for (const t of r.data ?? []) {
      const a = t.attributes, price = num(a?.price_usd);
      if (!a?.address || !price || price <= 0) continue;
      const pool = t.relationships?.top_pools?.data?.[0]?.id;
      out[a.address.toLowerCase()] = {
        at: observedAt(r), token: a.address.toLowerCase(), symbol: a.symbol ?? '', name: a.name ?? a.symbol ?? '', price,
        mcap: num(a.market_cap_usd) || num(a.fdv_usd), liquidity: num(a.total_reserve_in_usd),
        icon: a.image_url && /^https:/.test(a.image_url) ? a.image_url : undefined, topPool: pool?.startsWith('base_') ? pool.slice(5) : undefined,
      };
    }
  }
  return out;
}
export type GeckoPool = { at: number; pool: string; token: string; price: number; change24h?: number; liquidity?: number };
/** Live price and 24 h change of up to 30 Base pools per read, for `token`'s side of each pool. */
export async function geckoPools(pools: { pool: string; token: string }[]): Promise<Record<string, GeckoPool>> {
  const out: Record<string, GeckoPool> = {};
  const want = new Map(pools.map((p) => [p.pool.toLowerCase(), p.token.toLowerCase()]));
  const list = [...want.keys()];
  for (let i = 0; i < list.length; i += 30) {
    const chunk = list.slice(i, i + 30);
    const r = await get<{ data?: { attributes?: { address?: string; base_token_price_usd?: string; quote_token_price_usd?: string; reserve_in_usd?: string; price_change_percentage?: { h24?: string } }; relationships?: { base_token?: { data?: { id?: string } } } }[] }>(
      `/gecko/networks/base/pools/multi/${chunk.join(',')}`, 'GeckoTerminal');
    for (const p of r.data ?? []) {
      const a = p.attributes, addr = a?.address?.toLowerCase();
      const token = addr ? want.get(addr) : undefined;
      if (!a || !addr || !token) continue;
      const isBase = p.relationships?.base_token?.data?.id?.toLowerCase() === `base_${token}`;
      const price = num(isBase ? a.base_token_price_usd : a.quote_token_price_usd);
      // the pool's 24 h change is the base token's: only meaningful when our token is the base
      if (price && price > 0) out[token] = { at: observedAt(r), pool: addr, token, price, change24h: isBase ? num(a.price_change_percentage?.h24) : undefined, liquidity: num(a.reserve_in_usd) };
    }
  }
  return out;
}

export type DexPrice = { at: number; price: number; change24h?: number; chain: string; token: string };
type DexPair = { chainId?: string; baseToken?: { address?: string; symbol?: string }; priceUsd?: string; liquidity?: { usd?: number }; priceChange?: { h24?: number } };
/** A coin's deepest DEX pool on DexScreener (exact symbol, at least $50k of liquidity), found once per 30 minutes. */
function dexToken(sym: string): Promise<{ chain: string; token: string } | null> {
  return cached(`dex:${sym}`, 30 * 60_000, async () => {
    const r = await get<{ pairs?: DexPair[] }>(`/dexscreener/latest/dex/search?q=${sym}`, 'DexScreener');
    const best = (r.pairs ?? []).filter((p) => p.baseToken?.symbol?.toUpperCase() === sym && (p.liquidity?.usd ?? 0) >= 50_000 && p.chainId && p.baseToken.address)
      .sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0))[0];
    return best ? { chain: best.chainId!, token: best.baseToken!.address! } : null;
  });
}
/** Live DEX prices for coins no exchange here prices, from each coin's deepest pool on DexScreener; a coin with no
 *  deep pool is left out (never filled in). */
export async function dexPrices(syms: string[]): Promise<Record<string, DexPrice>> {
  const out: Record<string, DexPrice> = {};
  await Promise.all(syms.map(async (sym) => {
    const t = await dexToken(sym).catch(() => null);
    if (!t) return;
    const r = await get<DexPair[]>(`/dexscreener/tokens/v1/${t.chain}/${t.token}`, 'DexScreener');
    const best = (Array.isArray(r) ? r : []).filter((p) => p.baseToken?.address?.toLowerCase() === t.token.toLowerCase())
      .sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0))[0];
    const price = num(best?.priceUsd);
    if (price && price > 0) out[sym] = { at: observedAt(r), price, change24h: num(best?.priceChange?.h24), chain: t.chain, token: t.token };
  }));
  return out;
}

/** A Base token's busiest pool on GeckoTerminal (its own ranking: volume and liquidity), kept for 30 minutes. */
export function topPool(token: string): Promise<{ pool: string; name: string; dex: string }> {
  const t = token.toLowerCase();
  return cached(`pool:${t}`, 30 * 60_000, async () => {
    const r = await get<{ data?: { id: string; attributes?: { name?: string }; relationships?: { dex?: { data?: { id?: string } } } }[] }>(
      `/gecko/networks/base/tokens/${t}/pools?page=1`, 'GeckoTerminal');
    const top = r.data?.[0];
    if (!top?.id?.startsWith('base_')) throw new VenueError('GeckoTerminal lists no trading pool on Base for this token yet.');
    const dex = (top.relationships?.dex?.data?.id ?? '').replace(/-base$/, '').replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    return { pool: top.id.slice(5), name: top.attributes?.name ?? 'its top pool', dex };
  });
}

/** The Coinbase Exchange product whose book a Veranta market fills against: crypto markets Coinbase lists in USD only
 *  (a stock ticker like DASH or STX names a different coin there). Undefined: no book on Base. */
export async function bookProduct(sym: string): Promise<string | undefined> {
  const [ms, products] = await Promise.all([loadVeranta(), coinbaseProducts()]);
  const m = ms.find((x) => x.sym === sym);
  return m && m.assetClass === 'crypto' && products.has(sym) ? `${sym}-USD` : undefined;
}

/* ---------- candles ---------- */
export type Candle = { t: number; o: number; h: number; l: number; c: number; v?: number };
export type Timeframe = '1m' | '5m' | '1h' | '1d';
export const TF_MS: Record<Timeframe, number> = { '1m': 60_000, '5m': 300_000, '1h': 3_600_000, '1d': 86_400_000 };
const GECKO_TF: Record<Timeframe, [string, number]> = { '1m': ['minute', 1], '5m': ['minute', 5], '1h': ['hour', 1], '1d': ['day', 1] };

/** Coinbase Exchange candles for a USD market: [time s, low, high, open, close, volume in the base], newest first. At
 *  most 300 a read. The window is cut on the minute so the relay's cache key repeats between polls. */
export async function coinbaseCandles(product: string, granularity: number, from: number, to: number): Promise<Candle[]> {
  const start = Math.floor(from / 60_000) * 60, end = Math.ceil(to / 60_000) * 60;
  const r = await get<number[][]>(`/coinbase/products/${product}/candles?granularity=${granularity}&start=${start}&end=${end}`, `${BOOK_VENUE.name} candles`);
  return (Array.isArray(r) ? r : []).map(([t, l, h, o, c, v]) => ({ t: t! * 1000, o: o!, h: h!, l: l!, c: c!, v: v !== undefined && c ? v * c : undefined }))
    .filter((k) => [k.o, k.h, k.l, k.c].every((x) => Number.isFinite(x) && x > 0)).sort((a, b) => a.t - b.t);
}
/** GeckoTerminal USD candles of a Base pool, for `token`'s side of it, oldest first. */
export async function geckoCandles(pool: string, token: string, unit: string, agg: number, limit: number, before?: number): Promise<Candle[]> {
  const r = await get<{ data?: { attributes?: { ohlcv_list?: number[][] } } }>(
    `/gecko/networks/base/pools/${pool}/ohlcv/${unit}?aggregate=${agg}${before ? `&before_timestamp=${Math.ceil(before / 1000)}` : ''}&limit=${limit}&currency=usd&token=${token.toLowerCase()}`, 'GeckoTerminal');
  return (r.data?.attributes?.ohlcv_list ?? []).map(([t, o, h, l, c, v]) => ({ t: t! * 1000, o: o!, h: h!, l: l!, c: c!, v }))
    .filter((k) => [k.o, k.h, k.l, k.c].every((x) => Number.isFinite(x) && x > 0)).sort((a, b) => a.t - b.t);
}

/** A Veranta market's candles and where they came from: Coinbase Exchange's for crypto it lists, the busiest Base pool
 *  of the Coinbase tokenized share for stocks. Anything else has no candles on Base, and says so. */
async function candlesOf(sym: string, tf: Timeframe, n: number): Promise<{ candles: Candle[]; source: string }> {
  const product = await bookProduct(sym);
  if (product) {
    const now = Date.now();
    return { candles: (await coinbaseCandles(product, TF_MS[tf] / 1000, now - n * TF_MS[tf], now)).slice(-n), source: BOOK_VENUE.name };
  }
  const token = stockToken(sym);
  if (token) {
    const pool = await topPool(token);
    const [unit, agg] = GECKO_TF[tf];
    return { candles: (await geckoCandles(pool.pool, token, unit, agg, n)).slice(-n), source: `${pool.name} · GeckoTerminal` };
  }
  throw new VenueError(`No ${tf} candles for ${sym} on Base yet.`);
}
export async function loadCandles(_venue: BookVenue, sym: string, tf: Timeframe, n = 72): Promise<Candle[]> {
  return (await candlesOf(sym, tf, n)).candles;
}
/** The market's candles, refreshed every 15 s on 1m and every minute otherwise; `source` names where they came from. */
export function useCandles(venue: BookVenue | undefined, sym: string | undefined, tf: Timeframe) {
  const [candles, setCandles] = useState<Candle[] | null>(null);
  const [source, setSource] = useState<string>();
  const [error, setError] = useState<string>();
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!venue || !sym) return;
    let alive = true;
    setCandles(null); setError(undefined);
    const run = () => candlesOf(sym, tf, 72).then((c) => { if (alive) { setCandles(c.candles); setSource(c.source); setError(undefined); } })
      .catch((e) => alive && setError(`${(e as Error).message} The chart couldn't load.`));
    run();
    const h = setInterval(run, tf === '1m' ? 15_000 : 60_000);
    return () => { alive = false; clearInterval(h); };
  }, [venue, sym, tf, n]);
  return { candles, error, source, reload: () => setN((x) => x + 1) };
}

/* ---------- the live order book and trades ---------- */
export type Print = { id: string; t: number; side: 'buy' | 'sell'; price: number; size: number };
/** mark: not set here (a Veranta market's mark is its oracle price, from the price poll). prevDay and vol24h: Coinbase
 *  Exchange's, for markets with a book. oi, fundingPctHr, netPctHr: Veranta's. */
export type MarketStats = { mark?: number; prevDay?: number; vol24h?: number; oi?: number; fundingPctHr?: number; netPctHr?: { long: number; short: number }; oiLong?: number; oiShort?: number };
export type BookFeed = {
  book: L2 | null; trades: Print[]; stats: MarketStats;
  /** stream: Coinbase's WebSocket; snapshot: relay snapshots every 2 s (the stream couldn't connect); none: this market
   *  has no order book on Base, so it fills at the oracle price. */
  mode: 'connecting' | 'stream' | 'snapshot' | 'none';
  error?: string;
};
/** How old a book may be and still price a paper fill. */
export const BOOK_FRESH_MS = 6_000;
export const bookFresh = (b: L2 | null | undefined) => !!b && Date.now() - b.t < BOOK_FRESH_MS && b.bids.length > 0 && b.asks.length > 0;
/** The market has no order book on Base: fills use the oracle price. */
export const noBook = (f: Pick<BookFeed, 'mode'> | null | undefined) => f?.mode === 'none';
/** A fill at the oracle price (a market with no book): Veranta's own rule, every fill at the oracle price. */
export const oracleFill = (price: number, usd: number): Fill => ({ qty: usd / price, usd, vwap: price, worst: price, levels: 0, complete: true });

const DEPTH = 100;
const lv = (rows: unknown): Level[] => (Array.isArray(rows) ? rows : []).flatMap((r): Level[] => {
  const p = num(Array.isArray(r) ? r[0] : undefined), a = num(Array.isArray(r) ? r[1] : undefined);
  return p && a && p > 0 && a > 0 ? [[p, a]] : [];
});
const sortBook = (bids: Level[], asks: Level[], t = Date.now()): L2 => ({ bids: bids.sort((a, b) => b[0] - a[0]).slice(0, DEPTH), asks: asks.sort((a, b) => a[0] - b[0]).slice(0, DEPTH), t });

async function bookSnapshot(product: string): Promise<L2> {
  const r = await get<{ bids?: unknown; asks?: unknown }>(`/coinbase/products/${product}/book?level=2`, `${BOOK_VENUE.name} order book`);
  return sortBook(lv(r.bids), lv(r.asks));
}
/** One fresh book read (for closing a trade from a list, where no stream is open). Throws for a market with no book. */
export async function readBook(_venue: BookVenue, sym: string): Promise<L2> {
  const product = await bookProduct(sym);
  if (!product) throw new VenueError(noBookText(sym), 404);
  return bookSnapshot(product);
}

/** Coinbase's trade side is the maker's: a "buy" print is a taker selling into a bid. */
const takerSide = (makerSide?: string): Print['side'] => (makerSide === 'buy' ? 'sell' : 'buy');
async function recentTrades(product: string): Promise<Print[]> {
  const r = await get<{ trade_id: number; side: string; size: string; price: string; time: string }[]>(`/coinbase/products/${product}/trades?limit=40`, `${BOOK_VENUE.name} trades`);
  return (Array.isArray(r) ? r : []).flatMap((x): Print[] => {
    const p = num(x.price), a = num(x.size);
    return p && a ? [{ id: `cb:${x.trade_id}`, t: Date.parse(x.time), side: takerSide(x.side), price: p, size: a }] : [];
  });
}
const mergeTrades = (a: Print[], b: Print[]) => {
  const seen = new Set<string>();
  return [...a, ...b].filter((x) => (seen.has(x.id) ? false : (seen.add(x.id), true))).sort((x, y) => y.t - x.t).slice(0, 50);
};

/** The live L2 book (Coinbase Exchange's), the trade tape and the market's stats (Veranta's funding and open interest,
 *  Coinbase's 24 h volume) for one Veranta market, while the screen is open. Book updates are batched to four renders a
 *  second. A market with no book on Base gets mode "none" and says so. */
export function useBookFeed(venue: BookVenue | undefined, sym: string | undefined): BookFeed {
  const [feed, setFeed] = useState<BookFeed>({ book: null, trades: [], stats: {}, mode: 'connecting' });
  const latest = useRef<L2 | null>(null);
  useEffect(() => {
    if (!venue || !sym) return;
    let alive = true;
    let ws: WebSocket | null = null;
    let poll: ReturnType<typeof setInterval> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let guard: ReturnType<typeof setTimeout> | undefined;
    let watch: ReturnType<typeof setInterval> | undefined;
    let flush: ReturnType<typeof setInterval> | undefined;
    let stats: ReturnType<typeof setInterval> | undefined;
    let backoff = 1000;
    let lastMsg = 0;
    const bids = new Map<number, number>(), asks = new Map<number, number>();
    latest.current = null;
    setFeed({ book: null, trades: [], stats: {}, mode: 'connecting' });
    const set = (f: (p: BookFeed) => BookFeed) => alive && setFeed(f);

    // Veranta's funding, borrow and open interest, every 15 s
    const readStats = () => verantaStats().then((all) => {
      const x = all[sym];
      if (x) set((p) => ({ ...p, stats: { ...p.stats, fundingPctHr: x.fundingPctHr, netPctHr: x.netPctHr, oi: x.oi, oiLong: x.oiLong, oiShort: x.oiShort } }));
    }).catch((e) => set((p) => ({ ...p, error: p.mode === 'none' ? p.error : `${(e as Error).message} Funding couldn't load.` })));
    readStats();
    stats = setInterval(readStats, 15_000);

    const start = (product: string) => {
      recentTrades(product).then((t) => set((p) => ({ ...p, trades: mergeTrades(p.trades, t) }))).catch(() => {});
      const snapshots = () => {
        if (poll) return;
        const run = () => bookSnapshot(product).then((b) => { latest.current = b; set((p) => ({ ...p, error: undefined })); })
          .catch((e) => set((p) => ({ ...p, error: `${(e as Error).message} The order book couldn't refresh.` })));
        run();
        poll = setInterval(run, 2000);
        set((p) => ({ ...p, mode: 'snapshot' }));
      };
      const rebuild = () => {
        latest.current = sortBook([...bids], [...asks]);
        // levels far from the top stop getting updates: keep the maps to the book's top few hundred
        for (const [m, keep] of [[bids, latest.current.bids], [asks, latest.current.asks]] as const) {
          if (m.size > 400) { const top = new Set(keep.map((l) => l[0])); for (const k of [...m.keys()]) if (!top.has(k)) m.delete(k); }
        }
      };
      const connect = () => {
        if (!alive) return;
        try { ws = new WebSocket(WS_URL); } catch { snapshots(); return; }
        const sock = ws;
        sock.onopen = () => {
          backoff = 1000;
          // level2_batch: the top of the book every 50 ms; heartbeat keeps a quiet market's stream from reading as down
          try { sock.send(JSON.stringify({ type: 'subscribe', product_ids: [product], channels: ['level2_batch', 'matches', 'ticker', 'heartbeat'] })); } catch { /* closed */ }
        };
        sock.onmessage = (e) => {
          let m: Record<string, unknown>;
          try { m = JSON.parse(String(e.data)); } catch { return; }
          if (m.product_id !== product) return;
          lastMsg = Date.now();
          if (m.type === 'snapshot') {
            bids.clear(); asks.clear();
            for (const [p, a] of lv(m.bids)) bids.set(p, a);
            for (const [p, a] of lv(m.asks)) asks.set(p, a);
            rebuild();
            if (poll) { clearInterval(poll); poll = undefined; }
            set((p) => (p.mode === 'stream' ? p : { ...p, mode: 'stream', error: undefined }));
          } else if (m.type === 'l2update' && Array.isArray(m.changes)) {
            for (const c of m.changes as [string, string, string][]) {
              const p = num(c[1]), a = num(c[2]);
              if (!p) continue;
              const side = c[0] === 'buy' ? bids : asks;
              if (!a) side.delete(p); else side.set(p, a);
            }
            rebuild();
          } else if (m.type === 'match' || m.type === 'last_match') {
            const p = num(m.price), a = num(m.size);
            if (p && a) set((x) => ({ ...x, trades: mergeTrades([{ id: `cb:${m.trade_id}`, t: Date.parse(String(m.time)) || Date.now(), side: takerSide(String(m.side)), price: p, size: a }], x.trades) }));
          } else if (m.type === 'ticker') {
            const open = num(m.open_24h), vol = num(m.volume_24h), px = num(m.price);
            set((x) => ({ ...x, stats: { ...x.stats, prevDay: open ?? x.stats.prevDay, vol24h: vol !== undefined && px ? vol * px : x.stats.vol24h } }));
          }
        };
        sock.onerror = () => { try { sock.close(); } catch { /* already closed */ } };
        sock.onclose = () => {
          if (!alive) return;
          snapshots();
          retry = setTimeout(connect, (backoff = Math.min(backoff * 2, 30_000)));
        };
      };
      connect();
      // no stream inside 5 s: snapshots until it connects
      guard = setTimeout(() => { if (!latest.current) snapshots(); }, 5000);
      // a stream that has gone quiet for 15 s is treated as down
      watch = setInterval(() => { if (lastMsg && Date.now() - lastMsg > 15_000 && !poll) snapshots(); }, 5000);
      flush = setInterval(() => {
        const b = latest.current;
        if (!b) return;
        // the stream sends changes only: a quiet book is still current while the socket is alive
        const t = poll ? b.t : Math.max(b.t, lastMsg);
        set((p) => (p.book === b && p.book.t === t ? p : { ...p, book: { ...b, t } }));
      }, 250);
    };

    // which book: Coinbase's for a crypto market it lists in USD; none for the rest
    const find = () => bookProduct(sym).then((product) => {
      if (!alive) return;
      if (product) start(product);
      else set((p) => ({ ...p, mode: 'none', error: noBookText(sym) }));
    }).catch((e) => {
      set((p) => ({ ...p, error: `${(e as Error).message} The order book couldn't load.` }));
      if (alive) retry = setTimeout(find, 5000);
    });
    find();

    return () => {
      alive = false;
      if (guard) clearTimeout(guard);
      if (watch) clearInterval(watch);
      if (flush) clearInterval(flush);
      if (stats) clearInterval(stats);
      if (poll) clearInterval(poll);
      if (retry) clearTimeout(retry);
      if (ws) { ws.onclose = null; try { ws.close(); } catch { /* closed */ } }
    };
  }, [venue, sym]);
  return feed;
}

/* ---------- filling against the book: ./book-math.ts ---------- */
export { fillQty, fillUsd, mid, spreadBps, type Fill } from './book-math';
