// The cap quizzes share real Base token facts, not ticker-only matches to arbitrary trending tokens.
// These are the same native Base project addresses used by Practice. Eligibility still comes from /v2/pairs.
import type { GameMarket } from './pools.ts';
export type QuizCoin = { id: string; symbol: string; name: string; mint: string; token: string; kind: 'meme'; maxLev: number; icon?: string; mcap?: number; liquidity?: number; holders?: number; holderError?: string };
const TOKENS: Record<string, string> = {
  '0x940181a94a35a4569e4529a3cdfb74e38fd98631': 'AERO',
  '0x0b3e328455c4059eeb9e3f84b5543f74e24e7e1b': 'VIRTUAL',
  '0xacfe6019ed1a7dc6f7b508c02d1b04ec88cc21bf': 'VVV',
};
type Attributes = { address?: string; symbol?: string; name?: string; image_url?: string; market_cap_usd?: string | null; total_reserve_in_usd?: string; reserve_in_usd?: string; holders?: { count?: number } };
type Data = { id?: string; attributes?: Attributes; relationships?: { base_token?: { data?: { id?: string } } } };
type Reply = { data?: Data[] | Data; included?: Data[] };
type Read = (path: string) => Promise<Reply>;
const positive = (x: unknown) => { const n = Number(x); return Number.isFinite(n) && n > 0 ? n : undefined; };
export async function loadQuizCoins(read: Read, markets: readonly GameMarket[], holders = false): Promise<QuizCoin[]> {
  const listed = new Set(markets.filter((m) => m.lazer && m.assetClass === 'crypto').map((m) => m.sym));
  const answers = await Promise.allSettled([
    read(`/networks/base/tokens/multi/${Object.keys(TOKENS).join(',')}`),
    ...[1, 2, 3].map((page) => read(`/networks/base/trending_pools?include=base_token&page=${page}`)),
  ]);
  const coins = new Map<string, QuizCoin>();
  for (const [i, answer] of answers.entries()) {
    if (answer.status !== 'fulfilled') continue;
    const r = answer.value;
    const rows = Array.isArray(r.data) ? r.data : [];
    const included = new Map((r.included ?? []).map((t) => [t.id, t.attributes]));
    for (const row of rows) {
      const token = i === 0 ? row.attributes : included.get(row.relationships?.base_token?.data?.id);
      const a = row.attributes;
      const address = token?.address?.toLowerCase(), symbol = token?.symbol?.toUpperCase();
      if (!token || !a || !address || !symbol || !listed.has(symbol) || coins.has(symbol)) continue;
      // Prefer the canonical project token when we know it. Never call a wrapper's supply the native coin's cap.
      if (Object.values(TOKENS).includes(symbol) && TOKENS[address] !== symbol) continue;
      if (['BTC', 'ETH', 'SOL'].includes(symbol)) continue;
      coins.set(symbol, { id: symbol, symbol, name: token.name ?? symbol, mint: address, token: address, kind: 'meme', maxLev: 1,
        icon: token.image_url, mcap: positive(a.market_cap_usd), liquidity: positive(a.total_reserve_in_usd ?? a.reserve_in_usd) });
    }
  }
  if (!coins.size) throw new Error(answers.find((r) => r.status === 'rejected')?.reason?.message ?? 'No Veranta-listed Base coins with quiz data from GeckoTerminal.');
  const out = [...coins.values()];
  if (holders) await Promise.all(out.slice(0, 12).map(async (m) => {
    try { const r = await read(`/networks/base/tokens/${m.mint}/info`); if (!Array.isArray(r.data)) m.holders = positive(r.data?.attributes?.holders?.count); if (!m.holders) m.holderError = 'GeckoTerminal returned no holder count for this token.'; } catch (e) { m.holderError = (e as Error).message; }
  }));
  return out;
}
