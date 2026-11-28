// What a Base mainnet deploy costs, estimated against Base mainnet itself (eth_estimateGas on each contract's creation
// code, and today's gas price). Read-only: nothing is signed or sent. node packages/relay/src/cost.ts
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, encodeDeployData, formatEther, http, type Hex, type PublicClient } from 'viem';
import { ADDR, COINS, STOCKS } from './config.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const out = (n: string) => JSON.parse(readFileSync(join(root, `packages/contracts/out/${n}.sol/${n}.json`), 'utf8')) as { abi: unknown[]; bytecode: { object: Hex } };
const from = '0x000000000000000000000000000000000000dEaD';
const any = '0x0000000000000000000000000000000000000001';
const deploys: [string, unknown[]][] = [
  ['ERC2771Forwarder', ['ClashyForwarder']],
  ['ClashyProfiles', [any, from]],
  ['ClashyArena', [any, from, ADDR.usdc, ADDR.pythPro, ADDR.entropy, any, from, 300, ADDR.entropyDefaultProvider]],
  ['ClashyRoyale', [any, ADDR.usdc, ADDR.pythPro, ADDR.entropy, any, any]],
  ['ClashyClans', [any, ADDR.usdc, ADDR.pythPro, any, any]],
  ['ClashySocial', [any, any, any]],
  ['ClashyStash', [any, ADDR.usdc, ADDR.swapRouter02, any, from]],
  ['ClashySquadPot', [any, ADDR.usdc, any, any]],
];
// Base also charges an L1 data fee per transaction, priced by its GasPriceOracle predeploy
const oracle = '0x420000000000000000000000000000000000000F' as const;
const l1Abi = [{ type: 'function', name: 'getL1Fee', stateMutability: 'view', inputs: [{ type: 'bytes' }], outputs: [{ type: 'uint256' }] }] as const;

export type DeployCost = { lines: { name: string; gas: bigint; l1Fee: bigint }[]; setupGas: bigint; gas: bigint; gasPrice: bigint; l1Fee: bigint; block: bigint; wei: bigint };

/** The deploy's cost on the chain `pub` points at (Base mainnet, or a fork of it). */
export async function estimateDeploy(pub: PublicClient): Promise<DeployCost> {
  const [gasPrice, block] = await Promise.all([pub.getGasPrice(), pub.getBlockNumber()]);
  const lines: DeployCost['lines'] = [];
  for (const [name, args] of deploys) {
    const a = out(name);
    const data = encodeDeployData({ abi: a.abi, bytecode: a.bytecode.object, args } as never);
    const [gas, l1Fee] = await Promise.all([
      pub.estimateGas({ account: from, data }),
      pub.readContract({ address: oracle, abi: l1Abi, functionName: 'getL1Fee', args: [data] }),
    ]);
    lines.push({ name, gas, l1Fee });
  }
  // setup calls measured on the fork: setGame ~47k each (4), setCoin ~70k each, Stash list ~75k each, ETH top-ups 21k (3)
  const setupGas = 4n * 47_000n + BigInt(COINS.length) * 70_000n + BigInt(STOCKS.length) * 75_000n + 3n * 21_000n;
  const gas = lines.reduce((s, l) => s + l.gas, 0n) + setupGas;
  const l1Fee = lines.reduce((s, l) => s + l.l1Fee, 0n);
  return { lines, setupGas, gas, gasPrice, l1Fee, block, wei: gas * gasPrice + l1Fee };
}

async function main() {
  const pub = createPublicClient({ transport: http(process.env.BASE_RPC_URL ?? 'https://base-rpc.publicnode.com') });
  const c = await estimateDeploy(pub as PublicClient);
  for (const l of c.lines) console.log(`${l.name.padEnd(17)} ${l.gas.toString().padStart(9)} gas · L1 data fee ${formatEther(l.l1Fee)} ETH`);
  console.log(`setup calls       ${c.setupGas.toString().padStart(9)} gas (estimate)`);
  console.log(`total             ${c.gas.toString().padStart(9)} gas at ${Number(c.gasPrice) / 1e9} gwei (Base block ${c.block}) = ${formatEther(c.gas * c.gasPrice)} ETH`);
  console.log(`L1 data fees      ${formatEther(c.l1Fee)} ETH`);
  console.log(`all in: ${formatEther(c.wei)} ETH; with 3x headroom for spikes: ${formatEther(c.wei * 3n)} ETH`);
}

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? '')) main().catch((e) => { console.error((e as Error).message); process.exit(1); });
