// Clashy's events, read straight from the chain. On Solana the app scanned program accounts; on Base the contracts'
// logs are the record: profiles made, squads made and joined, chest moves, calls posted and liked, squad chat. This
// module pulls every Clashy log from the deployment block onward, in pages, keeps them in memory and fetches only new
// blocks after that, so every screen shares one read. Block times come from the blocks themselves. Nothing is cached
// across app launches or invented: if the chain can't be read, the caller gets the error.
import { parseEventLogs, type Abi, type Address, type Log } from 'viem';
import { ABI, chainClient, getInfo } from './client';

export type ClashyEvent = { name: string; args: Record<string, any>; block: number; ts: number; tx: string; index: number; address: Address }; // eslint-disable-line @typescript-eslint/no-explicit-any

const ALL_ABI = [...ABI.arena, ...ABI.royale, ...ABI.clans, ...ABI.profiles, ...ABI.social, ...ABI.stash] as unknown as Abi;
const PAGE = 9_000n;

let events: ClashyEvent[] = [];
let next: bigint | null = null;
let pending: Promise<ClashyEvent[]> | null = null;
let lastAt = 0;
const blockTs = new Map<bigint, number>();

/** Every Clashy event so far, oldest first. Refreshed at most every `maxAgeMs`. */
export function clashyEvents(maxAgeMs = 1500): Promise<ClashyEvent[]> {
  if (pending) return pending;
  if (Date.now() - lastAt < maxAgeMs && next !== null) return Promise.resolve(events);
  pending = (async () => {
    const [c, d] = await Promise.all([chainClient(), getInfo()]);
    const addrs = [d.arena, d.royale, d.clans, d.profiles, d.social, d.stash];
    next ??= BigInt(d.deploymentBlock);
    const head = await c.getBlockNumber();
    const fresh: ClashyEvent[] = [];
    for (let from = next; from <= head; from += PAGE) {
      const to = from + PAGE - 1n < head ? from + PAGE - 1n : head;
      const logs = await c.getLogs({ address: addrs, fromBlock: from, toBlock: to });
      const parsed = parseEventLogs({ abi: ALL_ABI, logs: logs as Log[] }) as unknown as (Log & { eventName: string; args: Record<string, unknown> })[];
      const blocks = [...new Set(parsed.map((l) => l.blockNumber!))].filter((b) => !blockTs.has(b));
      await Promise.all(blocks.map(async (b) => blockTs.set(b, Number((await c.getBlock({ blockNumber: b })).timestamp))));
      for (const l of parsed) {
        fresh.push({ name: l.eventName, args: l.args, block: Number(l.blockNumber), ts: blockTs.get(l.blockNumber!) ?? 0, tx: l.transactionHash!, index: l.logIndex!, address: l.address });
      }
    }
    next = head + 1n;
    events = [...events, ...fresh];
    lastAt = Date.now();
    return events;
  })().finally(() => { pending = null; });
  return pending;
}

/** Events of these names, oldest first. */
export async function eventsNamed(...names: string[]): Promise<ClashyEvent[]> {
  const all = await clashyEvents();
  return all.filter((e) => names.includes(e.name));
}

/** Every wallet that has made a profile, in the order they did. */
export async function profileOwners(): Promise<Address[]> {
  return (await eventsNamed('ProfileCreated')).map((e) => e.args.owner as Address);
}

/** Squad memberships from ClanCreated / ClanJoined / ClanLeft: squad id -> wallet -> joined at (unix seconds). */
export async function memberships(): Promise<Map<number, Map<string, { wallet: Address; at: number }>>> {
  const out = new Map<number, Map<string, { wallet: Address; at: number }>>();
  for (const e of await eventsNamed('ClanCreated', 'ClanJoined', 'ClanLeft')) {
    const id = Number(e.args.clan);
    const w = (e.name === 'ClanCreated' ? e.args.captain : e.args.wallet) as Address;
    const m = out.get(id) ?? new Map();
    if (e.name === 'ClanLeft') m.delete(w.toLowerCase());
    else m.set(w.toLowerCase(), { wallet: w, at: e.ts });
    out.set(id, m);
  }
  return out;
}
