// Practice: paper trading on real, live markets on Base. Coinbase's tokenized stocks on Base, crypto, the Base tokens
// trending on GeckoTerminal, and perps on Veranta (Base's oracle-priced perps venue: every market it lists, crypto,
// stocks, FX, metals and oil). Every price, fee, funding and borrow rate is read live from public sources (./venues.ts):
// the signed Pyth Pro prices posted on Base first, then Coinbase Exchange for crypto, then GeckoTerminal for Base
// tokens. Perps on crypto fill level by level against Coinbase Exchange's real L2 book; the rest fill at the oracle
// price, as Veranta itself fills. The money is not real. The paper book ($10,000 to start) lives on this device in
// AsyncStorage, one per wallet (or one per device when signed out). No USDC moves and nothing is sent on chain: that is
// the point of this mode.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BASE_STOCKS, BOOK_VENUE, VENUES, VenueError, coinbaseNames, coinbaseProducts, coinbaseStats, geckoTokens, isBookVenue,
  loadVeranta, mktGet, pythMarks, pythSym, readBook, type BookVenue, type CoinbaseStat, type GeckoToken, type PythMark, type Venue,
  type VenueMarket,
} from './venues';
import { settle, type PaperClash } from './clash-rules';
import { useWallet } from './walletCore';

/* ---------- markets ---------- */
export type Kind = 'stock' | 'crypto' | 'perp' | 'meme';
export type Market = {
  /** Route id: the Base token address (lowercase), or veranta-BTC for a Veranta perp. */
  id: string;
  kind: Kind;
  /** Display ticker (NVDA, ETH, BTC-PERP, the token's own symbol). */
  symbol: string;
  name: string;
  /** The price key: the Base token address, or vrt:BTC for a Veranta perp. */
  mint: string;
  /** The token's own ticker on Base (NVDAc, cbBTC). */
  ticker?: string;
  /** Real logo from GeckoTerminal. */
  icon?: string;
  /** A bundled logo instead: a stock's symbol (STOCK_ART) or BTC / ETH / SOL. */
  stockSym?: string;
  art?: 'SOL' | 'BTC' | 'ETH';
  maxLev: number;
  mcap?: number;
  liquidity?: number;
  holders?: number;
  createdAt?: string;
  organic?: string;
  circSupply?: number;
  /** The list's own price and 24h move when the catalog loaded (the live price comes from usePrices). */
  price?: number;
  change24h?: number;
  /** Where a perp trades. */
  venue?: Venue;
  /** Veranta's own symbol (BTC, NVDA, EURUSD). */
  venueSym?: string;
  assetClass?: string;
  /** Veranta: its open fee, percent of the notional (taker: adds to the heavier side of open interest; maker: evens it). */
  takerPct?: number;
  makerPct?: number;
  minUsd?: number;
  /** Where the price comes from (see srcOf): Veranta's own Pyth feed, any Pyth feed on Base for the same thing
   *  ("Equity:NVDA"), a Coinbase Exchange base, a Base token. */
  pyth?: string;
  feed?: string;
  cb?: string;
  token?: string;
  /** The Base pool the list found it in (memes). */
  pool?: string;
};

/** Route ids of the coins other screens link to. ETH and BTC are their Base tokens (WETH, cbBTC); SOL has no
 *  Coinbase-issued token on Base, so its link is Veranta's SOL perp. */
export const MINT = {
  ETH: '0x4200000000000000000000000000000000000006',
  CBBTC: '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf',
  USDC: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
  SOL: 'veranta-SOL',
} as const;

/** Crypto on Base, by its Base token (checked on GeckoTerminal's Base network, Nov 24 2026). Prices: Pyth on Base where
 *  it posts one (BTC, ETH, VVV), else Coinbase Exchange's market for it, else the token's Base pools. */
const CRYPTO: { symbol: string; name: string; token: string; cb?: string; ticker?: string; art?: Market['art'] }[] = [
  { symbol: 'ETH', name: 'Ethereum', token: MINT.ETH, cb: 'ETH', ticker: 'WETH', art: 'ETH' },
  { symbol: 'BTC', name: 'Bitcoin', token: MINT.CBBTC, cb: 'BTC', ticker: 'cbBTC', art: 'BTC' },
  { symbol: 'AERO', name: 'Aerodrome', token: '0x940181a94a35a4569e4529a3cdfb74e38fd98631', cb: 'AERO' },
  { symbol: 'VIRTUAL', name: 'Virtuals Protocol', token: '0x0b3e328455c4059eeb9e3f84b5543f74e24e7e1b', cb: 'VIRTUAL' },
  { symbol: 'VVV', name: 'Venice', token: '0xacfe6019ed1a7dc6f7b508c02d1b04ec88cc21bf', cb: 'VVV' },
  { symbol: 'ZORA', name: 'Zora', token: '0x1111111111166b7fe7bd91427724b487980afc69', cb: 'ZORA' },
  { symbol: 'cbETH', name: 'Coinbase Staked ETH', token: '0x2ae3f1ec7f1f5012cfeab0185bfc7aa3cf0dec22', cb: 'CBETH' },
];
/** Tokens that are never shown as memes: the majors, stables and anything the crypto list already has. */
const NOT_MEME = new Set([...CRYPTO.map((c) => c.token), MINT.USDC]);
const NOT_MEME_SYM = /^(W?ETH|WBTC|cbBTC|cbETH|wstETH|USDC|USDT|USDbC|DAI|EURC|USDS|SOL|cbXRP|cbADA|cbDOGE|cbLTC)$/i;

export const LEVERAGE = [2, 5, 10, 25, 50, 100] as const;
/** The leverage chips for a market: the usual steps up to its cap, and the cap itself. */
export function levSteps(max: number): number[] {
  const s: number[] = [2, 3, 5, 10, 20, 25, 50, 100].filter((x) => x < max);
  const out = [...s.slice(-5), max];
  return [...new Set(out)].filter((x) => x >= 1);
}

/* ---------- Veranta perps ---------- */
/** The price key of a Veranta perp: "vrt:BTC". */
export const venueKey = (_v: BookVenue, sym: string) => `vrt:${sym}`;
const isPerpKey = (k: string) => k.startsWith('vrt:');
const ART_OF: Record<string, Market['art']> = { SOL: 'SOL', BTC: 'BTC', ETH: 'ETH' };
const STOCK_SYMS = new Set(BASE_STOCKS.map((s) => s.symbol));
const PLAIN: Record<string, string> = {
  XAU: 'Gold', XAG: 'Silver', WTI: 'Crude oil (WTI)', BRENT: 'Brent crude', US500: 'S&P 500', US100: 'Nasdaq 100',
  EURUSD: 'Euro / US dollar', USDJPY: 'US dollar / yen', GBPUSD: 'Pound / US dollar', USDCAD: 'US dollar / Canadian dollar',
  USDCHF: 'US dollar / Swiss franc', USDSEK: 'US dollar / Swedish krona', AUDUSD: 'Australian dollar / US dollar',
  NZDUSD: 'New Zealand dollar / US dollar', USDSGD: 'US dollar / Singapore dollar', USDCNH: 'US dollar / yuan', SKHYNIX: 'SK hynix',
};
/** The most traded symbols first, then A to Z. */
const POPULAR = ['BTC', 'ETH', 'SOL', 'XRP', 'HYPE', 'DOGE', 'NVDA', 'TSLA', 'US500', 'US100', 'XAU', 'AAPL', 'META', 'GOOG', 'AMZN', 'MSFT', 'COIN', 'AERO', 'VIRTUAL', 'SUI', 'BNB', 'EURUSD', 'WTI'];
const rank = (sym: string) => { const i = POPULAR.indexOf(sym); return i < 0 ? 1000 : i; };
const stockBySym = new Map(BASE_STOCKS.map((s) => [s.symbol, s]));
function perpMarket(v: VenueMarket, names: Map<string, string>, cb: Set<string>): Market {
  const crypto = v.assetClass === 'crypto';
  const st = v.assetClass === 'equity' ? stockBySym.get(v.sym) : undefined;
  const name = PLAIN[v.sym] ?? st?.name ?? (crypto ? names.get(v.sym) : undefined) ?? v.sym;
  return {
    id: `veranta-${v.sym}`, kind: 'perp', symbol: `${v.sym}-PERP`, name, mint: venueKey(v.venue, v.sym),
    art: ART_OF[v.sym], stockSym: STOCK_SYMS.has(v.sym) && v.assetClass === 'equity' ? v.sym : undefined, assetClass: v.assetClass,
    maxLev: v.maxLev, venue: v.venue, venueSym: v.sym, takerPct: v.takerPct, makerPct: v.makerPct, minUsd: v.minUsd,
    pyth: v.pyth, feed: v.pyth ? feedKey(v.pyth) : undefined, cb: crypto && cb.has(v.sym) ? v.sym : undefined, token: st?.token,
  };
}

export class ApiError extends Error {
  status?: number;
  constructor(msg: string, status?: number) { super(msg); this.status = status; }
}

/* ---------- where each price comes from ---------- */
/** A Pyth symbol as "Class:SYM" ("Equity.Index.NVDA/USD" → Equity:NVDA), to match any feed on Base for the same thing. */
function feedKey(symbol: string) {
  const s = pythSym(symbol);
  return s ? `${symbol.split('.')[0]}:${s}` : undefined;
}
type Src = { pyth?: string; feed?: string; cb?: string; token?: string };
/** Every market the catalog has seen, by price key: which Pyth feed, Coinbase market and Base token price it. */
const SRC = new Map<string, Src>();
/** The catalog's token lists, read whole and in a fixed order, so every player's screens ask GeckoTerminal (through the
 *  relay's cache) with the same few URLs instead of each screen's own mix: it allows about 30 reads a minute. */
const GROUPS: string[][] = [];
const GROUP_OF = new Map<string, number>();
function setGroups(lists: string[][]) {
  GROUPS.length = 0; GROUP_OF.clear();
  for (const l of lists) for (let i = 0; i < l.length; i += 30) {
    const g = l.slice(i, i + 30);
    for (const t of g) GROUP_OF.set(t, GROUPS.length);
    GROUPS.push(g);
  }
}
const remember = (m: Market) => { SRC.set(m.mint, { pyth: m.pyth, feed: m.feed, cb: m.cb, token: m.token }); return m; };
/** A key the catalog hasn't listed (a position from an older list): a Base address is read as a token, a perp by its
 *  Veranta symbol on the Pyth tape. */
const srcOf = (k: string): Src => SRC.get(k) ?? (/^0x[0-9a-f]{40}$/.test(k) ? { token: k } : isPerpKey(k) ? { feed: `any:${k.slice(4)}` } : {});
/** Where a market's price comes from, as the screens name it (the live price's own source once it has one). */
export function priceSource(m: Pick<Market, 'pyth' | 'feed' | 'cb' | 'token'>, px?: Px) {
  if (px?.src) return px.src;
  return m.pyth || m.feed ? 'Pyth on Base' : m.cb ? BOOK_VENUE.name : m.token ? 'GeckoTerminal' : 'Pyth on Base';
}
/** A Pyth price on Base older than this gives way to the next source. */
const PYTH_STALE_MS = 60_000;

export type Catalog = {
  stocks: Market[]; crypto: Market[]; perps: Market[]; memes: Market[]; at: number;
  /** A venue whose market list couldn't load right now (its markets are missing from perps until it answers). */
  venueErrors: Partial<Record<Venue, string>>;
};
let catCache: { at: number; p: Promise<Catalog> } | null = null;
/** pump-style names are user-chosen: slurs and sexual names stay out of a product anyone can open. */
const BLOCKED = /n[i1!]gg|f[a@]gg?[o0]t|retard|k[i1]ke|ch[i1]nk|tr[a@]nn|whore|sl[u*]t|t[i1]tt|boob|cum\b|porn|nsfw|pussy|d[i1]ck|cock|anal\b|hitler|nazi|rape/i;
type TrendPool = {
  id: string; attributes?: { name?: string; base_token_price_usd?: string; market_cap_usd?: string | null; fdv_usd?: string; reserve_in_usd?: string; pool_created_at?: string; price_change_percentage?: { h24?: string } };
  relationships?: { base_token?: { data?: { id?: string } } };
};
type TrendToken = { id: string; attributes?: { address?: string; name?: string; symbol?: string; image_url?: string | null } };
const n = (v: unknown) => { const x = Number(v); return v !== null && v !== undefined && v !== '' && Number.isFinite(x) ? x : undefined; };

/** The Base tokens trending on GeckoTerminal now (two pages, about 40 pools): no stocks, majors or stables, one row per
 *  token. GeckoTerminal ranks them; the list is whatever is trending, memes mostly. */
async function trendingOnBase(): Promise<Market[]> {
  const pages = await Promise.all([1, 2].map((p) => mktGet<{ data?: TrendPool[]; included?: TrendToken[] }>(`/gecko/networks/base/trending_pools?include=base_token&page=${p}`, 'GeckoTerminal')));
  const tokens = new Map(pages.flatMap((r) => r.included ?? []).map((t) => [t.id, t.attributes]));
  const out: Market[] = [];
  const seen = new Set<string>();
  for (const pool of pages.flatMap((r) => r.data ?? [])) {
    const t = tokens.get(pool.relationships?.base_token?.data?.id ?? '');
    const a = pool.attributes;
    const addr = t?.address?.toLowerCase();
    if (!t || !a || !addr || seen.has(addr) || NOT_MEME.has(addr) || addr.startsWith('0xb200000000000000000000')) continue;
    if (!t.symbol || NOT_MEME_SYM.test(t.symbol) || BLOCKED.test(`${t.name} ${t.symbol}`)) continue;
    const price = n(a.base_token_price_usd);
    if (!price) continue;
    seen.add(addr);
    out.push(remember({
      id: addr, kind: 'meme', symbol: t.symbol, name: t.name ?? t.symbol, mint: addr, token: addr, maxLev: 1,
      icon: t.image_url && /^https:/.test(t.image_url) ? t.image_url : undefined, mcap: n(a.market_cap_usd) || n(a.fdv_usd), liquidity: n(a.reserve_in_usd),
      createdAt: a.pool_created_at, price, change24h: n(a.price_change_percentage?.h24), pool: pool.id.startsWith('base_') ? pool.id.slice(5) : undefined,
    }));
  }
  return out;
}

/** Every practice market: Coinbase's tokenized stocks on Base, crypto on Base, every Veranta perp with a live price
 *  source, and the Base tokens trending on GeckoTerminal. Cached for a minute. */
export function loadCatalog(force = false): Promise<Catalog> {
  if (!force && catCache && Date.now() - catCache.at < 60_000) return catCache.p;
  const p = (async () => {
    const vP = loadVeranta(), tP = trendingOnBase(), marksP = pythMarks(), namesP = coinbaseNames(), cbP = coinbaseProducts();
    for (const x of [vP, tP, marksP, namesP, cbP] as Promise<unknown>[]) x.catch(() => {});
    // facts (logo, market cap, liquidity) for the stocks and coins: rows still list without them
    const facts = await geckoTokens([...BASE_STOCKS.map((s) => s.token), ...CRYPTO.map((c) => c.token)]).catch(() => ({} as Record<string, GeckoToken>));
    const [names, cb, marks] = await Promise.all([
      namesP.catch(() => new Map<string, string>()), cbP.catch(() => new Set<string>()), marksP.catch(() => [] as PythMark[]),
    ]);
    const onTape = new Set(marks.flatMap((m) => [m.symbol, feedKey(m.symbol) ?? '']));
    const tokenFacts = (g?: GeckoToken): Partial<Market> => (g ? { icon: g.icon, mcap: g.mcap, liquidity: g.liquidity, price: g.price } : {});

    const stocks: Market[] = BASE_STOCKS.map((s) => remember({
      ...tokenFacts(facts[s.token]), id: s.token, kind: 'stock', symbol: s.symbol, ticker: s.ticker, name: s.name, mint: s.token, stockSym: s.symbol,
      maxLev: 1, token: s.token, feed: `Equity:${s.symbol}`,
    }));
    const crypto: Market[] = CRYPTO.map((c) => remember({
      ...tokenFacts(facts[c.token]), id: c.token, kind: 'crypto', symbol: c.symbol, ticker: c.ticker, name: c.name, mint: c.token, art: c.art, maxLev: 1,
      token: c.token, cb: c.cb && cb.has(c.cb) ? c.cb : undefined, feed: `Crypto:${c.symbol}`,
    }));

    const venueErrors: Catalog['venueErrors'] = {};
    const vrt = await vP.catch((e) => { venueErrors.veranta = (e as Error).message; return [] as VenueMarket[]; });
    // a perp is listed when something on Base (or Coinbase, for crypto) prices it: the Pyth tape, Coinbase, or the token
    const perps = vrt.map((v) => perpMarket(v, names, cb))
      .filter((m) => (m.pyth && onTape.has(m.pyth)) || (m.feed && onTape.has(m.feed)) || m.cb || m.token)
      .sort((a, b) => rank(a.venueSym!) - rank(b.venueSym!) || a.venueSym!.localeCompare(b.venueSym!))
      .map(remember);
    const memes = await tP.catch(() => [] as Market[]);
    // the list's own prices (real, up to a minute old) fill a row until the live price arrives; they are stamped
    // older than FRESH_MS so no trade can open or close on them
    const listedAt = Date.now() - FRESH_MS - 1;
    for (const m of [...stocks, ...crypto, ...memes]) if (m.price && !PX.has(m.mint)) PX.set(m.mint, { usdPrice: m.price, change24h: m.change24h, t: listedAt, src: 'GeckoTerminal' });
    setGroups([[...stocks, ...crypto].map((m) => m.token!), memes.map((m) => m.token!)]);
    if (!memes.length) await tP; // the trending list failed: say why instead of an empty tab
    return { stocks, crypto, perps, memes, at: Date.now(), venueErrors };
  })();
  catCache = { at: Date.now(), p };
  p.catch(() => { if (catCache?.p === p) catCache = null; });
  return p;
}

const sameId = (a: string, b: string) => (a.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b);
export const findIn = (c: Catalog, id: string) => [...c.perps, ...c.stocks, ...c.crypto, ...c.memes].find((m) => sameId(m.id, id));

/** A market by route id: from the catalog, or any Base token by address (a trending token that left the list). */
export async function resolveMarket(id: string): Promise<Market | null> {
  const vm = /^veranta-(.+)$/.exec(id);
  if (vm) {
    const c = await loadCatalog();
    const hit = findIn(c, id);
    if (hit) return hit;
    if (c.venueErrors.veranta) throw new Error(`${c.venueErrors.veranta} ${VENUES.veranta.name}'s markets couldn't load.`);
    return null;
  }
  const c = await loadCatalog();
  const hit = findIn(c, id);
  if (hit) return hit;
  if (!/^0x[0-9a-fA-F]{40}$/.test(id)) return null;
  const addr = id.toLowerCase();
  const g = (await geckoTokens([addr]))[addr];
  if (!g) return null;
  const stock = addr.startsWith('0xb200000000000000000000') && /c$/.test(g.symbol);
  return remember({
    id: addr, kind: stock ? 'stock' : 'crypto', symbol: stock ? g.symbol.replace(/c$/, '') : g.symbol, ticker: stock ? g.symbol : undefined,
    name: g.name, mint: addr, token: addr, maxLev: 1, icon: g.icon, mcap: g.mcap, liquidity: g.liquidity, price: g.price,
  });
}

export function useCatalog() {
  const [cat, setCat] = useState<Catalog | null>(null);
  const [error, setError] = useState<string>();
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    setError(undefined);
    loadCatalog(n > 0).then((c) => alive && setCat(c)).catch((e) => alive && setError(`${(e as Error).message} Markets couldn't load.`));
    const h = setInterval(() => { loadCatalog().then((c) => alive && setCat(c)).catch(() => {}); }, 90_000);
    return () => { alive = false; clearInterval(h); };
  }, [n]);
  return { cat, error, reload: () => setN((x) => x + 1) };
}

/* ---------- live prices ---------- */
/** usdPrice: the oracle or market price (what P&L and liquidation use). src names where it came from. t: when that
 *  price was current (a Pyth price carries its own age; the others are stamped when read). */
export type Px = { usdPrice: number; change24h?: number; liquidity?: number; t: number; bid?: number; ask?: number; fundingPctHr?: number; src?: string };
/** Last price seen for each key, shared by every practice screen, so a page opens on the price the list just showed. */
const PX = new Map<string, Px>();
/** A trade only opens or closes on a price at most this old. */
export const FRESH_MS = 20_000;
export const isFresh = (p?: Px) => !!p && Date.now() - p.t < FRESH_MS;

/** GeckoTerminal facts for these tokens: a token from the catalog is read with its whole list, the rest together. */
async function geckoGrouped(tokens: string[]) {
  const groups = new Set<number>(), rest: string[] = [];
  for (const t of tokens) { const g = GROUP_OF.get(t); if (g === undefined) rest.push(t); else groups.add(g); }
  const reads = await Promise.all([...[...groups].sort().map((g) => geckoTokens(GROUPS[g]!)), ...(rest.length ? [geckoTokens(rest.sort())] : [])]);
  return Object.assign({}, ...reads) as Record<string, GeckoToken>;
}

/** One read of every source these keys need, each settling on its own: one source being down never blanks another's
 *  prices. Pyth on Base leads where it has a price under a minute old; then Coinbase Exchange; then GeckoTerminal. A
 *  Pyth price older than that is still returned with its real age when nothing else has one (it can't trade). */
export async function readPrices(keys: string[]): Promise<{ prices: Record<string, Px>; errors: (Error & { status?: number })[] }> {
  const srcs = keys.map((k) => [k, srcOf(k)] as const);
  const fail = (e: unknown) => (e instanceof Error ? e : new Error(String(e)));
  const wantPyth = srcs.some(([, s]) => s.pyth || s.feed), wantCb = srcs.some(([, s]) => s.cb);
  const tokens = [...new Set(srcs.flatMap(([, s]) => (s.token ? [s.token.toLowerCase()] : [])))].sort();
  const [marks, stats, gecko] = await Promise.all([
    wantPyth ? pythMarks().catch(fail) : ([] as PythMark[]),
    wantCb ? coinbaseStats().catch(fail) : ({} as Record<string, CoinbaseStat>),
    tokens.length ? geckoGrouped(tokens).catch(fail) : ({} as Record<string, GeckoToken>),
  ]);
  const errors = [marks, stats, gecko].filter((x): x is Error => x instanceof Error);
  // the freshest mark per Pyth symbol, per "Class:SYM" and per plain symbol ("any:SYM", for a key the catalog hasn't seen)
  const byKey = new Map<string, PythMark>();
  const keep = (k: string | undefined, m: PythMark) => { if (!k) return; const p = byKey.get(k); if (!p || m.age < p.age) byKey.set(k, m); };
  if (!(marks instanceof Error)) for (const m of marks) { keep(m.symbol, m); keep(feedKey(m.symbol), m); keep(pythSym(m.symbol) && `any:${pythSym(m.symbol)}`, m); }
  const now = Date.now();
  const prices: Record<string, Px> = {};
  for (const [k, s] of srcs) {
    const mark = (s.pyth ? byKey.get(s.pyth) : undefined) ?? (s.feed ? byKey.get(s.feed) : undefined);
    const cb = s.cb && !(stats instanceof Error) ? stats[s.cb] : undefined;
    const g = s.token && !(gecko instanceof Error) ? gecko[s.token.toLowerCase()] : undefined;
    const ch = cb?.open ? (cb.last / cb.open - 1) * 100 : undefined;
    if (mark && mark.age < PYTH_STALE_MS) prices[k] = { usdPrice: mark.price, change24h: ch, liquidity: g?.liquidity, t: now - mark.age, src: 'Pyth on Base' };
    else if (cb) prices[k] = { usdPrice: cb.last, change24h: ch, t: now, src: BOOK_VENUE.name };
    else if (g) prices[k] = { usdPrice: g.price, change24h: PX.get(k)?.change24h, liquidity: g.liquidity, t: g.at, src: 'GeckoTerminal' };
    else if (mark) prices[k] = { usdPrice: mark.price, t: now - mark.age, src: 'Pyth on Base' };
    if (prices[k]) PX.set(k, prices[k]);
  }
  return { prices, errors };
}

/** Polls these keys' prices every few seconds while the screen is open. On a 429 or a network error it backs off
 *  (doubling, up to a minute) and says so; it never fills in a price it didn't receive. */
export function usePrices(mints: string[], ms = 8000) {
  const key = useMemo(() => [...new Set(mints.filter(Boolean))].sort().join(','), [mints]);
  const snap = () => Object.fromEntries(key ? key.split(',').flatMap((m) => (PX.has(m) ? [[m, PX.get(m)!]] : [])) : []) as Record<string, Px>;
  const [prices, setPrices] = useState<Record<string, Px>>(snap);
  const [error, setError] = useState<string>();
  const [at, setAt] = useState(0);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!key) return;
    setPrices(snap());
    let alive = true;
    let delay = ms;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const all = key.split(',');
    const run = async () => {
      const { prices: next, errors: errs } = await readPrices(all);
      if (!alive) return;
      const t = Date.now();
      if (Object.keys(next).length) { setPrices((p) => ({ ...p, ...next })); setAt(t); }
      if (!errs.length) { setError(undefined); delay = ms; } else {
        // back off only when nothing answered; a partial answer keeps the working sources on their normal pace
        delay = Object.keys(next).length ? ms : Math.min(60_000, Math.max(ms * 2, delay * 2));
        const s = Math.round(delay / 1000);
        const e = errs[0]!;
        setError(e.status === 429
          ? `${e.message.replace(/ is rate limiting reads\.$/, '')} is rate limiting price reads. Trying again in ${s}s.`
          : `${e.message} Trying again in ${s}s.`);
      }
      if (alive) timer = setTimeout(run, delay);
    };
    run();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [key, ms, n]); // eslint-disable-line react-hooks/exhaustive-deps
  return { prices, error, at, reload: () => setN((x) => x + 1) };
}

/** Veranta's open fee for this side right now: the maker rate when the trade evens open interest (its side is the
 *  lighter one), the taker rate when it adds to the heavier side (Veranta's own rule). */
export function verantaFeePct(m: Pick<Market, 'takerPct' | 'makerPct'>, side: Side, oi?: { oiLong?: number; oiShort?: number }) {
  if (m.takerPct === undefined) return undefined;
  if (m.makerPct === undefined || oi?.oiLong === undefined || oi.oiShort === undefined) return m.takerPct;
  const evens = side === 'long' ? oi.oiLong < oi.oiShort : oi.oiShort < oi.oiLong;
  return evens ? m.makerPct : m.takerPct;
}

/* ---------- the paper book ---------- */
export const START = 10_000;
export type Side = 'long' | 'short';
export type Position = {
  id: string; marketId: string; kind: Kind; symbol: string; name: string; mint: string;
  icon?: string; stockSym?: string; art?: Market['art'];
  side: Side; lev: number; margin: number; entry: number; openedAt: number;
  /** Paid up front out of the paper balance (Veranta's open fee, taker or maker) on the notional. */
  openFee: number;
  /** Percent of the notional per hour while open, when the trade opened: Veranta's funding plus borrow for this side
   *  (negative: this side is paid). Perps only. */
  borrowPctHr: number;
  /** Veranta perps: where it trades, and the taker fee % that closing will cost. */
  venue?: Venue;
  closeFeePct?: number;
  /** The Coinbase Exchange market whose book it closes against; none: it closes at the oracle price. */
  cb?: string;
};
export type Closed = Position & {
  exit: number; closedAt: number; borrow: number; closeFee?: number;
  /** Net of every fee, borrow and funding. */ pnl: number; reason: 'closed' | 'liquidated';
};
/** A resting paper limit order on a Veranta perp: it waits until the live book (or, with no book, the oracle price)
 *  trades through its price, then fills at it. Its margin and fee are set aside from the paper balance until it fills or
 *  is cancelled. */
export type Order = {
  id: string; marketId: string; venue: BookVenue; symbol: string; name: string; mint: string;
  icon?: string; stockSym?: string; art?: Market['art'];
  side: Side; lev: number; margin: number; limit: number; fee: number; takerPct: number; fundingPctHr: number; createdAt: number;
  /** The Coinbase Exchange market whose book it waits on; none: it waits on the oracle price. */
  cb?: string;
};
/** One round of a game (../games/catalog.ts) played with practice money. The stake leaves the balance at the start;
 *  the payout (stake × multiplier, 0 on a loss) comes back at the end. `lines` is the round's receipt. */
export type GameRun = {
  id: string; gameId: string; name: string; stake: number; startedAt: number; endsAt?: number;
  result?: 'won' | 'lost' | 'push' | 'abandoned'; payout?: number; pnl?: number; endedAt?: number;
  lines?: [string, string][];
};
export type Book = {
  v: 1; balance: number; open: Position[]; closed: Closed[]; startedAt: number; orders?: Order[];
  /** Practice clashes against Clashy Bot (./paper-clash.ts): the one in play, and the finished ones (newest first). */
  liveClash?: PaperClash | null; clashes?: PaperClash[];
  /** Games (../games): the round in play, and the finished ones (newest first). */
  liveGame?: GameRun | null; games?: GameRun[];
};

const fresh = (): Book => ({ v: 1, balance: START, open: [], closed: [], startedAt: Date.now() });
export const notional = (p: Pick<Position, 'margin' | 'lev'>) => p.margin * p.lev;
/** The price move on the notional: size × leverage × move. */
export const movePnl = (p: Pick<Position, 'margin' | 'lev' | 'side' | 'entry'>, price: number) =>
  notional(p) * (p.side === 'long' ? price / p.entry - 1 : 1 - price / p.entry);
/** Borrow or funding so far: the hourly rate on the notional, by the hour (an approximation: the real rate moves). */
export const borrowCost = (p: Pick<Position, 'kind' | 'margin' | 'lev' | 'borrowPctHr' | 'openedAt'>, now = Date.now()) =>
  p.kind === 'perp' ? notional(p) * (p.borrowPctHr / 100) * (Math.max(0, now - p.openedAt) / 3_600_000) : 0;
/** Order books: the taker fee on the position's value at this price, paid when it closes at the market. */
export const closeFeeAt = (p: Pick<Position, 'margin' | 'lev' | 'entry' | 'closeFeePct'>, price: number) =>
  p.closeFeePct ? (notional(p) * (price / p.entry) * p.closeFeePct) / 100 : 0;
/** What closing now would hand back: margin + move − borrow or funding − the closing fee (never below zero). */
export const equityOf = (p: Position, price: number, now = Date.now()) => Math.max(0, p.margin + movePnl(p, price) - borrowCost(p, now) - closeFeeAt(p, price));
/** Live profit, net of the open fee and borrow: exactly what closing now would add to the record. */
export const pnlOf = (p: Position, price: number, now = Date.now()) => equityOf(p, price, now) - p.margin - p.openFee;
/** Where the loss eats the whole margin. Spot (1x long) can't be liquidated, so null. */
export function liqPrice(p: Pick<Position, 'kind' | 'side' | 'lev' | 'margin' | 'entry' | 'borrowPctHr' | 'openedAt'>, now = Date.now()) {
  if (p.kind !== 'perp' || p.lev <= 1) return null;
  const n = notional(p);
  const left = p.margin - borrowCost(p, now);
  return p.side === 'long' ? Math.max(0, p.entry * (1 - left / n)) : p.entry * (1 + left / n);
}
export const isLiquidated = (p: Position, price: number, now = Date.now()) => p.kind === 'perp' && p.margin + movePnl(p, price) - borrowCost(p, now) <= 0;

const validBook = (b: unknown): b is Book => {
  const x = b as Book;
  return !!x && x.v === 1 && typeof x.balance === 'number' && Array.isArray(x.open) && Array.isArray(x.closed);
};
const books = new Map<string, Book>();
const subs = new Set<() => void>();
let queue: Promise<unknown> = Promise.resolve();
const storeKey = (owner: string) => `clashy:practice:v1:${owner}`;

async function loadBook(k: string): Promise<Book> {
  const have = books.get(k);
  if (have) return have;
  let b = fresh();
  try {
    const raw = await AsyncStorage.getItem(k);
    if (raw) { const parsed = JSON.parse(raw); if (validBook(parsed)) b = parsed; }
  } catch { /* unreadable storage: start a fresh book */ }
  books.set(k, books.get(k) ?? b);
  return books.get(k)!;
}
/** Every change goes through one queue, so a liquidation and a tap on Close can't both settle the same trade. */
function mutate(k: string, fn: (b: Book) => Book): Promise<Book> {
  const run = queue.then(async () => {
    const next = fn(await loadBook(k));
    books.set(k, next);
    subs.forEach((f) => f());
    try { await AsyncStorage.setItem(k, JSON.stringify(next)); } catch { throw new Error("Saved for now, but this device wouldn't store it. It will be gone when the app closes."); }
    return next;
  });
  queue = run.catch(() => {});
  return run;
}
const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const round2 = (n: number) => Math.round(n * 100) / 100;

export type OpenArgs = {
  side: Side; lev: number; margin: number; price: Px; openFeePct: number; borrowPctHr: number;
  /** Veranta perps: the average price this size fills at, walking the live book (or the oracle price, with no book). */
  fillPrice?: number;
};
/** fundingPctHr: the long funding rate (a short pays the opposite) unless sidePctHr gives this side's own rate.
 *  feePct: Veranta's fee for this side now (else the market's maker rate). */
export type PlaceArgs = { side: Side; lev: number; margin: number; limit: number; fundingPctHr: number; sidePctHr?: number; feePct?: number; bestBid?: number; bestAsk?: number };
const waitText = (m: Pick<Market, 'cb'>) => (m.cb ? `Waiting for ${BOOK_VENUE.name}'s live order book.` : 'Waiting for a fresh oracle price.');

/** The player's paper book: per wallet when signed in, per device otherwise. */
export function usePractice() {
  const w = useWallet();
  const owner = w.signer?.address?.toLowerCase();
  const k = w.status === 'loading' ? null : storeKey(owner ?? 'device');
  const [book, setBook] = useState<Book | null>(k ? books.get(k) ?? null : null);
  useEffect(() => {
    if (!k) return;
    let alive = true;
    const sync = () => { const b = books.get(k); if (alive && b) setBook(b); };
    subs.add(sync);
    setBook(books.get(k) ?? null);
    loadBook(k).then((b) => alive && setBook(b));
    return () => { alive = false; subs.delete(sync); };
  }, [k]);

  const open = useCallback((m: Market, a: OpenArgs) => {
    if (!k) return Promise.reject(new Error('Still loading your paper balance'));
    return mutate(k, (b) => {
      if (!isFresh(a.price)) throw new Error('Waiting for a fresh live price. Try again in a few seconds.');
      if (a.side === 'short' && m.kind !== 'perp') throw new Error('Only perps can go short');
      const book = isBookVenue(m.venue);
      if (book && !(a.fillPrice && a.fillPrice > 0)) throw new Error(waitText(m));
      const lev = m.kind === 'perp' ? Math.min(m.maxLev, Math.max(1, Math.round(a.lev))) : 1;
      const margin = round2(a.margin);
      if (!(margin >= 1)) throw new Error('At least $1');
      if (book && m.minUsd && margin * lev < m.minUsd) throw new Error(`${VENUES[m.venue!].name}'s smallest order is $${m.minUsd} of position size`);
      const openFee = m.kind === 'perp' ? round2(((margin * lev) * a.openFeePct) / 100) : 0;
      if (margin + openFee > b.balance + 1e-9) throw new Error(`You have $${b.balance.toFixed(2)} of paper cash`);
      const p: Position = {
        id: newId(), marketId: m.id, kind: m.kind, symbol: m.symbol, name: m.name, mint: m.mint, icon: m.icon, stockSym: m.stockSym, art: m.art,
        side: a.side, lev, margin, entry: book ? a.fillPrice! : a.price.usdPrice, openedAt: Date.now(), openFee, borrowPctHr: m.kind === 'perp' ? a.borrowPctHr : 0,
        ...(book ? { venue: m.venue, closeFeePct: m.takerPct, cb: m.cb } : {}),
      };
      return { ...b, balance: round2(b.balance - margin - openFee), open: [p, ...b.open] };
    }).then((b) => b.open[0]);
  }, [k]);

  /** Close at the live price (spot), or at `fillPrice`: what the size fills at on the book (or the oracle price). A
   *  liquidation settles at the mark price and hands nothing back. */
  const close = useCallback((id: string, price: Px, reason: Closed['reason'] = 'closed', fillPrice?: number) => {
    if (!k) return Promise.reject(new Error('Still loading your paper balance'));
    let done: Closed | undefined;
    return mutate(k, (b) => {
      const p = b.open.find((x) => x.id === id);
      if (!p) throw new Error('This trade was already closed');
      if (!isFresh(price)) throw new Error('Waiting for a fresh live price. Try again in a few seconds.');
      const book = isBookVenue(p.venue);
      if (book && reason === 'closed' && !(fillPrice && fillPrice > 0)) throw new Error(waitText(p));
      const now = Date.now();
      const exit = book && reason === 'closed' ? fillPrice! : price.usdPrice;
      const back = reason === 'liquidated' ? 0 : equityOf(p, exit, now);
      const closeFee = book && reason === 'closed' ? closeFeeAt(p, exit) : 0;
      done = { ...p, exit, closedAt: now, borrow: borrowCost(p, now), closeFee, pnl: back - p.margin - p.openFee, reason };
      return { ...b, balance: round2(b.balance + back), open: b.open.filter((x) => x.id !== id), closed: [done, ...b.closed].slice(0, 200) };
    }).then(() => done!);
  }, [k]);

  /** Rest a limit order on a Veranta perp: margin and fee are set aside now. */
  const place = useCallback((m: Market, a: PlaceArgs) => {
    if (!k) return Promise.reject(new Error('Still loading your paper balance'));
    return mutate(k, (b) => {
      if (!isBookVenue(m.venue) || m.takerPct === undefined || m.makerPct === undefined) throw new Error('Limit orders are for perps');
      const venue = VENUES[m.venue].name;
      if (!(a.limit > 0)) throw new Error('Set a limit price');
      if (a.side === 'long' && a.bestAsk !== undefined && a.limit >= a.bestAsk) throw new Error(`That would fill right away: the best ask is ${fmtPrice(a.bestAsk)}. Use Market, or set a price below it.`);
      if (a.side === 'short' && a.bestBid !== undefined && a.limit <= a.bestBid) throw new Error(`That would fill right away: the best bid is ${fmtPrice(a.bestBid)}. Use Market, or set a price above it.`);
      if (a.bestAsk === undefined || a.bestBid === undefined) throw new Error(waitText(m));
      const lev = Math.min(m.maxLev, Math.max(1, Math.round(a.lev)));
      const margin = round2(a.margin);
      if (!(margin >= 1)) throw new Error('At least $1');
      if (m.minUsd && margin * lev < m.minUsd) throw new Error(`${venue}'s smallest order is $${m.minUsd} of position size`);
      const fee = round2((margin * lev * (a.feePct ?? m.makerPct)) / 100);
      if (margin + fee > b.balance + 1e-9) throw new Error(`You have $${b.balance.toFixed(2)} of paper cash`);
      const o: Order = {
        id: newId(), marketId: m.id, venue: m.venue, symbol: m.symbol, name: m.name, mint: m.mint, icon: m.icon, stockSym: m.stockSym, art: m.art,
        side: a.side, lev, margin, limit: a.limit, fee, takerPct: m.takerPct, fundingPctHr: a.sidePctHr ?? (a.side === 'long' ? a.fundingPctHr : -a.fundingPctHr), createdAt: Date.now(), cb: m.cb,
      };
      return { ...b, balance: round2(b.balance - margin - fee), orders: [o, ...(b.orders ?? [])] };
    }).then((b) => b.orders![0]);
  }, [k]);

  const cancel = useCallback((id: string) => {
    if (!k) return Promise.reject(new Error('Still loading your paper balance'));
    return mutate(k, (b) => {
      const o = (b.orders ?? []).find((x) => x.id === id);
      if (!o) throw new Error('This order already filled or was cancelled');
      return { ...b, balance: round2(b.balance + o.margin + o.fee), orders: (b.orders ?? []).filter((x) => x.id !== id) };
    });
  }, [k]);

  /** The book traded through a resting order: it becomes a position at its limit price (a maker fill). */
  const fillOrder = useCallback((id: string) => {
    if (!k) return Promise.reject(new Error('Still loading your paper balance'));
    let made: Position | undefined;
    return mutate(k, (b) => {
      const o = (b.orders ?? []).find((x) => x.id === id);
      if (!o) return b;
      made = {
        id: newId(), marketId: o.marketId, kind: 'perp', symbol: o.symbol, name: o.name, mint: o.mint, icon: o.icon, stockSym: o.stockSym, art: o.art,
        side: o.side, lev: o.lev, margin: o.margin, entry: o.limit, openedAt: Date.now(), openFee: o.fee, borrowPctHr: o.fundingPctHr,
        venue: o.venue, closeFeePct: o.takerPct, cb: o.cb,
      };
      return { ...b, open: [made, ...b.open], orders: (b.orders ?? []).filter((x) => x.id !== id) };
    }).then(() => made);
  }, [k]);

  /** Start a practice clash: the stake leaves the paper balance until the bell. */
  const startClash = useCallback((c: Omit<PaperClash, 'id'>) => {
    if (!k) return Promise.reject(new Error('Still loading your paper balance'));
    return mutate(k, (b) => {
      if (b.liveClash) throw new Error('Finish the clash in play first');
      if (!(c.stake >= 1)) throw new Error('At least $1');
      if (c.stake > b.balance + 1e-9) throw new Error(`You have $${b.balance.toFixed(2)} of practice money`);
      return { ...b, balance: round2(b.balance - c.stake), liveClash: { ...c, id: newId() } };
    }).then((b) => b.liveClash!);
  }, [k]);

  /** The bell (or a knockout): settle at this live price; the stake comes back with what it won, or less what it lost. */
  const finishClash = useCallback((id: string, exit: number, ko?: 'you' | 'bot') => {
    if (!k) return Promise.reject(new Error('Still loading your paper balance'));
    let done: PaperClash | undefined;
    return mutate(k, (b) => {
      const c = b.liveClash;
      if (!c || c.id !== id) { done = b.clashes?.find((x) => x.id === id); return b; }
      const r = settle(c, exit);
      done = { ...c, exit, endedAt: Date.now(), ...r, ko };
      return { ...b, balance: round2(b.balance + c.stake + r.pnl), liveClash: null, clashes: [done, ...(b.clashes ?? [])].slice(0, 100) };
    }).then(() => done!);
  }, [k]);

  /** The app was closed through the bell, so there is no price at the bell to settle on: the stake comes back. */
  const abandonClash = useCallback((id: string) => {
    if (!k) return Promise.reject(new Error('Still loading your paper balance'));
    return mutate(k, (b) => {
      const c = b.liveClash;
      if (!c || c.id !== id) return b;
      const done: PaperClash = { ...c, endedAt: Date.now(), result: 'abandoned', pnl: 0 };
      return { ...b, balance: round2(b.balance + c.stake), liveClash: null, clashes: [done, ...(b.clashes ?? [])].slice(0, 100) };
    });
  }, [k]);

  /** Start a game round: the stake leaves the practice balance until the round ends. */
  const startGame = useCallback((g: { gameId: string; name: string; stake: number; endsAt?: number }) => {
    if (!k) return Promise.reject(new Error('Still loading your practice balance'));
    return mutate(k, (b) => {
      if (!(g.stake >= 1)) throw new Error('At least $1');
      if (g.stake > b.balance + 1e-9) throw new Error(`You have $${b.balance.toFixed(2)} of practice money`);
      // a round left open (the app closed mid-round) is refunded before the next one starts
      const left = b.liveGame;
      const games = left ? [{ ...left, result: 'abandoned' as const, payout: left.stake, pnl: 0, endedAt: Date.now() }, ...(b.games ?? [])] : b.games ?? [];
      const run: GameRun = { id: newId(), gameId: g.gameId, name: g.name, stake: round2(g.stake), startedAt: Date.now(), endsAt: g.endsAt };
      return { ...b, balance: round2(b.balance + (left ? left.stake : 0) - g.stake), liveGame: run, games: games.slice(0, 200) };
    }).then((b) => b.liveGame!);
  }, [k]);

  /** End a game round: pay out stake × mult (0 on a loss, 1 on a push), with its receipt. */
  const finishGame = useCallback((id: string, mult: number, lines: [string, string][] = []) => {
    if (!k) return Promise.reject(new Error('Still loading your practice balance'));
    let done: GameRun | undefined;
    return mutate(k, (b) => {
      const g = b.liveGame;
      if (!g || g.id !== id) { done = b.games?.find((x) => x.id === id); return b; }
      const payout = round2(Math.max(0, g.stake * mult));
      const result: GameRun['result'] = Math.abs(payout - g.stake) < 0.005 ? 'push' : payout > g.stake ? 'won' : 'lost';
      done = { ...g, payout, pnl: round2(payout - g.stake), result, endedAt: Date.now(), lines };
      return { ...b, balance: round2(b.balance + payout), liveGame: null, games: [done, ...(b.games ?? [])].slice(0, 200) };
    }).then(() => done!);
  }, [k]);

  /** No price to settle on (the feed went quiet through the bell): the stake comes back. */
  const abandonGame = useCallback((id: string) => {
    if (!k) return Promise.reject(new Error('Still loading your practice balance'));
    return mutate(k, (b) => {
      const g = b.liveGame;
      if (!g || g.id !== id) return b;
      const done: GameRun = { ...g, result: 'abandoned', payout: g.stake, pnl: 0, endedAt: Date.now() };
      return { ...b, balance: round2(b.balance + g.stake), liveGame: null, games: [done, ...(b.games ?? [])].slice(0, 200) };
    });
  }, [k]);

  const reset = useCallback(() => (k ? mutate(k, () => fresh()) : Promise.reject(new Error('Still loading your paper balance'))), [k]);

  return { book, ready: !!book, signedIn: !!owner, open, close, place, cancel, fillOrder, startClash, finishClash, abandonClash, startGame, finishGame, abandonGame, reset };
}
export type Practice = ReturnType<typeof usePractice>;

/** While a practice screen is open: settle any trade whose live price has eaten its whole margin as "Liquidated".
 *  Only fresh prices count; nothing runs while the app is closed. Returns the last liquidation, for a notice. */
export function useLiquidations(pr: Practice, prices: Record<string, Px>) {
  const busy = useRef(new Set<string>());
  const [last, setLast] = useState<Closed | null>(null);
  useEffect(() => {
    if (!pr.book) return;
    for (const p of pr.book.open) {
      const px = prices[p.mint];
      if (!px || !isFresh(px) || busy.current.has(p.id) || !isLiquidated(p, px.usdPrice)) continue;
      busy.current.add(p.id);
      pr.close(p.id, px, 'liquidated').then(setLast).catch(() => {}).finally(() => busy.current.delete(p.id));
    }
  }, [pr.book, prices]); // eslint-disable-line react-hooks/exhaustive-deps
  return { last, dismiss: () => setLast(null) };
}

export type Quote = { bid?: number; ask?: number; t: number };
/** While Practice is open: a resting limit order fills when the market trades through its price (the best ask at or
 *  below a buy, the best bid at or above a sell; with no book on Base, the oracle price). `live` passes the best bid and
 *  ask of a book already streaming on screen; any other market with a resting order is read fresh every 3 s: a book
 *  snapshot from Coinbase Exchange, or the oracle price. Nothing runs while the app is closed. Returns the last fill,
 *  for a notice. */
export function useOrderFills(pr: Practice, live?: Record<string, Quote>) {
  const busy = useRef(new Set<string>());
  const [last, setLast] = useState<Position | null>(null);
  const [snap, setSnap] = useState<Record<string, Quote>>({});
  const orders = pr.book?.orders ?? [];
  const need = [...new Set(orders.filter((o) => !live?.[o.mint]).map((o) => `${o.venue}|${o.mint}`))].sort().join(',');
  useEffect(() => {
    if (!need) return;
    let alive = true;
    const run = () => {
      for (const x of need.split(',')) {
        const [venue, mint] = x.split('|') as [BookVenue, string];
        const oracle = () => readPrices([mint]).then(({ prices }) => {
          const p = prices[mint];
          if (alive && p && isFresh(p)) setSnap((s) => ({ ...s, [mint]: { bid: p.usdPrice, ask: p.usdPrice, t: p.t } }));
        });
        readBook(venue, mint.slice(4)).then((b) => {
          if (alive && b.bids[0] && b.asks[0]) setSnap((s) => ({ ...s, [mint]: { bid: b.bids[0]![0], ask: b.asks[0]![0], t: b.t } }));
        }).catch((e) => (e instanceof VenueError && e.status === 404 ? oracle() : undefined)).catch(() => {});
      }
    };
    run();
    const h = setInterval(run, 3000);
    return () => { alive = false; clearInterval(h); };
  }, [need]);
  useEffect(() => {
    for (const o of orders) {
      const q = live?.[o.mint] ?? snap[o.mint];
      if (!q || Date.now() - q.t > 6000 || busy.current.has(o.id)) continue;
      const hit = o.side === 'long' ? q.ask !== undefined && q.ask <= o.limit : q.bid !== undefined && q.bid >= o.limit;
      if (!hit) continue;
      busy.current.add(o.id);
      pr.fillOrder(o.id).then((p) => p && setLast(p)).catch(() => {}).finally(() => busy.current.delete(o.id));
    }
  }, [pr.book, live, snap]); // eslint-disable-line react-hooks/exhaustive-deps
  return { last, dismiss: () => setLast(null) };
}

/** Account value (cash + what every open trade would hand back now), all-time and closed-today P&L, win rate. */
export function summary(b: Book, prices: Record<string, Px>, now = Date.now()) {
  let inTrades = 0;
  let priced = true;
  let openPnl = 0;
  for (const p of b.open) {
    const px = prices[p.mint];
    if (!px) { priced = false; inTrades += p.margin; continue; }
    inTrades += equityOf(p, px.usdPrice, now);
    openPnl += pnlOf(p, px.usdPrice, now);
  }
  const midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
  const today = b.closed.filter((c) => c.closedAt >= midnight.getTime()).reduce((a, c) => a + c.pnl, 0);
  const realized = b.closed.reduce((a, c) => a + c.pnl, 0);
  const wins = b.closed.filter((c) => c.pnl > 0).length;
  const reserved = (b.orders ?? []).reduce((a, o) => a + o.margin + o.fee, 0) + (b.liveClash?.stake ?? 0);
  inTrades += reserved;
  const value = b.balance + inTrades;
  return { value, inTrades, priced, openPnl, allTime: value - START, today, realized, wins, trades: b.closed.length, winRate: b.closed.length ? (wins / b.closed.length) * 100 : null };
}

/* ---------- formatting ---------- */
/** "$73.27", "$64,384.48", "$0.006073": enough digits that a memecoin's price isn't "$0.00". */
export function fmtPrice(n?: number) {
  if (n === undefined || !Number.isFinite(n)) return '–';
  if (n >= 1) return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (n <= 0) return '$0';
  const d = Math.min(12, Math.max(2, Math.ceil(-Math.log10(n)) + 3));
  return `$${n.toFixed(d)}`;
}
export const signedUsd = (n: number) => `${n >= 0 ? '+' : '−'}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const signedPct = (n: number) => `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(Math.abs(n) >= 100 ? 0 : 2)}%`;
export function ago(t?: string | number) {
  if (t === undefined) return '–';
  const ms = Date.now() - (typeof t === 'number' ? t : Date.parse(t));
  if (!Number.isFinite(ms)) return '–';
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  const d = Math.round(h / 24);
  return d < 60 ? `${d}d ago` : `${Math.round(d / 30)}mo ago`;
}
export const kindLabel: Record<Kind, string> = { stock: 'Tokenized stock', crypto: 'Crypto', perp: 'Perpetual', meme: 'Trending on Base' };
export { BOOK_VENUE, VENUES, isBookVenue, type BookVenue, type Venue } from './venues';
