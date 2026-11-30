// x402 on Base (Nov 29): agents and bots pay per request in USDC for Clashy's signed price tape, the newest Pyth Pro
// update for every feed Veranta's keepers posted on Base, each ready to post to a contract that verifies it.
//
// The x402 v1 "exact" scheme on EVM (github.com/coinbase/x402, specs/schemes/exact/scheme_exact_evm.md):
//   1. GET without X-PAYMENT -> 402 { x402Version: 1, error, accepts: [PaymentRequirements] }.
//   2. The client signs USDC's EIP-3009 TransferWithAuthorization (from the payer, to payTo, value, a time window and a
//      random nonce) and retries with X-PAYMENT = base64(JSON { x402Version, scheme, network, payload: { signature,
//      authorization } }).
//   3. The server verifies the signature, the amount, the recipient, the window, the payer's balance and that the
//      nonce is unused, settles it on chain, and answers 200 with X-PAYMENT-RESPONSE = base64(JSON { success,
//      transaction, network, payer }).
// Clashy's relay is its own facilitator: it checks the authorization itself and sends transferWithAuthorization from
// the relayer (which pays the gas). USDC goes to the treasury. CDP's hosted facilitator isn't used (it needs a CDP API
// key); nothing here depends on one.
import { parseSignature, recoverTypedDataAddress, type Address, type Hex, type PublicClient } from 'viem';

export type Authorization = { from: Address; to: Address; value: string; validAfter: string; validBefore: string; nonce: Hex };
export type PaymentPayload = { x402Version: number; scheme: string; network: string; payload: { signature: Hex; authorization: Authorization } };
export type Requirements = {
  scheme: 'exact'; network: string; maxAmountRequired: string; resource: string; description: string; mimeType: string;
  payTo: Address; maxTimeoutSeconds: number; asset: Address; outputSchema: null; extra: { name: string; version: string };
};

export const TRANSFER_TYPES = {
  TransferWithAuthorization: [
    { name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' },
  ],
} as const;

const usdcRead = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'authorizationState', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'bytes32' }], outputs: [{ type: 'bool' }] },
] as const;

/** x402's network name: "base" on Base mainnet; a fork answers with its own chain id so a payment there can't be replayed on Base. */
export const networkOf = (chainId: number) => (chainId === 8453 ? 'base' : `eip155:${chainId}`);

export class PaymentError extends Error { status = 402; }

export function requirements(o: { chainId: number; usdc: Address; payTo: Address; resource: string; price6: bigint; description: string }): Requirements {
  return {
    scheme: 'exact', network: networkOf(o.chainId), maxAmountRequired: o.price6.toString(), resource: o.resource, description: o.description,
    mimeType: 'application/json', payTo: o.payTo, maxTimeoutSeconds: 120, asset: o.usdc, outputSchema: null, extra: { name: 'USD Coin', version: '2' },
  };
}

export function decodeHeader(h: string): PaymentPayload {
  let p: PaymentPayload;
  try { p = JSON.parse(Buffer.from(h, 'base64').toString('utf8')) as PaymentPayload; } catch { throw new PaymentError('X-PAYMENT is not base64 JSON'); }
  if (p?.x402Version !== 1 || p.scheme !== 'exact' || !p.payload?.signature || !p.payload.authorization) throw new PaymentError('X-PAYMENT must be an x402 v1 "exact" payment');
  return p;
}

/** Checks a payment against the requirements and the chain. Returns the payer, or throws PaymentError with the reason. */
export async function verify(pub: PublicClient, chainId: number, req: Requirements, p: PaymentPayload): Promise<Address> {
  if (p.network !== req.network) throw new PaymentError(`network must be ${req.network}`);
  const a = p.payload.authorization;
  if (a.to.toLowerCase() !== req.payTo.toLowerCase()) throw new PaymentError(`the authorization must pay ${req.payTo}`);
  if (BigInt(a.value) < BigInt(req.maxAmountRequired)) throw new PaymentError(`the authorization pays ${a.value}, under the price ${req.maxAmountRequired} (USDC, 6 decimals)`);
  const now = Number((await pub.getBlock()).timestamp);
  if (BigInt(a.validAfter) > BigInt(now)) throw new PaymentError('the authorization is not valid yet');
  if (BigInt(a.validBefore) < BigInt(now + 6)) throw new PaymentError('the authorization has expired (or expires within 6 s)');
  const signer = await recoverTypedDataAddress({
    domain: { name: req.extra.name, version: req.extra.version, chainId, verifyingContract: req.asset },
    types: TRANSFER_TYPES, primaryType: 'TransferWithAuthorization',
    message: { from: a.from, to: a.to, value: BigInt(a.value), validAfter: BigInt(a.validAfter), validBefore: BigInt(a.validBefore), nonce: a.nonce },
    signature: p.payload.signature,
  }).catch(() => null);
  if (!signer || signer.toLowerCase() !== a.from.toLowerCase()) throw new PaymentError('the signature is not the payer\'s');
  const [bal, used] = await Promise.all([
    pub.readContract({ address: req.asset, abi: usdcRead, functionName: 'balanceOf', args: [a.from] }),
    pub.readContract({ address: req.asset, abi: usdcRead, functionName: 'authorizationState', args: [a.from, a.nonce] }),
  ]);
  if (used) throw new PaymentError('that authorization nonce was already used');
  if (bal < BigInt(a.value)) throw new PaymentError(`the payer holds ${bal} USDC units, under ${a.value}`);
  return a.from;
}

/** The arguments of USDC's transferWithAuthorization(from, to, value, validAfter, validBefore, nonce, v, r, s). */
export function settleArgs(p: PaymentPayload) {
  const a = p.payload.authorization;
  const { v, r, s } = parseSignature(p.payload.signature);
  return [a.from, a.to, BigInt(a.value), BigInt(a.validAfter), BigInt(a.validBefore), a.nonce, Number(v), r, s] as const;
}

export const encodeResponse = (o: { success: boolean; transaction: Hex; network: string; payer: Address }) => Buffer.from(JSON.stringify(o)).toString('base64');
