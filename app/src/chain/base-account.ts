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
  const hex = Array.from(new TextEncoder().encode(code), (b) => b.toString(16).padStart(2, '0')).join('');
  return `0x${hex}${(hex.length / 2).toString(16).padStart(2, '0')}00${'8021'.repeat(8)}`;
}

/** Sends a batch from a Base Account and waits for its transaction hash (wallet_getCallsStatus). */
export async function sendCallsVia(provider: EIP1193Provider, from: Address, chainId: number, calls: { to: Address; data: Hex; value?: bigint }[]): Promise<Hex> {
  const suffix = builderSuffix();
  const capabilities: Record<string, unknown> = {};
  if (PAYMASTER_URL) capabilities.paymasterService = { url: PAYMASTER_URL };
  if (suffix) capabilities.dataSuffix = { value: suffix, optional: true };
  const req = provider.request as unknown as (a: { method: string; params: unknown[] }) => Promise<unknown>;
  const sent = await req({
    method: 'wallet_sendCalls',
    params: [{ version: '2.0.0', chainId: toHex(chainId), from, atomicRequired: true, calls: calls.map((c) => ({ to: c.to, data: c.data, value: toHex(c.value ?? 0n) })), capabilities }],
  });
  const id = typeof sent === 'string' ? sent : (sent as { id: string }).id;
  for (let i = 0; i < 120; i++) {
    const st = (await req({ method: 'wallet_getCallsStatus', params: [id] })) as { status: number | string; receipts?: { transactionHash: Hex; status: string }[] };
    if (st.status === 200 || st.status === 'CONFIRMED') {
      const r = st.receipts?.[st.receipts.length - 1];
      if (!r) throw new Error('Base Account confirmed the batch but sent no receipt');
      if (r.status !== '0x1' && r.status !== 'success') throw new Error(`The Base Account batch reverted (${r.transactionHash})`);
      return r.transactionHash;
    }
    if (typeof st.status === 'number' && st.status >= 400) throw new Error(`Base Account didn't send the batch (status ${st.status})`);
    await new Promise((res) => setTimeout(res, 1000));
  }
  throw new Error('Base Account: no receipt after 2 minutes');
}
