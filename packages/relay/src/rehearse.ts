// The Base mainnet runbook, rehearsed end to end on a local fork that answers as Base mainnet (chain id 8453), so the
// deploy script, the relay and the keeper all take their mainnet code paths:
//   1. a base-anvil fork of Base mainnet on 127.0.0.1:8763 with chain id 8453;
//   2. four throwaway wallets made the way `golive.ts wallets` makes them; only the deployer (the one funding wallet) is
//      funded, with exactly what docs/MAINNET.md asks Nick for (ETH, plus the desk's USDC from a real holder);
//   3. `golive.ts deploy`, the same command as the real launch: preflight, deploy, verify, the hand-out to the relayer,
//      keeper and desk, the proof file, the README table (on a copy) and the deployer's sweep;
//   4. the relay in mainnet mode (keys from the environment, no faucet, strict US geofence, Pyth's default Entropy
//      provider) and `golive.ts smoke` against it;
//   5. a real coin clash between two fresh wallets with no ETH, moved only by the relay and settled by the keeper on
//      signed Pyth Pro prices read from Base mainnet a moment earlier; a US move refused with 451; a Quick-match roll
//      lodged with Pyth's default Entropy provider (which doesn't watch a fork, so it's never answered here);
//   6. the squad pot: both players squad up and add the clash to today's pot, gasless;
//   7. background trades with CLASHY_DESK_LIVE=1: one round as a Veranta perp and one as a B20 stock on Uniswap, the
//      $10 round cap and the daily cap; on this fork the desk plays Veranta's operator (nobody fills on a fork);
//   8. `golive.ts sweep` returns the desk, keeper and relayer's funds to the treasury;
//   9. what each wallet spent, and docs/proof/mainnet-dryrun.json with every step, address and transaction.
// Everything it starts is stopped at the end. Keys live only in this process and its children's environment and are
// never printed. Nothing here touches Base mainnet except reads (the fork's upstream and the price tape).
//
//   node packages/relay/src/rehearse.ts
import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, encodeFunctionData, formatEther, formatUnits, http, keccak256, parseAbiItem, parseEther, parseEventLogs, parseSignature, toHex, type Abi, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { arenaAbi, clansAbi, forwarderAbi, profilesAbi, squadpotAbi } from './abi.gen.ts';
import { ADDR, STOCKS } from './config.ts';
import { HANDOUT } from './launch.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../../..');
const FORK_PORT = Number(process.env.CLASHY_REHEARSAL_PORT ?? 8763);
const RELAY_PORT = Number(process.env.CLASHY_REHEARSAL_RELAY_PORT ?? 8799);
const RPC = `http://127.0.0.1:${FORK_PORT}`;
/** anvil itself; RPC is a thin front that quotes Base mainnet's live tip and gas price (anvil adds a 1 gwei tip) and notes each tx */
const ANVIL = `http://127.0.0.1:${FORK_PORT + 100}`;
const RELAY = `http://127.0.0.1:${RELAY_PORT}`;
const UPSTREAM = process.env.BASE_RPC_URL ?? 'https://mainnet.base.org';
/** What MAINNET.md asks Nick to fund: ONE address, the deployer (ETH for the deploy and the hand-out, USDC for the desk). */
const H = HANDOUT();
const FUND = { deployer: parseEther('0.0004') + H.relayer + H.keeper + H.desk, deployerUsdc: H.deskUsdc };
/** Everything the dry run did, for docs/proof/mainnet-dryrun.json. */
const proof: { ranAt: string; steps: { step: string; ok: boolean; detail: string; txs?: string[] }[]; [k: string]: unknown } = { ranAt: new Date().toISOString(), steps: [] };
const record = (step: string, detail: string, txs?: string[], ok = true) => { proof.steps.push({ step, ok, detail, ...(txs ? { txs } : {}) }); };
const logDir = join(root, 'packages/relay/.fork/rehearsal');
const children: ChildProcess[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const step = (s: string) => console.log(`\n== ${s}`);

let front: Server | undefined;
const sentTxs: Hex[] = [];
function startFront(tipWei: bigint, gasPriceWei: bigint) {
  front = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}') as { id: number; method: string } | { id: number; method: string }[];
    const one = async (m: { id: number; method: string }) => {
      if (m.method === 'eth_maxPriorityFeePerGas') return { jsonrpc: '2.0', id: m.id, result: toHex(tipWei) };
      if (m.method === 'eth_gasPrice') return { jsonrpc: '2.0', id: m.id, result: toHex(gasPriceWei) };
      const r = (await (await fetch(ANVIL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(m) })).json()) as { result?: unknown };
      if (m.method === 'eth_sendRawTransaction' && typeof r.result === 'string') sentTxs.push(r.result as Hex);
      return r;
    };
    try {
      const out = Array.isArray(body) ? await Promise.all(body.map(one)) : await one(body);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
    } catch (e) { res.writeHead(502).end(JSON.stringify({ error: (e as Error).message })); }
  }).listen(FORK_PORT, '127.0.0.1');
}

function stopAll() {
  front?.close();
  for (const c of children) if (c.pid && c.exitCode === null) { try { c.kill('SIGTERM'); } catch { /* gone */ } }
}
process.on('SIGINT', () => { stopAll(); process.exit(130); });
process.on('SIGTERM', () => { stopAll(); process.exit(143); });

function start(name: string, cmd: string, args: string[], env: NodeJS.ProcessEnv = process.env) {
  const out = createWriteStream(join(logDir, `${name}.log`));
  const c = spawn(cmd, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  c.stdout!.pipe(out); c.stderr!.pipe(out);
  children.push(c);
  console.log(`started ${name} (pid ${c.pid}), log packages/relay/.fork/rehearsal/${name}.log`);
  return c;
}
/** Runs a command to completion with the terminal attached, without blocking this process (it serves the RPC front). */
function run(args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((res) => {
    const c = spawn(process.execPath, args, { cwd: root, env, stdio: 'inherit' });
    children.push(c);
    c.on('exit', (code) => res(code ?? 1));
  });
}
async function until<T>(what: string, f: () => Promise<T | null | undefined | false>, ms = 120_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await f().catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(1000);
  }
}

let unpricedBell = false;

async function main() {
  rmSync(logDir, { recursive: true, force: true });
  mkdirSync(logDir, { recursive: true });
  rmSync(join(root, 'packages/relay/.data/desk-rehearsal.jsonl'), { force: true }); // each dry run has a fresh desk wallet

  step('1. Fork of Base mainnet answering as chain 8453');
  // gas priced like Base mainnet right now (anvil's own default tip is 1 gwei, ~170x Base's), so the funding is tested for real
  const main = createPublicClient({ transport: http(UPSTREAM) });
  const [baseFee, tip] = await Promise.all([main.getBlock().then((b) => b.baseFeePerGas ?? 0n), main.estimateMaxPriorityFeePerGas()]);
  console.log(`Base mainnet now: base fee ${Number(baseFee) / 1e9} gwei, tip ${Number(tip) / 1e9} gwei`);
  start('fork', join(homedir(), '.foundry/bin/base-anvil'), ['--fork-url', UPSTREAM, '--chain-id', '8453', '--port', String(FORK_PORT + 100), '--host', '127.0.0.1', '--silent', '--prune-history', '--block-time', '1',
    '--block-base-fee-per-gas', String(baseFee), '--gas-price', String(baseFee + tip)]);
  startFront(tip, baseFee + tip);
  const pub = createPublicClient({ transport: http(RPC), pollingInterval: 250 });
  await until('the fork', async () => (await pub.getChainId()) === 8453);
  const forkBlock = await pub.getBlockNumber();
  console.log(`fork up at block ${forkBlock}`);
  proof.fork = { of: 'Base mainnet', upstream: UPSTREAM, chainId: 8453, block: forkBlock.toString(), baseFeeGwei: Number(baseFee) / 1e9, tipGwei: Number(tip) / 1e9 };
  const rpc = (method: string, params: unknown[]) => pub.request({ method: method as never, params: params as never });

  step('2. Four throwaway wallets; only the deployer is funded, with what MAINNET.md asks for');
  const keys = { deployer: generatePrivateKey(), relayer: generatePrivateKey(), keeper: generatePrivateKey(), desk: generatePrivateKey() };
  const who = Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, privateKeyToAccount(v).address])) as Record<keyof typeof keys, Address>;
  const treasury = privateKeyToAccount(generatePrivateKey()).address;
  const erc20t = [{ type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] }] as const;
  await rpc('anvil_setBalance', [who.deployer, toHex(FUND.deployer)]);
  // the deployer's USDC comes from a real USDC holder on the fork (impersonated; fork only)
  await rpc('anvil_impersonateAccount', [ADDR.usdcHolder]);
  await rpc('anvil_setBalance', [ADDR.usdcHolder, toHex(parseEther('1'))]);
  await pub.waitForTransactionReceipt({ hash: (await rpc('eth_sendTransaction', [{ from: ADDR.usdcHolder, to: ADDR.usdc, data: encodeFunctionData({ abi: erc20t, functionName: 'transfer', args: [who.deployer, FUND.deployerUsdc] }) }])) as Hex });
  await rpc('anvil_stopImpersonatingAccount', [ADDR.usdcHolder]);
  for (const k of Object.keys(keys) as (keyof typeof keys)[]) console.log(`${k.padEnd(8)} ${who[k]}${k === 'deployer' ? ` funded ${formatEther(FUND.deployer)} ETH + ${formatUnits(FUND.deployerUsdc, 6)} USDC` : ' 0 ETH (the deploy hands out)'}`);
  record('wallets', `four fresh wallets; only the deployer funded: ${formatEther(FUND.deployer)} ETH and ${formatUnits(FUND.deployerUsdc, 6)} USDC`);
  proof.wallets = { ...who, treasury };
  const readmeCopy = join(logDir, 'README.md');
  copyFileSync(join(root, 'README.md'), readmeCopy);
  const env: NodeJS.ProcessEnv = {
    ...process.env, CLASHY_MAINNET: '1', CLASHY_DEPLOYER_KEY: keys.deployer, CLASHY_RELAYER_KEY: keys.relayer, CLASHY_KEEPER_KEY: keys.keeper, CLASHY_DESK_KEY: keys.desk,
    CLASHY_DESK_LIVE: '1', CLASHY_TREASURY: treasury, BASE_RPC_URL: RPC, CLASHY_UPSTREAM_RPC: process.env.CLASHY_UPSTREAM_RPC ?? 'https://base-rpc.publicnode.com',
  };

  step('3. golive.ts deploy (the launch command)');
  const proofCopy = join(logDir, 'proof.json');
  const g = await run([join(here, 'golive.ts'), 'deploy', '--rpc', RPC, '--name', 'rehearsal', '--proof', proofCopy, '--readme', readmeCopy], env);
  if (g !== 0) throw new Error(`golive.ts deploy exited ${g}`);
  const d = JSON.parse(readFileSync(join(root, 'deployments/rehearsal.json'), 'utf8')) as Record<string, Address> & { chainId: number };
  const launch = JSON.parse(readFileSync(proofCopy, 'utf8')) as { deployTxs: { hash: Hex }[]; handout: { what: string; hash: Hex }[]; sweep: { hash: Hex }[] };
  proof.launch = launch;
  const table = readFileSync(readmeCopy, 'utf8').match(/<!-- mainnet-contracts -->[\s\S]*?<!-- \/mainnet-contracts -->/)?.[0];
  if (!table || !table.includes(d.squadPot)) throw new Error('golive.ts deploy did not fill the README table');
  proof.readmeTable = table;
  for (const k of ['relayer', 'keeper', 'desk'] as const) {
    const b = await pub.getBalance({ address: who[k] });
    if (b < H[k]) throw new Error(`the hand-out left the ${k} with ${formatEther(b)} ETH`);
  }
  record('golive.ts deploy', `preflight passed, ${launch.deployTxs.length} deploy transactions, verify passed, ${launch.handout.length} hand-out transfers, the deployer's leftover swept to the treasury, README table filled (on a copy)`, [...launch.deployTxs.map((t) => t.hash), ...launch.handout.map((t) => t.hash), ...launch.sweep.map((t) => t.hash)]);

  step('4. Relay in mainnet mode, then golive.ts smoke');
  const relayEnv: NodeJS.ProcessEnv = { ...env, CLASHY_RPC: RPC, CLASHY_RELAY_PORT: String(RELAY_PORT), CLASHY_DEPLOYMENT: join(root, 'deployments/rehearsal.json') };
  delete relayEnv.CLASHY_GEOFENCE; // the mainnet default: strict
  start('relay', process.execPath, [join(here, 'index.ts')], relayEnv);
  await until('the relay and a fresh price tape', async () => {
    const i = (await (await fetch(`${RELAY}/info`)).json()) as { tape: { at: number } };
    return i.tape.at > 0 && i;
  });
  const sm = await run([join(here, 'golive.ts'), 'smoke', '--relay', RELAY], env);
  if (sm === 1) throw new Error('golive.ts smoke failed');
  if (sm === 2) console.log('smoke: passed except what needs Nick (shown as BLOCKED above)');
  record('relay in mainnet mode + golive.ts smoke', sm === 0 ? 'every smoke check passed' : 'passed except the Pyth Pro key (BLOCKED: Nick makes the free account)');

  step('5. A coin clash between two fresh wallets (0 ETH), through the relay, settled by the keeper');
  const info = { chainId: 8453, usdc: ADDR.usdc, forwarder: d.forwarder, arena: d.arena, profiles: d.profiles };
  const headers = { 'content-type': 'application/json', 'cf-ipcountry': 'DE' };
  const post = async (path: string, body: unknown, h: Record<string, string> = headers) => {
    const r = await fetch(`${RELAY}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const j = (await r.json()) as { hash: Hex; error?: string };
    if (!r.ok) throw Object.assign(new Error(`${path}: ${j.error ?? r.status}`), { status: r.status });
    return j;
  };
  const erc20 = [
    { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
    { type: 'function', name: 'nonces', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
    { type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] },
  ] as const;
  async function forwardReq(a: PrivateKeyAccount, to: Address, abi: Abi, fn: string, args: unknown[], o: { value?: bigint; usdc?: bigint } = {}) {
    const data = encodeFunctionData({ abi, functionName: fn, args });
    const deadline = Math.floor(Date.now() / 1000) + 600;
    let permit;
    if (o.usdc) {
      const nonce = await pub.readContract({ address: info.usdc, abi: erc20, functionName: 'nonces', args: [a.address] });
      const sig = await a.signTypedData({
        domain: { name: 'USD Coin', version: '2', chainId: info.chainId, verifyingContract: info.usdc },
        types: { Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] },
        primaryType: 'Permit', message: { owner: a.address, spender: to, value: o.usdc, nonce, deadline: BigInt(deadline) },
      });
      const { v, r, s: ss } = parseSignature(sig);
      permit = { value: o.usdc.toString(), deadline: String(deadline), v: Number(v), r, s: ss };
    }
    const nonce = await pub.readContract({ address: info.forwarder, abi: forwarderAbi, functionName: 'nonces', args: [a.address] });
    const value = o.value ?? 0n;
    const signature = await a.signTypedData({
      domain: { name: 'ClashyForwarder', version: '1', chainId: info.chainId, verifyingContract: info.forwarder },
      types: { ForwardRequest: [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'gas', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint48' }, { name: 'data', type: 'bytes' }] },
      primaryType: 'ForwardRequest', message: { from: a.address, to, value, gas: 1_500_000n, nonce, deadline, data },
    });
    return { req: { from: a.address, to, value: value.toString(), gas: '1500000', deadline, data, signature }, permit };
  }
  const act = async (a: PrivateKeyAccount, to: Address, abi: Abi, fn: string, args: unknown[], o: { value?: bigint; usdc?: bigint } = {}) => {
    const { hash } = await post('/relay', await forwardReq(a, to, abi, fn, args, o));
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== 'success') throw new Error(`${fn} reverted`);
    return r;
  };
  // no faucet on mainnet: the rehearsal hands each player 20 USDC from a real holder, by impersonation (fork only)
  const [alice, bob] = [privateKeyToAccount(generatePrivateKey()), privateKeyToAccount(generatePrivateKey())];
  await rpc('anvil_impersonateAccount', [ADDR.usdcHolder]);
  await rpc('anvil_setBalance', [ADDR.usdcHolder, toHex(parseEther('1'))]);
  for (const p of [alice, bob]) {
    const hash = (await rpc('eth_sendTransaction', [{ from: ADDR.usdcHolder, to: ADDR.usdc, data: encodeFunctionData({ abi: erc20, functionName: 'transfer', args: [p.address, 20_000_000n] }) }])) as Hex;
    await pub.waitForTransactionReceipt({ hash });
  }
  await rpc('anvil_stopImpersonatingAccount', [ADDR.usdcHolder]);
  for (const [i, p] of [alice, bob].entries()) await act(p, d.profiles, profilesAbi as Abi, 'createProfile', [`rh_${Date.now().toString(36)}${i}`, i]);

  // the US is refused before anything is sent
  try {
    await post('/relay', await forwardReq(alice, d.arena, arenaAbi as Abi, 'openDuel', [1, 5_000_000n, 0xff, 30, 900n, 1], { usdc: 5_000_000n }), { ...headers, 'cf-ipcountry': 'US' });
    throw new Error('a US move went through');
  } catch (e) {
    if ((e as { status?: number }).status !== 451) throw e;
    console.log('a move from the US: refused with 451');
  }

  const stake = 5_000_000n;
  const a0 = await pub.readContract({ address: ADDR.usdc, abi: erc20, functionName: 'balanceOf', args: [alice.address] });
  const opened = await act(alice, d.arena, arenaAbi as Abi, 'openDuel', [1, stake, 0xff, 30, 900n, 1], { usdc: stake });
  const id = (parseEventLogs({ abi: arenaAbi, logs: opened.logs, eventName: 'DuelOpened' })[0]!.args as { id: bigint }).id;
  await act(bob, d.arena, arenaAbi as Abi, 'joinDuel', [id], { usdc: stake });
  // each seals their own coin: alice BTC long, bob ETH short (crypto trades around the clock)
  const salt = (x: string) => keccak256(toHex(`${x}-${Date.now()}`));
  const picks = [{ p: alice, coin: 0, side: 1, salt: salt('a') }, { p: bob, coin: 1, side: 2, salt: salt('b') }];
  for (const k of picks) {
    const h = await pub.readContract({ address: d.arena, abi: arenaAbi, functionName: 'pickHash', args: [id, k.p.address, k.coin, k.side, 1, k.salt] });
    await act(k.p, d.arena, arenaAbi as Abi, 'commitPick', [id, h]);
  }
  // Without a Pyth Pro key (none yet) prices only come when another Base app posts them, which pauses at times: reveal while they flow,
  // so the entry lands inside its 15 s window. With the key the relay fetches its own every second and this wait is moot.
  const hot = async () => {
    const i = (await (await fetch(`${RELAY}/info`)).json()) as { tape: { marks?: Record<string, { ts: number }> } };
    const m = i.tape.marks ?? {};
    return [1, 2].every((f) => m[String(f)] && Date.now() - m[String(f)]!.ts < 3000);
  };
  const tw = Date.now();
  await until('fresh BTC and ETH prices posted on Base', hot, 600_000);
  if (Date.now() - tw > 2000) console.log(`waited ${Math.round((Date.now() - tw) / 1000)} s for another Base app to post prices`);
  for (const k of picks) await act(k.p, d.arena, arenaAbi as Abi, 'revealPick', [id, k.coin, k.side, 1, k.salt]);
  const readDuel = () => pub.readContract({ address: d.arena, abi: arenaAbi, functionName: 'duel', args: [id] });
  const live = await until('the keeper to start the clash', async () => { const x = await readDuel(); return x.status >= 3 && x; });
  console.log(`clash #${id} started by the keeper: BTC ${Number(live.entryPrice[0]) / 1e6} vs ETH ${Number(live.entryPrice[1]) / 1e6} (signed Pyth Pro, read from Base mainnet)`);
  // a bell that falls in a quiet gap gets no price: the keeper refunds it 15 min later (status 6), as it would on mainnet
  const done = await until('the keeper to settle at the bell (or refund an unpriced bell)', async () => { const x = await readDuel(); return (x.status === 5 || x.status === 6) && x; }, 20 * 60_000);
  if (done.status === 6) {
    const back = await pub.readContract({ address: ADDR.usdc, abi: erc20, functionName: 'balanceOf', args: [alice.address] });
    if (back !== a0) throw new Error('an unpriced clash was not refunded in full');
    console.log('no Pyth price was posted on Base within 15 s of the bell, so the keeper refunded both stakes in full: the gap the Pyth Pro key closes');
    unpricedBell = true;
  } else {
    const a1 = await pub.readContract({ address: ADDR.usdc, abi: erc20, functionName: 'balanceOf', args: [alice.address] });
  const result = done.winner === 1 ? 'alice (BTC long) won' : done.winner === 2 ? 'bob (ETH short) won' : 'a dead heat';
  console.log(`settled: BTC ${Number(done.entryPrice[0]) / 1e6} -> ${Number(done.exitPrice[0]) / 1e6}, ETH ${Number(done.entryPrice[1]) / 1e6} -> ${Number(done.exitPrice[1]) / 1e6}; ${result}; alice ${formatUnits(a1 - a0, 6)} USDC`);
  const tre = await pub.readContract({ address: ADDR.usdc, abi: erc20, functionName: 'balanceOf', args: [treasury] });
  console.log(`treasury rake: ${formatUnits(tre, 6)} USDC`);
  if (done.winner !== 0 && tre !== (stake * 2n * 300n) / 10_000n) throw new Error('the rake did not reach the treasury');
  }

  record('a coin clash, gasless, settled by the keeper', unpricedBell ? 'refunded in full: no Pyth price was posted on Base within 15 s of the bell (the gap the Pyth Pro key closes)' : `clash #${id} settled; rake to the treasury`, [opened.transactionHash]);

  step('6. The squad pot: both players squad up and add the clash to today\'s pot (gasless, 1 USDC permit each)');
  if (unpricedBell) {
    record('squad pot', 'skipped: the clash was refunded, and only a settled clash counts', undefined, true);
  } else {
    const mk = await act(alice, d.clans, clansAbi as Abi, 'createClan', [`rh${Date.now().toString(36)}`, 1]);
    const squad = (parseEventLogs({ abi: clansAbi, logs: mk.logs, eventName: 'ClanCreated' })[0]!.args as { clan: number }).clan;
    await act(bob, d.clans, clansAbi as Abi, 'joinClan', [squad]);
    await act(alice, d.squadPot, squadpotAbi as Abi, 'setGoal', [squad, 2]);
    const hs: Hex[] = [];
    for (const p of [alice, bob]) hs.push((await act(p, d.squadPot, squadpotAbi as Abi, 'enter', [squad, id], { usdc: 1_000_000n })).transactionHash);
    const today = await pub.readContract({ address: d.squadPot, abi: squadpotAbi, functionName: 'today' });
    const day = await pub.readContract({ address: d.squadPot, abi: squadpotAbi, functionName: 'day', args: [squad, today] });
    if (day.entries !== 2 || day.pot !== 2_000_000n) throw new Error(`the squad pot holds ${day.entries} entries, ${day.pot}`);
    console.log(`squad #${squad}: 2 of 2 clashes in, pot 2 USDC (settles tomorrow: a hit splits it)`);
    record('squad pot', `squad #${squad}: goal 2, both players entered clash #${id}, today's pot 2 USDC`, hs);
  }

  // a Quick match: the roll goes to Pyth's default Entropy provider, paid by the relay (never answered on a fork)
  const q = await act(alice, d.arena, arenaAbi as Abi, 'openDuel', [0, stake, 7, 30, 900n, 1], { usdc: stake });
  const qid = (parseEventLogs({ abi: arenaAbi, logs: q.logs, eventName: 'DuelOpened' })[0]!.args as { id: bigint }).id;
  const fee = await pub.readContract({ address: d.arena, abi: arenaAbi, functionName: 'rollFee' });
  const j = await act(bob, d.arena, arenaAbi as Abi, 'joinDuel', [qid], { usdc: stake, value: fee });
  const requestedEvent = parseAbiItem('event Requested(address indexed provider, address indexed caller, uint64 indexed sequenceNumber, bytes32 userContribution, uint32 gasLimit, bytes extraArgs)');
  const provider = parseEventLogs({ abi: [requestedEvent], logs: j.logs.filter((l) => l.address.toLowerCase() === ADDR.entropy.toLowerCase()) })[0]?.args.provider;
  if (!provider || provider.toLowerCase() !== ADDR.entropyDefaultProvider.toLowerCase()) throw new Error(`the roll did not go to Pyth's default provider (${provider})`);
  console.log(`quick match #${qid}: roll requested from Pyth's default Entropy provider ${provider}, fee ${formatEther(fee)} ETH paid by the relay`);
  record('quick match roll', `requested from Pyth's default Entropy provider ${provider} (its keeper doesn't watch a fork, so it isn't answered here)`, [j.transactionHash]);

  step('7. Background trades in mainnet mode (CLASHY_DESK_LIVE=1, the hand-out\'s USDC)');
  type DLeg = { sym: string; side: string; setup?: string; venue?: string; market?: string; usd?: number; lev?: number; openTx?: Hex; fillTx?: Hex; closeTx?: Hex; closeFillTx?: Hex; payout?: number; pnl?: number; error?: string };
  const deskPost = async (path: string, body: unknown) => {
    const r = await fetch(`${RELAY}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
    const j = (await r.json()) as { legs?: DLeg[]; error?: string };
    if (!r.ok) throw new Error(`${path}: ${j.error ?? r.status}`);
    return j as { legs: DLeg[] };
  };
  // ETH short goes to Veranta's perp; a long on NVDA buys the B20 stock on Uniswap. Asks $50: the mainnet cap makes it $10
  const runId = `dryrun-${Date.now()}`;
  const opened2 = await deskPost('/desk/open', { run: runId, game: 'dryrun', legs: [{ sym: 'ETH', side: 'short' }, { sym: 'NVDA', side: 'long' }], usd: 50 });
  for (const l of opened2.legs) console.log(`  open  ${l.side} ${l.sym}: ${l.setup ? `refused: ${l.setup}` : `${l.market}, $${l.usd}${l.lev ? ` at ${l.lev}x` : ''}, ${l.openTx}${l.fillTx ? ` fill ${l.fillTx}` : ''}`}`);
  const traded = opened2.legs.filter((l) => !l.setup);
  if (!traded.length) throw new Error(`no leg traded: ${opened2.legs.map((l) => l.setup).join('; ')}`);
  const total = traded.reduce((a, l) => a + (l.usd ?? 0), 0);
  if (total > 10.0001) throw new Error(`the round put in $${total}, over the $10 mainnet cap`);
  await sleep(5000);
  const closed2 = await deskPost('/desk/close', { run: runId });
  for (const l of closed2.legs) if (!l.setup) console.log(`  close ${l.side} ${l.sym}: ${l.error ? `ERROR ${l.error}` : `paid back ${l.payout} USDC (P&L ${l.pnl?.toFixed(4)}), ${l.closeTx}`}`);
  const bad = closed2.legs.filter((l) => !l.setup && (l.error || !l.closeTx));
  if (bad.length) throw new Error(`a desk leg didn't close: ${bad.map((l) => l.error).join('; ')}`);
  const st = (await (await fetch(`${RELAY}/desk/run/${runId}`)).json()) as { status?: Record<string, string> };
  if (Object.values(st.status ?? {}).some((s) => s !== 'success')) throw new Error(`a desk transaction didn't succeed: ${JSON.stringify(st.status)}`);
  record('background trades', `${closed2.legs.map((l) => (l.setup ? `${l.side} ${l.sym}: refused (${l.setup})` : `${l.side} ${l.sym} -> ${l.market}, $${l.usd} in, $${l.payout} back`)).join('; ')}; asked $50, the $10 round cap held`,
    closed2.legs.flatMap((l) => [l.openTx, l.fillTx, l.closeTx, l.closeFillTx].filter(Boolean) as string[]));
  proof.deskRun = closed2;
  // the daily cap counts every dollar the desk opened today (refusing past it is a unit of desk.ts, covered by its own test)
  const lim = ((await (await fetch(`${RELAY}/info`)).json()) as { desk?: { limits?: { round: number; day: number; spentToday: number } } }).desk?.limits;
  if (!lim || lim.spentToday < total - 0.0001) throw new Error(`/info doesn't count today's desk stake (${JSON.stringify(lim)})`);
  console.log(`  limits: $${lim.round} a round, $${lim.day} a day, $${lim.spentToday} used today`);

  step('8. golive.ts sweep: the desk, keeper and relayer return everything to the treasury');
  const t0 = await pub.getBalance({ address: treasury });
  const sw = await run([join(here, 'golive.ts'), 'sweep', '--rpc', RPC, '--roles', 'desk,keeper,relayer', '--proof', proofCopy], { ...env, CLASHY_SWEEP: '1' });
  if (sw !== 0) throw new Error(`golive.ts sweep exited ${sw}`);
  const usdcAbi = [{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] }] as const;
  const deskUsdc = await pub.readContract({ address: ADDR.usdc, abi: usdcAbi, functionName: 'balanceOf', args: [who.desk] });
  const deskStock = await Promise.all(STOCKS.map((s) => pub.readContract({ address: s.token, abi: usdcAbi, functionName: 'balanceOf', args: [who.desk] })));
  const left = await Promise.all((['desk', 'keeper', 'relayer'] as const).map((k) => pub.getBalance({ address: who[k] })));
  if (deskUsdc !== 0n || deskStock.some((b) => b !== 0n)) throw new Error('the sweep left tokens in the desk');
  if (left.some((b) => b > parseEther('0.00002'))) throw new Error(`the sweep left ${left.map((b) => formatEther(b)).join(' / ')} ETH`);
  const t1 = await pub.getBalance({ address: treasury });
  const swept = (JSON.parse(readFileSync(proofCopy, 'utf8')) as { sweep: { what: string; amount: string; hash: Hex }[] }).sweep;
  console.log(`treasury +${formatEther(t1 - t0)} ETH; desk, keeper and relayer each hold under 0.00002 ETH of gas margin`);
  record('golive.ts sweep', `treasury got back ${formatEther(t1 - t0)} ETH and ${swept.filter((s) => s.what.startsWith('USDC')).map((s) => s.amount).join(', ') || 'no'} USDC; nothing left but gas dust`, swept.map((s) => s.hash));
  proof.launch = JSON.parse(readFileSync(proofCopy, 'utf8'));

  step('9. What each wallet spent, at Base mainnet\'s live gas price');
  // the fork's base fee decays in its empty blocks, so its own balances understate the cost: price each wallet's gas at
  // mainnet's base fee + tip now, plus the L1 data fee the fork charged (Base mode)
  const nowMain = await createPublicClient({ transport: http(UPSTREAM) }).getBlock();
  const price = (nowMain.baseFeePerGas ?? 0n) + tip;
  const per = new Map<string, { n: number; gas: bigint; l1: bigint }>();
  for (const h of sentTxs) {
    const r = await pub.getTransactionReceipt({ hash: h });
    const k = r.from.toLowerCase();
    const x = per.get(k) ?? { n: 0, gas: 0n, l1: 0n };
    x.n++; x.gas += r.gasUsed; x.l1 += BigInt((r as unknown as { l1Fee?: string | bigint }).l1Fee ?? 0);
    per.set(k, x);
  }
  const spend: Record<string, { txs: number; gas: string; eth: string }> = {};
  for (const k of Object.keys(keys) as (keyof typeof keys)[]) {
    const x = per.get(who[k].toLowerCase()) ?? { n: 0, gas: 0n, l1: 0n };
    const eth = x.gas * price + x.l1;
    spend[k] = { txs: x.n, gas: x.gas.toString(), eth: formatEther(eth) };
    console.log(`${k.padEnd(8)} ${String(x.n).padStart(3)} txs, ${x.gas.toString().padStart(9)} gas -> ${formatEther(eth)} ETH on mainnet today`);
  }
  proof.spend = { gasPriceWei: price.toString(), note: "each wallet's gas priced at Base mainnet's base fee + tip at the end of the run, plus the L1 data fee the fork charged", byWallet: spend };
  console.log(`(plus ${formatEther(await pub.readContract({ address: d.arena, abi: arenaAbi, functionName: 'rollFee' }))} ETH per Quick-match or Royale roll, paid by the relay to Pyth Entropy)`);
  proof.result = unpricedBell ? 'PASSED (the clash was refunded: its bell had no posted price)' : 'PASSED';
  writeProof();
  console.log(unpricedBell ? '\nREHEARSAL PASSED (the clash was refunded: its bell had no posted price; see above)' : '\nREHEARSAL PASSED');
}

/** docs/proof/mainnet-dryrun.json: what ran, against which Base block, and every transaction. */
function writeProof() {
  const p = join(root, 'docs/proof/mainnet-dryrun.json');
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(proof, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n');
  console.log(`wrote docs/proof/mainnet-dryrun.json`);
}

main()
  .catch((e) => { console.error(`\nREHEARSAL FAILED: ${(e as Error).message}`); proof.result = `FAILED: ${(e as Error).message}`; record('failed', (e as Error).message, undefined, false); if (existsSync(logDir)) writeProof(); process.exitCode = 1; })
  .finally(() => { stopAll(); setTimeout(() => process.exit(), 500); });
