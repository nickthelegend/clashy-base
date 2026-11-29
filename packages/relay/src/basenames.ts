// Basenames (Nov 29): players show as their Basename (alice.base.eth) instead of 0x1234…abcd, read from Base's own
// L2 resolver. Keyless and read-only; a fork of Base mainnet holds the same records.
//
// Reverse lookup: ENS's L2 reverse registrar on Base (ENSIP-19, nameForAddr) first; then, for names set before it, the
// Basenames L2 resolver's name(node) as Coinbase's OnchainKit getName reads it, at
//   node = namehash("<address, lowercase, no 0x>.<coin type of Base, 0x80000000 + 8453 in hex = 80002105>.reverse").
// A name only counts if it resolves forward to the same address (addr(namehash(name)) == address), so nobody can
// claim someone else's name by setting their own reverse record.
import { namehash, type Address, type PublicClient } from 'viem';

/** Basenames' L2 resolver on Base mainnet (docs.base.org, base/basenames deployments). */
export const L2_RESOLVER = '0xC6d566A56A1aFf6508b41f6c90ff131615583BCD' as Address;
/** ENS's L2 reverse registrar on Base (ENSIP-19). */
export const L2_REVERSE = '0x0000000000D8e504002cC26E3Ec46D81971C1664' as Address;
const reverseAbi = [{ type: 'function', name: 'nameForAddr', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'string' }] }] as const;
const abi = [
  { type: 'function', name: 'name', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ type: 'string' }] },
  { type: 'function', name: 'addr', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ type: 'address' }] },
] as const;

export const reverseNode = (a: Address) => namehash(`${a.toLowerCase().slice(2)}.${(0x80000000 + 8453).toString(16)}.reverse`);

export async function addressOf(pub: PublicClient, name: string): Promise<Address | null> {
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.base\.eth$/i.test(name)) return null;
  const a = await pub.readContract({ address: L2_RESOLVER, abi, functionName: 'addr', args: [namehash(name.toLowerCase())] });
  return /^0x0{40}$/i.test(a) ? null : a;
}

export async function nameOf(pub: PublicClient, a: Address): Promise<string | null> {
  const n = (await pub.readContract({ address: L2_REVERSE, abi: reverseAbi, functionName: 'nameForAddr', args: [a] }).catch(() => ''))
    || (await pub.readContract({ address: L2_RESOLVER, abi, functionName: 'name', args: [reverseNode(a)] }).catch(() => ''));
  if (!n || !n.endsWith('.base.eth')) return null;
  const back = await addressOf(pub, n).catch(() => null);
  return back && back.toLowerCase() === a.toLowerCase() ? n : null;
}

/** nameOf with a 10-minute cache (names change rarely; the app asks for every player on a board). */
export function basenameCache(pub: PublicClient) {
  const c = new Map<string, { at: number; v: Promise<string | null> }>();
  return (a: Address) => {
    const k = a.toLowerCase(), hit = c.get(k);
    if (hit && Date.now() - hit.at < 600_000) return hit.v;
    const v = nameOf(pub, a);
    c.set(k, { at: Date.now(), v });
    v.catch(() => c.delete(k));
    if (c.size > 5000) c.delete(c.keys().next().value!);
    return v;
  };
}
