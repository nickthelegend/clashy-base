// The Base mainnet runbook, rehearsed end to end on a local fork that answers as Base mainnet (chain id 8453), so the
// deploy script, the relay and the keeper all take their mainnet code paths:
//   1. a base-anvil fork of Base mainnet on 127.0.0.1:8763 with chain id 8453;
//   2. three throwaway wallets (deployer, relayer, keeper) funded with exactly what docs/MAINNET.md asks Nick for;
//   3. `golive.ts deploy`, the same command as the real launch: preflight, deploy, verify;
//   4. the relay in mainnet mode (keys from the environment, no faucet, strict US geofence, Pyth's default Entropy
//      provider) and `golive.ts smoke` against it;
//   5. a real coin clash between two fresh wallets with no ETH, moved only by the relay and settled by the keeper on
//      signed Pyth Pro prices read from Base mainnet a moment earlier; a US move refused with 451; a Quick-match roll
//      lodged with Pyth's default Entropy provider (which doesn't watch a fork, so it's never answered here);
//   6. what each wallet spent.
// Everything it starts is stopped at the end. Keys live only in this process and its children's environment and are
// never printed. Nothing here touches Base mainnet except reads (the fork's upstream and the price tape).
//
//   node packages/relay/src/rehearse.ts
import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, encodeFunctionData, formatEther, formatUnits, http, keccak256, parseAbiItem, parseEther, parseEventLogs, parseSignature, toHex, type Abi, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { arenaAbi, forwarderAbi, profilesAbi } from './abi.gen.ts';
import { ADDR } from './config.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../../..');
const FORK_PORT = Number(process.env.CLASHY_REHEARSAL_PORT ?? 8763);
const RELAY_PORT = Number(process.env.CLASHY_REHEARSAL_RELAY_PORT ?? 8799);
const RPC = `http://127.0.0.1:${FORK_PORT}`;
/** anvil itself; RPC is a thin front that quotes Base mainnet's live tip and gas price (anvil adds a 1 gwei tip) and notes each tx */
const ANVIL = `http://127.0.0.1:${FORK_PORT + 100}`;
const RELAY = `http://127.0.0.1:${RELAY_PORT}`;
const UPSTREAM = process.env.BASE_RPC_URL ?? 'https://mainnet.base.org';
/** What MAINNET.md asks Nick to fund. */
const FUND = { deployer: parseEther('0.001'), relayer: parseEther('0.01'), keeper: parseEther('0.002') };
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
  console.log(`fork up at block ${await pub.getBlockNumber()}`);
  const rpc = (method: string, params: unknown[]) => pub.request({ method: method as never, params: params as never });

  step('2. Throwaway wallets, funded with what MAINNET.md asks for');
  const keys = { deployer: generatePrivateKey(), relayer: generatePrivateKey(), keeper: generatePrivateKey() };
  const who = Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, privateKeyToAccount(v).address])) as Record<keyof typeof keys, Address>;
  const treasury = privateKeyToAccount(generatePrivateKey()).address;
  for (const k of Object.keys(FUND) as (keyof typeof FUND)[]) {
    await rpc('anvil_setBalance', [who[k], toHex(FUND[k])]);
    console.log(`${k.padEnd(8)} ${who[k]} ${formatEther(FUND[k])} ETH`);
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env, CLASHY_MAINNET: '1', CLASHY_DEPLOYER_KEY: keys.deployer, CLASHY_RELAYER_KEY: keys.relayer, CLASHY_KEEPER_KEY: keys.keeper,
    CLASHY_TREASURY: treasury, BASE_RPC_URL: RPC, CLASHY_UPSTREAM_RPC: process.env.CLASHY_UPSTREAM_RPC ?? 'https://base-rpc.publicnode.com',
  };

  step('3. golive.ts deploy (the launch command)');
  const g = await run([join(here, 'golive.ts'), 'deploy', '--rpc', RPC, '--name', 'rehearsal'], env);
  if (g !== 0) throw new Error(`golive.ts deploy exited ${g}`);
  const d = JSON.parse(readFileSync(join(root, 'deployments/rehearsal.json'), 'utf8')) as Record<string, Address> & { chainId: number };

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

  // a Quick match: the roll goes to Pyth's default Entropy provider, paid by the relay (never answered on a fork)
  const q = await act(alice, d.arena, arenaAbi as Abi, 'openDuel', [0, stake, 7, 30, 900n, 1], { usdc: stake });
  const qid = (parseEventLogs({ abi: arenaAbi, logs: q.logs, eventName: 'DuelOpened' })[0]!.args as { id: bigint }).id;
  const fee = await pub.readContract({ address: d.arena, abi: arenaAbi, functionName: 'rollFee' });
  const j = await act(bob, d.arena, arenaAbi as Abi, 'joinDuel', [qid], { usdc: stake, value: fee });
  const requestedEvent = parseAbiItem('event Requested(address indexed provider, address indexed caller, uint64 indexed sequenceNumber, bytes32 userContribution, uint32 gasLimit, bytes extraArgs)');
  const provider = parseEventLogs({ abi: [requestedEvent], logs: j.logs.filter((l) => l.address.toLowerCase() === ADDR.entropy.toLowerCase()) })[0]?.args.provider;
  if (!provider || provider.toLowerCase() !== ADDR.entropyDefaultProvider.toLowerCase()) throw new Error(`the roll did not go to Pyth's default provider (${provider})`);
  console.log(`quick match #${qid}: roll requested from Pyth's default Entropy provider ${provider}, fee ${formatEther(fee)} ETH paid by the relay`);

  step('6. What each wallet spent, at Base mainnet\'s live gas price');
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
  for (const k of Object.keys(FUND) as (keyof typeof FUND)[]) {
    const x = per.get(who[k].toLowerCase()) ?? { n: 0, gas: 0n, l1: 0n };
    const eth = x.gas * price + x.l1;
    console.log(`${k.padEnd(8)} ${String(x.n).padStart(3)} txs, ${x.gas.toString().padStart(9)} gas -> ${formatEther(eth)} ETH on mainnet today (funded ${formatEther(FUND[k])})`);
  }
  console.log(`(plus ${formatEther(await pub.readContract({ address: d.arena, abi: arenaAbi, functionName: 'rollFee' }))} ETH per Quick-match or Royale roll, paid by the relay to Pyth Entropy)`);
  console.log(unpricedBell ? '\nREHEARSAL PASSED (the clash was refunded: its bell had no posted price; see above)' : '\nREHEARSAL PASSED');
}

main()
  .catch((e) => { console.error(`\nREHEARSAL FAILED: ${(e as Error).message}`); process.exitCode = 1; })
  .finally(() => { stopAll(); setTimeout(() => process.exit(), 500); });
