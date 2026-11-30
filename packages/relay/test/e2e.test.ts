// End to end on the local Base mainnet fork, through the running relay (node src/index.ts) and its keeper:
// two fresh wallets with no ETH get test USDC from the faucet, make profiles, and play a real knockout duel, a Royale
// round trip and a squad deposit, signing ERC-2771 requests and USDC permits exactly as the app does. The coin roll goes
// through the real Pyth Entropy contract (our fork provider), and the start and settle use signed Pyth Pro prices the
// relay read from Base mainnet a moment earlier. Nothing is mocked.
//
//   bash scripts/fork.sh & node packages/relay/src/deploy.ts && node packages/relay/src/index.ts &
//   node --test packages/relay/test/e2e.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPublicClient, encodeAbiParameters, encodeFunctionData, http, keccak256, parseEventLogs, parseSignature, toHex, type Abi, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { arenaAbi, clansAbi, forwarderAbi, profilesAbi, royaleAbi, squadpotAbi } from '../src/abi.gen.ts';

const RELAY = process.env.CLASHY_RELAY ?? 'http://127.0.0.1:8797';
const RPC = process.env.CLASHY_RPC ?? 'http://127.0.0.1:8762';
const pub = createPublicClient({ transport: http(RPC), pollingInterval: 250 });
type Info = { chainId: number; usdc: Address; forwarder: Address; arena: Address; royale: Address; clans: Address; profiles: Address; squadPot: Address; rollFee: string };
const erc20 = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'nonces', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
] as const;

async function json<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${RELAY}${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const j = (await r.json()) as T & { error?: string };
  if (!r.ok) throw new Error(`${path}: ${j.error ?? r.status}`);
  return j;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Polls until f() returns something. A failed read (the fork briefly busy fetching state from Base) is retried, and
 *  the last one is reported if time runs out. */
async function until<T>(what: string, f: () => Promise<T | null | undefined | false>, ms = 90_000): Promise<T> {
  const t0 = Date.now();
  let lastErr: Error | undefined;
  for (;;) {
    const v = await f().catch((e: Error) => { lastErr = e; return null; });
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}${lastErr ? ` (last read error: ${lastErr.message.split('\n')[0]})` : ''}`);
    await sleep(1000);
  }
}

type DeskLeg = { sym: string; side: string; venue?: string; market?: string; openTx?: Hex; fillTx?: Hex; closeTx?: Hex; closeFillTx?: Hex; payout?: number; note?: string; setup?: string };
/** The keeper's mirror of an on-chain game: a real Veranta perp from the desk, opened while it is live, closed when it settles. */
async function mirrored(run: string, want: number) {
  const r = await until(`the desk to close its mirror ${run}`, async () => { const x = await json<{ closedAt?: number; legs: DeskLeg[] }>(`/desk/run/${run}`).catch(() => null); return x?.closedAt ? x : null; }, 120_000);
  assert.equal(r.legs.length, want, 'one desk leg per call');
  const traded = r.legs.filter((l) => !l.setup);
  assert.ok(traded.length >= 1, `the mirror traded (${r.legs.map((l) => l.setup ?? l.market).join('; ')})`);
  for (const l of traded) {
    assert.equal(l.venue, 'veranta', `${l.market} is a perp`);
    for (const h of [l.openTx, l.fillTx, l.closeTx, l.closeFillTx]) assert.equal((await pub.getTransactionReceipt({ hash: h! })).status, 'success', `${h} succeeded on chain`);
    assert.ok(l.payout! > 0, `${l.market} paid back ${l.payout} USDC`);
  }
  console.log(`mirror ${run}: ${traded.map((l) => `${l.side} ${l.market} -> ${l.payout?.toFixed(3)}`).join(', ')}`);
}

/** The app's act(): a forward request (and a USDC permit for exactly `usdc`), sent by the relay. */
async function act(info: Info, a: PrivateKeyAccount, to: Address, abi: Abi, fn: string, args: unknown[], opts: { value?: bigint; usdc?: bigint } = {}) {
  const data = encodeFunctionData({ abi, functionName: fn, args });
  const deadline = Math.floor(Date.now() / 1000) + 600;
  let permit;
  if (opts.usdc) {
    const nonce = await pub.readContract({ address: info.usdc, abi: erc20, functionName: 'nonces', args: [a.address] });
    const sig = await a.signTypedData({
      domain: { name: 'USD Coin', version: '2', chainId: info.chainId, verifyingContract: info.usdc },
      types: { Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] },
      primaryType: 'Permit', message: { owner: a.address, spender: to, value: opts.usdc, nonce, deadline: BigInt(deadline) },
    });
    const { v, r, s } = parseSignature(sig);
    permit = { value: opts.usdc.toString(), deadline: String(deadline), v: Number(v), r, s };
  }
  const nonce = await pub.readContract({ address: info.forwarder, abi: forwarderAbi, functionName: 'nonces', args: [a.address] });
  const value = opts.value ?? 0n;
  const signature = await a.signTypedData({
    domain: { name: 'ClashyForwarder', version: '1', chainId: info.chainId, verifyingContract: info.forwarder },
    types: { ForwardRequest: [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'gas', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint48' }, { name: 'data', type: 'bytes' }] },
    primaryType: 'ForwardRequest', message: { from: a.address, to, value, gas: 1_500_000n, nonce, deadline, data },
  });
  return json<{ hash: Hex }>('/relay', { req: { from: a.address, to, value: value.toString(), gas: '1500000', deadline, data, signature }, permit });
}

test('a real knockout duel on the Base fork, gasless, settled by the keeper on signed Pyth Pro prices, mirrored by a real Veranta perp', { timeout: 240_000 }, async () => {
  const info = await json<Info>('/info');
  const [alice, bob] = [privateKeyToAccount(generatePrivateKey()), privateKeyToAccount(generatePrivateKey())];
  for (const [i, w] of [alice, bob].entries()) {
    await json('/faucet', { owner: w.address });
    await act(info, w, info.profiles, profilesAbi as Abi, 'createProfile', [`e2e_${Date.now().toString(36)}${i}`, i]);
    assert.equal(await pub.getBalance({ address: w.address }), 0n, 'players hold no ETH');
  }
  const before = await json<{ playingWallets: number; squadPot: { entries: number } }>('/stats');
  const a0 = await pub.readContract({ address: info.usdc, abi: erc20, functionName: 'balanceOf', args: [alice.address] });
  const stake = 5_000_000n;
  // alice opens a 30 s BTC/ETH/VVV clash at 1x; bob joins and the relay pays the Entropy roll
  const open = await act(info, alice, info.arena, arenaAbi as Abi, 'openDuel', [0, stake, 7, 30, 900n, 1], { usdc: stake });
  const rc = await pub.waitForTransactionReceipt({ hash: open.hash });
  const id = (parseEventLogs({ abi: arenaAbi, logs: rc.logs, eventName: 'DuelOpened' })[0]!.args as { id: bigint }).id;
  await act(info, bob, info.arena, arenaAbi as Abi, 'joinDuel', [id], { usdc: stake, value: BigInt(info.rollFee) });
  const rolled = await until('the Entropy roll', async () => { const d = await pub.readContract({ address: info.arena, abi: arenaAbi, functionName: 'duel', args: [id] }); return d.status === 2 && d; });
  const coin = rolled.coin[0];
  // sealed picks: alice long, bob short; then both reveal
  const salt = (s: string) => keccak256(toHex(s));
  const hashOf = (who: Address, side: number, s: string) => keccak256(encodeAbiParameters(
    [{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'address' }, { type: 'uint8' }, { type: 'uint8' }, { type: 'uint16' }, { type: 'bytes32' }],
    [info.arena, BigInt(info.chainId), id, who, coin, side, 1, salt(s)]));
  await act(info, alice, info.arena, arenaAbi as Abi, 'commitPick', [id, hashOf(alice.address, 1, 'a')]);
  await act(info, bob, info.arena, arenaAbi as Abi, 'commitPick', [id, hashOf(bob.address, 2, 'b')]);
  await act(info, alice, info.arena, arenaAbi as Abi, 'revealPick', [id, coin, 1, 1, salt('a')]);
  await act(info, bob, info.arena, arenaAbi as Abi, 'revealPick', [id, coin, 2, 1, salt('b')]);
  const live = await until('the keeper to start it', async () => { const d = await pub.readContract({ address: info.arena, abi: arenaAbi, functionName: 'duel', args: [id] }); return d.status === 3 && d; });
  assert.ok(live.entryPrice[0] > 0n, 'entry price from a signed Pyth Pro update');
  const done = await until('the keeper to settle it', async () => { const d = await pub.readContract({ address: info.arena, abi: arenaAbi, functionName: 'duel', args: [id] }); return d.status === 5 && d; }, 150_000);
  const a1 = await pub.readContract({ address: info.usdc, abi: erc20, functionName: 'balanceOf', args: [alice.address] });
  if (done.winner === 1) assert.equal(a1 - a0, stake * 2n - (stake * 2n * 300n) / 10_000n - stake);
  else if (done.winner === 2) assert.equal(a0 - a1, stake);
  else assert.equal(a1, a0);
  console.log(`duel ${id}: ${['BTC', 'ETH', 'VVV'][coin]} ${Number(done.entryPrice[0]) / 1e6} -> ${Number(done.exitPrice[0]) / 1e6}, winner ${done.winner}`);
  await mirrored(`duel-${info.chainId}-${id}`, 2);

  // the squad pot: both players squad up and add this clash to today's pot, gasless (USDC permit for exactly 1 USDC)
  const mk = await act(info, alice, info.clans, clansAbi as Abi, 'createClan', [`pot${Date.now().toString(36)}`, 1]);
  const squad = (parseEventLogs({ abi: clansAbi, logs: (await pub.waitForTransactionReceipt({ hash: mk.hash })).logs, eventName: 'ClanCreated' })[0]!.args as { clan: number }).clan;
  await pub.waitForTransactionReceipt({ hash: (await act(info, bob, info.clans, clansAbi as Abi, 'joinClan', [squad])).hash });
  await pub.waitForTransactionReceipt({ hash: (await act(info, alice, info.squadPot, squadpotAbi as Abi, 'setGoal', [squad, 2])).hash });
  const pot0 = await pub.readContract({ address: info.usdc, abi: erc20, functionName: 'balanceOf', args: [info.squadPot] });
  for (const w of [alice, bob]) {
    const r = await pub.waitForTransactionReceipt({ hash: (await act(info, w, info.squadPot, squadpotAbi as Abi, 'enter', [squad, id], { usdc: 1_000_000n })).hash });
    assert.equal(r.status, 'success', 'pot entry through the relay');
  }
  const today = await pub.readContract({ address: info.squadPot, abi: squadpotAbi, functionName: 'today' });
  const day = await pub.readContract({ address: info.squadPot, abi: squadpotAbi, functionName: 'day', args: [squad, today] });
  const stats = await until('the pot entries in the event totals', async () => {
    const x = await json<{ chainId: number; forkOf: number; playingWallets: number; squadPot: { entries: number } }>('/stats');
    return x.squadPot.entries >= before.squadPot.entries + 2 && x;
  });
  assert.equal(stats.chainId, 31337);
  assert.equal(stats.forkOf, 8453);
  assert.equal(stats.playingWallets, before.playingWallets + 2, 'pot entries reuse the two duel wallets');
  assert.equal(day.entries, 2);
  assert.equal(day.goal, 2);
  assert.equal(day.pot, 2_000_000n);
  assert.equal(await pub.readContract({ address: info.usdc, abi: erc20, functionName: 'balanceOf', args: [info.squadPot] }) - pot0, 2_000_000n, 'the pot holds both entries');
  // the same clash can't be added twice
  await assert.rejects(act(info, alice, info.squadPot, squadpotAbi as Abi, 'enter', [squad, id], { usdc: 1_000_000n }));
  for (const w of [alice, bob]) assert.equal(await pub.getBalance({ address: w.address }), 0n, 'still no ETH');
});

test('a Royale round trip (mirrored by a real Veranta perp) and a squad chest deposit, gasless', { timeout: 240_000 }, async () => {
  const info = await json<Info>('/info');
  const ws = [privateKeyToAccount(generatePrivateKey()), privateKeyToAccount(generatePrivateKey())];
  for (const [i, w] of ws.entries()) {
    await json('/faucet', { owner: w.address });
    await act(info, w, info.profiles, profilesAbi as Abi, 'createProfile', [`e2r_${Date.now().toString(36)}${i}`, i]);
  }
  const before = await json<{ usdc: { staked: number; paidOut: number }; royales: { settled: number } }>('/stats');
  const entry = 2_000_000n;
  const c = await act(info, ws[0]!, info.royale, royaleAbi as Abi, 'createTour', [entry, 2, 7, 1, 2, 10], { usdc: entry });
  const rc = await pub.waitForTransactionReceipt({ hash: c.hash });
  const id = (parseEventLogs({ abi: royaleAbi, logs: rc.logs, eventName: 'TourCreated' })[0]!.args as { id: bigint }).id;
  await act(info, ws[0]!, info.royale, royaleAbi as Abi, 'requestTourCoin', [id], { value: BigInt(info.rollFee) });
  await act(info, ws[1]!, info.royale, royaleAbi as Abi, 'joinTour', [id], { usdc: entry });
  // a full table: the keeper starts it once the coin is rolled, resolves both rounds and settles
  await until('the Royale to go live', async () => (await pub.readContract({ address: info.royale, abi: royaleAbi, functionName: 'tour', args: [id] })).status === 3);
  await act(info, ws[0]!, info.royale, royaleAbi as Abi, 'callRound', [id, 1]);
  await act(info, ws[1]!, info.royale, royaleAbi as Abi, 'callRound', [id, 2]);
  const t = await until('the Royale to settle', async () => { const x = await pub.readContract({ address: info.royale, abi: royaleAbi, functionName: 'tour', args: [id] }); return x.status === 5 && x; }, 150_000);
  assert.equal(await pub.readContract({ address: info.usdc, abi: erc20, functionName: 'balanceOf', args: [info.royale] }) >= 0n, true);
  console.log(`royale ${id}: lives ${t.lives.join('/')} after ${t.round} rounds`);
  const settled = (await pub.getLogs({ address: info.royale, event: royaleAbi.find((x) => x.type === 'event' && x.name === 'TourSettled')!, args: { id }, fromBlock: rc.blockNumber }))[0]!;
  const { paidEach, winners } = settled.args;
  const totals = await until('the Royale payout in the event totals', async () => {
    const x = await json<typeof before>('/stats');
    return x.royales.settled > before.royales.settled && x;
  });
  assert.equal(Math.round((totals.usdc.staked - before.usdc.staked) * 1e6), Number(entry * 2n));
  assert.equal(Math.round((totals.usdc.paidOut - before.usdc.paidOut) * 1e6), Number(paidEach!) * Number(winners!));
  await mirrored(`royale-${info.chainId}-${id}`, 1);
  // a squad: create, deposit 10 USDC with a permit, read the shares back
  const sc = await act(info, ws[0]!, info.clans, clansAbi as Abi, 'createClan', [`e2e_${Date.now().toString(36)}`, 3]);
  const src = await pub.waitForTransactionReceipt({ hash: sc.hash });
  const clan = (parseEventLogs({ abi: clansAbi, logs: src.logs, eventName: 'ClanCreated' })[0]!.args as { clan: number }).clan;
  await act(info, ws[0]!, info.clans, clansAbi as Abi, 'depositChest', [clan, 10_000_000n], { usdc: 10_000_000n });
  const m = await pub.readContract({ address: info.clans, abi: clansAbi, functionName: 'members', args: [clan, ws[0]!.address] });
  assert.equal(m[2], 10_000_000n, 'first deposit mints 1:1 shares');
});

test('a squad war opens an ETH perp for its voted chest position and closes it at the bell', { timeout: 300_000 }, async () => {
  const info = await json<Info>('/info');
  assert.equal(info.chainId, 31337);
  const captains = [privateKeyToAccount(generatePrivateKey()), privateKeyToAccount(generatePrivateKey())];
  const clans: number[] = [];
  const tag = Date.now().toString(36);
  for (const [i, captain] of captains.entries()) {
    await json('/faucet', { owner: captain.address });
    await act(info, captain, info.profiles, profilesAbi, 'createProfile', [`war_${tag}${i}`, i]);
    const made = await act(info, captain, info.clans, clansAbi, 'createClan', [`war_${tag}${i}`, i]);
    const receipt = await pub.getTransactionReceipt({ hash: made.hash });
    const id = parseEventLogs({ abi: clansAbi, logs: receipt.logs, eventName: 'ClanCreated' })[0]!.args.clan;
    clans.push(id);
    await act(info, captain, info.clans, clansAbi, 'depositChest', [id, 20_000_000n], { usdc: 20_000_000n });
  }
  const [a, b] = clans;
  const declare = await act(info, captains[0]!, info.clans, clansAbi, 'declareWar', [a, b, 5_000_000n, 60n]);
  const receipt = await pub.getTransactionReceipt({ hash: declare.hash });
  const war = parseEventLogs({ abi: clansAbi, logs: receipt.logs, eventName: 'WarDeclared' })[0]!.args.war;
  await act(info, captains[1]!, info.clans, clansAbi, 'acceptWar', [war]);
  await act(info, captains[0]!, info.clans, clansAbi, 'propose', [a, 1, 1, 5, 5000, 30n]);
  await act(info, captains[0]!, info.clans, clansAbi, 'vote', [a, 0, true]);
  const quote = await json<{ update: Hex }>('/pyth/update?feed=2');
  await act(info, captains[0]!, info.clans, clansAbi, 'executeProposal', [a, 0, quote.update]);
  const key = `squad-${info.chainId}-${a}-0`;
  const open = await until('the ETH long for the squad', async () => {
    const run = await json<{ legs: DeskLeg[] }>(`/desk/run/${key}`).catch(() => null);
    return run?.legs[0];
  });
  assert.equal(open.venue, 'veranta', open.setup ?? 'squad position opens a perp');
  assert.equal(open.sym, 'ETH');
  assert.equal(open.side, 'long');
  await until('the keeper to settle the war', async () => {
    const result = await pub.readContract({ address: info.clans, abi: clansAbi, functionName: 'war', args: [war] });
    return result.status === 2;
  }, 140_000);
  await mirrored(key, 1);
  const position = await pub.readContract({ address: info.clans, abi: clansAbi, functionName: 'position', args: [a!, 0] });
  assert.equal(position.open, false);
});
