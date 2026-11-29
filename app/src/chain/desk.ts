// The relay's trade desk (packages/relay/src/desk.ts): each practice round's call becomes a real trade on Base, opened
// when the round starts and closed at the bell. These calls only ask the relay; it trades from its own desk wallet.
import { NET } from './client';
import type { Leg } from '@/games/kit/trade';

export type DeskLeg = {
  sym: string; side: 'long' | 'short' | 'follow';
  /** how the desk chose this leg: the move it followed, or why a stock long isn't a perp */
  note?: string;
  /** why this leg couldn't trade ("Setup required" in the app) */
  setup?: string;
  venue?: 'veranta' | 'uniswap'; market?: string; usd?: number; collateral?: number; lev?: number; entry?: number; units?: string;
  openTx?: `0x${string}`; fillTx?: `0x${string}`; closeTx?: `0x${string}`; closeFillTx?: `0x${string}`;
  exit?: number; payout?: number; pnl?: number; error?: string;
};
export type DeskRun = { id: string; game: string; at: number; legs: DeskLeg[]; closedAt?: number; chain?: number; status?: Record<string, string> };

async function call<T>(path: string, body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`${NET.sponsor}${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch { throw new Error("Can't reach Clashy's relay, so this round's trade wasn't placed."); }
  const j = (await r.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!r.ok || !j) throw new Error(j?.error ?? `The relay answered ${r.status}.`);
  return j;
}
export const deskOpen = (run: string, game: string, legs: Leg[], usd: number) => call<DeskRun>('/desk/open', { run, game, legs, usd });
export const deskClose = (run: string) => call<DeskRun>('/desk/close', { run });
export const deskRun = (run: string) => call<DeskRun>(`/desk/run/${encodeURIComponent(run)}`);
