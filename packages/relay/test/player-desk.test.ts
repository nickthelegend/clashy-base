import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPublicClient, createWalletClient, encodeAbiParameters, http, keccak256, pad, toHex, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { vget, pairForSymbol, type Pair } from '../src/desk.ts';
import { createPlayerDesk } from '../src/player-desk.ts';
import { ADDR, chainFor } from '../src/config.ts';
import { deskAuthMessage } from '../../../app/src/chain/desk-auth.ts';
import { readLiveTape } from '../src/simulate-mainnet.ts';
import { ingestTapeUpdate, runTape, newest, tapeTime, tapeMarks } from '../src/tape.ts';
const rpc = process.env.CLASHY_RPC ?? 'http://127.0.0.1:8762';
const chain = chainFor(31337, rpc);
const pub = createPublicClient({ chain, transport: http(rpc, { retryCount: 0, timeout: 5000 }) });
const dir = mkdtempSync(join(tmpdir(), 'clashy-player-'));
const desk = createPlayerDesk({ pub: pub as never, rpc, chainId: 31337, logPath: join(dir, 'runs.jsonl'), proofPath: join(dir, 'proof.json') });
const a = '0x0000000000000000000000000000000000001234' as Address;
const b = '0x0000000000000000000000000000000000005678' as Address;

test('/desk/build refuses a foreign trader before building anything', async () => {
  await assert.rejects(desk.build({ run: 'foreign-wallet', trader: a, auth: { address: b, signature: '0x', expires: Date.now() + 10000 } }), /connected wallet/);
  await assert.rejects(desk.build({ run: 'unproved-wallet', trader: a }), /connected wallet/);
});
test('ownership proof binds chain, endpoint and every request field', () => {
  const body = { run: 'binding-test', trader: a, legs: [{ sym: 'ETH', side: 'long' }], usd: 5 };
  const message = deskAuthMessage('build', 31337, body, 1234);
  assert.equal(message, deskAuthMessage('build', 31337, { usd: 5, legs: body.legs, trader: a, run: body.run }, 1234));
  for (const m of [deskAuthMessage('record', 31337, body, 1234), deskAuthMessage('build', 8453, body, 1234), deskAuthMessage('build', 31337, { ...body, usd: 6 }, 1234)]) assert.notEqual(m, message);
});
test('expired proofs cannot reserve a wallet’s cap or record a trade', async () => {
  const body = { run: 'expired-test', trader: a, auth: { address: a, signature: '0x' as Hex, expires: 1 } };
  await assert.rejects(desk.build(body), /expired/);
  await assert.rejects(desk.record(body), /expired/);
  assert.equal(desk.get(body.run), null);
});

test('player signs unsigned endpoint opens and closes on each live route; foreign recording and caps are refused', { timeout: 360_000 }, async () => {
  assert.equal(await pub.getChainId().catch(() => { throw new Error('Setup required: exclusive chain lock and local Base fork on chain 31337 at ' + rpc); }), 31337);
  // A signing key is generated only after the fork's chain id has been checked. It is never written or printed.
  const player = privateKeyToAccount(generatePrivateKey());
  const wallet = createWalletClient({ account: player, chain, transport: http(rpc) });
  const upstream = process.env.CLASHY_UPSTREAM_RPC ?? 'https://base-rpc.publicnode.com';
  if (process.env.CLASHY_REPLAY_FORK !== '1') (await readLiveTape(upstream)).forEach(ingestTapeUpdate);
  void runTape(upstream, { forkRpc: rpc });
  await pub.request({ method: 'anvil_setBalance' as never, params: [player.address, '0x2386f26fc10000'] as never });
  const slot = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [player.address, 9n]));
  await pub.request({ method: 'anvil_setStorageAt' as never, params: [ADDR.usdc, slot, pad(toHex(100_000_000n))] as never });
  const relay = process.env.CLASHY_RELAY ?? 'http://127.0.0.1:8797';
  const waitForReplay = async () => {
    const until = Date.now() + 120_000;
    let last = '';
    while (Date.now() < until) {
      const info = await (await fetch(`${relay}/info`)).json() as { tape: { marks: Record<string, { ts: number }> } };
      const block = await pub.getBlock();
      const u = newest(2);
      const localAge = u ? tapeTime() - u.tsMicros / 1000 : Infinity;
      const relayAge = Number(block.timestamp) * 1000 - (info.tape.marks['2']?.ts ?? 0);
      last = `local age ${(localAge / 1000).toFixed(3)} s, relay age ${(relayAge / 1000).toFixed(3)} s${tapeMarks().error ? `; ${tapeMarks().error}` : ''}`;
      if (localAge >= 0 && localAge <= 10_000 && relayAge >= 0 && relayAge <= 10_000) return;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`Setup required: both replay readers need a signed ETH update within the fork’s last 10 s (${last})`);
  };
  await waitForReplay();
  const request = async (action: string, body: Record<string, unknown>) => {
    const payload = { ...body, trader: player.address }, expires = Date.now() + 60_000;
    const signature = await player.signMessage({ message: deskAuthMessage(action, 31337, payload, expires) });
    const response = await fetch(`${relay}/desk/${action}`, { method: 'POST', headers: { 'content-type': 'application/json', 'cf-ipcountry': 'IN' }, body: JSON.stringify({ ...payload, auth: { address: player.address, expires, signature } }) });
    const result = await response.json() as any;
    assert.equal(response.status, 200, result.error);
    return result;
  };
  const pairs = await vget<Pair[]>('/v2/pairs');
  for (const sym of ['ETH', 'AAPL']) {
    const run = `player-${sym}-${Date.now()}`;
    const built = await request('build', { run, game: 'player-test', legs: [{ sym, side: 'long' }], usd: 10 });
    const leg = built.legs[0];
    assert.ok(!leg.setup, leg.setup);
    assert.equal(leg.venue, sym === 'ETH' || pairForSymbol(pairs, sym)?.schedule?.isOpen !== false ? 'veranta' : 'uniswap', 'stocks use perps while open; B20 only when closed');
    const send = async (txs: any[]) => {
      let hash: Hex | undefined;
      for (const tx of txs) {
        assert.deepEqual(Object.keys(tx).sort(), ['data', 'gasUsed', 'label', 'to', 'value']);
        assert.ok(BigInt(tx.gasUsed) > 0n);
        assert.ok(!('signature' in tx) && !('rawTransaction' in tx));
        hash = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: BigInt(tx.value) });
        assert.equal((await pub.waitForTransactionReceipt({ hash })).status, 'success');
      }
      return hash!;
    };
    const hash = await send(leg.transactions);
    const opened = await request('record', { run, leg: 0, hash });
    assert.ok(opened.legs[0].openTx);
    if (leg.venue === 'veranta') assert.ok(opened.legs[0].fillTx);
    const close = await request('build-close', { run });
    const closeHash = await send(close.legs[0].closeTransactions);
    const closed = await request('record-close', { run, leg: 0, hash: closeHash });
    assert.ok(closed.closedAt);
    assert.ok(closed.legs[0].payout > 0);
    assert.equal((await request('record-close', { run, leg: 0, hash: closeHash })).closedAt, closed.closedAt);
  }
  // The direct service uses the same handlers as HTTP. A real reserved build survives a restart and caps this wallet.
  const capRun = `player-cap-${Date.now()}`;
  const savedDay = process.env.CLASHY_DESK_DAILY_USD;
  process.env.CLASHY_DESK_DAILY_USD = '10';
  const authBody = async (action: string, payload: Record<string, unknown>, account = player) => {
    const body = { ...payload, trader: account.address }, expires = Date.now() + 60_000;
    return { ...body, auth: { address: account.address, expires, signature: await account.signMessage({ message: deskAuthMessage(action, 31337, body, expires) }) } };
  };
  try {
    await waitForReplay();
    const reserved = await desk.build(await authBody('build', { run: capRun, game: 'cap', legs: [{ sym: 'ETH', side: 'long' }], usd: 40 }));
    assert.ok(!reserved.legs[0]!.setup, reserved.legs[0]!.setup ?? 'real capped build');
    assert.equal(reserved.legs[0]!.usd, 10);
    assert.equal(reserved.reservedUsd, 10);
    const restored = createPlayerDesk({ pub: pub as never, rpc, chainId: 31337, logPath: join(dir, 'runs.jsonl'), proofPath: join(dir, 'proof.json') });
    await assert.rejects(restored.build(await authBody('build', { run: `${capRun}-again`, legs: [{ sym: 'ETH', side: 'long' }], usd: 1 })), /daily trade budget/);
    const stranger = privateKeyToAccount(generatePrivateKey());
    await assert.rejects(desk.record(await authBody('record', { run: capRun, leg: 0, hash: `0x${'12'.repeat(32)}` }, stranger)), /No trades for this wallet/);
  } finally { if (savedDay === undefined) delete process.env.CLASHY_DESK_DAILY_USD; else process.env.CLASHY_DESK_DAILY_USD = savedDay; }

});
