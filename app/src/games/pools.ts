// Pool preferences preserve each game's theme. Eligibility always comes from Veranta's runtime catalog.
export const GAME_ALIAS: Record<string, string> = { XAU: 'GOLD', XAG: 'SILVER', WTI: 'WTIOIL', CLLF7: 'WTIOIL', BRENTF7: 'BRENT', US500: 'SPY', US100: 'QQQ', GOOG: 'GOOGL' };
export const POOLS = {
  majors: ['BTC', 'ETH', 'SOL'],
  alts: ['HYPE', 'SUI', 'XRP', 'DOGE', 'BNB', 'AVAX', 'LINK', 'NEAR', 'TAO', 'ZEC', 'AERO', 'ENA', 'LTC', 'ADA', 'AAVE', 'UNI', 'RENDER', 'ONDO'],
  memes: [], // Veranta's live meme group (plus DOGE, CASHCAT, USELESS); never a fixed eligibility list
  stocks: ['NVDA', 'TSLA', 'AAPL', 'MSFT', 'AMZN', 'META', 'GOOGL', 'MSTR', 'SNDK', 'SPCX', 'ANT', 'AMD', 'COIN', 'HOOD', 'PLTR', 'NFLX', 'AVGO', 'MU', 'INTC'],
  indexes: ['SPY', 'QQQ'], commodities: ['GOLD', 'SILVER', 'WTIOIL', 'BRENT'], fx: ['EURUSD', 'GBPUSD', 'USDJPY'],
} as const;
export type PoolKey = keyof typeof POOLS;
export type GameMarket = { sym: string; lazer?: number; assetClass?: string; meme?: boolean };
/** Veranta's meme group, plus memecoins it files under other groups. Still only offered while Veranta lists them. */
const MEME_GROUP = 4;
const MEMES_ELSEWHERE = new Set(['DOGE', 'CASHCAT', 'USELESS']);
export type CatalogPair = { from: string; to: string; groupIndex?: number; isPairListed?: boolean; closeOnly?: boolean; lazerFeed?: { feedId?: number }; feed?: { attributes?: { assetType?: string } } };
export function gamePairSymbol(p: Pick<CatalogPair, 'from' | 'to' | 'feed'>): string {
  const raw = (p.feed?.attributes?.assetType === 'fx' ? `${p.from}${p.to}` : p.from).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return GAME_ALIAS[raw] ?? raw;
}
export const gameMarkets = (pairs: CatalogPair[]): GameMarket[] => pairs.flatMap((p) => {
  const cls = p.feed?.attributes?.assetType;
  if (!p.isPairListed || p.closeOnly || !p.lazerFeed?.feedId || /_UPSIDE/.test(p.from) || p.to !== 'USD' && cls !== 'fx') return [];
  const sym = gamePairSymbol(p);
  return [{ sym, lazer: p.lazerFeed.feedId, assetClass: cls, meme: cls === 'crypto' && (p.groupIndex === MEME_GROUP || MEMES_ELSEWHERE.has(sym)) }];
});
export function eligiblePool(keys: string | readonly string[], markets: readonly GameMarket[]): string[] {
  const allowed = new Set(markets.filter((m) => m.lazer).map((m) => m.sym));
  return [...new Set((typeof keys === 'string' ? [keys] : keys).flatMap((key) => key === 'memes'
    ? markets.filter((m) => m.meme).map((m) => m.sym)
    : key in POOLS ? [...POOLS[key as PoolKey]] : [key]))].filter((s) => allowed.has(s));
}
export function gameLineup(g: { engine?: string; pool: string | readonly string[]; p?: Record<string, unknown> }, markets: readonly GameMarket[], quiz: readonly { symbol: string; mcap?: number; liquidity?: number; holders?: number }[] = []): string[] {
  if (g.engine === 'capguess' || g.engine === 'compare' && g.p?.metric && g.p.metric !== 'ch24') {
    const metric = String(g.p?.metric ?? 'mcap') as 'mcap' | 'liquidity' | 'holders';
    return quiz.filter((m) => (m[metric] ?? 0) >= (metric === 'holders' ? 20 : 1)).map((m) => m.symbol);
  }
  const pool = eligiblePool(g.pool, markets);
  const pairs = g.p?.pairs as string[][] | undefined;
  return pairs ? pairs.find((p) => p.every((s) => pool.includes(s))) ?? [] : pool;
}
