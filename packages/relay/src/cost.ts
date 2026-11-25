// What a Base mainnet deploy costs, estimated against Base mainnet itself (eth_estimateGas on each contract's creation
// code, and today's gas price). Read-only: nothing is signed or sent. node packages/relay/src/cost.ts
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, encodeDeployData, formatEther, http, type Hex } from 'viem';
import { ADDR, COINS, STOCKS } from './config.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const out = (n: string) => JSON.parse(readFileSync(join(root, `packages/contracts/out/${n}.sol/${n}.json`), 'utf8')) as { abi: unknown[]; bytecode: { object: Hex } };
const pub = createPublicClient({ transport: http(process.env.BASE_RPC_URL ?? 'https://base-rpc.publicnode.com') });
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
];
const [gasPrice, block] = await Promise.all([pub.getGasPrice(), pub.getBlockNumber()]);
// Base also charges an L1 data fee per transaction, priced by its GasPriceOracle predeploy
const oracle = '0x420000000000000000000000000000000000000F' as const;
const l1Abi = [{ type: 'function', name: 'getL1Fee', stateMutability: 'view', inputs: [{ type: 'bytes' }], outputs: [{ type: 'uint256' }] }] as const;
let total = 0n;
let l1 = 0n;
for (const [n, args] of deploys) {
  const a = out(n);
  const data = encodeDeployData({ abi: a.abi as never, bytecode: a.bytecode.object, args: args as never });
  const gas = await pub.estimateGas({ account: from, data });
  const fee = await pub.readContract({ address: oracle, abi: l1Abi, functionName: 'getL1Fee', args: [data] });
  total += gas;
  l1 += fee;
  console.log(`${n.padEnd(17)} ${gas.toString().padStart(9)} gas · L1 data fee ${formatEther(fee)} ETH`);
}
// setup calls measured on the fork: setGame ~47k each (4), setCoin ~70k each, Stash list ~75k each, ETH top-ups 21k (3)
const setup = 4n * 47_000n + BigInt(COINS.length) * 70_000n + BigInt(STOCKS.length) * 75_000n + 3n * 21_000n;
total += setup;
console.log(`setup calls       ${setup.toString().padStart(9)} gas (estimate)`);
console.log(`total             ${total.toString().padStart(9)} gas at ${Number(gasPrice) / 1e9} gwei (Base block ${block}) = ${formatEther(total * gasPrice)} ETH`);
console.log(`L1 data fees      ${formatEther(l1)} ETH`);
console.log(`all in: ${formatEther(total * gasPrice + l1)} ETH; with 3x headroom for spikes: ${formatEther((total * gasPrice + l1) * 3n)} ETH`);
