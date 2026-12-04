// One archive fork at a time, with real relay endpoints and genuine Base transaction calldata.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createWriteStream, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createPublicClient, http, type Address } from 'viem';
import { chainFor } from '../src/config.ts';
import { VRT, vrtAbi, pairForSymbol, type Leg, type OpenLeg, type Pair, type DeskRun } from '../src/desk.ts';
import { signedHistory, readLiveTape, parentBefore, archiveUpdates } from '../src/simulate-mainnet.ts';
import { prepareMirror } from './pinned-mirrors.ts';
import { signedMove } from '../src/tape.ts';

const root = resolve(import.meta.dirname, '../../..');
const lock = '/Volumes/Extreme SSD/Projects/grokbot/.locks/chain';
const upstream = process.env.CLASHY_UPSTREAM_RPC ?? 'https://mainnet.base.org';
const rpc = process.env.CLASHY_RPC ?? 'http://127.0.0.1:8762';
const relay = process.env.CLASHY_RELAY ?? 'http://127.0.0.1:8797';
const pub = createPublicClient({ chain: chainFor(31337, rpc), transport: http(rpc, { timeout: 30_000 }), pollingInterval: 100 });
const live = createPublicClient({ transport: http(upstream, { timeout: 30_000 }) });
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const children = new Set<ChildProcess>();
async function stop(p: ChildProcess) {
  if (p.exitCode !== null || p.signalCode) { children.delete(p); return; }
  p.kill('SIGTERM');
  await Promise.race([once(p, 'exit'), delay(3000)]);
  if (p.exitCode === null && !p.signalCode) { p.kill('SIGKILL'); await once(p, 'exit'); }
  children.delete(p);
}
let ownsLock = false;
async function shutdown(signal: string) {
  for (const child of [...children].reverse()) await stop(child);
  if (ownsLock) { rmSync(lock, { recursive: true }); ownsLock = false; }
  process.exit(signal === 'SIGINT' ? 130 : 143);
}
process.once('SIGINT', () => { void shutdown('SIGINT'); });
process.once('SIGTERM', () => { void shutdown('SIGTERM'); });
function start(args: string[], env: NodeJS.ProcessEnv, name: string) {
  const output = createWriteStream(`/tmp/clashy-r3-${name}.log`, { flags: 'w' });
  const p = spawn(args[0]!, args.slice(1), { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout!.pipe(output); p.stderr!.pipe(output); children.add(p);
  p.once('exit', () => output.end());
  return p;
}
async function until(label: string, f: () => Promise<unknown>, ms = 90_000) {
  const end = Date.now() + ms; let why = '';
  while (Date.now() < end) {
    try { if (await f()) return; } catch (e) { why = (e as Error).message.split('\n')[0]!; }
    await delay(250);
  }
  throw new Error(`Setup required: ${label}${why ? ` (${why})` : ''}`);
}
async function json<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${relay}${path}`, { ...(body ? { method: 'POST', headers: { 'content-type': 'application/json', 'cf-ipcountry': 'IN' }, body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(180_000) });
  const j = await r.json() as T & { error?: string };
  if (!r.ok) throw new Error(j.error ?? `${path}: HTTP ${r.status}`);
  return j;
}
export type ForkRecord = { engine: string; game: string; requested: Leg[]; opened: boolean; readBack: boolean; closed: boolean; pinnedBlock?: number; forkTimestamp?: number; run?: string; trader?: Address; openPriceUpdate?: unknown; closePriceUpdate?: unknown; settlePriceUpdate?: unknown; reason?: string; blocked?: boolean; legs?: unknown; positions?: unknown[]; closedPositions?: unknown[]; cleanup?: unknown };

export async function pinnedRound(record: ForkRecord, pairs: Pair[], save: () => void) {
  // Wait, never steal another session's lock; release it after this engine's fork is fully stopped.
  const lockDeadline = Date.now() + Number(process.env.CLASHY_CHAIN_LOCK_WAIT_MS ?? 600_000);
  for (;;) {
    try { mkdirSync(lock); break; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
    const owner = existsSync(`${lock}/owner`) ? readFileSync(`${lock}/owner`, 'utf8').trim() : 'another session';
    if (Date.now() >= lockDeadline) {
      record.blocked = true;
      record.reason = `Setup required: machine-wide chain lock held by ${owner}; this session cannot start another fork or stop that session's process`;
      record.cleanup = { forkStarted: false, lockOwned: false, stoppedPids: [] }; save();
      throw new Error(record.reason);
    }
    console.log(`Waiting for chain lock (${owner})`);
    await delay(Math.min(30_000, lockDeadline - Date.now()));
  }
  ownsLock = true;
  writeFileSync(`${lock}/owner`, `clashy-base-codex-r3 ${new Date().toISOString()} pid=${process.pid}\n`);
  const mirror = record.engine.startsWith('mirror-');
  const processes: ChildProcess[] = [];
  let forkStopped = false;
  try {
    assert.equal(await live.getChainId(), 8453, 'archive source must be live Base');
    const first = pairForSymbol(pairs, record.requested[0]!.sym);
    assert.ok(first?.lazerFeed, 'first catalog market has a Veranta feed');
    await readLiveTape(upstream);
    const history = await signedHistory(upstream, first.lazerFeed.feedId, 'round');
    const closeUpdate = history.at(-1);
    assert.ok(closeUpdate, `No genuine signed ${record.requested[0]!.sym} update in the last 24 h`);
    // A duel settles 10 s after its bell (keeper CLAIM_SECS) and its mirror then closes at a price at most 10 s old:
    // wait on live Base for the next genuine update at least 11 s after the bell update (ETH lands every 10–60 s) and
    // release it at settlement.
    let settleUpdate: (typeof history)[number] | undefined;
    for (const end = Date.now() + 240_000; record.engine === 'mirror-duel' && Date.now() < end; await delay(5000)) {
      await readLiveTape(upstream);
      settleUpdate = archiveUpdates().find((v) => v.prices.has(first.lazerFeed!.feedId) && v.tsMicros >= closeUpdate.tsMicros + 11e6 && v.tsMicros <= closeUpdate.tsMicros + 180e6);
      if (settleUpdate) break;
    }
    assert.ok(record.engine !== 'mirror-duel' || settleUpdate, `No genuine ${record.requested[0]!.sym} update on Base 11–180 s after the bell update`);
    const openUpdate = history.findLast((u) => u.tsMicros < closeUpdate.tsMicros - (mirror ? 62e6 : 3e6) && (!mirror || closeUpdate.tsMicros - u.tsMicros <= 600e6) && (record.requested[0]!.side !== 'follow' || signedMove(history.filter((x) => x.tsMicros <= u.tsMicros), first.lazerFeed!.feedId)));
    assert.ok(openUpdate, `No earlier genuine ${record.requested[0]!.sym} update with follow history and a later close update`);
    const proof = (u: typeof openUpdate) => ({ txHash: u.tx, block: u.block, publishTime: u.tsMicros / 1e6 });
    const parent = await parentBefore(live as never, BigInt(Math.floor(openUpdate.tsMicros / 1e6) - 1));
    record.pinnedBlock = Number(parent.number); record.openPriceUpdate = proof(openUpdate); record.closePriceUpdate = proof(closeUpdate); if (settleUpdate) record.settlePriceUpdate = proof(settleUpdate); save();
    const openTime = Math.floor(openUpdate.tsMicros / 1e6) + 1;
    record.forkTimestamp = record.engine === 'mirror-duel' ? openTime - 2 : openTime; save();
    const closeTime = Math.max(openTime + 2, Math.floor(closeUpdate.tsMicros / 1e6) + 1);
    const manifest = `/tmp/clashy-r3-${record.engine}-transactions.json`;
    const hashes = [...new Set(archiveUpdates().filter((u) => u.tsMicros >= openUpdate.tsMicros - 900e6 && u.tsMicros <= (settleUpdate ?? closeUpdate).tsMicros).map((u) => u.tx))];
    writeFileSync(manifest, JSON.stringify(hashes));
    const env = { CLASHY_REPLAY_FORK: '1', CLASHY_FORK_BLOCK_TIME: '0', CLASHY_UPSTREAM_RPC: upstream, BASE_RPC_URL: upstream, CLASHY_REPLAY_TRANSACTIONS: manifest, CLASHY_FORK_BLOCK: String(parent.number), CLASHY_FORK_TIMESTAMP: String(record.engine === 'mirror-duel' ? openTime - 2 : openTime), CLASHY_ANVIL_BIN: `${process.env.HOME}/.foundry/versions/base-v1.1.0/anvil`, CLASHY_MIRROR: mirror ? '1' : '0' };
    const fork = start(['bash', 'scripts/fork.sh'], env, `${record.engine}-fork`); processes.push(fork);
    await until('pinned chain-31337 fork to start', async () => await pub.getChainId() === 31337);
    // The forked block keeps its own (earlier) time: mine one block at the pinned open time, then hold the clock there
    // (interval 0), so the genuine open update is the newest released price while the round is set up.
    await pub.request({ method: 'evm_setNextBlockTimestamp' as never, params: [record.forkTimestamp] as never });
    await pub.request({ method: 'evm_mine' as never, params: [] as never });
    await pub.request({ method: 'anvil_setBlockTimestampInterval' as never, params: [0] as never });
    // Journals are per fork; stale runs must not claim positions from an earlier engine.
    for (const name of ['desk.jsonl', 'player-desk.jsonl']) {
      const path = resolve(root, 'packages/relay/.fork', name);
      if (existsSync(path)) writeFileSync(`${path}.r3-backup-${record.engine}`, readFileSync(path));
      writeFileSync(path, '');
    }
    const deploy = start([process.execPath, 'packages/relay/src/deploy.ts'], env, `${record.engine}-deploy`); processes.push(deploy);
    const [code] = await once(deploy, 'exit'); assert.equal(code, 0, `deploy failed; /tmp/clashy-r3-${record.engine}-deploy.log`);
    const server = start([process.execPath, 'packages/relay/src/index.ts'], env, `${record.engine}-relay`); processes.push(server);
    await until('relay and genuine first-market tape', async () => {
      const info = await json<any>('/info');
      const ts = record.engine === 'mirror-duel' ? 0 : (await json<{ ts: number }>(`/pyth/update?feed=${first.lazerFeed!.feedId}`)).ts;
      return record.engine === 'mirror-duel' ? !!info.tape.at : ts && openTime * 1000 - ts >= 0 && openTime * 1000 - ts <= 10_000;
    });
    const seeded = start([process.execPath, 'packages/relay/test/seed.ts'], env, `${record.engine}-seed`); processes.push(seeded);
    const [seedCode] = await once(seeded, 'exit'); assert.equal(seedCode, 0, `seed failed; /tmp/clashy-r3-${record.engine}-seed.log`);
    const info = await json<any>('/info');
    const warp = async (time: number) => { await pub.request({ method: 'evm_setNextBlockTimestamp' as never, params: [time] as never }); await pub.request({ method: 'evm_mine' as never, params: [] as never }); };
    const mirrorId = mirror ? await prepareMirror({ engine: record.engine, pub, relay, info, json, until, warp, openTime, closeTime, update: openUpdate.update }) : undefined;
    if (mirrorId) await until('keeper mirror perp open', async () => (await json<DeskRun>(`/desk/run/${mirrorId}`).catch(() => null))?.legs.some((l) => !('setup' in l)));
    const id = mirrorId ?? `r3-${record.engine}-${Date.now()}`;
    record.run = id; record.trader = info.desk.address;
    const run = mirrorId ? await json<DeskRun>(`/desk/run/${mirrorId}`) : await json<DeskRun>('/desk/open', { run: id, game: record.game, legs: record.requested, usd: 10 });
    record.legs = run.legs; save();
    const opened = run.legs.filter((l): l is OpenLeg => !('setup' in l));
    record.opened = !!opened.length && !('setup' in run.legs[0]!) && opened[0]!.venue === 'veranta';
    assert.ok(record.opened, run.legs.map((l) => 'setup' in l ? l.setup : l.market).join('; '));
    record.positions = [];
    for (const leg of opened) {
      assert.equal(leg.venue, 'veranta');
      for (const hash of [leg.openTx, leg.fillTx]) assert.equal((await pub.getTransactionReceipt({ hash: hash! })).status, 'success');
      const position = await pub.readContract({ address: VRT.storage, abi: vrtAbi, functionName: 'openTrades', args: [info.desk.address as Address, BigInt(leg.pairIndex!), BigInt(leg.tradeIndex!)] });
      assert.equal(position[0].toLowerCase(), info.desk.address.toLowerCase()); assert.equal(position[6], leg.side === 'long');
      assert.equal(Number(position[7]) / 1e10, leg.lev); assert.ok(position[3] > 0n);
      record.positions.push({ trader: position[0], pairIndex: Number(position[1]), tradeIndex: Number(position[2]), collateral: Number(position[3]) / 1e6, entry: Number(position[5]) / 1e10, side: position[6] ? 'long' : 'short', leverage: Number(position[7]) / 1e10 });
    }
    record.readBack = true; save();
    await pub.request({ method: 'evm_setNextBlockTimestamp' as never, params: [closeTime] as never });
    await pub.request({ method: 'evm_mine' as never, params: [] as never });
    await until('later genuine signed close update', async () => (await json<{ ts: number }>(`/pyth/update?feed=${first.lazerFeed!.feedId}`)).ts >= Math.floor(closeUpdate.tsMicros / 1000));
    // The keeper settles a duel at the bell only after its 10 s claim window (keeper.ts CLAIM_SECS): move the frozen
    // clock to the next genuine update past it, so the mirror closes at a fresh signed price.
    if (settleUpdate) await warp(Math.max(closeTime + 11, Math.floor(settleUpdate.tsMicros / 1e6) + 1));
    if (mirrorId) await until('keeper to settle the actual game and close its mirror', async () => (await json<DeskRun>(`/desk/run/${id}`)).closedAt, 120_000);
    const closed = mirrorId ? await json<DeskRun>(`/desk/run/${id}`) : await json<DeskRun>('/desk/close', { run: id }); record.legs = closed.legs; save();
    record.closedPositions = [];
    for (const leg of closed.legs) if (!('setup' in leg)) {
      assert.ok(!leg.error, leg.error ?? 'close succeeded');
      for (const hash of [leg.closeTx, leg.closeFillTx]) assert.equal((await pub.getTransactionReceipt({ hash: hash! })).status, 'success');
      const position = await pub.readContract({ address: VRT.storage, abi: vrtAbi, functionName: 'openTrades', args: [info.desk.address, BigInt(leg.pairIndex!), BigInt(leg.tradeIndex!)] });
      assert.notEqual(position[0].toLowerCase(), info.desk.address.toLowerCase()); assert.ok(leg.payout! >= 0);
      record.closedPositions.push({ trader: position[0], pairIndex: Number(position[1]), tradeIndex: Number(position[2]), collateral: Number(position[3]) / 1e6, payout: leg.payout });
    }
    record.closed = true;
  } catch (e) { record.reason = (e as Error).message; throw e; }
  finally {
    for (const p of processes.reverse()) await stop(p);
    forkStopped = true;
    rmSync(lock, { recursive: true }); ownsLock = false; record.cleanup = { stoppedPids: processes.map((p) => p.pid), forkStopped, lockReleased: true }; save();
  }
}
