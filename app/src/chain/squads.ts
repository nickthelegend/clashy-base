// Squads (ClashyClans on Base) for the Discord-style Squads tab and Discover. A player can be in many squads: each
// membership comes from the squad's ClanCreated / ClanJoined / ClanLeft events, so "my squads" is every squad whose
// member set holds me. A squad's P&L is real: the chest's realised trading score (Clan.scorePnl) plus its members'
// stock positions in the Stash (ClashyStash holdings marked to the Pyth-on-Base prices). Chat comes from each squad's
// channel messages (ClashySocial events). Nothing here is invented.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { clanName, read, type Address } from './client';
import { clashyEvents, memberships } from './events';
import { allClans, type ClanRaw } from './reads';
import { clanLevel, readHoldings, type ChatMsg } from './social';
import { STOCKS } from './stocks';

/** Chat channels a squad has (the contract allows ids 0..3). */
export const CHANNELS = [
  { id: 0, name: 'general', blurb: 'Hang out, call trades, challenge each other' },
  { id: 1, name: 'trades', blurb: 'Post the stocks you bought and why' },
] as const;
export const channelName = (id: number) => CHANNELS.find((c) => c.id === id)?.name ?? `channel-${id}`;

export type Squad = {
  key: string; id: number; name: string; crest: number; captain: Address; members: number; chest: number; scorePnl: number;
  wins: number; losses: number; openVotes: number; atWar: boolean; joinedAt: number; xp: number; level: number; levelFloor: number; levelNext: number;
};
const toSquad = (id: number, c: ClanRaw, joinedAt = 0): Squad => {
  const chest = Number(c.chest) / 1e6;
  return {
    key: String(id), id, name: clanName(c.name), crest: c.crest, captain: c.captain, members: c.members, chest, scorePnl: Number(c.scorePnl) / 1e6,
    wins: c.wins, losses: c.losses, openVotes: c.openVotes, atWar: c.war !== 0, joinedAt, ...clanLevel(c.wins, c.members, chest),
  };
};

/** Every squad this wallet is in, in the order joined. */
export async function readMySquads(me: Address): Promise<Squad[]> {
  const [ms, clans] = await Promise.all([memberships(), allClans()]);
  const out: Squad[] = [];
  for (const { id, c } of clans) {
    const m = ms.get(id)?.get(me.toLowerCase());
    if (m) out.push(toSquad(id, c, m.at));
  }
  return out.sort((a, b) => a.joinedAt - b.joinedAt);
}

export type ChannelMeta = { state: 'none' | 'base' | 'live'; count: number; last: ChatMsg | null };
const chanKey = (clan: string | number, id: number) => `${clan}:${id}`;
/** Message count and last message of many squad channels at once (one pass over the chat events). */
export async function readChannelMetas(clans: (string | number)[], ids: number[] = CHANNELS.map((c) => c.id)): Promise<Map<string, ChannelMeta>> {
  const out = new Map<string, ChannelMeta>();
  for (const c of clans) for (const id of ids) out.set(chanKey(c, id), { state: 'live', count: 0, last: null });
  for (const e of await clashyEvents()) {
    if (e.name !== 'Message') continue;
    const k = chanKey(Number(e.args.clan), Number(e.args.channel));
    const m = out.get(k);
    if (!m) continue;
    m.count += 1;
    m.last = { i: Number(e.args.seq), author: e.args.author, ts: e.ts, kind: Number(e.args.kind), refkey: `0x${BigInt(e.args.ref).toString(16).padStart(64, '0')}`, text: e.args.text };
  }
  return out;
}
export const metaOf = (m: Map<string, ChannelMeta> | null, clan: string | number, id: number) => m?.get(chanKey(clan, id));

/* ---------- unread: the message count this device last saw, per channel ---------- */
const SEEN = 'clashy:squads:seen:';
export async function readSeen(clans: (string | number)[], ids: number[] = CHANNELS.map((c) => c.id)): Promise<Map<string, number>> {
  const keys = clans.flatMap((c) => ids.map((id) => chanKey(c, id)));
  const rows = await AsyncStorage.multiGet(keys.map((k) => SEEN + k)).catch(() => [] as [string, string | null][]);
  return new Map(rows.map(([k, v]) => [k.slice(SEEN.length), Number(v ?? 0)]));
}
export const markSeen = (clan: string | number, id: number, count: number) => AsyncStorage.setItem(SEEN + chanKey(clan, id), String(count)).catch(() => {});
export const seenOf = (m: Map<string, number> | null, clan: string | number, id: number) => m?.get(chanKey(clan, id)) ?? 0;

/** The squad selected in the rail last time, so the tab reopens where you left it. */
const SELECTED = 'clashy:squads:selected';
export const loadSelected = () => AsyncStorage.getItem(SELECTED).catch(() => null);
export const saveSelected = (clan: string | number) => AsyncStorage.setItem(SELECTED, String(clan)).catch(() => {});

/* ---------- squad P&L: chest score + members' stock positions ---------- */
export type SquadRank = Squad & { wallets: Address[]; stocksPnl: number; pnl: number; priced: boolean };
/** Profit on wallets' Stash positions: live value minus cost of what is held, plus what selling already realised. */
export async function readStockPnl(owners: Address[], prices: Record<string, number>) {
  const hold = await readHoldings(owners.flatMap((owner) => STOCKS.map((s) => ({ owner, mint: s.token }))));
  const out = new Map<string, { pnl: number; priced: boolean }>();
  for (const h of hold.values()) {
    const k = h.owner.toLowerCase();
    const row = out.get(k) ?? { pnl: 0, priced: true };
    const px = prices[h.stock.symbol];
    if (h.shares > 0) { if (px) row.pnl += h.shares * px - h.cost; else row.priced = false; }
    row.pnl += h.realized;
    out.set(k, row);
  }
  return out;
}
/** Every squad on chain with its member wallets and combined P&L, best first. */
export async function readSquadBoard(prices: Record<string, number>): Promise<SquadRank[]> {
  const [clans, ms] = await Promise.all([allClans(), memberships()]);
  const owners = [...new Map([...ms.values()].flatMap((m) => [...m.values()]).map((x) => [x.wallet.toLowerCase(), x.wallet])).values()];
  const stock = await readStockPnl(owners, prices);
  return clans.map(({ id, c }) => {
    const s = toSquad(id, c);
    const ws = [...(ms.get(id)?.values() ?? [])].sort((a, b) => a.at - b.at).map((x) => x.wallet);
    let stocksPnl = 0;
    let priced = true;
    for (const w of ws) { const r = stock.get(w.toLowerCase()); if (r) { stocksPnl += r.pnl; priced &&= r.priced; } }
    return { ...s, wallets: ws, stocksPnl, pnl: s.scorePnl + stocksPnl, priced };
  }).sort((a, b) => b.pnl - a.pnl || b.chest - a.chest || b.members - a.members);
}

/** Whether this wallet is a member of the squad. */
export async function isMember(clan: string | number, me: Address) {
  return !!(await read('clans', 'isMember', [Number(clan), me]));
}

/** "+$12.40" / "−$3.10" / "$0.00". */
export const fmtPnl = (n: number) => `${n > 0.004 ? '+' : n < -0.004 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const pnlColor = (n: number, up: string, down: string, flat: string) => (n > 0.004 ? up : n < -0.004 ? down : flat);
