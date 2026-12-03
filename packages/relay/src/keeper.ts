// The keeper: moves games along with signed Pyth Pro updates from the Base tape. Every call it makes is one anyone could
// make: the contracts check each price's signature and time window, so the keeper can delay a game but never change its
// result. It
//  - starts duels once both picks are revealed (entry = the first update after the reveal),
//  - proves knockouts (the first update at which a player's P&L hit -100%),
//  - settles at the bell (the first update after the bell) or after a knockout,
//  - starts, resolves and settles Royale rounds,
//  - closes squad positions and settles wars that are over,
//  - mirrors every on-chain game with a real perp on Veranta from Clashy's desk wallet (desk.ts; Nov 29): each duel
//    player's coin and side when the duel goes live, a Royale table's coin (following its last minute) when it starts,
//    and each open squad-war position; each closes when its game settles. These are Clashy's trades with Clashy's
//    money, never the players' stakes, and they can't touch a game's result,
//  - on the fork only: answers Entropy requests as our own registered provider (Pyth's Fortuna doesn't watch a fork).
import { type Address, type Hex, type PublicClient, type WalletClient, type Chain, parseAbiItem } from 'viem';
import { arenaAbi, royaleAbi, clansAbi } from './abi.gen.ts';
import { firstAfter, firstWithBoth, newest, tapeTime, tapeUpdates, type TapeUpdate } from './tape.ts';

export type Deployment = {
  chainId: number; arena: Address; royale: Address; clans: Address; profiles: Address; social: Address; forwarder: Address;
  usdc: Address; entropy: Address; entropyProvider: Address; entropyProviderBase: string; deploymentBlock: number;
  coins: readonly { symbol: string; feedId: number; kind: string }[];
};

const BPS = 10_000n;
const ROLLED = 2, LIVE = 3, FINISHED = 4;
const LAG = 15;
const CLAIM_SECS = 10;

/** The part of the desk (desk.ts) the keeper mirrors games with. */
export type MirrorDesk = {
  ready(): string | null;
  get(id: string): { closedAt?: number } | null;
  open(b: { run: string; game: string; legs: { sym: string; side: 'long' | 'short' | 'follow' }[]; usd: number }): Promise<unknown>;
  close(b: { run: string }): Promise<unknown>;
};

export function startKeeper(o: {
  pub: PublicClient; wallet: WalletClient & { account: { address: Address } }; chain: Chain; d: Deployment;
  providerChain?: Hex[]; log: (s: string) => void; desk?: MirrorDesk;
}) {
  const { pub, wallet, chain, d, log, desk } = o;
  // ---------------------------------------------------------------- the desk's mirror of on-chain games
  /** The desk's own size for a mirror: twice the stake, at least $5 (Veranta's pair minimums), capped by the desk on mainnet. */
  const mirrorUsd = (stake6: bigint) => Math.min(1000, Math.max(Number(process.env.CLASHY_MIRROR_MIN_USD ?? 5), (Number(stake6) / 1e6) * 2));
  const mirrorBusy = new Set<string>();
  let mirrorWhy: string | null = null;
  const mirror = (run: string, game: string, legs: { sym: string; side: 'long' | 'short' | 'follow' }[], usd: number) => {
    if (!desk || mirrorBusy.has(run) || desk.get(run)) return;
    const why = desk.ready();
    if (why) { if (why !== mirrorWhy) log(`keeper mirror: ${why}`); mirrorWhy = why; return; }
    mirrorBusy.add(run);
    desk.open({ run, game, legs, usd }).then(() => log(`keeper mirror ${run}: opened`), (e: Error) => log(`keeper mirror ${run}: ${e.message}`)).finally(() => mirrorBusy.delete(run));
  };
  const unmirror = (run: string) => {
    const r = desk?.get(run);
    if (!desk || !r || r.closedAt || mirrorBusy.has(run)) return;
    mirrorBusy.add(run);
    desk.close({ run }).then(() => log(`keeper mirror ${run}: closed`), (e: Error) => log(`keeper mirror ${run}: ${e.message}`)).finally(() => mirrorBusy.delete(run));
  };
  const sideOf = (s: number) => (s === 2 ? 'short' as const : 'long' as const);
  const feed = (coin: number) => d.coins[coin]!.feedId;
  let queue: Promise<unknown> = Promise.resolve();
  const busy = new Set<string>();
  /** One write at a time (one nonce sequence); a failing call is logged and retried on a later pass. */
  const write = (key: string, label: string, req: Parameters<WalletClient['writeContract']>[0]) => {
    if (busy.has(key)) return;
    busy.add(key);
    queue = queue.then(async () => {
      try {
        const hash = await wallet.writeContract({ ...req, chain, account: wallet.account } as never);
        const r = await pub.waitForTransactionReceipt({ hash });
        log(`keeper ${label}: ${r.status} ${hash}`);
      } catch (e) {
        log(`keeper ${label}: ${(e as Error).message.split('\n')[0]}`);
      } finally { busy.delete(key); }
    });
  };
  // wall clock: a fork mines only on transactions, so its latest block can lag; the next block is stamped now
  const nowSec = async () => Math.floor(tapeTime() / 1000);
  const pnl = (entry: bigint, price: bigint, side: number, lev: number) => {
    if (!entry) return 0n;
    const move = ((price - entry) * BPS) / entry;
    const p = (side === 2 ? -move : move) * BigInt(lev);
    return p < -BPS ? -BPS : p;
  };
  const px6 = (u: TapeUpdate, f: number) => BigInt(Math.round((u.prices.get(f) ?? 0) * 1e6));

  // ---------------------------------------------------------------- Entropy (fork only)
  let entropyFrom = BigInt(d.deploymentBlock);
  const requested = parseAbiItem('event Requested(address indexed provider, address indexed caller, uint64 indexed sequenceNumber, bytes32 userContribution, uint32 gasLimit, bytes extraArgs)');
  const revealAbi = [{ type: 'function', name: 'revealWithCallback', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint64' }, { type: 'bytes32' }, { type: 'bytes32' }], outputs: [] }] as const;
  const revealed = new Set<bigint>();
  async function entropyPass() {
    if (!o.providerChain) return;
    const head = await pub.getBlockNumber();
    if (head < entropyFrom) return;
    const logs = await pub.getLogs({ address: d.entropy, event: requested, args: { provider: d.entropyProvider }, fromBlock: entropyFrom, toBlock: head });
    for (const l of logs) {
      const seq = l.args.sequenceNumber!;
      if (revealed.has(seq)) continue;
      revealed.add(seq);
      const idx = o.providerChain.length - 1 - Number(seq - BigInt(d.entropyProviderBase));
      const rev = o.providerChain[idx];
      if (!rev) { log(`entropy: seq ${seq} is past our hash chain`); continue; }
      write(`entropy-${seq}`, `reveal Entropy #${seq}`, { address: d.entropy, abi: revealAbi, functionName: 'revealWithCallback', args: [d.entropyProvider, seq, l.args.userContribution!, rev] } as never);
    }
    entropyFrom = head + 1n;
  }

  // ---------------------------------------------------------------- duels
  let duelFrom = 0n;
  const koChecked = new Map<string, number>(); // duel id -> last tape ts (micros) checked
  async function duelsPass() {
    const n = await pub.readContract({ address: d.arena, abi: arenaAbi, functionName: 'duelCount' });
    const now = await nowSec();
    let allDone = true;
    for (let id = duelFrom; id < n; id++) {
      const x = await pub.readContract({ address: d.arena, abi: arenaAbi, functionName: 'duel', args: [id] });
      const mk = `duel-${d.chainId}-${id}`;
      if (x.status >= 5) {
        unmirror(mk);
        if (allDone && !mirrorBusy.has(mk) && (!desk?.get(mk) || desk.get(mk)!.closedAt)) duelFrom = id + 1n;
        else allDone = false;
        continue;
      }
      allDone = false;
      const k = String(id);
      if (x.status === LIVE) mirror(mk, 'clash', [0, 1].map((w) => ({ sym: d.coins[x.coin[w]!]!.symbol, side: sideOf(x.side[w]!) })), mirrorUsd(x.stake));
      if (x.status === ROLLED && x.picksRevealed === 3 && x.armedAt > 0) {
        const fa = feed(x.coin[0]), fb = feed(x.coin[1]);
        const from = Number(x.armedAt);
        const both = firstWithBoth(fa, fb, from, from + LAG);
        const ua = both ?? firstAfter(fa, from, from + LAG);
        const ub = both ?? firstAfter(fb, from, from + LAG);
        if (ua && ub) write(`start-${k}`, `start duel ${k}`, { address: d.arena, abi: arenaAbi, functionName: 'startDuel', args: [id, [ua.update, ub.update]] } as never);
        // no signed price landed in its window: refund both once the contract allows it (armed + 15 min)
        else if (now > from + 900 + 2) write(`abort-${k}`, `refund duel ${k} (never priced)`, { address: d.arena, abi: arenaAbi, functionName: 'abortDuel', args: [id] } as never);
      } else if (x.status === LIVE) {
        const koAt = [...x.koAt]; // mutable per-pass cache; the contract read is a readonly tuple
        const start = Number(x.startTs), bell = start + Number(x.lenSecs);
        // knockouts: the first update between the start and the bell at which a side is at -100%
        const seen = koChecked.get(k) ?? start * 1e6;
        let last = seen;
        for (const u of tapeUpdates()) {
          if (u.tsMicros <= seen || u.tsMicros < start * 1e6 || u.tsMicros > (bell + 1) * 1e6 - 1) continue;
          last = Math.max(last, u.tsMicros);
          for (const who of [0, 1] as const) {
            if (koAt[who] !== 0n) continue;
            const f = feed(x.coin[who]);
            if (!u.prices.has(f)) continue;
            if (pnl(x.entryPrice[who], px6(u, f), x.side[who], x.lev[who]) <= -BPS) {
              write(`ko-${k}-${who}`, `knockout duel ${k} player ${who}`, { address: d.arena, abi: arenaAbi, functionName: 'claimKnockout', args: [id, who, u.update] } as never);
              koAt[who] = BigInt(u.tsMicros); // don't claim a later one on this pass
            }
          }
        }
        koChecked.set(k, last);
        const ko = koAt.filter((t) => t > 0n).map(Number);
        if (!ko.length && now > bell + 900 + 2) {
          write(`void-${k}`, `refund duel ${k} (no bell price)`, { address: d.arena, abi: arenaAbi, functionName: 'abortDuel', args: [id] } as never);
        } else if (ko.length && now >= Math.min(...ko) / 1e6 + CLAIM_SECS) {
          write(`settle-${k}`, `settle duel ${k} (knockout)`, { address: d.arena, abi: arenaAbi, functionName: 'settleDuel', args: [id, ['0x', '0x']] } as never);
        } else if (!ko.length && now >= bell + CLAIM_SECS) {
          const fa = feed(x.coin[0]), fb = feed(x.coin[1]);
          const both = firstWithBoth(fa, fb, bell, bell + LAG);
          const ua = both ?? firstAfter(fa, bell, bell + LAG), ub = both ?? firstAfter(fb, bell, bell + LAG);
          if (ua && ub) write(`settle-${k}`, `settle duel ${k} at the bell`, { address: d.arena, abi: arenaAbi, functionName: 'settleDuel', args: [id, [ua.update, ub.update]] } as never);
        }
      }
    }
  }

  // ---------------------------------------------------------------- royale
  let tourFrom = 0n;
  async function royalePass() {
    const n = await pub.readContract({ address: d.royale, abi: royaleAbi, functionName: 'tourCount' });
    const now = await nowSec();
    let allDone = true;
    for (let id = tourFrom; id < n; id++) {
      const t = await pub.readContract({ address: d.royale, abi: royaleAbi, functionName: 'tour', args: [id] });
      const mk = `royale-${d.chainId}-${id}`;
      if (t.status >= FINISHED) unmirror(mk);
      if (t.status >= 5) {
        if (allDone && !mirrorBusy.has(mk) && (!desk?.get(mk) || desk.get(mk)!.closedAt)) tourFrom = id + 1n;
        else allDone = false;
        continue;
      }
      allDone = false;
      const k = String(id);
      if (t.status === LIVE) mirror(mk, 'royale', [{ sym: d.coins[t.coin]!.symbol, side: 'follow' }], mirrorUsd(t.entry * BigInt(t.count)));
      // the host starts a table that isn't full; the keeper starts a full one, or any one past its lobby hour
      if (t.status === 0 && t.coin !== 255 && t.count >= 2 && (t.count === t.maxPlayers || now > Number(t.createdAt) + 3600)) {
        const u = newest(feed(t.coin));
        if (u && u.tsMicros / 1e6 >= now - LAG + 1 && u.tsMicros / 1e6 <= now) write(`tstart-${k}`, `start Royale ${k}`, { address: d.royale, abi: royaleAbi, functionName: 'startTour', args: [id, u.update] } as never);
      } else if (t.status === LIVE) {
        const bell = Number(t.roundStartedAt) + Number(t.roundSecs);
        if (now >= bell) {
          const u = firstAfter(feed(t.coin), bell, bell + LAG);
          if (u) write(`round-${k}-${t.round}`, `resolve Royale ${k} round ${t.round}`, { address: d.royale, abi: royaleAbi, functionName: 'resolveRound', args: [id, u.update] } as never);
        }
      } else if (t.status === FINISHED) {
        write(`tsettle-${k}`, `settle Royale ${k}`, { address: d.royale, abi: royaleAbi, functionName: 'settleTour', args: [id] } as never);
      }
    }
  }

  // ---------------------------------------------------------------- wars
  async function warsPass() {
    const n = await pub.readContract({ address: d.clans, abi: clansAbi, functionName: 'warCount' });
    const now = await nowSec();
    for (let id = 0n; id < n; id++) {
      const w = await pub.readContract({ address: d.clans, abi: clansAbi, functionName: 'war', args: [id] });
      // the mirror: every squad position in a live war, opened and closed with it
      // (an hour past the bell too, so a position closed while its mirror was still opening still gets closed)
      if (desk && (w.status === 1 || now < Number(w.endTs) + 3600)) {
        for (const c of [w.clanA, w.clanB]) {
          const count = await pub.readContract({ address: d.clans, abi: clansAbi, functionName: 'positionCount', args: [c] });
          for (let p = 0; p < Number(count); p++) {
            const pos = await pub.readContract({ address: d.clans, abi: clansAbi, functionName: 'position', args: [c, p] });
            const mk = `squad-${d.chainId}-${c}-${p}`;
            if (pos.open) mirror(mk, 'squad war', [{ sym: d.coins[pos.coin]!.symbol, side: sideOf(pos.side) }], mirrorUsd(w.stake));
            else unmirror(mk);
          }
        }
      }
      if (w.status !== 1 || now < Number(w.endTs)) continue;
      let open = 0;
      for (const c of [w.clanA, w.clanB]) {
        const count = await pub.readContract({ address: d.clans, abi: clansAbi, functionName: 'positionCount', args: [c] });
        for (let p = 0; p < Number(count); p++) {
          const pos = await pub.readContract({ address: d.clans, abi: clansAbi, functionName: 'position', args: [c, p] });
          if (!pos.open) continue;
          open++;
          const u = newest(feed(pos.coin));
          if (u && u.tsMicros / 1e6 >= now - LAG + 1) write(`close-${c}-${p}`, `close squad ${c} position ${p} (war over)`, { address: d.clans, abi: clansAbi, functionName: 'closePosition', args: [c, p, u.update] } as never);
        }
      }
      if (!open) write(`war-${id}`, `settle war ${id}`, { address: d.clans, abi: clansAbi, functionName: 'settleWar', args: [id] } as never);
    }
  }

  const passes: [string, () => Promise<void>][] = [['entropy', entropyPass], ['duels', duelsPass], ['royale', royalePass], ['wars', warsPass]];
  (async () => {
    for (;;) {
      for (const [name, f] of passes) {
        try { await f(); } catch (e) { log(`keeper ${name}: ${(e as Error).message.split('\n')[0]}`); }
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  })();
}
