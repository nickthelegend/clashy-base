// Tokenized stocks the Stash can buy: Coinbase's B20 stock tokens on Base (8 decimals) and the Uniswap v3 USDC pool each
// one trades in (stocks.json, checked on Base mainnet). On the local fork they are the same contracts and the same
// pools, forked from mainnet; on mainnet they are live. Quotes come from Uniswap's QuoterV2 on the same chain.
import type { Address } from 'viem';
import data from './stocks.json';
import { chainClient, getInfo } from './client';

export type Stock = { symbol: string; name: string; token: Address; pool: Address; fee: number; coin: number; mint: string };
export const STOCKS: Stock[] = data.stocks.map((s) => ({ ...s, token: s.token as Address, pool: s.pool as Address, mint: s.token }));
export const STOCK_SNAPSHOT = data.checkedAt;
export const stockByMint = (token: string) => STOCKS.find((s) => s.token.toLowerCase() === token.toLowerCase());
export const stockByToken = stockByMint;
export const stockBySymbol = (sym: string) => STOCKS.find((s) => s.symbol === sym);
/** B20 stock tokens have 8 decimals. */
export const SHARE = 100_000_000;
export const QUOTER_V2 = '0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a' as Address;
export const SWAP_ROUTER_02 = '0x2626664c2603336E57B271c5C0b26F421741e481' as Address;

const quoterAbi = [{
  type: 'function', name: 'quoteExactInputSingle', stateMutability: 'nonpayable',
  inputs: [{ type: 'tuple', components: [{ name: 'tokenIn', type: 'address' }, { name: 'tokenOut', type: 'address' }, { name: 'amountIn', type: 'uint256' }, { name: 'fee', type: 'uint24' }, { name: 'sqrtPriceLimitX96', type: 'uint160' }] }],
  outputs: [{ type: 'uint256' }, { type: 'uint160' }, { type: 'uint32' }, { type: 'uint256' }],
}] as const;
const balAbi = [{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] }] as const;

/** Raw units out for raw units in, from Uniswap's own quoter (a simulated swap against the live pool). */
async function quote(tokenIn: Address, tokenOut: Address, amountIn: bigint, fee: number): Promise<bigint> {
  const c = await chainClient();
  const r = await c.simulateContract({ address: QUOTER_V2, abi: quoterAbi, functionName: 'quoteExactInputSingle', args: [{ tokenIn, tokenOut, amountIn, fee, sqrtPriceLimitX96: 0n }] });
  return r.result[0];
}

/** The pool price of one share in USDC (from quoting 1 USDC). */
export async function poolState(s: Stock) {
  const d = await getInfo();
  const out = await quote(d.usdc, s.token, 1_000_000n, s.fee);
  if (out === 0n) throw new Error(`${s.symbol}'s pool has no liquidity right now`);
  const price = SHARE / Number(out);
  return { price, usdcPerRawShare: (price * 1_000_000) / SHARE };
}
/** Least shares to accept for `usdcRaw`, allowing `slipBps` below the quote. */
export async function minSharesFor(s: Stock, usdcRaw: number, slipBps = 300) {
  const d = await getInfo();
  const out = await quote(d.usdc, s.token, BigInt(Math.floor(usdcRaw)), s.fee);
  return Math.floor(Number(out) * (1 - slipBps / 10_000));
}
export async function minUsdcFor(s: Stock, sharesRaw: number, slipBps = 300) {
  const d = await getInfo();
  const out = await quote(s.token, d.usdc, BigInt(Math.floor(sharesRaw)), s.fee);
  return Math.floor(Number(out) * (1 - slipBps / 10_000));
}
/** Shares of a stock in a wallet (whole shares). */
export async function walletShares(owner: Address, s: Stock) {
  const c = await chainClient();
  return Number(await c.readContract({ address: s.token, abi: balAbi, functionName: 'balanceOf', args: [owner] })) / SHARE;
}
