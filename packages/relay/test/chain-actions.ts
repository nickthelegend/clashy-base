import { encodeFunctionData, parseSignature, parseAbi, type Abi, type Address, type Hex } from 'viem';
import type { PrivateKeyAccount } from 'viem/accounts';
import { forwarderAbi } from '../src/abi.gen.ts';
const erc20 = parseAbi(['function nonces(address) view returns (uint256)']);
async function post<T>(relay: string, path: string, body: unknown): Promise<T> {
  const r = await fetch(`${relay}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'cf-ipcountry': 'IN' }, body: JSON.stringify(body) });
  const data = await r.json() as T & { error?: string };
  if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
  return data;
}
/** The app's act(): a forward request (and a USDC permit for exactly `usdc`), sent by the relay. */
export async function act(pub: any, relay: string, info: any, a: PrivateKeyAccount, to: Address, abi: Abi, fn: string, args: unknown[], opts: { value?: bigint; usdc?: bigint } = {}) {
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
  return post<{ hash: Hex }>(relay, '/relay', { req: { from: a.address, to, value: value.toString(), gas: '1500000', deadline, data, signature }, permit });
}

