// Base's own pieces, end to end on the Base mainnet fork through the running relay (Nov 29):
//   - x402: an agent with USDC and no ETH pays for the signed price tape with an EIP-3009 authorization; the relay
//     verifies it, settles it on chain (USDC to the treasury) and serves the tape; replays, short payments and payments
//     to someone else are refused with 402 and the reason.
//   - Builder Codes (ERC-8021): the relayer's settlement transaction ends with Clashy's code as a schema-0 suffix.
//     Start the relay with CLASHY_BUILDER_CODE set (a placeholder on the fork until Nick registers on Base Dashboard).
//   - Basenames: the fork holds Base mainnet's records, so jesse.base.eth's address reads back as jesse.base.eth.
//
//   CLASHY_BUILDER_CODE=bc_clashyfork node src/index.ts &   node --test test/base.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPublicClient, http, toHex, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { fromCalldata } from '../src/attribution.ts';
import { TRANSFER_TYPES, type Requirements } from '../src/x402.ts';

const RELAY = process.env.CLASHY_RELAY ?? 'http://127.0.0.1:8797';
const RPC = process.env.CLASHY_RPC ?? 'http://127.0.0.1:8762';
const pub = createPublicClient({ transport: http(RPC) });
const erc20 = [{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] }] as const;
type Info = { chainId: number; usdc: Address; tape: { source?: string }; base: { builderCode: { code?: string; setup?: string } } };

async function pay(info: Info, req: Requirements, who: ReturnType<typeof privateKeyToAccount>, o: { value?: bigint; to?: Address } = {}) {
  const now = Number((await pub.getBlock()).timestamp);
  const authorization = { from: who.address, to: o.to ?? req.payTo, value: String(o.value ?? BigInt(req.maxAmountRequired)), validAfter: String(now - 5), validBefore: String(now + 120), nonce: toHex(crypto.getRandomValues(new Uint8Array(32))) as Hex };
  const signature = await who.signTypedData({
    domain: { name: req.extra.name, version: req.extra.version, chainId: info.chainId, verifyingContract: req.asset },
    types: TRANSFER_TYPES, primaryType: 'TransferWithAuthorization',
    message: { ...authorization, value: BigInt(authorization.value), validAfter: BigInt(authorization.validAfter), validBefore: BigInt(authorization.validBefore) },
  });
  return Buffer.from(JSON.stringify({ x402Version: 1, scheme: 'exact', network: req.network, payload: { signature, authorization } })).toString('base64');
}

test('x402: pay USDC for the signed tape (no ETH), settled on chain with the Builder Code; replays and bad payments get 402', { timeout: 120_000 }, async () => {
  const info = (await (await fetch(`${RELAY}/info`)).json()) as Info;
  const first = await fetch(`${RELAY}/x402/tape`);
  assert.equal(first.status, 402, 'no payment, no tape');
  const ask = (await first.json()) as { x402Version: number; accepts: Requirements[] };
  assert.equal(ask.x402Version, 1);
  const req = ask.accepts[0]!;
  assert.equal(req.scheme, 'exact');
  assert.equal(req.asset.toLowerCase(), info.usdc.toLowerCase());

  const agent = privateKeyToAccount(generatePrivateKey());
  const f = await fetch(`${RELAY}/faucet`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ owner: agent.address }) });
  assert.equal(f.status, 200, 'fork faucet: test USDC for the agent');
  const t0 = await pub.readContract({ address: info.usdc, abi: erc20, functionName: 'balanceOf', args: [req.payTo] });

  // The relay can be healthy before a BTC update arrives. Pay after the advertised data is available.
  for (let i = 0; i < 90; i++) {
    if ((await fetch(`${RELAY}/pyth/update?feed=1`)).ok) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (process.env.CLASHY_REPLAY_FORK === '1') {
    assert.equal(info.tape.source, 'Base archive replay');
    const update = await (await fetch(`${RELAY}/pyth/update?feed=1`)).json() as { tx: Hex; block: number; update: Hex };
    const archive = createPublicClient({ transport: http(process.env.CLASHY_UPSTREAM_RPC ?? 'https://base-rpc.publicnode.com') });
    const original = await archive.getTransaction({ hash: update.tx });
    assert.equal(Number(original.blockNumber), update.block);
    assert.ok(original.input.includes(update.update.slice(2)), 'the served bytes are in the original Base transaction');
  }
  const header = await pay(info, req, agent);
  const paid = await fetch(`${RELAY}/x402/tape`, { headers: { 'x-payment': header } });
  assert.equal(paid.status, 200, await paid.clone().text());
  const tape = (await paid.json()) as { feeds: Record<string, { symbol: string; price: number; update: Hex }> };
  assert.ok(Object.values(tape.feeds).some((x) => x.symbol.includes('BTC') && x.update.startsWith('0x') && x.price > 0), 'the tape holds a signed BTC update');
  const resp = JSON.parse(Buffer.from(paid.headers.get('x-payment-response')!, 'base64').toString()) as { success: boolean; transaction: Hex; payer: Address };
  assert.equal(resp.success, true);
  assert.equal(resp.payer.toLowerCase(), agent.address.toLowerCase());
  const rc = await pub.getTransactionReceipt({ hash: resp.transaction });
  assert.equal(rc.status, 'success', 'the settlement succeeded on chain');
  const t1 = await pub.readContract({ address: info.usdc, abi: erc20, functionName: 'balanceOf', args: [req.payTo] });
  assert.equal(t1 - t0, BigInt(req.maxAmountRequired), 'the treasury got the price');
  assert.equal(await pub.getBalance({ address: agent.address }), 0n, 'the agent never needed ETH');

  // Builder Code on the relayer's settlement
  const tx = await pub.getTransaction({ hash: resp.transaction });
  if (info.base.builderCode.code) assert.deepEqual(fromCalldata(tx.input), [info.base.builderCode.code], 'the settlement carries the ERC-8021 suffix');
  else assert.fail(`start the relay with CLASHY_BUILDER_CODE to check attribution (${info.base.builderCode.setup})`);

  const again = await fetch(`${RELAY}/x402/tape`, { headers: { 'x-payment': header } });
  assert.equal(again.status, 402);
  assert.match(((await again.json()) as { error: string }).error, /already used/);
  const short = await fetch(`${RELAY}/x402/tape`, { headers: { 'x-payment': await pay(info, req, agent, { value: 1n }) } });
  assert.match(((await short.json()) as { error: string }).error, /under the price/);
  const elsewhere = await fetch(`${RELAY}/x402/tape`, { headers: { 'x-payment': await pay(info, req, agent, { to: agent.address }) } });
  assert.match(((await elsewhere.json()) as { error: string }).error, /must pay/);
});

test('Basenames: an address shows as its Basename, read from Base mainnet\'s records on the fork', async () => {
  const j = (await (await fetch(`${RELAY}/basename/0x2211d1D0020DAEA8039E46Cf1367962070d77DA9`)).json()) as { name: string | null };
  assert.equal(j.name, 'jesse.base.eth');
  const none = (await (await fetch(`${RELAY}/basename/${privateKeyToAccount(generatePrivateKey()).address}`)).json()) as { name: string | null };
  assert.equal(none.name, null, 'a fresh wallet has no Basename');
  assert.equal((await fetch(`${RELAY}/basename/nope`)).status, 400);
});
