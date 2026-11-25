// A second real player for demos on the fork: a fresh wallet takes faucet USDC, makes a profile, joins the newest open
// duel, seals the opposite side at the duel's leverage and reveals once both picks are sealed. Every move goes through
// the relay, signed like the app signs. Usage: node packages/relay/test/rival.ts [handle]
import { createPublicClient, encodeAbiParameters, encodeFunctionData, http, keccak256, parseSignature, toHex, type Abi, type Address } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { arenaAbi, forwarderAbi, profilesAbi } from '../src/abi.gen.ts';

const RELAY = 'http://127.0.0.1:8797';
const pub = createPublicClient({ transport: http('http://127.0.0.1:8762'), pollingInterval: 250 });
const me = privateKeyToAccount(generatePrivateKey());
const info = (await (await fetch(`${RELAY}/info`)).json()) as { chainId: number; usdc: Address; forwarder: Address; arena: Address; profiles: Address; rollFee: string };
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
await post('/faucet', { owner: me.address });
await act(info.profiles, profilesAbi as Abi, 'createProfile', [process.argv[2] ?? `rexx_${Date.now().toString(36).slice(-4)}`, 7]);
const n = await pub.readContract({ address: info.arena, abi: arenaAbi, functionName: 'duelCount' });
let id = -1n;
for (let i = n - 1n; i >= 0n; i--) { const d = await pub.readContract({ address: info.arena, abi: arenaAbi, functionName: 'duel', args: [i] }); if (d.status === 0) { id = i; break; } }
if (id < 0n) throw new Error('no open duel');
const d0 = await pub.readContract({ address: info.arena, abi: arenaAbi, functionName: 'duel', args: [id] });
await act(info.arena, arenaAbi as Abi, 'joinDuel', [id], { usdc: d0.stake, value: d0.mode === 1 ? 0n : BigInt(info.rollFee) });
console.log(`joined duel ${id}`);
let d = d0;
while (d.status !== 2) { await new Promise((r) => setTimeout(r, 1000)); d = await pub.readContract({ address: info.arena, abi: arenaAbi, functionName: 'duel', args: [id] }); }
const lev = d.duelLev || 1;
const side = 2; // short
// a Coin clash has no roll: the rival seals its own coin (ETH)
const coin = d.mode === 1 ? 1 : d.coin[0];
const salt = keccak256(toHex(`rival-${Date.now()}`));
const h = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'address' }, { type: 'uint8' }, { type: 'uint8' }, { type: 'uint16' }, { type: 'bytes32' }], [info.arena, BigInt(info.chainId), id, me.address, coin, side, lev, salt]));
await act(info.arena, arenaAbi as Abi, 'commitPick', [id, h]);
console.log('sealed short');
while (d.picksCommitted !== 3) { await new Promise((r) => setTimeout(r, 1000)); d = await pub.readContract({ address: info.arena, abi: arenaAbi, functionName: 'duel', args: [id] }); }
await act(info.arena, arenaAbi as Abi, 'revealPick', [id, coin, side, lev, salt]);
console.log('revealed');
