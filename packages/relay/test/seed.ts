// Demo activity on the fork, all real transactions through the relay: three fresh wallets make profiles, post calls on
// the board, start a squad (deposits, a chat message), open a clash challenge and a Royale lobby. Fork only.
// Usage: node packages/relay/test/seed.ts
import { createPublicClient, encodeAbiParameters, encodeFunctionData, http, keccak256, parseSignature, toHex, type Abi, type Address } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { arenaAbi, clansAbi, forwarderAbi, profilesAbi, royaleAbi, socialAbi } from '../src/abi.gen.ts';

const RELAY = process.env.CLASHY_RELAY ?? 'http://127.0.0.1:8797';
const pub = createPublicClient({ transport: http(process.env.CLASHY_RPC ?? 'http://127.0.0.1:8762'), pollingInterval: 250 });
let me = privateKeyToAccount(generatePrivateKey());
const info = (await (await fetch(`${RELAY}/info`)).json()) as { chainId: number; usdc: Address; forwarder: Address; arena: Address; profiles: Address; clans: Address; social: Address; royale: Address; rollFee: string };
const post = async (p: string, b: unknown) => { const r = await fetch(`${RELAY}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; };
async function act(to: Address, abi: Abi, fn: string, args: unknown[], o: { value?: bigint; usdc?: bigint } = {}) {
  const data = encodeFunctionData({ abi, functionName: fn, args });
  const deadline = Math.floor(Date.now() / 1000) + 600;
  let permit;
  if (o.usdc) {
    const nonce = await pub.readContract({ address: info.usdc, abi: [{ type: 'function', name: 'nonces', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] }], functionName: 'nonces', args: [me.address] });
    const sig = await me.signTypedData({ domain: { name: 'USD Coin', version: '2', chainId: info.chainId, verifyingContract: info.usdc }, types: { Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] }, primaryType: 'Permit', message: { owner: me.address, spender: to, value: o.usdc, nonce, deadline: BigInt(deadline) } });
    const { v, r, s } = parseSignature(sig);
    permit = { value: o.usdc.toString(), deadline: String(deadline), v: Number(v), r, s };
  }
  const nonce = await pub.readContract({ address: info.forwarder, abi: forwarderAbi, functionName: 'nonces', args: [me.address] });
  const value = o.value ?? 0n;
  const signature = await me.signTypedData({ domain: { name: 'ClashyForwarder', version: '1', chainId: info.chainId, verifyingContract: info.forwarder }, types: { ForwardRequest: [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'gas', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint48' }, { name: 'data', type: 'bytes' }] }, primaryType: 'ForwardRequest', message: { from: me.address, to, value, gas: 1_500_000n, nonce, deadline, data } });
  return post('/relay', { req: { from: me.address, to, value: value.toString(), gas: '1500000', deadline, data, signature }, permit });
}

const NO_REPLY = 18446744073709551615n;
const ref = (a: string) => BigInt(a);
const NVDA = '0xb20000000000000000000078ee7ce2fE4908108C';
const people = [['rexx', 7], ['laser', 11], ['mika', 3]] as const;
const wallets = people.map(() => privateKeyToAccount(generatePrivateKey()));
for (const [i, w] of wallets.entries()) {
  me = w;
  await post('/faucet', { owner: w.address });
  await act(info.profiles, profilesAbi as Abi, 'createProfile', [people[i]![0], people[i]![1]]);
}
me = wallets[0]!;
await act(info.social, socialAbi as Abi, 'post', [1, 'NVDA into earnings. Long, and I backed it from my Stash.', 1, ref(NVDA), NO_REPLY]);
me = wallets[1]!;
await act(info.social, socialAbi as Abi, 'post', [1, 'ETH 50x short, 60 seconds. Who wants it?', 0, 0n, NO_REPLY]);
await act(info.social, socialAbi as Abi, 'like', [1, 0n]);
me = wallets[2]!;
await act(info.social, socialAbi as Abi, 'post', [1, 'fade the laser', 0, 0n, 1n]);
// a squad: laser leads, rexx and mika join, deposits, a message
me = wallets[1]!;
await act(info.clans, clansAbi as Abi, 'createClan', ['laser-eyes', 7]);
const clan = Number(await pub.readContract({ address: info.clans, abi: clansAbi, functionName: 'clanCount' }));
await act(info.clans, clansAbi as Abi, 'depositChest', [clan, 25_000_000n], { usdc: 25_000_000n });
for (const k of [0, 2]) { me = wallets[k]!; await act(info.clans, clansAbi as Abi, 'joinClan', [clan]); await act(info.clans, clansAbi as Abi, 'depositChest', [clan, 10_000_000n], { usdc: 10_000_000n }); }
await act(info.social, socialAbi as Abi, 'message', [clan, 0, 'war with base-degens at 9? chest is ready', 0, 0n]);
// an open challenge on the clash board (perps 25x) and a Royale lobby with its coin rolled
me = wallets[0]!;
await act(info.arena, arenaAbi as Abi, 'openDuel', [0, 10_000_000n, 7, 60, 3600n, 25], { usdc: 10_000_000n });
me = wallets[2]!;
await act(info.royale, royaleAbi as Abi, 'createTour', [2_000_000n, 8, 7, 2, 10, 10], { usdc: 2_000_000n });
const tid = (await pub.readContract({ address: info.royale, abi: royaleAbi, functionName: 'tourCount' })) - 1n;
await act(info.royale, royaleAbi as Abi, 'requestTourCoin', [tid], { value: BigInt(info.rollFee) });
console.log('seeded: 3 players, 3 posts, squad', clan, 'open clash, royale', tid);
