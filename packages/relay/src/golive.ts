// Going live on Base mainnet, in three steps that each say exactly what is missing.
//
//   node packages/relay/src/golive.ts check              read-only preflight against Base mainnet: the Base contracts
//                                                        Clashy uses, live Pyth Pro updates, Uniswap liquidity, the
//                                                        build, the deploy cost, and (when set) the keys and balances
//   CLASHY_MAINNET=1 node packages/relay/src/golive.ts deploy
//                                                        preflight, then deploy.ts --name base, then verify; stops at
//                                                        the first failed or blocked check, before anything is sent
//   node packages/relay/src/golive.ts verify             reads the deployed contracts back and checks every setting
//
// --rpc <url> picks the chain (default BASE_RPC_URL or https://mainnet.base.org). rehearse.ts runs the same commands
// against a local fork started with chain id 8453. Keys are read from the environment by name and never printed;
// only their public addresses are shown.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, formatEther, formatUnits, http, parseEther, type Address, type Hex, type PublicClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { ADDR, COINS, STOCKS } from './config.ts';
import { estimateDeploy } from './cost.ts';
import { decodeUpdates } from './tape.ts';
import * as gen from './abi.gen.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../../..');
const QUOTER_V2 = '0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a' as Address;
/** What the relay and keeper should hold before opening the doors (see docs/BASE.md for the per-duel costs). */
export const FLOOR = { relayer: parseEther('0.005'), relayerWanted: parseEther('0.01'), keeper: parseEther('0.001') };

type Status = 'pass' | 'warn' | 'fail' | 'blocked';
export type Check = { name: string; status: Status; detail: string };

const isLocal = (rpc: string) => /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(rpc);
const fn = (name: string, inputs: string[], outputs: string[], stateMutability: 'view' | 'nonpayable' | 'pure' = 'view') =>
  ({ type: 'function', name, stateMutability, inputs: inputs.map((type) => ({ type })), outputs: outputs.map((type) => ({ type })) }) as const;
const erc20 = [fn('name', [], ['string']), fn('version', [], ['string']), fn('decimals', [], ['uint8']), fn('symbol', [], ['string'])] as const;
const pythAbi = [fn('verification_fee', [], ['uint256'])] as const;
const entropyAbi = [fn('getDefaultProvider', [], ['address']), fn('getFeeV2', ['address', 'uint32'], ['uint128'])] as const;
const quoterAbi = [{
  type: 'function', name: 'quoteExactInputSingle', stateMutability: 'nonpayable',
  inputs: [{ type: 'tuple', components: [{ name: 'tokenIn', type: 'address' }, { name: 'tokenOut', type: 'address' }, { name: 'amountIn', type: 'uint256' }, { name: 'fee', type: 'uint24' }, { name: 'sqrtPriceLimitX96', type: 'uint160' }] }],
  outputs: [{ type: 'uint256' }, { type: 'uint160' }, { type: 'uint32' }, { type: 'uint256' }],
}] as const;

async function attempt(checks: Check[], name: string, f: () => Promise<Omit<Check, 'name'>>) {
  try { checks.push({ name, ...(await f()) }); } catch (e) { checks.push({ name, status: 'fail', detail: (e as Error).message.split('\n')[0]!.slice(0, 160) }); }
}

/** The built ABIs (forge out/) against the ones the relay was generated with (script/abi.py). */
function abiDrift(): string[] {
  const sig = (abi: readonly { type: string; name?: string; inputs?: readonly { type: string }[] }[]) =>
    abi.filter((x) => x.type === 'function' || x.type === 'event').map((x) => `${x.type} ${x.name}(${(x.inputs ?? []).map((i) => i.type).join(',')})`).sort().join('\n');
  const pairs: [string, readonly unknown[]][] = [['ClashyArena', gen.arenaAbi], ['ClashyRoyale', gen.royaleAbi], ['ClashyClans', gen.clansAbi], ['ClashyProfiles', gen.profilesAbi], ['ClashySocial', gen.socialAbi], ['ClashyStash', gen.stashAbi], ['ClashySquadPot', gen.squadpotAbi]];
  const drift: string[] = [];
  for (const [n, abi] of pairs) {
    const p = join(root, `packages/contracts/out/${n}.sol/${n}.json`);
    if (!existsSync(p)) { drift.push(`${n} (not built)`); continue; }
    if (sig(JSON.parse(readFileSync(p, 'utf8')).abi) !== sig(abi as never)) drift.push(n);
  }
  return drift;
}

export async function preflight(rpc: string, upstream: string, opts: { deploy: boolean }): Promise<Check[]> {
  const pub = createPublicClient({ transport: http(rpc) }) as PublicClient;
  const checks: Check[] = [];

  await attempt(checks, 'Chain', async () => {
    const id = await pub.getChainId();
    return id === 8453
      ? { status: 'pass', detail: `Base mainnet (8453)${isLocal(rpc) ? ', on a local rehearsal fork' : ''} at block ${await pub.getBlockNumber()}` }
      : { status: 'fail', detail: `chain id ${id}, not Base mainnet (8453)` };
  });
  await attempt(checks, 'USDC', async () => {
    const [name, version, decimals] = await Promise.all(['name', 'version', 'decimals'].map((f) => pub.readContract({ address: ADDR.usdc, abi: erc20, functionName: f as 'name' })));
    const ok = name === 'USD Coin' && version === '2' && Number(decimals) === 6;
    return { status: ok ? 'pass' : 'fail', detail: `${name} v${version}, ${decimals} decimals (the permit domain the app signs is "USD Coin" v2)` };
  });
  await attempt(checks, 'Pyth Pro verifier', async () => {
    const fee = await pub.readContract({ address: ADDR.pythPro, abi: pythAbi, functionName: 'verification_fee' });
    return { status: 'pass', detail: `${ADDR.pythPro}, verification fee ${formatEther(fee)} ETH${fee > 0n ? ' (the games hold a little ETH for it)' : ''}` };
  });
  await attempt(checks, 'Pyth Entropy', async () => {
    const def = await pub.readContract({ address: ADDR.entropy, abi: entropyAbi, functionName: 'getDefaultProvider' });
    const fee = await pub.readContract({ address: ADDR.entropy, abi: entropyAbi, functionName: 'getFeeV2', args: [ADDR.entropyDefaultProvider, 150_000] });
    const same = String(def).toLowerCase() === ADDR.entropyDefaultProvider.toLowerCase();
    return { status: same ? 'pass' : 'warn', detail: `default provider ${def}${same ? '' : ` (config has ${ADDR.entropyDefaultProvider})`}, fee per roll ${formatEther(fee)} ETH` };
  });
  await attempt(checks, 'Pyth Pro prices on Base', async () => {
    // other Base apps post signed updates about every 0.4 s; the tape reads them from mainnet blocks
    const up = createPublicClient({ transport: http(upstream) });
    const head = await up.getBlockNumber();
    const seen = new Map<number, number>();
    for (let k = 0; k < 3; k++) {
      const blocks = await Promise.all(Array.from({ length: 20 }, (_, i) => up.getBlock({ blockNumber: head - BigInt(k * 20 + i), includeTransactions: true })));
      for (const b of blocks) for (const t of b.transactions) for (const u of decodeUpdates(t.input)) for (const id of u.prices.keys()) seen.set(id, Math.max(seen.get(id) ?? 0, u.tsMicros));
    }
    const missing = COINS.filter((c) => !seen.has(c.feedId)).map((c) => c.symbol);
    const crypto = COINS.filter((c) => c.kind === 'crypto' && missing.includes(c.symbol));
    const newest = Math.max(0, ...seen.values()) / 1e6;
    const age = Math.round(Date.now() / 1000 - newest);
    // other apps' posts usually come several a second, but stop for up to a minute at times: the Pyth Pro key closes the gap
    if (seen.size === 0) return { status: 'warn', detail: `none posted in the last 60 blocks (${upstream}); other apps' posts pause at times, which is what the Pyth Pro key below covers` };
    return {
      status: crypto.length ? 'fail' : missing.length ? 'warn' : 'pass',
      detail: `${COINS.length - missing.length}/${COINS.length} coins seen in the last 60 blocks, newest ${age} s old${missing.length ? `; not seen: ${missing.join(', ')}${crypto.length ? '' : ' (stock feeds are quiet outside US market hours)'}` : ''}`,
    };
  });
  await attempt(checks, 'Pyth Pro API key', async () => {
    const key = process.env.CLASHY_PYTH_PRO_KEY?.trim();
    if (!key) return { status: 'warn', detail: 'Setup required before players: CLASHY_PYTH_PRO_KEY (free Pyth Terminal account, app.pyth.com). Without it a game starts and settles on prices other Base apps post (measured Nov 25: ~4 a second, but gaps of up to ~1 min), and a 15 s window that falls in a gap refunds the game' };
    const r = await fetch('https://pyth-lazer.dourolabs.app/v1/latest_price', {
      method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({ channel: 'fixed_rate@200ms', formats: ['evm'], jsonBinaryEncoding: 'hex', parsed: false, priceFeedIds: COINS.map((c) => c.feedId), properties: ['price', 'exponent'] }),
    });
    if (!r.ok) return { status: 'fail', detail: `Pyth Pro answered HTTP ${r.status}: ${(await r.text()).slice(0, 100)}` };
    const j = (await r.json()) as { evm?: { data?: string } | null };
    const u = j.evm?.data ? decodeUpdates(j.evm.data.startsWith('0x') ? j.evm.data : `0x${j.evm.data}`)[0] : undefined;
    if (!u) return { status: 'fail', detail: 'Pyth Pro answered without an EVM update Clashy can read' };
    const missing = COINS.filter((c) => !u.prices.has(c.feedId)).map((c) => c.symbol);
    return { status: missing.length ? 'warn' : 'pass', detail: `a signed update with ${u.prices.size} feeds, ${Math.round(Date.now() / 1000 - u.tsMicros / 1e6)} s old${missing.length ? `; missing ${missing.join(', ')} (not entitled?)` : ''}` };
  });
  await attempt(checks, 'Coinbase stocks on Uniswap', async () => {
    const res = await Promise.all(STOCKS.map(async (s) => {
      const dec = await pub.readContract({ address: s.token, abi: erc20, functionName: 'decimals' });
      const q = await pub.simulateContract({ address: QUOTER_V2, abi: quoterAbi, functionName: 'quoteExactInputSingle', args: [{ tokenIn: ADDR.usdc, tokenOut: s.token, amountIn: 10_000_000n, fee: s.fee, sqrtPriceLimitX96: 0n }] });
      return { s, dec: Number(dec), out: q.result[0] };
    }));
    const bad = res.filter((r) => r.dec !== 8 || r.out === 0n);
    return { status: bad.length ? 'fail' : 'pass', detail: `10 USDC buys ${res.map((r) => `${formatUnits(r.out, r.dec)} ${r.s.symbol}c`).join(', ')}${bad.length ? `; broken: ${bad.map((r) => r.s.symbol).join(', ')}` : ''}` };
  });
  await attempt(checks, 'Build', async () => {
    const drift = abiDrift();
    return drift.length
      ? { status: 'fail', detail: `the relay's ABIs don't match the build: ${drift.join(', ')}. Run forge build, then python3 script/abi.py` }
      : { status: 'pass', detail: 'packages/contracts/out matches the ABIs the relay and app use' };
  });
  let cost = 0n;
  await attempt(checks, 'Deploy cost', async () => {
    const c = await estimateDeploy(pub);
    cost = c.wei;
    return { status: 'pass', detail: `${c.gas} gas at ${Number(c.gasPrice) / 1e9} gwei + ${formatEther(c.l1Fee)} ETH L1 data = ${formatEther(c.wei)} ETH (with 3x headroom ${formatEther(c.wei * 3n)})` };
  });

  // keys: by name only; a missing one is BLOCKED (Nick), not a failure
  const env = (n: string) => process.env[n]?.trim() || undefined;
  const acct = (n: string) => { const k = env(n); if (!k) return undefined; try { return privateKeyToAccount(k as Hex); } catch { throw new Error(`${n} is not a valid private key`); } };
  const addrs: Record<string, Address> = {};
  // [env name, role, the least it can start with, what it should hold]
  const roles = [
    ['CLASHY_DEPLOYER_KEY', 'deployer', cost, cost * 3n, 'the deploy, with 3x headroom'],
    ['CLASHY_RELAYER_KEY', 'relayer', FLOOR.relayer, FLOOR.relayerWanted, 'gas and Entropy fees for ~250 duels'],
    ['CLASHY_KEEPER_KEY', 'keeper', FLOOR.keeper, FLOOR.keeper, 'starts, knockouts and settles'],
  ] as const;
  for (const [n, role, least, wanted, why] of roles) {
    await attempt(checks, `Key: ${role}`, async () => {
      const a = acct(n);
      if (!a) return { status: 'blocked', detail: `Setup required: ${n} is not set` };
      addrs[role] = a.address;
      const bal = await pub.getBalance({ address: a.address });
      const status: Status = bal >= wanted ? 'pass' : bal >= least ? 'warn' : 'blocked';
      return { status, detail: `${a.address} holds ${formatEther(bal)} ETH; ${status === 'blocked' ? `needs at least ${formatEther(least)}` : `wants ${formatEther(wanted)}`} ETH (${why})` };
    });
  }
  await attempt(checks, 'Keys are distinct', async () => {
    const v = Object.values(addrs);
    if (v.length < 3) return { status: 'blocked', detail: 'needs all three keys' };
    return new Set(v.map((x) => x.toLowerCase())).size === 3 ? { status: 'pass', detail: 'deployer, relayer and keeper are three different wallets' } : { status: 'fail', detail: 'use three different wallets (separate nonces, separate risk)' };
  });
  await attempt(checks, 'Treasury', async () => {
    const t = env('CLASHY_TREASURY');
    if (!t) return { status: 'blocked', detail: 'Setup required: CLASHY_TREASURY is not set (the address that receives the 3% rake)' };
    if (!/^0x[0-9a-fA-F]{40}$/.test(t) || /^0x0{40}$/.test(t)) return { status: 'fail', detail: 'CLASHY_TREASURY is not a valid address' };
    return { status: 'pass', detail: t };
  });
  if (opts.deploy) {
    checks.push(process.env.CLASHY_MAINNET === '1'
      ? { name: "Nick's go", status: 'pass', detail: 'CLASHY_MAINNET=1' }
      : { name: "Nick's go", status: 'blocked', detail: 'CLASHY_MAINNET=1 is not set' });
    if (!isLocal(rpc)) {
      checks.push(existsSync(join(root, 'deployments/base.json'))
        ? { name: 'Not deployed yet', status: 'fail', detail: 'deployments/base.json exists: Clashy is already on Base mainnet' }
        : { name: 'Not deployed yet', status: 'pass', detail: 'no deployments/base.json' });
    }
  }
  return checks;
}

/** Reads every deployed contract back and checks it is wired the way deploy.ts meant. */
export async function verify(rpc: string, deploymentPath: string): Promise<Check[]> {
  const d = JSON.parse(readFileSync(deploymentPath, 'utf8')) as Record<string, unknown> & { [k: string]: Address };
  const pub = createPublicClient({ transport: http(rpc) }) as PublicClient;
  const checks: Check[] = [];
  const read = <T>(address: Address, abi: readonly unknown[], functionName: string, args: unknown[] = []) => pub.readContract({ address, abi: abi as never, functionName: functionName as never, args: args as never }) as Promise<T>;
  const eq = (a: unknown, b: unknown) => String(a).toLowerCase() === String(b).toLowerCase();

  await attempt(checks, 'Code at every address', async () => {
    const names = ['forwarder', 'profiles', 'arena', 'royale', 'clans', 'social', 'stash', 'squadPot'];
    const empty = [];
    for (const n of names) if (!(await pub.getCode({ address: d[n]! }))?.length) empty.push(n);
    return { status: empty.length ? 'fail' : 'pass', detail: empty.length ? `no code: ${empty.join(', ')}` : names.map((n) => `${n} ${d[n]}`).join(', ') };
  });
  await attempt(checks, 'Arena settings', async () => {
    const a = d.arena!;
    const [usdc, pyth, entropy, provider, treasury, rake, fwd, owner, lag] = await Promise.all([
      read(a, gen.arenaAbi, 'usdc'), read(a, gen.arenaAbi, 'pyth'), read(a, gen.arenaAbi, 'entropy'), read(a, gen.arenaAbi, 'entropyProvider'),
      read(a, gen.arenaAbi, 'treasury'), read<number>(a, gen.arenaAbi, 'rakeBps'), read(a, gen.arenaAbi, 'trustedForwarder'), read(a, gen.arenaAbi, 'owner'), read<number>(a, gen.arenaAbi, 'priceLag'),
    ]);
    const bad = [
      !eq(usdc, ADDR.usdc) && 'usdc', !eq(pyth, ADDR.pythPro) && 'pyth', !eq(entropy, ADDR.entropy) && 'entropy',
      !eq(provider, d.entropyProvider) && 'entropy provider', !eq(treasury, d.treasury) && 'treasury', rake !== 300 && 'rake', !eq(fwd, d.forwarder) && 'forwarder',
      Number(d.chainId) === 8453 && !eq(provider, ADDR.entropyDefaultProvider) && "not Pyth's default Entropy provider",
    ].filter(Boolean);
    return { status: bad.length ? 'fail' : 'pass', detail: bad.length ? `wrong: ${bad.join(', ')}` : `rake ${rake / 100}%, price window ${lag} s, treasury ${treasury}, Entropy provider ${provider}, owner ${owner}` };
  });
  await attempt(checks, 'Arena coins', async () => {
    const n = await read<bigint>(d.arena!, gen.arenaAbi, 'coinCount');
    const coins = await Promise.all(Array.from({ length: Number(n) }, (_, i) => read<{ feedId: number; symbol: Hex }>(d.arena!, gen.arenaAbi, 'coin', [BigInt(i)])));
    const got = coins.map((c) => `${Buffer.from(c.symbol.slice(2), 'hex').toString().replace(/\0+$/, '')}:${c.feedId}`);
    const want = COINS.map((c) => `${c.symbol}:${c.feedId}`);
    return { status: got.join() === want.join() ? 'pass' : 'fail', detail: got.join(', ') };
  });
  await attempt(checks, 'Games wired', async () => {
    const bad: string[] = [];
    for (const g of ['arena', 'royale', 'clans', 'stash']) if (!(await read<boolean>(d.profiles!, gen.profilesAbi, 'isGame', [d[g]]))) bad.push(`${g} not a game on Profiles`);
    for (const [c, abi] of [['royale', gen.royaleAbi], ['clans', gen.clansAbi]] as const) {
      if (!eq(await read(d[c]!, abi, 'arena'), d.arena)) bad.push(`${c}.arena`);
      if (!eq(await read(d[c]!, abi, 'usdc'), ADDR.usdc)) bad.push(`${c}.usdc`);
      if (!eq(await read(d[c]!, abi, 'profiles'), d.profiles)) bad.push(`${c}.profiles`);
    }
    if (!eq(await read(d.social!, gen.socialAbi, 'clans'), d.clans)) bad.push('social.clans');
    if (!eq(await read(d.squadPot!, gen.squadpotAbi, 'clans'), d.clans)) bad.push('squadPot.clans');
    if (!eq(await read(d.squadPot!, gen.squadpotAbi, 'arena'), d.arena)) bad.push('squadPot.arena');
    for (const c of ['profiles', 'arena', 'royale', 'clans', 'social', 'stash', 'squadPot']) {
      if (!(await read<boolean>(d[c]!, (gen as Record<string, readonly unknown[]>)[`${c.toLowerCase()}Abi`]!, 'isTrustedForwarder', [d.forwarder]))) bad.push(`${c} doesn't trust the forwarder`);
    }
    return { status: bad.length ? 'fail' : 'pass', detail: bad.length ? bad.join(', ') : 'Arena, Royale, Squads and Stash are games on Profiles; the squad pot reads Squads and the Arena; every contract trusts the forwarder' };
  });
  await attempt(checks, 'Stash stocks', async () => {
    const fees = await Promise.all(STOCKS.map((s) => read<number>(d.stash!, gen.stashAbi, 'feeOf', [s.token])));
    const bad = STOCKS.filter((s, i) => fees[i] !== s.fee).map((s) => s.symbol);
    return { status: bad.length ? 'fail' : 'pass', detail: bad.length ? `not listed: ${bad.join(', ')}` : STOCKS.map((s) => `${s.symbol}c`).join(', ') + ' listed with their Uniswap fee tiers' };
  });
  await attempt(checks, 'Pyth fee float', async () => {
    const bals = await Promise.all(['arena', 'royale', 'clans'].map((g) => pub.getBalance({ address: d[g]! })));
    return { status: bals.every((b) => b > 0n) ? 'pass' : 'warn', detail: `arena ${formatEther(bals[0]!)} / royale ${formatEther(bals[1]!)} / clans ${formatEther(bals[2]!)} ETH` };
  });
  return checks;
}

export function print(title: string, checks: Check[]) {
  const mark: Record<Status, string> = { pass: 'PASS   ', warn: 'WARN   ', fail: 'FAIL   ', blocked: 'BLOCKED' };
  console.log(`\n${title}`);
  for (const c of checks) console.log(`  ${mark[c.status]} ${c.name.padEnd(28)} ${c.detail}`);
  const n = (s: Status) => checks.filter((c) => c.status === s).length;
  console.log(`  ${n('pass')} pass, ${n('warn')} warn, ${n('blocked')} blocked, ${n('fail')} fail`);
}

async function main() {
  const cmd = process.argv[2] ?? 'check';
  const arg = (k: string, dflt: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1]! : dflt; };
  const rpc = arg('rpc', process.env.BASE_RPC_URL ?? 'https://mainnet.base.org');
  const upstream = arg('upstream', process.env.CLASHY_UPSTREAM_RPC ?? 'https://base-rpc.publicnode.com');
  const name = arg('name', isLocal(rpc) ? 'rehearsal' : 'base');
  const deploymentPath = join(root, `deployments/${name}.json`);

  if (cmd === 'check' || cmd === 'deploy') {
    const checks = await preflight(rpc, upstream, { deploy: cmd === 'deploy' });
    print(`Preflight (${cmd}) against ${isLocal(rpc) ? rpc : 'Base mainnet'}`, checks);
    const stop = checks.filter((c) => c.status === 'fail' || c.status === 'blocked');
    if (cmd === 'check') process.exit(checks.some((c) => c.status === 'fail') ? 1 : stop.length ? 2 : 0);
    if (stop.length) { console.error(`\nNot deploying: ${stop.map((c) => c.name).join(', ')}.`); process.exit(stop.some((c) => c.status === 'fail') ? 1 : 2); }
    console.log(`\nDeploying to ${isLocal(rpc) ? rpc : 'Base mainnet'} as "${name}"...`);
    const r = spawnSync(process.execPath, [join(here, 'deploy.ts'), '--rpc', rpc, '--name', name], { stdio: 'inherit', env: process.env });
    if (r.status !== 0) process.exit(r.status ?? 1);
  }
  if (cmd === 'deploy' || cmd === 'verify') {
    if (!existsSync(deploymentPath)) { console.error(`No ${deploymentPath}`); process.exit(1); }
    const checks = await verify(rpc, deploymentPath);
    print(`Verify ${name} (${deploymentPath.slice(root.length + 1)})`, checks);
    if (checks.some((c) => c.status === 'fail')) process.exit(1);
    if (cmd === 'deploy') {
      console.log(`
Next, on the server (docs/MAINNET.md, step 5):
  CLASHY_DEPLOYMENT=deployments/${name}.json CLASHY_RPC=<Base RPC> CLASHY_RELAYER_KEY=… CLASHY_KEEPER_KEY=… node packages/relay/src/index.ts
  then node packages/relay/src/golive.ts smoke --relay https://<relay host>`);
    }
    return;
  }
  if (cmd === 'smoke') {
    const relay = arg('relay', 'http://127.0.0.1:8797');
    const checks = await smoke(relay);
    print(`Smoke test of the running relay at ${relay}`, checks);
    process.exit(checks.some((c) => c.status === 'fail') ? 1 : checks.some((c) => c.status === 'blocked') ? 2 : 0);
  }
  console.error('usage: golive.ts check | deploy | verify | smoke [--rpc URL] [--name base|rehearsal] [--relay URL]');
  process.exit(1);
}

/** The running relay, from outside: /info answers for mainnet, the tape is fresh, the faucet is off and the US is blocked. */
export async function smoke(relay: string, headers: Record<string, string> = {}): Promise<Check[]> {
  const checks: Check[] = [];
  let pro: { on: boolean; at: number; error?: string } | undefined;
  const get = (p: string, h: Record<string, string> = {}) => fetch(`${relay}${p}`, { headers: { ...headers, ...h }, signal: AbortSignal.timeout(15_000) });
  await attempt(checks, 'Relay /info', async () => {
    const i = (await (await get('/info')).json()) as { chainId: number; fork: boolean; faucet: boolean; relayerEth: string; rollFee: string; tape: { at: number; error?: string; pro?: { on: boolean; at: number; error?: string } } };
    pro = i.tape.pro;
    const age = Math.round(Date.now() / 1000 - i.tape.at / (i.tape.at > 1e12 ? 1000 : 1));
    const bad = [i.chainId !== 8453 && `chain ${i.chainId}`, i.faucet && 'faucet on', i.tape.error && `tape: ${i.tape.error}`, BigInt(i.relayerEth) < FLOOR.relayer && 'relayer under 0.005 ETH'].filter(Boolean);
    return { status: bad.length ? 'fail' : 'pass', detail: bad.length ? bad.join(', ') : `Base mainnet, faucet off, relayer ${formatEther(BigInt(i.relayerEth))} ETH, roll fee ${formatEther(BigInt(i.rollFee))} ETH, tape ${age} s old` };
  });
  await attempt(checks, 'Pyth Pro prices', async () => {
    if (!pro?.on) return { status: 'blocked', detail: 'CLASHY_PYTH_PRO_KEY is not set on the relay: games depend on prices other Base apps post, which pause at times' };
    const age = Math.round((Date.now() - pro.at) / 1000);
    return pro.error || age > 10 ? { status: 'fail', detail: pro.error ?? `last update ${age} s ago` } : { status: 'pass', detail: `the relay's own signed updates, last one ${age} s ago` };
  });
  await attempt(checks, 'Faucet refused', async () => {
    const r = await fetch(`${relay}/faucet`, { method: 'POST', headers: { 'content-type': 'application/json', 'cf-ipcountry': 'DE', ...headers }, body: JSON.stringify({ owner: '0x000000000000000000000000000000000000dEaD' }) });
    return { status: r.status >= 400 ? 'pass' : 'fail', detail: `HTTP ${r.status}` };
  });
  await attempt(checks, 'US geofence', async () => {
    const [us, none, de] = await Promise.all([get('/geo', { 'cf-ipcountry': 'US' }), get('/geo', { 'cf-ipcountry': '' }), get('/geo', { 'cf-ipcountry': 'DE' })].map(async (p) => (await (await p).json()) as { blocked: boolean }));
    const ok = us!.blocked && none!.blocked && !de!.blocked;
    return { status: ok ? 'pass' : 'fail', detail: `US ${us!.blocked ? 'blocked' : 'OPEN'}, no country ${none!.blocked ? 'blocked' : 'OPEN'}, DE ${de!.blocked ? 'BLOCKED' : 'open'}` };
  });
  return checks;
}

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? '')) main().catch((e) => { console.error((e as Error).message); process.exit(1); });
