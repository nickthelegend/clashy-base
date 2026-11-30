// Traction, counted only from Clashy's contracts on chain (Base judges usage "verified onchain"): every number comes
// from the contracts' own events since the deployment block, so anyone can recount it from a Base RPC. Wallets are
// distinct addresses that made a move themselves (never the relay or keeper, which only pay gas or post prices).
import { parseEventLogs, type Abi, type Address, type PublicClient, type Log } from 'viem';
import { arenaAbi, royaleAbi, clansAbi, profilesAbi, socialAbi, stashAbi, squadpotAbi } from './abi.gen.ts';

type D = { name: string; chainId: number; forkOf?: number | null; squadPot?: Address; arena: Address; royale: Address; clans: Address; profiles: Address; social: Address; stash: Address; deploymentBlock: number };
const ABI = [...arenaAbi, ...royaleAbi, ...clansAbi, ...profilesAbi, ...socialAbi, ...stashAbi, ...squadpotAbi] as unknown as Abi;
const PAGE = 9_000n;

let cache: { at: number; body: unknown } | null = null;

export async function stats(pub: PublicClient, d: D) {
  if (cache && Date.now() - cache.at < 15_000) return cache.body;
  const head = await pub.getBlockNumber();
  const logs: (Log & { eventName: string; args: Record<string, unknown> })[] = [];
  for (let from = BigInt(d.deploymentBlock); from <= head; from += PAGE) {
    const to = from + PAGE - 1n < head ? from + PAGE - 1n : head;
    const raw = await pub.getLogs({ address: [d.arena, d.royale, d.clans, d.profiles, d.social, d.stash, ...(d.squadPot ? [d.squadPot] : [])], fromBlock: from, toBlock: to });
    logs.push(...(parseEventLogs({ abi: ABI, logs: raw }) as never[]));
  }
  const wallets = new Set<string>();
  const add = (a: unknown) => typeof a === 'string' && wallets.add(a.toLowerCase());
  const players = new Set<string>();
  const addPlayer = (who: unknown) => {
    if (typeof who !== 'string') return;
    players.add(who.toLowerCase());
    add(who);
  };
  const n = (name: string) => logs.filter((l) => l.eventName === name);
  const entries = new Map(n('TourCreated').map((l) => [String(l.args.id), l.args.entry as bigint]));
  let burned = 0n, claimed = 0n;
  let staked = 0n, paid = 0n, rake = 0n;
  for (const l of logs) {
    const a = l.args;
    switch (l.eventName) {
      case 'ProfileCreated': add(a.owner); break;
      case 'DuelOpened': addPlayer(a.creator); staked += a.stake as bigint; break;
      case 'DuelJoined': addPlayer(a.joiner); break;
      case 'DuelSettled': paid += BigInt(a.paid as bigint); rake += BigInt(a.rake as bigint); break;
      case 'TourJoined':
        addPlayer(a.player);
        staked += entries.get(String(a.id))!; // the host also emits TourJoined, exactly once
        break;
      case 'TourSettled':
        paid += BigInt(a.winners as number) * (a.paidEach as bigint);
        rake += a.rake as bigint;
        break;
      case 'Entered': addPlayer(a.player); break;
      case 'Claimed': add(a.player); claimed += a.amount as bigint; break;
      case 'Settled': burned += a.burned as bigint; break;
      case 'ClanCreated': add(a.captain); break;
      case 'ClanJoined': case 'ChestDeposit': add(a.wallet); break;
      case 'Voted': add(a.voter); break;
      case 'Posted': add(a.author); break;
      case 'Message': add(a.author); break;
      case 'Saved': case 'Bought': add(a.who); break;
    }
  }
  const joined = new Map(n('DuelJoined').map((l) => [String(l.args.id), true]));
  for (const l of n('DuelOpened')) if (joined.has(String(l.args.id))) staked += l.args.stake as bigint; // the joiner's matching stake
  const txs = new Set(logs.map((l) => l.transactionHash));
  const body = {
    deployment: d.name, chainId: d.chainId, forkOf: d.forkOf ?? null, playingWallets: players.size,
    since: d.deploymentBlock, block: Number(head), wallets: wallets.size, transactions: txs.size,
    duels: { opened: n('DuelOpened').length, settled: n('DuelSettled').length, knockouts: n('Knockout').length },
    royales: { hosted: n('TourCreated').length, settled: n('TourSettled').length, rounds: n('RoundResolved').length },
    squads: { created: n('ClanCreated').length, deposits: n('ChestDeposit').length, votes: n('Voted').length, wars: n('WarSettled').length },
    squadPot: { entries: n('Entered').length, daysSettled: n('Settled').length, claimedUsdc: Number(claimed) / 1e6, burnedUsdc: Number(burned) / 1e6 },
    social: { posts: n('Posted').length, messages: n('Message').length },
    stash: { saves: n('Saved').length, buys: n('Bought').length },
    usdc: { staked: Number(staked) / 1e6, paidOut: Number(paid) / 1e6, rake: Number(rake) / 1e6 },
  };
  cache = { at: Date.now(), body };
  return body;
}
