// The relay's trade desk (packages/relay/src/desk.ts): each practice round's call becomes a real trade on Base, opened
// when the round starts and closed at the bell. These calls only ask the relay; it trades from its own desk wallet.
import { NET, chainClient, getInfo, type WalletSigner } from './client';
import { deskAuthMessage } from './desk-auth';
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

export type PlayerTx = { to: `0x${string}`; data: `0x${string}`; value: string; gasUsed: string; label: 'approve' | 'open' | 'close' };
export type PlayerRun = Omit<DeskRun, 'legs'> & { trader: `0x${string}`; legs: (DeskLeg & { transactions: PlayerTx[]; closeTransactions?: PlayerTx[] })[] };
async function playerCall(action: string, signer: WalletSigner, body: Record<string, unknown>) {
  const { chainId } = await getInfo();
  const payload = { ...body, trader: signer.address };
  const expires = Date.now() + 4 * 60_000;
  const signature = await signer.signMessage(deskAuthMessage(action, chainId, payload, expires));
  return call<PlayerRun>(`/desk/${action}`, { ...payload, auth: { address: signer.address, expires, signature } });
}
export const playerBuild = (s: WalletSigner, run: string, game: string, legs: Leg[], usd: number) => playerCall('build', s, { run, game, legs, usd });
export const playerBuildClose = (s: WalletSigner, run: string) => playerCall('build-close', s, { run });
export const playerRecord = (s: WalletSigner, run: string, leg: number, hash: `0x${string}`, close = false) => playerCall(close ? 'record-close' : 'record', s, { run, leg, hash });
/** Called only by an explicit button. Every normal-wallet approval is confirmed before its dependent open. */
export async function sendPlayerCalls(s: WalletSigner, txs: PlayerTx[]) {
  if (!txs.length) throw new Error('No transaction to sign');
  const calls = txs.map(({ to, data, value }) => ({ to, data, value: BigInt(value) }));
  if (s.kind === 'base_account' && s.sendCalls) return s.sendCalls(calls);
  if (!s.sendTransaction) throw new Error('Setup required: this wallet cannot send transactions');
  const pub = await chainClient();
  let hash: `0x${string}` | undefined;
  for (const [i, c] of calls.entries()) {
    hash = await s.sendTransaction(c);
    if (i === calls.length - 1) return hash;
    const receipt = await pub.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`Transaction reverted: ${hash}`);
  }
  return hash!;
}
