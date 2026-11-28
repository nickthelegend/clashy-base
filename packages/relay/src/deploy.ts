// Deploys Clashy to a Base mainnet fork (the local stack) and writes deployments/<name>.json.
//
//   node packages/relay/src/deploy.ts --rpc http://127.0.0.1:8762 --name fork
//
// On the fork it makes its own keys (deployer, relayer, keeper and an Entropy provider seed) in packages/relay/.fork/
// (gitignored, never printed), funds them with anvil_setBalance, and registers the provider on the real Entropy contract
// with a fresh hash chain: Pyth's own keeper doesn't watch a fork. Mainnet takes the deployer key from the environment
// and Pyth's default Entropy provider; it refuses to run without CLASHY_MAINNET=1 (Nick's go).
//
// Chain id 8453 on a local RPC is the mainnet rehearsal (rehearse.ts: a fork started with --chain-id 8453): it runs the
// exact mainnet path and must be named "rehearsal". The real deploy must be named "base" and is refused if
// deployments/base.json already exists. Use golive.ts, which checks everything first.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, createWalletClient, http, keccak256, parseEther, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { ADDR, COINS, STOCKS, chainFor } from './config.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../../..');
const out = (n: string) => JSON.parse(readFileSync(join(root, `packages/contracts/out/${n}.sol/${n}.json`), 'utf8')) as { abi: unknown[]; bytecode: { object: Hex } };

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1]! : d; };
const rpc = arg('rpc', 'http://127.0.0.1:8762')!;
const name = arg('name', 'fork')!;
const CHAIN_LEN = 20_000;

export type Keys = { deployer: Hex; relayer: Hex; keeper: Hex; provider: Hex; providerSeed: Hex };
export const keysPath = join(root, 'packages/relay/.fork/keys.json');

export function forkKeys(): Keys {
  if (existsSync(keysPath)) return JSON.parse(readFileSync(keysPath, 'utf8')) as Keys;
  mkdirSync(dirname(keysPath), { recursive: true });
  const k: Keys = { deployer: generatePrivateKey(), relayer: generatePrivateKey(), keeper: generatePrivateKey(), provider: generatePrivateKey(), providerSeed: generatePrivateKey() };
  writeFileSync(keysPath, JSON.stringify(k), { mode: 0o600 });
  return k;
}

/** The provider's hash chain: chain[i + 1] = keccak(chain[i]); the commitment is the last one. */
export function hashChain(seed: Hex, n = CHAIN_LEN): Hex[] {
  const c: Hex[] = [seed];
  for (let i = 1; i < n; i++) c.push(keccak256(c[i - 1]!));
  return c;
}

async function main() {
  const pub = createPublicClient({ transport: http(rpc), pollingInterval: 250 });
  const chainId = await pub.getChainId();
  const mainnet = chainId === 8453;
  const local = /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(rpc);
  if (mainnet && process.env.CLASHY_MAINNET !== '1') throw new Error('Refusing to deploy on Base mainnet without CLASHY_MAINNET=1 (needs Nick\'s go).');
  if (mainnet && local && name !== 'rehearsal') throw new Error('Chain id 8453 on a local RPC is the rehearsal fork: use --name rehearsal');
  if (mainnet && !local && name !== 'base') throw new Error('The Base mainnet deploy must be named "base" (--name base)');
  if (mainnet && !local && existsSync(join(root, 'deployments/base.json'))) throw new Error('deployments/base.json already exists: Clashy is already on Base mainnet. Move it aside only if you mean to deploy again.');
  const chain = chainFor(chainId, rpc);
  let keys: Keys;
  if (mainnet) {
    const need = (v: string) => { const x = process.env[v]; if (!x) throw new Error(`Setup required: ${v} is not set`); return x as Hex; };
    keys = { deployer: need('CLASHY_DEPLOYER_KEY'), relayer: need('CLASHY_RELAYER_KEY'), keeper: need('CLASHY_KEEPER_KEY'), provider: '0x', providerSeed: '0x' };
    need('CLASHY_TREASURY');
  } else {
    keys = forkKeys();
    for (const k of [keys.deployer, keys.relayer, keys.keeper, keys.provider]) {
      await pub.request({ method: 'anvil_setBalance' as never, params: [privateKeyToAccount(k).address, `0x${parseEther('100').toString(16)}`] as never });
    }
  }
  const deployer = privateKeyToAccount(keys.deployer);
  const w = createWalletClient({ account: deployer, chain, transport: http(rpc) });
  /** Every transaction the deploy sends, for docs/proof (golive.ts). */
  const txs: { what: string; hash: Hex; gasUsed: string; to?: Address }[] = [];
  const note = (what: string, r: { transactionHash: Hex; gasUsed: bigint; contractAddress?: Address | null; to?: Address | null }) =>
    txs.push({ what, hash: r.transactionHash, gasUsed: r.gasUsed.toString(), ...(r.contractAddress ? { to: r.contractAddress } : r.to ? { to: r.to } : {}) });
  const deploy = async (n: string, args: unknown[]) => {
    const a = out(n);
    const hash = await w.deployContract({ abi: a.abi, bytecode: a.bytecode.object, args });
    const r = await pub.waitForTransactionReceipt({ hash });
    if (!r.contractAddress) throw new Error(`${n} did not deploy`);
    note(`deploy ${n}`, r);
    console.log(`${n.padEnd(17)} ${r.contractAddress}`);
    return r.contractAddress;
  };
  const send = async (to: Address, n: string, fn: string, args: unknown[], account = deployer) => {
    const hash = await createWalletClient({ account, chain, transport: http(rpc) }).writeContract({ address: to, abi: out(n).abi as never, functionName: fn as never, args: args as never });
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== 'success') throw new Error(`${n}.${fn} reverted`);
    note(`${n}.${fn}(${args.map((x) => (typeof x === 'string' && x.length > 20 ? `${x.slice(0, 10)}…` : String(x))).join(', ')})`, r);
  };

  // Entropy provider: ours on the fork, Pyth's default on mainnet
  let provider: Address = ADDR.entropyDefaultProvider;
  let providerBase = 0n;
  if (!mainnet) {
    const pa = privateKeyToAccount(keys.provider);
    provider = pa.address;
    // a fresh hash chain on every registration, so no revealed value is ever reused
    keys.providerSeed = generatePrivateKey();
    writeFileSync(keysPath, JSON.stringify(keys), { mode: 0o600 });
    const c = hashChain(keys.providerSeed);
    const entropyAbi = [{ type: 'function', name: 'register', stateMutability: 'nonpayable', inputs: [{ type: 'uint128' }, { type: 'bytes32' }, { type: 'bytes' }, { type: 'uint64' }, { type: 'bytes' }], outputs: [] }] as const;
    const hash = await createWalletClient({ account: pa, chain, transport: http(rpc) }).writeContract({ address: ADDR.entropy, abi: entropyAbi, functionName: 'register', args: [0n, c[c.length - 1]!, '0x', BigInt(CHAIN_LEN), '0x'] });
    await pub.waitForTransactionReceipt({ hash });
    providerBase = await providerSeq(pub, provider) - 1n;
    console.log(`Entropy provider  ${provider} (fork, chain of ${CHAIN_LEN}, base seq ${providerBase})`);
  }

  const treasury = mainnet ? (process.env.CLASHY_TREASURY as Address) : deployer.address;
  const forwarder = await deploy('ERC2771Forwarder', ['ClashyForwarder']);
  const profiles = await deploy('ClashyProfiles', [forwarder, deployer.address]);
  const arena = await deploy('ClashyArena', [forwarder, deployer.address, ADDR.usdc, ADDR.pythPro, ADDR.entropy, profiles, treasury, 300, provider]);
  const royale = await deploy('ClashyRoyale', [forwarder, ADDR.usdc, ADDR.pythPro, ADDR.entropy, profiles, arena]);
  const clans = await deploy('ClashyClans', [forwarder, ADDR.usdc, ADDR.pythPro, profiles, arena]);
  const social = await deploy('ClashySocial', [forwarder, profiles, clans]);
  const stash = await deploy('ClashyStash', [forwarder, ADDR.usdc, ADDR.swapRouter02, profiles, deployer.address]);
  const squadPot = await deploy('ClashySquadPot', [forwarder, ADDR.usdc, clans, arena]);
  for (const g of [arena, royale, clans, stash]) await send(profiles, 'ClashyProfiles', 'setGame', [g, true]);
  for (const s of STOCKS) await send(stash, 'ClashyStash', 'list', [s.token, s.fee]);
  for (const [i, c] of COINS.entries()) await send(arena, 'ClashyArena', 'setCoin', [i, c.feedId, `0x${Buffer.from(c.symbol.padEnd(8, '\0')).toString('hex')}`]);
  // Pyth Pro's per-check fee is 0 on Base today; a little ETH covers it if that changes
  for (const g of [arena, royale, clans]) {
    const hash = await w.sendTransaction({ to: g, value: parseEther(mainnet ? '0.00001' : '0.01') });
    note('Pyth fee float', await pub.waitForTransactionReceipt({ hash }));
  }
  const block = await pub.getBlockNumber();
  const d = {
    name, chainId, rpc: mainnet && !local ? 'https://mainnet.base.org' : rpc, deploymentBlock: Number(block), forkOf: mainnet && !local ? null : 8453, rehearsal: mainnet && local,
    usdc: ADDR.usdc, pythPro: ADDR.pythPro, entropy: ADDR.entropy, entropyProvider: provider, entropyProviderBase: providerBase.toString(),
    forwarder, profiles, arena, royale, clans, social, stash, squadPot, treasury, stocks: STOCKS,
    relayer: privateKeyToAccount(keys.relayer).address, keeper: privateKeyToAccount(keys.keeper).address,
    coins: COINS,
    deployer: deployer.address, txs,
  };
  mkdirSync(join(root, 'deployments'), { recursive: true });
  writeFileSync(join(root, `deployments/${name}.json`), JSON.stringify(d, null, 2));
  console.log(`wrote deployments/${name}.json at block ${block}`);
}

/** The provider's next sequence number (field 8 of getProviderInfoV2's tuple). */
export async function providerSeq(pub: ReturnType<typeof createPublicClient>, provider: Address): Promise<bigint> {
  const abi = [{ type: 'function', name: 'getProviderInfoV2', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'tuple', components: [
    { name: 'feeInWei', type: 'uint128' }, { name: 'accruedFeesInWei', type: 'uint128' }, { name: 'originalCommitment', type: 'bytes32' },
    { name: 'originalCommitmentSequenceNumber', type: 'uint64' }, { name: 'commitmentMetadata', type: 'bytes' }, { name: 'uri', type: 'bytes' },
    { name: 'endSequenceNumber', type: 'uint64' }, { name: 'sequenceNumber', type: 'uint64' }, { name: 'currentCommitment', type: 'bytes32' },
    { name: 'currentCommitmentSequenceNumber', type: 'uint64' }, { name: 'feeManager', type: 'address' }, { name: 'maxNumHashes', type: 'uint32' },
    { name: 'defaultGasLimit', type: 'uint32' },
  ] }] }] as const;
  const info = await pub.readContract({ address: ADDR.entropy, abi, functionName: 'getProviderInfoV2', args: [provider] });
  return info.sequenceNumber;
}

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? '')) main().catch((e) => { console.error((e as Error).message); process.exit(1); });
