// The relay's read-only market cache, GET /mkt/<alias>/<upstream path>. Every player's app shares one cached stream of
// public market reads instead of each phone hitting each upstream's anonymous rate limit. Only the GET endpoints the app
// uses pass (a strict allowlist below); each answer is cached per URL for a short TTL, and concurrent asks for the same
// URL share one upstream read. Upstream errors pass through with their status. Nothing is invented here: a failure is
// passed on, and a live number (a price, a book, a trade, a candle) older than a minute is never served.
//
// Aliases (all public and keyless, checked Nov 23 2026):
//   veranta       https://tx-builder.veranta.xyz   Veranta (formerly Avantis) perps on Base: the pair catalog
//   veranta-data  https://data.veranta.xyz         Veranta's data service: fees, funding, borrow and open interest
//   coinbase      https://api.exchange.coinbase.com  Coinbase Exchange public market data: products, names, 24 h stats,
//                                                     L2 books, candles, trades
//   gecko         https://api.geckoterminal.com/api/v2  GeckoTerminal on the Base network: trending pools, token prices,
//                                                     pools and OHLCV (about 30 reads a minute, so it is cached longest)
//   pyth          the signed Pyth Pro prices posted on Base, decoded from Base blocks by ./tape.ts (no upstream call)
//
// Three big answers are cut down before caching, keeping the upstream's own shape so the app reads either: Coinbase's
// L2 book (about 1 MB for BTC) keeps the best 100 levels a side, Coinbase's all-product stats keep the USD markets'
// 24 h numbers, and Veranta's data snapshot (about 700 KB) keeps the fields Practice shows. Dependency-free: fetch only.
import { tapeMarks } from './tape.ts';

export type MktAnswer = { status: number; body: string; contentType: string };

const UPSTREAM: Record<string, string> = {
  veranta: 'https://tx-builder.veranta.xyz',
  'veranta-data': 'https://data.veranta.xyz',
  coinbase: 'https://api.exchange.coinbase.com',
  gecko: 'https://api.geckoterminal.com/api/v2',
};

const SEC = 1_000, MIN = 60 * SEC;
const ADDR = '0x[0-9a-fA-F]{40}';
/** Uniswap v4 pools are 32-byte ids, the rest are addresses. */
const POOL = '0x[0-9a-fA-F]{40}(?:[0-9a-fA-F]{24})?';
const PRODUCT = '[A-Z0-9]{1,20}-USD';

type Route = {
  alias: string;
  re: RegExp;
  /** How long an answer is served from the cache. */
  ttl: (path: string) => number;
  /** A live number: an answer older than a minute is never served, even through an upstream error. */
  live: boolean;
  /** Cuts a big answer down (same shape as the upstream's). */
  slim?: (j: unknown) => unknown;
};

/* ---------- the cut-downs ---------- */
type CbLevel = [string, string, number?];
const slimBook = (j: unknown) => {
  const b = j as { bids?: CbLevel[]; asks?: CbLevel[]; sequence?: number; time?: string };
  return { bids: (b.bids ?? []).slice(0, 100), asks: (b.asks ?? []).slice(0, 100), sequence: b.sequence, time: b.time };
};
const slimStats = (j: unknown) => {
  const out: Record<string, { stats_24hour: unknown }> = {};
  for (const [id, v] of Object.entries((j ?? {}) as Record<string, { stats_24hour?: unknown }>)) {
    if (id.endsWith('-USD') && v?.stats_24hour) out[id] = { stats_24hour: v.stats_24hour };
  }
  return out;
};
const slimProducts = (j: unknown) => (Array.isArray(j) ? j : [])
  .filter((p: { quote_currency?: string }) => p?.quote_currency === 'USD')
  .map((p: Record<string, unknown>) => ({
    id: p.id, base_currency: p.base_currency, quote_currency: p.quote_currency, status: p.status,
    trading_disabled: p.trading_disabled, base_increment: p.base_increment, quote_increment: p.quote_increment,
  }));
const slimCurrencies = (j: unknown) => (Array.isArray(j) ? j : []).map((c: { id?: string; name?: string }) => ({ id: c.id, name: c.name }));
const KEEP_PAIR = [
  'from', 'to', 'index', 'groupIndex', 'isPairListed', 'leverages', 'openFeeP', 'closeFeeP', 'spreadP', 'minLevPosUSDC',
  'additionalPairParams2', 'fundingRate', 'fundingFeePerHourP', 'marginFee', 'openInterest', 'pairOI', 'pairMaxOI',
] as const;
const slimVeranta = (j: unknown) => {
  const s = (j ?? {}) as { dataVersion?: number; pairInfos?: Record<string, Record<string, unknown>> };
  const pairInfos: Record<string, Record<string, unknown>> = {};
  for (const [k, p] of Object.entries(s.pairInfos ?? {})) pairInfos[k] = Object.fromEntries(KEEP_PAIR.filter((f) => f in p).map((f) => [f, p[f]]));
  return { dataVersion: s.dataVersion, pairInfos };
};

/** GeckoTerminal: a window that ended over two minutes ago won't change, so it keeps longer. */
const geckoOhlcvTtl = (path: string) => {
  const before = Number(/before_timestamp=(\d+)/.exec(path)?.[1]);
  if (before && before < Date.now() / 1000 - 120) return 10 * MIN;
  return /\/ohlcv\/minute/.test(path) ? 30 * SEC : 2 * MIN;
};

const ROUTES: Route[] = [
  // Veranta: the pair catalog (index, leverage, schedule, Pyth feed ids) and the data snapshot (fees, funding, OI)
  { alias: 'veranta', re: /^\/v2\/pairs$/, ttl: () => 60 * SEC, live: false },
  { alias: 'veranta-data', re: /^\/v2\/trading$/, ttl: () => 15 * SEC, live: true, slim: slimVeranta },

  // Coinbase Exchange: the product list and names change rarely; stats, books, trades and candles are live
  { alias: 'coinbase', re: /^\/products$/, ttl: () => 10 * MIN, live: false, slim: slimProducts },
  { alias: 'coinbase', re: /^\/currencies$/, ttl: () => 60 * MIN, live: false, slim: slimCurrencies },
  { alias: 'coinbase', re: /^\/products\/stats$/, ttl: () => 2 * SEC, live: true, slim: slimStats },
  { alias: 'coinbase', re: new RegExp(`^/products/${PRODUCT}/book\\?level=2$`), ttl: () => 1500, live: true, slim: slimBook },
  { alias: 'coinbase', re: new RegExp(`^/products/${PRODUCT}/trades\\?limit=\\d{1,3}$`), ttl: () => 2 * SEC, live: true },
  {
    alias: 'coinbase', re: new RegExp(`^/products/${PRODUCT}/candles\\?granularity=(60|300|900|3600|21600|86400)&start=\\d{10}&end=\\d{10}$`),
    ttl: (p) => (/granularity=(60|300)&/.test(p) ? 15 * SEC : 60 * SEC), live: true,
  },

  // GeckoTerminal, Base network only
  { alias: 'gecko', re: /^\/networks\/base\/trending_pools\?include=base_token&page=[1-3]$/, ttl: () => 60 * SEC, live: true },
  { alias: 'gecko', re: new RegExp(`^/networks/base/tokens/multi/(${ADDR},){0,29}${ADDR}$`), ttl: () => 10 * SEC, live: true },
  { alias: 'gecko', re: new RegExp(`^/networks/base/pools/multi/(${POOL},){0,29}${POOL}$`), ttl: () => 10 * SEC, live: true },
  { alias: 'gecko', re: new RegExp(`^/networks/base/tokens/${ADDR}/info$`), ttl: () => 30 * MIN, live: false },
  { alias: 'gecko', re: new RegExp(`^/networks/base/tokens/${ADDR}/pools\\?page=1$`), ttl: () => 30 * MIN, live: false },
  {
    alias: 'gecko', re: new RegExp(`^/networks/base/pools/${POOL}/ohlcv/(minute|hour|day)\\?aggregate=\\d{1,2}(&before_timestamp=\\d{10})?&limit=\\d{1,4}&currency=usd&token=${ADDR}$`),
    ttl: geckoOhlcvTtl, live: true,
  },
];

/* ---------- the cache ---------- */
type Entry = { at: number; okAt: number; status: number; body: string; contentType: string; pending?: Promise<void> };
const cache = new Map<string, Entry>();
const MAX_ENTRIES = 3_000;
const MAX_BODY = 4_000_000;

/** GeckoTerminal's free API allows about 30 reads a minute for everyone behind this relay: keep under 25. */
const geckoCalls: number[] = [];
const geckoBudget = () => {
  const now = Date.now();
  while (geckoCalls.length && now - geckoCalls[0]! > MIN) geckoCalls.shift();
  if (geckoCalls.length >= 25) return false;
  geckoCalls.push(now);
  return true;
};

const json = (status: number, data: unknown): MktAnswer => ({ status, body: JSON.stringify(data), contentType: 'application/json' });

async function read(alias: string, path: string, route: Route, entry: Entry, had: boolean) {
  const keep = (e: Entry) => had && !!e.body && e.status === 200 && (!route.live || Date.now() - e.okAt <= MIN);
  if (alias === 'gecko' && !geckoBudget()) {
    // a list keeps its last good answer through the limit; a live number only while it is under a minute old
    if (!keep(entry)) Object.assign(entry, json(429, { error: 'GeckoTerminal allows about 30 reads a minute and the relay is at its share. Try again in a minute.' }));
    entry.at = Date.now();
    return;
  }
  try {
    const r = await fetch(`${UPSTREAM[alias]}${path}`, {
      headers: { accept: 'application/json', 'user-agent': 'clashy-relay/0.1' },
      signal: AbortSignal.timeout(10_000),
    });
    let body = await r.text();
    if (body.length > MAX_BODY) throw new Error('answer too large');
    if (r.ok && route.slim) {
      try { body = JSON.stringify(route.slim(JSON.parse(body))); } catch { throw new Error('sent an answer that is not JSON'); }
    }
    if (r.ok || !keep(entry)) {
      entry.status = r.status;
      entry.body = body;
      entry.contentType = r.headers.get('content-type')?.split(';')[0] || 'application/json';
    }
    if (r.ok) entry.okAt = Date.now();
  } catch (e) {
    if (!keep(entry)) Object.assign(entry, json(502, { error: `${alias} unreachable: ${(e as Error).message}` }));
  }
  entry.at = Date.now();
}

/**
 * One read through the cache. `pathWithQuery` is what follows /mkt, e.g. `/coinbase/products/BTC-USD/book?level=2`.
 * Answers 400 for a malformed path, 404 for anything not on the allowlist.
 */
export async function mkt(pathWithQuery: string): Promise<MktAnswer> {
  if (pathWithQuery.length > 4_000 || /\.\.|%2e|%2f|\\|#/i.test(pathWithQuery)) return json(400, { error: 'bad path' });
  const m = /^\/([a-z-]{2,16})(\/.*)$/.exec(pathWithQuery);
  if (!m) return json(404, { error: 'not a market endpoint' });
  const [, alias, path] = m as unknown as [string, string, string];

  if (alias === 'pyth') {
    if (path !== '/marks') return json(404, { error: 'not a market endpoint' });
    try {
      const t = tapeMarks();
      return json(200, { ok: true, at: t.at, marks: t.marks });
    } catch (e) {
      return json(503, { error: `The Pyth-on-Base tape isn't readable right now: ${(e as Error).message}` });
    }
  }

  const route = ROUTES.find((r) => r.alias === alias && r.re.test(path));
  if (!route) return json(404, { error: 'not a market endpoint' });

  const key = `${alias}${path}`;
  const hit = cache.get(key);
  if (hit?.pending) { await hit.pending; return answer(cache.get(key) ?? hit, route); }
  // an error is kept only a few seconds, so a rate limit never sticks for a list's long TTL
  if (hit && Date.now() - hit.at < (hit.status === 200 ? route.ttl(path) : Math.min(route.ttl(path), 5 * SEC))) return answer(hit, route);

  const entry: Entry = hit ?? { at: 0, okAt: 0, status: 502, body: '', contentType: 'application/json' };
  entry.pending = read(alias, path, route, entry, !!hit).finally(() => { entry.pending = undefined; });
  cache.set(key, entry);
  if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  await entry.pending;
  return answer(entry, route);
}

/** A live number older than a minute is never served. */
function answer(e: Entry, route: Route): MktAnswer {
  if (e.status === 200 && route.live && Date.now() - e.okAt > MIN) return json(504, { error: 'The upstream has not answered for over a minute, so the relay has no fresh copy.' });
  return { status: e.status, body: e.body, contentType: e.contentType };
}
