// Base Account (Nov 29): "Sign in with Base" through Privy's wallet list. A Base Account is a smart wallet, so its
// moves go straight to Clashy's contracts as one EIP-5792 batch (wallet_sendCalls) instead of through the relay's
// ERC-2771 forwarder (which only checks plain ECDSA signatures). Two capabilities ride along:
//   - paymasterService (ERC-7677): a CDP Paymaster URL sponsors the gas, so the player still holds only USDC.
//     Setup required: EXPO_PUBLIC_CDP_PAYMASTER_URL (Coinbase Developer Platform -> Paymaster). Without it the Base
//     Account pays its own gas.
//   - dataSuffix: Clashy's Base Builder Code (ERC-8021), EXPO_PUBLIC_CLASHY_BUILDER_CODE, so Base attributes the batch.
import { toHex, type Address, type EIP1193Provider, type Hex } from 'viem';

export const PAYMASTER_URL = process.env.EXPO_PUBLIC_CDP_PAYMASTER_URL ?? '';
const BUILDER_CODE = process.env.EXPO_PUBLIC_CLASHY_BUILDER_CODE ?? '';

/** ERC-8021 schema 0, as ox's Attribution.toDataSuffix: codes ∥ codesLength ∥ 0x00 ∥ 0x8021…8021 (16 bytes). */
export function builderSuffix(code = BUILDER_CODE): Hex | null {
  if (!code) return null;
  if (!/^[\x21-\x2b\x2d-\x7e]{1,32}$/.test(code)) throw new Error('Setup required: invalid Clashy Builder Code');
  const hex = Array.from(new TextEncoder().encode(code), (b) => b.toString(16).padStart(2, '0')).join('');
  return `0x${hex}${(hex.length / 2).toString(16).padStart(2, '0')}00${'8021'.repeat(8)}`;
}

type BatchStatus = {
  status: number | string; chainId?: Hex; atomic?: boolean;
  receipts?: { transactionHash: Hex; status: string }[];
};

/** A confirmed approval + move must have succeeded as a whole on the requested chain. */
export function confirmedBatchHash(batch: BatchStatus, chainId: number): Hex | null {
  if (batch.chainId !== undefined && Number(batch.chainId) !== chainId) throw new Error('Base Account reported a different chain');
  if (typeof batch.status === 'number' && batch.status >= 400) throw new Error(`Base Account batch failed (status ${batch.status})`);
  if (batch.status !== 200 && batch.status !== 'CONFIRMED') return null;
  if (batch.atomic === false) throw new Error('Base Account reported a non-atomic batch');
  if (!batch.receipts?.length) throw new Error('Base Account confirmed the batch but sent no receipt');
  for (const receipt of batch.receipts) {
    if (!/^0x[0-9a-f]{64}$/i.test(receipt.transactionHash)) throw new Error('Base Account returned an invalid transaction hash');
    if (receipt.status !== '0x1' && receipt.status !== 'success') throw new Error(`The Base Account batch reverted (${receipt.transactionHash})`);
  }
  return batch.receipts[batch.receipts.length - 1]!.transactionHash;
}

/** Sends a batch from a Base Account and waits for its transaction hash (wallet_getCallsStatus). */
export async function sendCallsVia(provider: EIP1193Provider, from: Address, chainId: number, calls: { to: Address; data: Hex; value?: bigint }[]): Promise<Hex> {
  const suffix = builderSuffix();
  const capabilities: Record<string, unknown> = {};
  if (PAYMASTER_URL) capabilities.paymasterService = { url: PAYMASTER_URL };
  if (suffix) capabilities.dataSuffix = { value: suffix, optional: true };
  const req = provider.request.bind(provider) as unknown as (a: { method: string; params: unknown[] }) => Promise<unknown>;
  const sent = await req({
    method: 'wallet_sendCalls',
    params: [{ version: '2.0.0', chainId: toHex(chainId), from, atomicRequired: true, calls: calls.map((c) => ({ to: c.to, data: c.data, value: toHex(c.value ?? 0n) })), capabilities }],
  });
  const id = typeof sent === 'string' ? sent : (sent as { id: string }).id;
  if (typeof id !== 'string' || !id) throw new Error('Base Account returned no batch ID');
  for (let i = 0; i < 120; i++) {
    const batch = await req({ method: 'wallet_getCallsStatus', params: [id] }) as BatchStatus;
    const hash = confirmedBatchHash(batch, chainId);
    if (hash) return hash;
    await new Promise((res) => setTimeout(res, 1000));
  }
  throw new Error('Base Account: no receipt after 2 minutes');
}
