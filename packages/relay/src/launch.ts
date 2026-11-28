// The launch helpers golive.ts runs around the deploy (Nov 29): the wallets file, the one funding wallet, the hand-out
// to each role, the proof file, the README table, and the sweep that returns what's left to the treasury.
//
// Keys are only ever read from the environment or written to deploy/mainnet.env (chmod 600, gitignored). Nothing here
// prints a key: only public addresses, amounts and transaction hashes.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createPublicClient, createWalletClient, encodeAbiParameters, formatEther, formatUnits, http, parseAbi, parseEther, type Address, type Chain, type Hex, type PublicClient } from 'viem';
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { ADDR, STOCKS } from './config.ts';

/** The roles that hold a key, by env name. The deployer is the one wallet Nick funds; it hands the others their share. */
export const ROLES = [
  { key: 'CLASHY_DEPLOYER_KEY', role: 'deployer', why: 'deploys and owns the contracts, and funds the other three' },
  { key: 'CLASHY_RELAYER_KEY', role: 'relayer', why: "sends players' signed moves; pays gas and Pyth Entropy's roll fee" },
  { key: 'CLASHY_KEEPER_KEY', role: 'keeper', why: 'starts, knocks out and settles games' },
  { key: 'CLASHY_DESK_KEY', role: 'desk', why: 'the background trades: Veranta perps and B20 stocks on Uniswap' },
] as const;
export type Role = (typeof ROLES)[number]['role'];

/** What each role is handed at launch (ETH), and the desk's USDC float. Overridable by env for a bigger launch. */
export const HANDOUT = () => ({
  relayer: parseEther(process.env.CLASHY_FUND_RELAYER_ETH ?? '0.01'),
  keeper: parseEther(process.env.CLASHY_FUND_KEEPER_ETH ?? '0.002'),
  desk: parseEther(process.env.CLASHY_FUND_DESK_ETH ?? '0.002'),
  deskUsdc: BigInt(Math.round(Number(process.env.CLASHY_FUND_DESK_USDC ?? 50) * 1e6)),
});
/** Left in the deployer after the sweep, for owner calls later (setConfig, setCoin, transferOwnership). */
export const OWNER_RESERVE = () => parseEther(process.env.CLASHY_OWNER_RESERVE_ETH ?? '0.0002');

const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)']);
const isLocal = (rpc: string) => /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(rpc);
export const explorer = (rpc: string) => (isLocal(rpc) ? null : 'https://basescan.org');

/**
 * Fills in any empty key in the env file with a fresh one (never overwrites a key that's there) and returns the public
 * addresses. Run once on the machine that will hold deploy/mainnet.env.
 */
export function makeWallets(envPath: string): { created: Role[]; addrs: Record<Role, Address> } {
  if (!existsSync(envPath)) throw new Error(`No ${envPath}: cp deploy/mainnet.env.example deploy/mainnet.env first`);
  let text = readFileSync(envPath, 'utf8');
  const created: Role[] = [];
  const addrs = {} as Record<Role, Address>;
  for (const r of ROLES) {
    const re = new RegExp(`^${r.key}=([^\\s#]*)`, 'm');
    const m = text.match(re);
    let k = m?.[1]?.trim();
    if (!k) {
      k = generatePrivateKey();
      text = m ? text.replace(re, `${r.key}=${k}`) : `${text.trimEnd()}\n${r.key}=${k}\n`;
      created.push(r.role);
    }
    addrs[r.role] = privateKeyToAccount(k as Hex).address;
  }
  writeFileSync(envPath, text, { mode: 0o600 });
  chmodSync(envPath, 0o600);
  return { created, addrs };
}

export function accounts(): Partial<Record<Role, PrivateKeyAccount>> {
  const out: Partial<Record<Role, PrivateKeyAccount>> = {};
  for (const r of ROLES) {
    const k = process.env[r.key]?.trim();
    if (k) { try { out[r.role] = privateKeyToAccount(k as Hex); } catch { throw new Error(`${r.key} is not a valid private key`); } }
  }
  return out;
}

/** What the funding wallet must hold: the deploy (with headroom) plus each role's top-up to its hand-out. */
export async function fundingNeed(pub: PublicClient, deployWei: bigint) {
  const a = accounts();
  const h = HANDOUT();
  const bal = async (x?: PrivateKeyAccount) => (x ? pub.getBalance({ address: x.address }) : 0n);
  const usdcOf = async (x?: PrivateKeyAccount) => (x ? pub.readContract({ address: ADDR.usdc, abi: erc20, functionName: 'balanceOf', args: [x.address] }) : 0n);
  const [rb, kb, db, du] = await Promise.all([bal(a.relayer), bal(a.keeper), bal(a.desk), usdcOf(a.desk)]);
  const top = { relayer: h.relayer > rb ? h.relayer - rb : 0n, keeper: h.keeper > kb ? h.keeper - kb : 0n, desk: h.desk > db ? h.desk - db : 0n, deskUsdc: h.deskUsdc > du ? h.deskUsdc - du : 0n };
  // the hand-out's own gas (up to five transfers) is a rounding error on Base; 0.00005 ETH covers it many times over
  const eth = deployWei * 3n + top.relayer + top.keeper + top.desk + parseEther('0.00005');
  return { eth, usdc: top.deskUsdc, top };
}

export type Sent = { what: string; from: Address; to: Address; amount: string; hash: Hex; gasUsed: string };

/** Deployer -> relayer, keeper, desk: each up to its hand-out (only the difference is sent). */
export async function handOut(pub: PublicClient, chain: Chain, rpc: string): Promise<Sent[]> {
  const a = accounts();
  if (!a.deployer || !a.relayer || !a.keeper || !a.desk) throw new Error('Setup required: all four keys (golive.ts wallets)');
  const w = createWalletClient({ account: a.deployer, chain, transport: http(rpc) });
  const { top } = await fundingNeed(pub, 0n);
  const sent: Sent[] = [];
  const note = async (what: string, to: Address, amount: string, hash: Hex) => {
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== 'success') throw new Error(`${what} reverted (${hash})`);
    sent.push({ what, from: a.deployer!.address, to, amount, hash, gasUsed: r.gasUsed.toString() });
    console.log(`  ${what.padEnd(26)} ${amount.padStart(14)} -> ${to}  ${hash}`);
  };
  for (const role of ['relayer', 'keeper', 'desk'] as const) {
    if (top[role] > 0n) await note(`ETH to the ${role}`, a[role]!.address, `${formatEther(top[role])} ETH`, await w.sendTransaction({ to: a[role]!.address, value: top[role] }));
  }
  if (top.deskUsdc > 0n) {
    await note('USDC to the desk', a.desk.address, `${formatUnits(top.deskUsdc, 6)} USDC`, await w.writeContract({ address: ADDR.usdc, abi: erc20, functionName: 'transfer', args: [a.desk.address, top.deskUsdc] }));
  }
  return sent;
}

/**
 * Returns a wallet's USDC, B20 stocks and ETH to `to`. ETH keeps `reserve` plus a margin for this transfer's own gas
 * and Base's L1 data fee. Refuses for the desk while Veranta shows it an open position.
 */
export async function sweep(pub: PublicClient, chain: Chain, rpc: string, who: PrivateKeyAccount, role: Role, to: Address, opts: { send: boolean; reserve?: bigint; openPositions?: number }): Promise<Sent[]> {
  const sent: Sent[] = [];
  const w = createWalletClient({ account: who, chain, transport: http(rpc) });
  if (opts.openPositions) throw new Error(`The ${role} has ${opts.openPositions} open Veranta position(s): close them (or let the relay close the rounds) before sweeping`);
  const tokens = [{ sym: 'USDC', address: ADDR.usdc, dec: 6 }, ...STOCKS.map((s) => ({ sym: `${s.symbol}c`, address: s.token, dec: 8 }))];
  for (const t of role === 'desk' ? tokens : tokens.slice(0, 1)) {
    const b = await pub.readContract({ address: t.address, abi: erc20, functionName: 'balanceOf', args: [who.address] });
    if (b === 0n) continue;
    const amount = `${formatUnits(b, t.dec)} ${t.sym}`;
    if (!opts.send) { console.log(`  would send ${amount.padStart(18)} ${role} -> ${to}`); continue; }
    const hash = await w.writeContract({ address: t.address, abi: erc20, functionName: 'transfer', args: [to, b] });
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== 'success') throw new Error(`${t.sym} sweep reverted (${hash})`);
    sent.push({ what: `${t.sym} back from the ${role}`, from: who.address, to, amount, hash, gasUsed: r.gasUsed.toString() });
    console.log(`  sent ${amount.padStart(18)} ${role} -> ${to}  ${hash}`);
  }
  const [bal, fees] = await Promise.all([pub.getBalance({ address: who.address }), pub.estimateFeesPerGas()]);
  const margin = 21_000n * (fees.maxFeePerGas ?? 0n) * 2n + 5_000_000_000_000n; // gas x2, plus 0.000005 ETH for the L1 data fee
  const value = bal - (opts.reserve ?? 0n) - margin;
  if (value <= 0n) { console.log(`  ${role}: ${formatEther(bal)} ETH, nothing to send after the reserve and gas`); return sent; }
  if (!opts.send) { console.log(`  would send ${`${formatEther(value)} ETH`.padStart(18)} ${role} -> ${to}`); return sent; }
  const hash = await w.sendTransaction({ to, value, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`ETH sweep reverted (${hash})`);
  sent.push({ what: `ETH back from the ${role}`, from: who.address, to, amount: `${formatEther(value)} ETH`, hash, gasUsed: r.gasUsed.toString() });
  console.log(`  sent ${`${formatEther(value)} ETH`.padStart(18)} ${role} -> ${to}  ${hash}`);
  return sent;
}

/** Veranta positions open for an address, across every pair Veranta lists. */
export async function openPositions(pub: PublicClient, trader: Address): Promise<number> {
  const r = await fetch('https://tx-builder.veranta.xyz/v2/pairs', { headers: { accept: 'application/json' } });
  const pairs = ((await r.json()) as { data?: { index: number }[] }).data ?? [];
  const abi = parseAbi(['function openTradesCount(address trader, uint256 pairIndex) view returns (uint256)']);
  let n = 0;
  for (let i = 0; i < pairs.length; i += 25) {
    const c = await Promise.all(pairs.slice(i, i + 25).map((p) => pub.readContract({ address: '0x8a311D7048c35985aa31C131B9A13e03a5f7422d', abi, functionName: 'openTradesCount', args: [trader, BigInt(p.index)] })));
    n += c.reduce((a, x) => a + Number(x), 0);
  }
  return n;
}

const CONTRACTS = [
  ['forwarder', 'ERC2771Forwarder', 'gasless moves: every contract trusts it'],
  ['profiles', 'ClashyProfiles', 'names, XP, the games registry'],
  ['arena', 'ClashyArena', 'duels: stakes in, rake out, settled on signed Pyth Pro prices'],
  ['royale', 'ClashyRoyale', 'Royale: many players, one pot'],
  ['clans', 'ClashyClans', 'squads and squad wars'],
  ['social', 'ClashySocial', 'posts, calls and chat'],
  ['stash', 'ClashyStash', 'save the change into Coinbase stocks'],
  ['squadPot', 'ClashySquadPot', 'the squad pot: hit the daily goal, split; miss, a fifth burns'],
] as const;

/** docs/proof/mainnet.json: every address, transaction and check from the launch. */
export function writeProof(path: string, d: Record<string, unknown> & { txs?: { what: string; hash: Hex; gasUsed: string }[] }, extra: { rpc: string; handout: Sent[]; sweep: Sent[]; verify: unknown[] }) {
  const ex = explorer(extra.rpc);
  const link = (kind: 'address' | 'tx', v: string) => (ex ? `${ex}/${kind}/${v}` : null);
  const proof = {
    network: ex ? 'Base mainnet' : 'Base mainnet dry run (local fork answering as 8453)', chainId: d.chainId, writtenAt: new Date().toISOString(), deploymentBlock: d.deploymentBlock,
    contracts: Object.fromEntries(CONTRACTS.map(([k, n, what]) => [k, { contract: n, address: d[k], what, explorer: link('address', String(d[k])) }])),
    roles: { deployer: d.deployer, relayer: d.relayer, keeper: d.keeper, treasury: d.treasury },
    external: { usdc: ADDR.usdc, pythPro: ADDR.pythPro, entropy: ADDR.entropy, entropyProvider: d.entropyProvider, uniswapSwapRouter02: ADDR.swapRouter02, verantaRouter: '0x44914408af82bC9983bbb330e3578E1105e11d4e', verantaTradingStorage: '0x8a311D7048c35985aa31C131B9A13e03a5f7422d', stocks: STOCKS },
    deployTxs: (d.txs ?? []).map((t) => ({ ...t, explorer: link('tx', t.hash) })),
    handout: extra.handout.map((t) => ({ ...t, explorer: link('tx', t.hash) })),
    sweep: extra.sweep.map((t) => ({ ...t, explorer: link('tx', t.hash) })),
    verify: extra.verify,
  };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(proof, null, 2) + '\n');
  return proof;
}

/** Replaces the README's mainnet block (between the markers) with the deployed table and its Basescan links. */
export function fillReadme(path: string, d: Record<string, unknown>, rpc: string) {
  const ex = explorer(rpc);
  const a = (v: unknown) => (ex ? `[\`${v}\`](${ex}/address/${v})` : `\`${v}\``);
  const rows = CONTRACTS.map(([k, n, what]) => `| ${n} | ${a(d[k])} | ${what} |`);
  const block = [
    '<!-- mainnet-contracts -->',
    `Deployed on ${ex ? 'Base mainnet' : 'a local dry-run fork'} at block ${d.deploymentBlock} (${new Date().toISOString().slice(0, 10)}). Every transaction: [docs/proof/mainnet.json](docs/proof/mainnet.json).`,
    '',
    '| Contract | Address | What it does |',
    '|---|---|---|',
    ...rows,
    `| Treasury (3% rake) | ${a(d.treasury)} | Nick's wallet |`,
    '<!-- /mainnet-contracts -->',
  ].join('\n');
  const text = readFileSync(path, 'utf8');
  const re = /<!-- mainnet-contracts -->[\s\S]*?<!-- \/mainnet-contracts -->/;
  if (!re.test(text)) throw new Error(`${path} has no <!-- mainnet-contracts --> block`);
  let out = text.replace(re, block);
  out = out.replace(/^\| Base mainnet \(8453\) \|.*$/m, `| Base mainnet (8453) | **Live**${ex ? '' : ' (dry run)'} since block ${d.deploymentBlock} | The table below |`);
  writeFileSync(path, out);
}

/**
 * The forge verify-contract call for each contract, with its constructor arguments rebuilt from deployments/<name>.json
 * exactly as deploy.ts passed them (Basescan through Etherscan's v2 API; needs BASESCAN_API_KEY).
 */
export function verifyCalls(d: Record<string, unknown>): { name: string; address: Address; path: string; args: Hex }[] {
  const A = (v: unknown) => v as Address;
  const enc = (types: string[], vals: unknown[]) => encodeAbiParameters(types.map((type) => ({ type })), vals as never);
  const dep = A(d.deployer);
  return [
    { name: 'ERC2771Forwarder', path: 'lib/openzeppelin-contracts/contracts/metatx/ERC2771Forwarder.sol:ERC2771Forwarder', address: A(d.forwarder), args: enc(['string'], ['ClashyForwarder']) },
    { name: 'ClashyProfiles', path: 'src/ClashyProfiles.sol:ClashyProfiles', address: A(d.profiles), args: enc(['address', 'address'], [d.forwarder, dep]) },
    { name: 'ClashyArena', path: 'src/ClashyArena.sol:ClashyArena', address: A(d.arena), args: enc(['address', 'address', 'address', 'address', 'address', 'address', 'address', 'uint16', 'address'], [d.forwarder, dep, ADDR.usdc, ADDR.pythPro, ADDR.entropy, d.profiles, d.treasury, 300, d.entropyProvider]) },
    { name: 'ClashyRoyale', path: 'src/ClashyRoyale.sol:ClashyRoyale', address: A(d.royale), args: enc(['address', 'address', 'address', 'address', 'address', 'address'], [d.forwarder, ADDR.usdc, ADDR.pythPro, ADDR.entropy, d.profiles, d.arena]) },
    { name: 'ClashyClans', path: 'src/ClashyClans.sol:ClashyClans', address: A(d.clans), args: enc(['address', 'address', 'address', 'address', 'address'], [d.forwarder, ADDR.usdc, ADDR.pythPro, d.profiles, d.arena]) },
    { name: 'ClashySocial', path: 'src/ClashySocial.sol:ClashySocial', address: A(d.social), args: enc(['address', 'address', 'address'], [d.forwarder, d.profiles, d.clans]) },
    { name: 'ClashyStash', path: 'src/ClashyStash.sol:ClashyStash', address: A(d.stash), args: enc(['address', 'address', 'address', 'address', 'address'], [d.forwarder, ADDR.usdc, ADDR.swapRouter02, d.profiles, dep]) },
    { name: 'ClashySquadPot', path: 'src/ClashySquadPot.sol:ClashySquadPot', address: A(d.squadPot), args: enc(['address', 'address', 'address', 'address'], [d.forwarder, ADDR.usdc, d.clans, d.arena]) },
  ];
}

export const publicClient = (rpc: string) => createPublicClient({ transport: http(rpc), pollingInterval: 250 }) as PublicClient;
