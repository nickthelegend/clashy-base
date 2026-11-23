// Read-only views of Clashy on Base for screens that do not sign anything (Clans tab, Leaderboard, Profile history, the
// desktop rail). Every row comes from a contract view or event on chain; when the chain cannot be read the hook says
// so with the error, it never shows invented rows.
import { useEffect, useState } from 'react';
import { NET, allDuels, allTours, clanName, isZero, readMany, read, same, type Address } from './client';
import { profileOwners } from './events';

export type Load<T> = { status: 'loading' } | { status: 'error'; error: string } | { status: 'ready'; data: T };

/** Polls `read` every `ms` while mounted; keeps the last good data, reports the first failure. */
function usePoll<T>(fn: () => Promise<T>, ms: number, deps: unknown[] = []): Load<T> {
  const [s, setS] = useState<Load<T>>({ status: 'loading' });
  useEffect(() => {
    let alive = true;
    const run = () => fn().then((data) => alive && setS({ status: 'ready', data }))
      .catch((e) => alive && setS((p) => (p.status === 'ready' ? p : { status: 'error', error: `Cannot read ${NET.label}: ${(e as Error).message}` })));
    run();
    const h = setInterval(run, ms);
    return () => { alive = false; clearInterval(h); };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return s;
}

export type ClanRaw = {
  name: `0x${string}`; captain: Address; crest: number; members: number; chest: bigint; shares: bigint; scorePnl: bigint; proposals: number;
  positionsOpen: number; openVotes: number; wins: number; losses: number; war: number;
};
/** Every squad with its id (ids start at 1). */
export async function allClans(): Promise<{ id: number; c: ClanRaw }[]> {
  const n = Number(await read('clans', 'clanCount'));
  const ids = Array.from({ length: n }, (_, i) => i + 1);
  const rows = await readMany(ids.map((id) => ({ k: 'clans' as const, fn: 'clan', args: [id] })));
  return rows.map((c, i) => ({ id: ids[i]!, c: c as ClanRaw }));
}

export type ClanRow = { key: string; id: number; name: string; crest: number; captain: Address; members: number; chest: number; score: number; wins: number; losses: number; atWar: boolean };
export async function readClans(): Promise<ClanRow[]> {
  return (await allClans()).map(({ id, c }) => ({
    key: String(id), id, name: clanName(c.name), crest: c.crest, captain: c.captain, members: c.members, chest: Number(c.chest) / 1e6,
    score: Number(c.scorePnl) / 1e6, wins: c.wins, losses: c.losses, atWar: c.war !== 0,
  })).sort((a, b) => b.chest - a.chest || b.members - a.members);
}
export const useClansOnchain = () => usePoll(readClans, 5000);

export type PlayerRow = { owner: Address; rating: number; rp: number; wins: number; losses: number; bestStreak: number; clan: number };
/** Every player who has finished at least one duel, best first (rank points, then Elo, then wins). */
export async function readLeaderboard(): Promise<PlayerRow[]> {
  const owners = await profileOwners();
  const rows = await readMany(owners.map((o) => ({ k: 'profiles' as const, fn: 'players', args: [o] })));
  return rows.map((p, i) => {
    const [, rating, rp, wins, losses, , bestStreak, clan] = p as [boolean, number, number, number, number, number, number, number];
    return { owner: owners[i]!, rating, rp, wins, losses, bestStreak, clan };
  }).filter((p) => p.wins + p.losses > 0).sort((a, b) => b.rp - a.rp || b.rating - a.rating || b.wins - a.wins);
}
export const useLeaderboardOnchain = () => usePoll(readLeaderboard, 8000);

export type DuelRow = { key: string; rival: Address; coin: number; stake: number; won: boolean | null; myPnlBps: number; endTs: number; koRival: boolean };
/** Settled duels this wallet played (as creator or joiner), newest first. */
export async function readMyDuels(me: Address): Promise<DuelRow[]> {
  return (await allDuels()).filter((d) => d.status === 5 && (same(d.creator, me) || same(d.joiner, me))).map((d) => {
    const i = same(d.creator, me) ? 0 : 1;
    return {
      key: d.key, rival: i === 0 ? d.joiner : d.creator, coin: d.coins[i], stake: d.stake / 1e6,
      won: d.winner === 3 ? null : d.winner === i + 1, myPnlBps: d.pnlBps[i]!, endTs: d.endTs, koRival: !!(d.ko & (1 << (1 - i))),
    };
  }).sort((a, b) => b.endTs - a.endTs);
}
export const useMyDuels = (me: Address | null) => usePoll(() => (me ? readMyDuels(me) : Promise.resolve([])), 8000, [me]);

export type LiveCounts = { openDuels: number; openRoyales: number; clans: number };
export async function readLiveCounts(): Promise<LiveCounts> {
  const now = Date.now() / 1000;
  const [duels, tours, clans] = await Promise.all([allDuels(), allTours(), read('clans', 'clanCount')]);
  return { openDuels: duels.filter((d) => d.status === 0 && d.expiresAt > now).length, openRoyales: tours.filter((t) => t.status === 0).length, clans: Number(clans) };
}
export const useLiveCounts = () => usePoll(readLiveCounts, 6000);

export type FeedDuel = { key: string; creator: Address; joiner: Address; status: number; coin: number; stake: number; pnlBps: number[]; winner: number; ko: number; ts: number; entry: number; exit: number };
export type Feed = { open: FeedDuel[]; live: FeedDuel[]; settled: FeedDuel[]; wars: { a: string; b: string; winner: number; returns: number[]; pot: number; ts: number }[] };
/** What is happening on chain right now: open challenges, live duels, recent results and squad wars. */
export async function readFeed(): Promise<Feed> {
  const now = Date.now() / 1000;
  const [duels, clans, wn] = await Promise.all([allDuels(), allClans(), read('clans', 'warCount')]);
  const wars = await readMany(Array.from({ length: Number(wn) }, (_, i) => ({ k: 'clans' as const, fn: 'war', args: [BigInt(i)] })));
  const row = (d: Awaited<ReturnType<typeof allDuels>>[number]): FeedDuel => ({
    key: d.key, creator: d.creator, joiner: d.joiner, status: d.status, coin: d.coin, stake: d.stake / 1e6,
    pnlBps: d.pnlBps, winner: d.winner, ko: d.ko, ts: d.endTs || d.startTs || d.expiresAt, entry: d.entryPrice, exit: d.exitPrice,
  });
  const name = new Map(clans.map(({ id, c }) => [id, clanName(c.name)]));
  return {
    open: duels.filter((d) => d.status === 0 && d.expiresAt > now).map(row).sort((a, b) => b.ts - a.ts),
    live: duels.filter((d) => d.status === 3 || d.status === 4 || (d.status === 2 && d.picksRevealed === 3)).map(row),
    settled: duels.filter((d) => d.status === 5).map(row).sort((a, b) => b.ts - a.ts).slice(0, 12),
    wars: (wars as { clanA: number; clanB: number; status: number; winner: number; returnBps: readonly bigint[]; stake: bigint; endTs: number }[])
      .filter((w) => w.status === 2).map((w) => ({
        a: name.get(w.clanA) ?? '?', b: name.get(w.clanB) ?? '?', winner: w.winner, returns: w.returnBps.map(Number), pot: (Number(w.stake) * 2) / 1e6, ts: Number(w.endTs),
      })).sort((x, y) => y.ts - x.ts).slice(0, 8),
  };
}
export const useFeed = () => usePoll(readFeed, 5000);

export type CoinDuelist = { owner: Address; wins: number; losses: number; won: number };
/** Winners of settled on-chain duels on one coin (index into ClashyArena's coins), most wins first. */
export async function readCoinDuelists(coin: number): Promise<CoinDuelist[]> {
  const duels = (await allDuels()).filter((d) => d.status === 5 && d.coin === coin);
  const t = new Map<string, CoinDuelist>();
  const get = (a: Address) => t.get(a.toLowerCase()) ?? t.set(a.toLowerCase(), { owner: a, wins: 0, losses: 0, won: 0 }).get(a.toLowerCase())!;
  for (const d of duels) {
    if ((d.winner !== 1 && d.winner !== 2) || isZero(d.joiner)) continue;
    const [w, l] = d.winner === 1 ? [d.creator, d.joiner] : [d.joiner, d.creator];
    const pot = (d.stake * 2) / 1e6;
    get(w).wins += 1;
    get(w).won += pot - Math.floor(pot * 1e6 * 300 / 10_000) / 1e6 - d.stake / 1e6;
    get(l).losses += 1;
  }
  return [...t.values()].filter((p) => p.wins > 0).sort((a, b) => b.wins - a.wins || b.won - a.won).slice(0, 5);
}
export const useCoinDuelists = (coin: number) => usePoll(() => (coin >= 0 ? readCoinDuelists(coin) : Promise.resolve([])), 10000, [coin]);
