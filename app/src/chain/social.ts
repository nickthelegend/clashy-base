// The social layer, read straight from Clashy's contracts on Base: player profiles (names, avatars), the public calls
// board (ClashySocial events), each author's Stash stock positions (shares + cost basis in ClashyStash), the Stash
// itself, and live prices from the signed Pyth Pro updates posted on Base. Nothing here is invented: when a read fails
// the hook says so.
import { useEffect, useState } from 'react';
import { NET, COIN_FEEDS, COIN_SYMBOLS, clanName, read, readMany, readMarks, type Address, type Hex } from './client';
import { clashyEvents, eventsNamed, memberships, profileOwners } from './events';
import { SHARE, STOCKS, poolState, stockByToken, walletShares, type Stock } from './stocks';
import { CALL_PERP, CALL_TOKEN, splitTrade, type TradeTag } from './calls';

export type Load<T> = { status: 'loading' } | { status: 'error'; error: string } | { status: 'ready'; data: T };

/** Polls `read` every `ms`; keeps the last good data and reports the first failure. */
export function usePoll<T>(fn: () => Promise<T>, ms: number, deps: unknown[] = []): Load<T> & { reload: () => void } {
  const [s, setS] = useState<Load<T>>({ status: 'loading' });
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    const run = () => fn().then((data) => alive && setS({ status: 'ready', data }))
      .catch((e) => alive && setS((p) => (p.status === 'ready' ? p : { status: 'error', error: `Cannot read ${NET.label}: ${(e as Error).message}` })));
    run();
    const h = setInterval(run, ms);
    return () => { alive = false; clearInterval(h); };
  }, [...deps, n]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...s, reload: () => setN((x) => x + 1) } as Load<T> & { reload: () => void };
}

export type Profile = {
  owner: Address; name: string; avatar: number; number: number; dayStreak: number; bestDayStreak: number; lastActiveDay: number; dailyLimit: number;
  pendingLimit: number; pendingAt: number; stakedToday: number; day: number; breakUntil: number; saveBps: number; roundupStep: number;
};
type RawProfile = readonly [Hex, number, number, number, bigint, bigint, number, number, bigint, number, number, number, number, number, bigint];
const toProfile = (owner: Address, p: RawProfile): Profile => {
  const [name, avatar, number, , dailyLimit, pendingLimit, pendingAt, day, stakedToday, breakUntil, lastActiveDay, dayStreak, bestDayStreak, saveBps, roundupStep] = p;
  return {
    owner, name: clanName(name), avatar, number, dayStreak, bestDayStreak, lastActiveDay, dailyLimit: Number(dailyLimit) / 1e6, pendingLimit: Number(pendingLimit) / 1e6,
    pendingAt, stakedToday: Number(stakedToday) / 1e6, day, breakUntil, saveBps, roundupStep: Number(roundupStep) / 1e6,
  };
};

/** Every profile on chain, keyed by lower-case owner address. */
export async function readProfiles(): Promise<Map<string, Profile>> {
  const owners = await profileOwners();
  const rows = await readMany(owners.map((o) => ({ k: 'profiles' as const, fn: 'profiles', args: [o] })));
  return new Map(rows.map((p, i) => [owners[i]!.toLowerCase(), toProfile(owners[i]!, p as RawProfile)]));
}
export const useProfiles = () => usePoll(readProfiles, 10_000);
/** Accounts made by the contract tests (handles t_..., b_... and p_...): real on the fork, kept off public boards. */
export const isTestAccount = (p?: Profile) => !!p && (/^(t|b|p)_/.test(p.name) || /_tester$/.test(p.name));
export async function readProfile(owner: Address): Promise<Profile | null> {
  const p = (await read('profiles', 'profiles', [owner])) as RawProfile;
  return p[3] === 0 ? null : toProfile(owner, p); // createdAt 0 = no profile
}

/** `text` is the words only: a Practice trade attached to a market call is split out into `trade` (chain/calls.ts). */
export type Post = {
  seq: number; author: Address; ts: number; kind: number; refkey: Hex; replyTo: number | null; likes: number; replies: number; text: string; trade: TradeTag | null;
  /** lower-case addresses that liked it */
  likedBy: string[]; tx: string;
};
const NO_REPLY = 18446744073709551615n;
const bodyOf = (t: string, kind: number) => (kind === CALL_TOKEN || kind === CALL_PERP ? (({ body, trade }) => ({ text: body, trade }))(splitTrade(t)) : { text: t, trade: null });
const hex32 = (v: bigint) => `0x${v.toString(16).padStart(64, '0')}` as Hex;
/** The public calls board (board 1), newest first, from ClashySocial's Posted and Liked events. */
export async function readBoard(board = 1): Promise<Post[]> {
  const evs = await eventsNamed('Posted', 'Liked');
  const posts = new Map<number, Post>();
  for (const e of evs) {
    if (Number(e.args.board) !== board) continue;
    const seq = Number(e.args.seq);
    if (e.name === 'Posted') {
      const kind = Number(e.args.kind);
      const replyTo = BigInt(e.args.replyTo) === NO_REPLY ? null : Number(e.args.replyTo);
      posts.set(seq, { seq, author: e.args.author, ts: e.ts, kind, refkey: hex32(BigInt(e.args.ref)), replyTo, likes: 0, replies: 0, ...bodyOf(e.args.text, kind), likedBy: [], tx: e.tx });
      if (replyTo !== null) { const p = posts.get(replyTo); if (p) p.replies += 1; }
    } else {
      const p = posts.get(seq);
      if (p) { p.likes = Number(e.args.likes); p.likedBy.push(String(e.args.by).toLowerCase()); }
    }
  }
  return [...posts.values()].sort((a, b) => b.seq - a.seq);
}
export const useBoard = () => usePoll(() => readBoard(), 2500);
export const likedBy = (post: Post, who: string | null | undefined) => !!who && post.likedBy.includes(who.toLowerCase());

export type Holding = { owner: Address; stock: Stock; shares: number; cost: number; realized: number; soldUsdc: number };
/** Stash positions: (owner, stock token) pairs -> shares and USDC cost, read from ClashyStash. */
export async function readHoldings(pairs: { owner: Address; mint: string }[]): Promise<Map<string, Holding>> {
  if (!pairs.length) return new Map();
  const rows = await readMany(pairs.map((x) => ({ k: 'stash' as const, fn: 'holdings', args: [x.owner, x.mint] })));
  const out = new Map<string, Holding>();
  rows.forEach((h, i) => {
    const [shares, cost, realized, soldUsdc] = h as [bigint, bigint, bigint, bigint];
    const stock = stockByToken(pairs[i]!.mint);
    if (!stock || (shares === 0n && realized === 0n)) return;
    out.set(holdingKey(pairs[i]!.owner, pairs[i]!.mint), {
      owner: pairs[i]!.owner, stock, shares: Number(shares) / SHARE, cost: Number(cost) / 1e6, realized: Number(realized) / 1e6, soldUsdc: Number(soldUsdc) / 1e6,
    });
  });
  return out;
}
export const holdingKey = (owner: string, mint: string) => `${owner.toLowerCase()}:${mint.toLowerCase()}`;

/** Live prices of every Arena coin (USD), from the signed Pyth Pro updates posted on Base (no older than a minute). */
export async function readPrices(): Promise<Record<string, number>> {
  const m = await readMarks();
  const out: Record<string, number> = {};
  COIN_SYMBOLS.forEach((sym, i) => { const x = m[String(COIN_FEEDS[i])]; if (x && Date.now() - x.ts < 60_000) out[sym] = x.price; });
  // a Stash stock with no Pyth price posted on Base (MSFT): its live Uniswap pool price on Base, quoted by Uniswap's quoter
  await Promise.all(STOCKS.filter((s) => !(s.symbol in out)).map(async (s) => { try { out[s.symbol] = (await poolState(s)).price; } catch { /* no quote: stays unpriced */ } }));
  return out;
}
export const usePrices = () => usePoll(readPrices, 5000);

export type StashView = { goal: number; goalName: string; balance: number; savedManual: number; savedRoundup: number; savedWins: number; withdrawn: number; saves: number };
export async function readStash(owner: Address): Promise<StashView | null> {
  const j = (await read('stash', 'jars', [owner])) as readonly [bigint, Hex, bigint, bigint, bigint, bigint, bigint, number, number];
  const [goal, goalName, balance, savedManual, savedRoundup, savedWins, withdrawn, saves, openedAt] = j;
  if (openedAt === 0) return null;
  const u = (v: bigint) => Number(v) / 1e6;
  return { goal: u(goal), goalName: clanName(goalName), balance: u(balance), savedManual: u(savedManual), savedRoundup: u(savedRoundup), savedWins: u(savedWins), withdrawn: u(withdrawn), saves };
}

/** A player's stock positions: every stock they hold in the Stash, plus the shares sitting in their own wallet. */
export async function readPortfolio(owner: Address) {
  const [hold, wallet] = await Promise.all([readHoldings(STOCKS.map((s) => ({ owner, mint: s.token }))), Promise.all(STOCKS.map((s) => walletShares(owner, s)))]);
  return STOCKS.map((s, i) => {
    const h = hold.get(holdingKey(owner, s.token));
    return { stock: s, shares: h?.shares ?? 0, cost: h?.cost ?? 0, realized: h?.realized ?? 0, wallet: wallet[i]! };
  }).filter((x) => x.shares > 0 || x.wallet > 0 || x.realized !== 0);
}

export const ago = (ts: number) => {
  const s = Math.max(0, Date.now() / 1000 - ts);
  return s < 60 ? `${Math.floor(s)}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
};

export type ClanServer = {
  key: string; id: number; name: string; crest: number; captain: Address; members: Address[]; chest: number; wins: number; losses: number;
  openVotes: number; atWar: boolean; xp: number; level: number; levelFloor: number; levelNext: number;
};
/** Squad level from on-chain facts only: 300 XP a war won, 100 a member, 10 per USDC in the chest. */
export function clanLevel(wins: number, members: number, chest: number) {
  const xp = wins * 300 + members * 100 + Math.floor(chest) * 10;
  const level = Math.floor(Math.sqrt(xp / 100)) + 1;
  return { xp, level, levelFloor: (level - 1) ** 2 * 100, levelNext: level ** 2 * 100 };
}
export async function readClanServer(clan: number | string): Promise<ClanServer | null> {
  const id = Number(clan);
  if (!(id >= 1) || id > Number(await read('clans', 'clanCount'))) return null;
  const [c, ms] = await Promise.all([read('clans', 'clan', [id]), memberships()]);
  const members = [...(ms.get(id)?.values() ?? [])].sort((a, b) => a.at - b.at).map((m) => m.wallet);
  const chest = Number(c.chest) / 1e6;
  return {
    key: String(id), id, name: clanName(c.name), crest: c.crest, captain: c.captain, members, chest,
    wins: c.wins, losses: c.losses, openVotes: c.openVotes, atWar: c.war !== 0, ...clanLevel(c.wins, c.members, chest),
  };
}
/** The squad this wallet plays for (its player record), or null. */
export async function readMyClan(owner: Address): Promise<string | null> {
  const c = Number(await read('profiles', 'clanOf', [owner]));
  return c ? String(c) : null;
}

export type ChatMsg = { i: number; author: Address; ts: number; kind: number; refkey: Hex; text: string };
/** A squad channel from ClashySocial's Message events, oldest first (every message is kept on chain as an event). */
export async function readChannel(clan: number | string, id = 0): Promise<{ count: number; msgs: ChatMsg[] } | null> {
  const evs = (await clashyEvents()).filter((e) => e.name === 'Message' && Number(e.args.clan) === Number(clan) && Number(e.args.channel) === id);
  const msgs = evs.map((e) => ({ i: Number(e.args.seq), author: e.args.author as Address, ts: e.ts, kind: Number(e.args.kind), refkey: hex32(BigInt(e.args.ref)), text: e.args.text as string }));
  return { count: msgs.length, msgs };
}
/** Squad channels need no setup on Base: every squad's four channels are open from the start. */
export async function channelState(_clan: number | string, _id = 0): Promise<'none' | 'base' | 'live'> {
  return 'live';
}
