// Clashy's relay on Base. Players hold USDC only and sign typed data; the relay pays the gas.
//   GET  /info              the deployment (contract addresses, chain, coins), the relayer, the Entropy roll fee, faucet on/off
//   POST /relay             { req, permit? }: an ERC-2771 ForwardRequest the player signed (and optionally a USDC permit for
//                           the game contract), sent through the forwarder. Only Clashy contracts and player functions pass.
//   POST /usdc-transfer     an EIP-3009 transferWithAuthorization the player signed (sending USDC out, gasless)
//   POST /faucet            fork only: 100 test USDC moved from a real USDC holder by impersonation, one claim an hour
//   GET  /pyth/update?feed= the newest signed Pyth Pro update holding that feed (for moves that carry a price)
//   GET  /mkt/...           read-only market data cache (mkt.ts)
//   GET  /history?range=    one sample a minute of the Pyth-on-Base prices
//   GET  /stats             traction counted from the contracts' events (wallets, txs, duels, royales, squads, USDC)
//   GET  /geo               the visitor's country and whether money moves are blocked (US geofence)
//   POST /desk/open         { run, game, legs: [{ sym, side }], usd }: a practice round's call becomes a real trade (desk.ts)
//   POST /desk/close        { run }: closes that round's trades at the bell
//   GET  /desk/run/:id      the round's trades, each transaction's status read back from chain
//   GET  /basename/:address the player's Basename (alice.base.eth), checked forward and back on Base (basenames.ts)
//   GET  /x402/tape         paid with x402 (USDC, EIP-3009): the newest signed Pyth Pro update for every feed on Base (x402.ts)
// Every transaction the relayer, keeper and desk send carries Clashy's Base Builder Code (ERC-8021, attribution.ts).
// The keeper (keeper.ts) runs in the same process. Nothing is mocked: a step that can't be done answers with why.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync, appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, createWalletClient, decodeFunctionData, http, parseUnits, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { arenaAbi, royaleAbi, clansAbi, profilesAbi, socialAbi, stashAbi, squadpotAbi, forwarderAbi } from './abi.gen.ts';
import { ADDR, chainFor } from './config.ts';
import { forkKeys, hashChain } from './deploy.ts';
import { startKeeper, type Deployment } from './keeper.ts';
import { runTape, runProTape, tapeMarks, tapeTime, tapeUpdates, saleFeeds, newest, FEEDS } from './tape.ts';
import { attributed, builderStatus } from './attribution.ts';
import { basenameCache } from './basenames.ts';
import { PaymentError, decodeHeader, encodeResponse, requirements, settleArgs, verify as verifyPayment } from './x402.ts';
import { mkt } from './mkt.ts';
import { stats } from './stats.ts';
import { createDesk } from './desk.ts';
import { createPlayerDesk } from './player-desk.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../../..');
const PORT = Number(process.env.CLASHY_RELAY_PORT ?? 8797);
const RPC = process.env.CLASHY_RPC ?? 'http://127.0.0.1:8762';
const UPSTREAM = process.env.CLASHY_UPSTREAM_RPC ?? 'https://base-rpc.publicnode.com';
const DEPLOYMENT = process.env.CLASHY_DEPLOYMENT ?? join(root, 'deployments/fork.json');
/** The RPC the app is told to read from (a paid Base RPC in production; the fork's on the fork). */
const PUBLIC_RPC_ENV = process.env.CLASHY_PUBLIC_RPC;
const log = (s: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${s}`);

const d = JSON.parse(readFileSync(DEPLOYMENT, 'utf8')) as Deployment & { rehearsal?: boolean; relayer: Address; keeper: Address; stash: Address; squadPot?: Address };
const IS_FORK = d.chainId !== 8453;
const PUBLIC_RPC = PUBLIC_RPC_ENV ?? (IS_FORK ? RPC : 'https://mainnet.base.org');
const chain = chainFor(d.chainId, RPC);
const pub = createPublicClient({ chain, transport: http(RPC), pollingInterval: 250 });
if (![31337, 8453].includes(d.chainId) || await pub.getChainId() !== d.chainId) {
  throw new Error(`Setup required: the Base RPC must match deployment chain ${d.chainId}`);
}
const keys = IS_FORK ? forkKeys() : null;
const keyOf = (fork: Hex | undefined, env: string) => {
  const k = fork ?? (process.env[env] as Hex | undefined);
  if (!k) throw new Error(`Setup required: ${env} is not set`);
  return privateKeyToAccount(k);
};
const relayer = attributed(createWalletClient({ account: keyOf(keys?.relayer, 'CLASHY_RELAYER_KEY'), chain, transport: http(RPC) }));
const desk = createDesk({ pub: pub as never, chain, rpc: RPC, isFork: IS_FORK, unsigned: !IS_FORK && process.env.CLASHY_DESK_LIVE !== '1', rehearsal: d.rehearsal, keyPath: join(root, 'packages/relay/.fork/desk-key.json'), logPath: join(root, IS_FORK ? 'packages/relay/.fork/desk.jsonl' : `packages/relay/.data/desk-${String((d as { name?: string }).name ?? 'base')}.jsonl`), log: (s) => log(s) });
const playerDesk = createPlayerDesk({ pub: pub as never, rpc: RPC, chainId: d.chainId, logPath: join(root, IS_FORK ? 'packages/relay/.fork/player-desk.jsonl' : 'packages/relay/.data/player-desk.jsonl'), proofPath: join(root, 'docs/proof/mainnet-run.json') });
const keeper = attributed(createWalletClient({ account: keyOf(keys?.keeper, 'CLASHY_KEEPER_KEY'), chain, transport: http(RPC) }));

// ------------------------------------------------------------------ what the relay will send
const TARGETS: Record<string, { abi: readonly unknown[]; fns: string[] }> = {
  [d.arena.toLowerCase()]: { abi: arenaAbi, fns: ['openDuel', 'joinDuel', 'cancelDuel', 'commitPick', 'revealPick', 'abortDuel', 'claimKnockout', 'settleDuel', 'startDuel'] },
  [d.royale.toLowerCase()]: { abi: royaleAbi, fns: ['createTour', 'joinTour', 'requestTourCoin', 'callRound', 'cancelTour', 'startTour', 'resolveRound', 'settleTour'] },
  [d.clans.toLowerCase()]: { abi: clansAbi, fns: ['createClan', 'joinClan', 'leaveClan', 'depositChest', 'withdrawChest', 'propose', 'vote', 'executeProposal', 'rejectProposal', 'closePosition', 'declareWar', 'acceptWar', 'cancelWar', 'settleWar'] },
  [d.profiles.toLowerCase()]: { abi: profilesAbi, fns: ['createProfile', 'setAvatar', 'setDailyLimit', 'setSaving', 'takeBreak'] },
  [d.stash.toLowerCase()]: { abi: stashAbi, fns: ['setGoal', 'save', 'withdraw', 'invest', 'sell', 'withdrawShares'] },
  [d.social.toLowerCase()]: { abi: socialAbi, fns: ['post', 'like', 'message'] },
  ...(d.squadPot ? { [d.squadPot.toLowerCase()]: { abi: squadpotAbi, fns: ['setGoal', 'enter', 'settle', 'claim'] } } : {}),
};
const PAYS_ROLL = new Set(['joinDuel', 'requestTourCoin']);
const usdcAbi = [
  { type: 'function', name: 'permit', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint8' }, { type: 'bytes32' }, { type: 'bytes32' }], outputs: [] },
  { type: 'function', name: 'transferWithAuthorization', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bytes32' }, { type: 'uint8' }, { type: 'bytes32' }, { type: 'bytes32' }], outputs: [] },
  { type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
] as const;

class Refused extends Error { status = 400; }

// ------------------------------------------------------------------ US geofence (the event's rule: no trading for US users)
/** The US and its territories. */
const BLOCKED = new Set(['US', 'PR', 'GU', 'VI', 'AS', 'MP', 'UM']);
/** On mainnet the relay must sit behind a proxy that sets the visitor's country (Cloudflare's CF-IPCountry); with no
 *  country it refuses money moves rather than guess. On the fork it trusts the header when one is present. */
const GEOFENCE = (IS_FORK ? process.env.CLASHY_GEOFENCE ?? 'header' : 'strict') as 'off' | 'header' | 'strict';
function countryOf(req: IncomingMessage): string | null {
  const h = req.headers['cf-ipcountry'] ?? (IS_FORK ? req.headers['x-vercel-ip-country'] ?? req.headers['x-clashy-country'] : undefined);
  const c = (Array.isArray(h) ? h[0] : h)?.trim().toUpperCase();
  return c && /^[A-Z]{2}$/.test(c) && c !== 'XX' ? c : null;
}
function geoCheck(req: IncomingMessage) {
  if (GEOFENCE === 'off') return;
  const c = countryOf(req);
  if (c && BLOCKED.has(c)) throw Object.assign(new Refused("Clashy's USDC games aren't available in the United States."), { status: 451 });
  if (!c && GEOFENCE === 'strict') throw Object.assign(new Refused("Setup required: Clashy's relay can't tell where this move comes from, so it refuses it (run it behind Cloudflare, which sets CF-IPCountry)."), { status: 451 });
}
const rollFee = () => pub.readContract({ address: d.arena, abi: arenaAbi, functionName: 'rollFee' });

/** Per wallet: at most 30 relayed sends a minute (a whole duel is 4 sends per player). */
const rate = new Map<string, number[]>();
function limit(who: string, n = 30) {
  const t = Date.now();
  const xs = (rate.get(who) ?? []).filter((x) => t - x < 60_000);
  if (xs.length >= n) throw Object.assign(new Refused('Too many moves in a minute; wait a moment'), { status: 429 });
  xs.push(t);
  rate.set(who, xs);
}

let sendQueue: Promise<unknown> = Promise.resolve();
/** The relayer sends one transaction at a time, so its nonces never collide. */
function serial<T>(f: () => Promise<T>): Promise<T> {
  const run = sendQueue.then(f, f);
  sendQueue = run.catch(() => undefined);
  return run;
}

type Req = { from: Address; to: Address; value: string; gas: string; deadline: number; data: Hex; signature: Hex };
type Permit = { value: string; deadline: string; v: number; r: Hex; s: Hex };

async function relay(body: { req?: Req; permit?: Permit }) {
  const q = body.req;
  if (!q) throw new Refused('Missing req');
  const target = TARGETS[q.to?.toLowerCase?.() ?? ''];
  if (!target) throw new Refused('The relay only sends to Clashy contracts');
  let fn: string;
  try { fn = decodeFunctionData({ abi: target.abi as never, data: q.data }).functionName as string; } catch { throw new Refused('Unreadable call'); }
  if (!target.fns.includes(fn)) throw new Refused(`The relay doesn't send ${fn}`);
  const value = BigInt(q.value);
  if (value > 0n) {
    if (!PAYS_ROLL.has(fn)) throw new Refused('Only the coin roll carries ETH');
    if (value > (await rollFee()) * 2n) throw new Refused('Roll fee too high');
  }
  limit(q.from.toLowerCase());
  const request = { from: q.from, to: q.to, value, gas: BigInt(q.gas), deadline: Number(q.deadline), data: q.data, signature: q.signature };
  const ok = await pub.readContract({ address: d.forwarder, abi: forwarderAbi, functionName: 'verify', args: [request] });
  if (!ok) throw new Refused('Signature, nonce or deadline is not valid for this request');
  const t0 = Date.now();
  return serial(async () => {
    if (body.permit) {
      const p = body.permit;
      const h = await relayer.writeContract({ address: d.usdc, abi: usdcAbi, functionName: 'permit', args: [q.from, q.to, BigInt(p.value), BigInt(p.deadline), p.v, p.r, p.s] });
      const pr = await pub.waitForTransactionReceipt({ hash: h });
      if (pr.status !== 'success') throw new Refused('The USDC permit was refused');
    }
    // simulate first: a revert comes back with the contract's own error, and costs the relayer nothing
    await pub.simulateContract({ account: relayer.account, address: d.forwarder, abi: forwarderAbi, functionName: 'execute', args: [request], value }).catch((e: Error) => {
      throw new Refused(revertText(e, target.abi));
    });
    const hash = await relayer.writeContract({ address: d.forwarder, abi: forwarderAbi, functionName: 'execute', args: [request], value });
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== 'success') throw new Refused(`${fn} reverted on chain (${hash})`);
    log(`relay ${fn} for ${q.from.slice(0, 8)} ${hash} ${Date.now() - t0} ms`);
    return { hash, block: Number(r.blockNumber), ms: Date.now() - t0 };
  });
}

/** The contract's own custom error name and arguments, not viem's wrapper. */
function revertText(e: Error, _abi: readonly unknown[]): string {
  const m = e.message;
  const custom = /reverted with the following signature:\s*(0x[0-9a-f]{8})|Error: ([A-Za-z]+\([^)]*\))|reverted with reason string '([^']+)'|reason: ([^\n]+)/.exec(m);
  if (custom) return (custom[2] ?? custom[3] ?? custom[4] ?? custom[1] ?? m).trim();
  return m.split('\n').find((l) => /revert|Error/.test(l))?.trim() ?? m.split('\n')[0]!;
}

async function usdcTransfer(b: { from: Address; to: Address; value: string; validAfter: string; validBefore: string; nonce: Hex; v: number; r: Hex; s: Hex }) {
  limit(b.from.toLowerCase(), 10);
  return serial(async () => {
    const hash = await relayer.writeContract({ address: d.usdc, abi: usdcAbi, functionName: 'transferWithAuthorization', args: [b.from, b.to, BigInt(b.value), BigInt(b.validAfter), BigInt(b.validBefore), b.nonce, b.v, b.r, b.s] });
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== 'success') throw new Refused('USDC transfer reverted');
    return { hash };
  });
}

const faucetAt = new Map<string, number>();
async function faucet(b: { owner?: Address }) {
  if (!IS_FORK) throw new Refused('No faucet on Base mainnet');
  const owner = b.owner;
  if (!owner || !/^0x[0-9a-fA-F]{40}$/.test(owner)) throw new Refused('owner must be an address');
  const last = faucetAt.get(owner.toLowerCase()) ?? 0;
  if (Date.now() - last < 3_600_000) throw Object.assign(new Refused('One faucet claim an hour per wallet'), { status: 429 });
  faucetAt.set(owner.toLowerCase(), Date.now());
  return serial(async () => {
    // the holder is a contract with no ETH on the fork: give it gas money (fork only), then move real USDC out of it
    await pub.request({ method: 'anvil_setBalance' as never, params: [ADDR.usdcHolder, '0xDE0B6B3A7640000'] as never });
    await pub.request({ method: 'anvil_impersonateAccount' as never, params: [ADDR.usdcHolder] as never });
    const w = createWalletClient({ account: ADDR.usdcHolder, chain, transport: http(RPC) });
    const hash = await w.writeContract({ address: d.usdc, abi: usdcAbi, functionName: 'transfer', args: [owner, parseUnits('100', 6)] });
    await pub.waitForTransactionReceipt({ hash });
    await pub.request({ method: 'anvil_stopImpersonatingAccount' as never, params: [ADDR.usdcHolder] as never });
    log(`faucet 100 USDC -> ${owner.slice(0, 8)} ${hash}`);
    return { usdc: 100, hash };
  });
}

// ------------------------------------------------------------------ history (one sample a minute)
const HIST = join(root, IS_FORK ? 'packages/relay/.fork/history.jsonl' : 'packages/relay/.data/history.jsonl');
const RANGES: Record<string, number> = { '1h': 3_600, '24h': 86_400, '7d': 7 * 86_400 };
function sample() {
  const m = tapeMarks();
  const p: Record<string, number> = {};
  for (const c of d.coins) { const x = m.marks[String(c.feedId)]; if (x && Date.now() - x.ts < 60_000) p[c.symbol] = x.price; }
  if (!Object.keys(p).length) return;
  mkdirSync(dirname(HIST), { recursive: true });
  appendFileSync(HIST, JSON.stringify({ t: Math.floor(Date.now() / 1000), p }) + '\n');
}
function history(range: string | null) {
  const secs = RANGES[range ?? ''];
  if (!secs) throw new Refused(`range must be one of ${Object.keys(RANGES).join(', ')}`);
  const all = existsSync(HIST) ? readFileSync(HIST, 'utf8').split('\n').flatMap((l) => { try { return [JSON.parse(l) as { t: number; p: Record<string, number> }]; } catch { return []; } }) : [];
  const since = Math.floor(Date.now() / 1000) - secs;
  const pts = all.filter((s) => s.t >= since);
  const step = Math.max(1, Math.ceil(pts.length / 300));
  return { range, every: 60, first: all[0]?.t ?? null, last: all.at(-1)?.t ?? null, count: pts.length, points: pts.filter((_, i) => i % step === 0) };
}

// ------------------------------------------------------------------ Base: Basenames and x402
const basename = basenameCache(pub as never);
const X402_PRICE = BigInt(Math.round(Number(process.env.CLASHY_X402_PRICE_USDC ?? '0.001') * 1e6));
const x402PayTo = () => ((process.env.CLASHY_TREASURY || (d as { treasury?: Address }).treasury) as Address | undefined);
async function x402Tape(req: IncomingMessage, res: ServerResponse) {
  const payTo = x402PayTo();
  if (!payTo) return send(res, 503, { error: 'Setup required: CLASHY_TREASURY (where x402 payments go)' });
  const host = req.headers['x-forwarded-host'] ?? req.headers.host ?? 'localhost';
  const proto = req.headers['x-forwarded-proto'] ?? 'http';
  const r = requirements({ chainId: d.chainId, usdc: d.usdc, payTo, resource: `${proto}://${host}${req.url}`, price6: X402_PRICE, description: "Clashy's signed price tape: the newest Pyth Pro update for every feed posted on Base" });
  const h = req.headers['x-payment'];
  if (typeof h !== 'string' || !h) return send(res, 402, { x402Version: 1, error: 'X-PAYMENT header is required', accepts: [r] });
  try {
    const p = decodeHeader(h);
    const payer = await verifyPayment(pub as never, d.chainId, r, p);
    limit(payer.toLowerCase(), 30);
    const purchase = await serial(async () => {
      const feeds = saleFeeds(tapeUpdates(), tapeTime());
      if (!feeds) return null;
      const hash = await relayer.writeContract({ address: d.usdc, abi: usdcAbi, functionName: 'transferWithAuthorization', args: settleArgs(p) as never });
      const rc = await pub.waitForTransactionReceipt({ hash });
      if (rc.status !== 'success') throw new PaymentError('the USDC transfer reverted');
      return { hash, feeds };
    });
    if (!purchase) return send(res, 503, { error: 'No signed prices on the tape in the last five minutes. No payment was taken.' });
    const transaction = purchase.hash;
    log(`x402 tape paid by ${payer.slice(0, 8)}: ${transaction}`);
    res.setHeader('x-payment-response', encodeResponse({ success: true, transaction, network: r.network, payer }));
    res.setHeader('access-control-expose-headers', 'x-payment-response');
    return send(res, 200, { chainId: d.chainId, verifier: 'Pyth Pro on Base', feeds: purchase.feeds });
  } catch (e) {
    if (e instanceof PaymentError) return send(res, 402, { x402Version: 1, error: e.message, accepts: [r] });
    throw e;
  }
}

// ------------------------------------------------------------------ http
/** Marks this process's answers, so the start-up check below can tell it apart from another server on the same port. */
const INSTANCE = `${process.pid}-${Date.now()}`;
function send(res: ServerResponse, status: number, body: unknown, type = 'application/json') {
  res.writeHead(status, { 'content-type': type, 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, authorization, x-payment', 'x-clashy-relay': INSTANCE });
  res.end(typeof body === 'string' ? body : JSON.stringify(body, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
}
async function readBody(req: IncomingMessage) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 64_000) throw new Refused('Body too large'); }
  try { return JSON.parse(s || '{}'); } catch { throw new Refused('Body must be JSON'); }
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  try {
    if (req.method === 'OPTIONS') return send(res, 204, '');
    if (req.method === 'GET' && url.pathname === '/info') {
      const [fee, ethBal] = await Promise.all([rollFee(), pub.getBalance({ address: relayer.account.address })]);
      const t = tapeMarks();
      // the coins' last price times, so a client (or the smoke test) can see whether prices are flowing
      const marks = Object.fromEntries(d.coins.map((c) => [String(c.feedId), { ts: t.marks[String(c.feedId)]?.ts ?? 0 }]));
      return send(res, 200, { ...d, rpc: PUBLIC_RPC, fork: IS_FORK, faucet: IS_FORK, relayer: relayer.account.address, relayerEth: ethBal.toString(), rollFee: fee.toString(), desk: { mode: !IS_FORK && process.env.CLASHY_DESK_LIVE !== '1' ? 'player' : 'desk', address: desk.address(), ready: desk.ready() ?? 'ready', limits: desk.limits() }, base: { builderCode: builderStatus(), x402: { resource: '/x402/tape', priceUsdc: Number(X402_PRICE) / 1e6, payTo: x402PayTo() ?? 'Setup required: CLASHY_TREASURY', facilitator: 'self (the relay verifies and settles EIP-3009)' }, basenames: '/basename/:address' }, tape: { source: IS_FORK && process.env.CLASHY_REPLAY_FORK === '1' ? 'Base archive replay' : 'live', at: t.at, block: t.block, error: t.error, pro: t.pro, marks } });
    }
    if (req.method === 'GET' && url.pathname === '/x402/tape') return await x402Tape(req, res);
    if (req.method === 'GET' && url.pathname.startsWith('/basename/')) {
      const a = url.pathname.slice('/basename/'.length);
      if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Refused('address must be 0x and 40 hex digits');
      return send(res, 200, { address: a, name: await basename(a as Address) });
    }
    if (req.method === 'GET' && url.pathname === '/geo') {
      const c = countryOf(req);
      res.setHeader('cache-control', 'private, no-store');
      return send(res, 200, { country: c, blocked: GEOFENCE !== 'off' && (c ? BLOCKED.has(c) : GEOFENCE === 'strict'), mode: GEOFENCE });
    }
    if (req.method === 'POST' && url.pathname === '/relay') { geoCheck(req); return send(res, 200, await relay(await readBody(req))); }
    if (req.method === 'POST' && url.pathname === '/usdc-transfer') { geoCheck(req); return send(res, 200, await usdcTransfer(await readBody(req))); }
    if (req.method === 'POST' && url.pathname === '/faucet') return send(res, 200, await faucet(await readBody(req)));
    if (req.method === 'GET' && url.pathname === '/pyth/update') {
      const f = Number(url.searchParams.get('feed'));
      const u = newest(f);
      if (!u) return send(res, 503, { error: `No signed price for ${FEEDS[f] ?? f} on the Base tape yet` });
      return send(res, 200, { feed: f, update: u.update, ts: Math.floor(u.tsMicros / 1000), price: u.prices.get(f), tx: u.tx, block: u.block });
    }
    if (req.method === 'POST' && ['/desk/build', '/desk/record', '/desk/build-close', '/desk/record-close'].includes(url.pathname)) {
      // Closing an existing position remains available; opening obeys the established geofence.
      if (url.pathname === '/desk/build') geoCheck(req);
      const body = await readBody(req);
      limit(String(body.trader ?? '').toLowerCase());
      const fn = { '/desk/build': playerDesk.build, '/desk/record': playerDesk.record, '/desk/build-close': playerDesk.buildClose, '/desk/record-close': playerDesk.recordClose }[url.pathname]!;
      return send(res, 200, await fn(body));
    }
    if (req.method === 'POST' && url.pathname === '/desk/open') { geoCheck(req); return send(res, 200, await desk.open(await readBody(req))); }
    if (req.method === 'POST' && url.pathname === '/desk/close') return send(res, 200, await desk.close(await readBody(req)));
    if (req.method === 'GET' && url.pathname.startsWith('/desk/run/')) {
      const id = decodeURIComponent(url.pathname.slice('/desk/run/'.length));
      const run = playerDesk.get(id) ?? desk.get(id);
      if (!run) return send(res, 404, { error: 'No trades for that run' });
      const txs = run.legs.flatMap((l) => ('setup' in l ? [] : [l.openTx, l.fillTx, l.closeTx, l.closeFillTx].filter(Boolean) as Hex[]));
      const status = Object.fromEntries(await Promise.all(txs.map(async (h) => [h, (await pub.getTransactionReceipt({ hash: h }).catch(() => null))?.status ?? 'missing'])));
      return send(res, 200, { ...run, chain: d.chainId, status });
    }
    if (req.method === 'GET' && url.pathname === '/stats') return send(res, 200, await stats(pub as never, d as never));
    if (req.method === 'GET' && url.pathname === '/history') return send(res, 200, history(url.searchParams.get('range')));
    if (req.method === 'GET' && url.pathname.startsWith('/mkt/')) {
      const r = await mkt(url.pathname.slice(4) + url.search);
      for (const [k, v] of Object.entries(r.headers ?? {})) res.setHeader(k, v);
      res.setHeader('Access-Control-Expose-Headers', 'Age, X-Mkt-Stale, Retry-After');
      return send(res, r.status, r.body, r.contentType);
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    const status = (e as { status?: number }).status ?? 500;
    if (status >= 500) log(`error ${url.pathname}: ${(e as Error).message.split('\n')[0]}`);
    send(res, status, { error: (e as Error).message.split('\n')[0] });
  }
}).listen(PORT, () => {
  log(`Clashy relay on :${PORT} · ${IS_FORK ? 'Base mainnet fork' : 'Base mainnet'} ${RPC} · tape from ${UPSTREAM}`);
  // Listening on every address can succeed while another process holds 127.0.0.1 on the same port (macOS allows both),
  // and then the app on this machine quietly talks to that other server. Check that loopback reaches this process.
  fetch(`http://127.0.0.1:${PORT}/geo`).then((r) => {
    if (r.headers.get('x-clashy-relay') === INSTANCE) return;
    log(`Port ${PORT} on 127.0.0.1 belongs to another process, so local apps would reach it instead of this relay. Stop it, or set CLASHY_RELAY_PORT.`);
    process.exit(1);
  }).catch(() => {});
});

runTape(UPSTREAM, { log, forkRpc: IS_FORK ? RPC : undefined });
// With a Pyth Pro API key, the relay also fetches its own signed updates (no waiting on other Base apps to post one)
if (IS_FORK && process.env.CLASHY_REPLAY_FORK === '1') log('Historical fork: prices come from archived Base transactions');
else if (process.env.CLASHY_PYTH_PRO_KEY) runProTape(process.env.CLASHY_PYTH_PRO_KEY, [...new Set(d.coins.map((c) => c.feedId))], { log });
else log('Pyth Pro API key not set (CLASHY_PYTH_PRO_KEY): prices come only from updates other apps post on Base, which pause at times');
setInterval(sample, 60_000);
startKeeper({ pub: pub as never, wallet: keeper as never, chain, d, providerChain: IS_FORK && keys ? hashChain(keys.providerSeed) : undefined, log, desk: process.env.CLASHY_MIRROR === '0' ? undefined : desk });
