// Base mainnet addresses Clashy uses, each checked with cast on Nov 23 2026
// (research/base-stocksmaxxing/clashy-base-plan.md), and the coins ClashyArena is configured with.
import { defineChain, type Address } from 'viem';

export const ADDR = {
  /** Circle USDC (FiatToken v2, EIP-2612 permit and EIP-3009 transferWithAuthorization) */
  usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' as Address,
  /** Pyth Pro verifier (checks signed Pyth Pro updates; stores nothing) */
  pythPro: '0xACeA761c27A909d4D3895128EBe6370FDE2dF481' as Address,
  /** Pyth Entropy v2 */
  entropy: '0x6E7D74FA7d5c90FEF9F0512987605a6d546181Bb' as Address,
  entropyDefaultProvider: '0x52DeaA1c84233F7bb8C8A45baeDE41091c616506' as Address,
  /** Aave v3 aBasUSDC: holds about 13M USDC; the fork faucet moves test USDC out of it by impersonation (fork only) */
  usdcHolder: '0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB' as Address,
  /** Uniswap v3 SwapRouter02 (the Stash buys Coinbase's tokenized stocks through it) */
  swapRouter02: '0x2626664c2603336E57B271c5C0b26F421741e481' as Address,
};

/** Coinbase tokenized stocks (B20, 8 decimals) the Stash lists, with their deepest Uniswap v3 USDC pool's fee tier. */
export const STOCKS = [
  { symbol: 'NVDA', token: '0xb20000000000000000000078ee7ce2fE4908108C' as Address, fee: 3000 },
  { symbol: 'AAPL', token: '0xb200000000000000000000C2e324d24d7eEcd1fb' as Address, fee: 3000 },
  { symbol: 'AMZN', token: '0xb200000000000000000000d9192b6B456483C2E8' as Address, fee: 10000 },
  { symbol: 'GOOGL', token: '0xb2000000000000000000002D0BA3164cc74f58B7' as Address, fee: 10000 },
  { symbol: 'META', token: '0xb2000000000000000000008bC8786B856E61707C' as Address, fee: 3000 },
  { symbol: 'MSFT', token: '0xB200000000000000000000Ab99cFa739E253872B' as Address, fee: 10000 },
] as const;

/** ClashyArena's coins, in index order: every one has signed Pyth Pro updates posted on Base mainnet. */
export const COINS = [
  { symbol: 'BTC', feedId: 1, kind: 'crypto' },
  { symbol: 'ETH', feedId: 2, kind: 'crypto' },
  { symbol: 'VVV', feedId: 271, kind: 'crypto' },
  { symbol: 'NVDA', feedId: 3188, kind: 'stock' },
  { symbol: 'AAPL', feedId: 3191, kind: 'stock' },
  { symbol: 'AMZN', feedId: 3192, kind: 'stock' },
  { symbol: 'GOOGL', feedId: 3194, kind: 'stock' },
  { symbol: 'META', feedId: 3262, kind: 'stock' },
] as const;

export function chainFor(id: number, rpc: string) {
  return defineChain({
    id,
    name: id === 8453 ? 'Base' : 'Base mainnet fork (local)',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [rpc] } },
    blockExplorers: id === 8453 ? { default: { name: 'Basescan', url: 'https://basescan.org' } } : undefined,
  });
}
