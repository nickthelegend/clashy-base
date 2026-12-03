// On-chain Clashy client on Base: ClashyArena (duels), ClashyRoyale, ClashyClans (squads), ClashyProfiles and
// ClashySocial (calls board, squad chat). Network comes from EXPO_PUBLIC_CLASHY_RPC / EXPO_PUBLIC_CLASHY_RELAY
// (defaults: the local Base mainnet fork from scripts/fork.sh and the relay in packages/relay). Contract addresses come
// from the relay's /info, which serves the deployment record. Every number shown in the on-chain screens is read from
// these contracts; every action is a real signed transaction whose hash is shown to the player.
//
// Money is USDC. A player's wallet holds USDC and nothing else: the player signs typed data (an ERC-2771 forward
// request, and a USDC permit when a move takes a stake) and Clashy's relay sends it and pays the gas.
import { checkPlayAccess, type Region } from './play-access';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  createPublicClient, defineChain, encodeAbiParameters, encodeFunctionData, getAddress, http, keccak256, parseSignature, toHex,
  type Abi, type Address, type Hex, type PublicClient, type TypedDataDefinition,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { arenaAbi, clansAbi, forwarderAbi, profilesAbi, royaleAbi, socialAbi, squadpotAbi, stashAbi } from './abi.gen';

export type { Address, Hex } from 'viem';

export const NET = {
  rpc: process.env.EXPO_PUBLIC_CLASHY_RPC ?? 'http://127.0.0.1:8762',
  label: process.env.EXPO_PUBLIC_CLASHY_NET ?? 'Base mainnet fork (local)',
  /** Clashy's relay: pays gas, keeps the Pyth-on-Base price tape, runs the keeper (packages/relay). */
  sponsor: process.env.EXPO_PUBLIC_CLASHY_RELAY ?? 'http://127.0.0.1:8797',
};
/** True when this build plays on the local fork (test USDC from the faucet; no real money). */
export const IS_LOCAL_NET = /127\.0\.0\.1|localhost/.test(NET.rpc);
/** True on Base mainnet. */
/** Base mainnet: a known public RPC, or any RPC when the build says chain 8453 (a paid RPC's URL may not say "base"). */
export const IS_MAINNET = (/mainnet\.base\.org|base-mainnet|base\.llamarpc|^https:\/\/base\./.test(NET.rpc) || process.env.EXPO_PUBLIC_CLASHY_CHAIN_ID === '8453') && !IS_LOCAL_NET;
/**
 * Real money (buying USDC, real stakes) is switched on only for a mainnet build made with
 * EXPO_PUBLIC_CLASHY_REAL_MONEY=1, which needs Nick's go (lawyer, geofence, audit fixes).
 */
export const REAL_MONEY = IS_MAINNET && process.env.EXPO_PUBLIC_CLASHY_REAL_MONEY === '1';

export const USDC = 1_000_000;
export const ZERO = '0x0000000000000000000000000000000000000000' as Address;
/** Case-insensitive address equality (null-safe). */
export const same = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
export const isZero = (a?: string | null) => !a || /^0x0{40}$/i.test(a);
/** "12.50 USDC" from base units. */
export const fmtUsdc = (units: number, dp = 2) => `${(units / USDC).toFixed(dp)} USDC`;

/** ClashyArena's coins, in index order (packages/relay/src/config.ts): each has signed Pyth Pro prices posted on Base. */
export const COIN_SYMBOLS = ['BTC', 'ETH', 'VVV', 'NVDA', 'AAPL', 'AMZN', 'GOOGL', 'META'];
export const COIN_FEEDS = [1, 2, 271, 3188, 3191, 3192, 3194, 3262];
/** Pool masks for duels: the three cryptos, or the five stocks. */
export const CRYPTO_MASK = 0b0000_0111;
export const STOCK_MASK = 0b1111_1000;

// ------------------------------------------------------------------ deployment (from the relay)
export type Deployment = {
  chainId: number; fork: boolean; faucet: boolean; deploymentBlock: number; rpc: string;
  usdc: Address; pythPro: Address; entropy: Address; forwarder: Address; profiles: Address; arena: Address; royale: Address; clans: Address; social: Address; stash: Address; squadPot: Address;
  desk?: { mode: 'player' | 'desk' };
  treasury: Address; relayer: Address; rollFee: string; coins: { symbol: string; feedId: number; kind: string }[];
};
let infoP: Promise<Deployment> | null = null;
/** The deployment the relay serves (addresses, chain, the Entropy roll fee). Retried on the next call if it failed. */
export function getInfo(): Promise<Deployment> {
  infoP ??= fetch(`${NET.sponsor}/info`).then(async (r) => {
    if (!r.ok) throw new Error(`the relay answered HTTP ${r.status}`);
    const j = (await r.json()) as Deployment;
    if (!j.arena) throw new Error('the relay has no Clashy deployment');
    return j;
  }).catch((e) => {
    infoP = null;
    console.warn(`relay ${NET.sponsor} unreachable:`, e);
    throw new Error("Clashy's payment relay is offline, so nothing can be sent right now. Try again in a minute.");
  });
  return infoP;
}
/** Back-compat name: the relay's details (its address and whether it runs a test-USDC faucet). */
export const getSponsor = async () => { const d = await getInfo(); return { sponsor: d.relayer, faucet: d.faucet }; };

let chainP: Promise<PublicClient> | null = null;
/** A read client for the chain the relay deployed to (the local fork or Base mainnet). */
export function chainClient(): Promise<PublicClient> {
  chainP ??= getInfo().then((d) => createPublicClient({
    chain: defineChain({
      id: d.chainId, name: d.fork ? 'Base mainnet fork (local)' : 'Base', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
      rpcUrls: { default: { http: [NET.rpc] } }, contracts: { multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' } },
    }),
    transport: http(NET.rpc),
    pollingInterval: 500,
  }) as PublicClient).catch((e) => { chainP = null; throw e; });
  return chainP;
}

export const ABI = { arena: arenaAbi, royale: royaleAbi, clans: clansAbi, profiles: profilesAbi, social: socialAbi, stash: stashAbi, squadPot: squadpotAbi } as const;
export type ContractKey = keyof typeof ABI;

/** One view call on a Clashy contract. */
export async function read<K extends ContractKey>(k: K, functionName: string, args: readonly unknown[] = []): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const [c, d] = await Promise.all([chainClient(), getInfo()]);
  return c.readContract({ address: d[k], abi: ABI[k] as Abi, functionName, args });
}
/** Many view calls in one round trip (Multicall3, deployed on Base and so on the fork). */
export async function readMany(calls: { k: ContractKey; fn: string; args?: readonly unknown[] }[]): Promise<any[]> { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!calls.length) return [];
  const [c, d] = await Promise.all([chainClient(), getInfo()]);
  const r = await c.multicall({ allowFailure: false, contracts: calls.map((x) => ({ address: d[x.k], abi: ABI[x.k] as Abi, functionName: x.fn, args: x.args ?? [] })) as never });
  return r as unknown[];
}

const erc20 = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'allowance', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'nonces', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'approve', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] },
] as const;
/** USDC held by a wallet, in whole USDC. */
export async function usdcBalance(owner: Address): Promise<number> {
  const [c, d] = await Promise.all([chainClient(), getInfo()]);
  return Number(await c.readContract({ address: d.usdc, abi: erc20, functionName: 'balanceOf', args: [owner] })) / USDC;
}

// ------------------------------------------------------------------ wallets
/** What signs for the player: their Privy wallet, an injected wallet, or a device-held test key on the local fork. */
export type WalletSigner = {
  address: Address;
  kind: 'privy' | 'device' | 'injected' | 'base_account';
  /** Shown in the wallet card: the Privy login (email), the wallet's name, or "Device test wallet". */
  label: string;
  signTypedData(td: TypedDataDefinition): Promise<Hex>;
  signMessage(message: string): Promise<Hex>;
  /** The Privy access token the relay may check. */
  authToken?: () => Promise<string | null>;
  /**
   * Base Account (a smart wallet): its signatures are ERC-1271, which the ERC-2771 forwarder can't check, so moves go
   * straight to the contracts as one EIP-5792 batch (wallet_sendCalls). Returns the transaction hash.
   */
  sendTransaction?: (call: { to: Address; data: Hex; value?: bigint }) => Promise<Hex>;
  sendCalls?: (calls: { to: Address; data: Hex; value?: bigint }[]) => Promise<Hex>;
};

const WALLET_KEY = 'clashy:base:wallet';
/** A device-held test key for the local fork (automated tests, phones without Privy). Off on mainnet. */
export async function loadWallet(): Promise<Hex> {
  if (IS_MAINNET) throw new Error('Setup required: the device test wallet is off on Base mainnet. Sign in with Privy or a wallet.');
  const raw = await AsyncStorage.getItem(WALLET_KEY);
  if (raw && /^0x[0-9a-f]{64}$/i.test(raw)) return raw as Hex;
  const k = generatePrivateKey();
  await AsyncStorage.setItem(WALLET_KEY, k);
  return k;
}
export function deviceSigner(key: Hex): WalletSigner {
  const a = privateKeyToAccount(key);
  return { address: a.address, kind: 'device', label: 'Device test wallet', signTypedData: (td) => a.signTypedData(td as never), signMessage: (m) => a.signMessage({ message: m }) };
}

// ------------------------------------------------------------------ the relay
async function post<T>(path: string, body: unknown, token?: string | null): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const r = await fetch(`${NET.sponsor}${path}`, { method: 'POST', headers, body: JSON.stringify(body) }).catch((e) => {
    console.warn(`relay ${NET.sponsor} unreachable:`, e);
    throw new Error("Clashy's payment relay is offline, so nothing can be sent right now. Try again in a minute.");
  });
  const j = (await r.json().catch(() => ({ error: `HTTP ${r.status}` }))) as T & { error?: string };
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j;
}

const FORWARD_TYPES = {
  ForwardRequest: [
    { name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'gas', type: 'uint256' },
    { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint48' }, { name: 'data', type: 'bytes' },
  ],
} as const;
const PERMIT_TYPES = {
  Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }],
} as const;

/**
 * Sends one move: the player signs an ERC-2771 forward request (and, when the move takes USDC, a permit for exactly that
 * amount), and the relay sends it through ClashyForwarder, paying the gas and any Entropy roll fee. Returns the tx hash.
 */
export async function act<K extends ContractKey>(signer: WalletSigner, k: K, functionName: string, args: readonly unknown[], opts: { value?: bigint; usdc?: bigint } = {}): Promise<string> {
  const [c, d] = await Promise.all([chainClient(), getInfo()]);
  checkPlayAccess(d.chainId, REAL_MONEY, k, functionName);
  const to = d[k] as Address;
  const data = encodeFunctionData({ abi: ABI[k] as Abi, functionName, args });
  if (signer.sendCalls) {
    // Base Account: approve exactly the stake, then the move, in one batch the wallet sends (and a paymaster sponsors)
    const calls: { to: Address; data: Hex; value?: bigint }[] = [];
    if (opts.usdc && opts.usdc > 0n) calls.push({ to: d.usdc, data: encodeFunctionData({ abi: erc20, functionName: 'approve', args: [to, opts.usdc] }) });
    calls.push({ to, data, value: opts.value });
    return signer.sendCalls(calls);
  }
  const deadline = Math.floor(Date.now() / 1000) + 600;
  let permit: { value: string; deadline: string; v: number; r: Hex; s: Hex } | undefined;
  if (opts.usdc && opts.usdc > 0n) {
    const have = await c.readContract({ address: d.usdc, abi: erc20, functionName: 'allowance', args: [signer.address, to] });
    if (have < opts.usdc) {
      const nonce = await c.readContract({ address: d.usdc, abi: erc20, functionName: 'nonces', args: [signer.address] });
      const sig = await signer.signTypedData({
        domain: { name: 'USD Coin', version: '2', chainId: d.chainId, verifyingContract: d.usdc }, types: PERMIT_TYPES, primaryType: 'Permit',
        message: { owner: signer.address, spender: to, value: opts.usdc, nonce, deadline: BigInt(deadline) },
      } as TypedDataDefinition);
      const { v, r, s } = parseSignature(sig);
      permit = { value: opts.usdc.toString(), deadline: String(deadline), v: Number(v), r, s };
    }
  }
  const nonce = await c.readContract({ address: d.forwarder, abi: forwarderAbi, functionName: 'nonces', args: [signer.address] });
  const value = opts.value ?? 0n;
  const gas = 1_500_000n;
  const signature = await signer.signTypedData({
    domain: { name: 'ClashyForwarder', version: '1', chainId: d.chainId, verifyingContract: d.forwarder }, types: FORWARD_TYPES, primaryType: 'ForwardRequest',
    message: { from: signer.address, to, value, gas, nonce, deadline, data },
  } as TypedDataDefinition);
  const req = { from: signer.address, to, value: value.toString(), gas: gas.toString(), deadline, data, signature };
  const { hash } = await post<{ hash: string }>('/relay', { req, permit }, (await signer.authToken?.()) ?? null);
  return hash;
}

/** Whether the relay blocks money moves from where this player is (the US geofence), and the country it saw. */
export async function readGeo(): Promise<Region> {
  const r = await fetch(`${NET.sponsor}/geo`);
  if (!r.ok) throw new Error(`the relay answered HTTP ${r.status}`);
  return (await r.json()) as Region;
}

/** The Entropy roll fee (wei) the relay pays with a join or a Royale roll. */
export const rollFee = async () => BigInt((await getInfo()).rollFee);

/** Withdraw: sends `amount` USDC to any Base address with an EIP-3009 authorization the player signs; the relay pays gas. */
export async function sendUsdc(signer: WalletSigner, to: Address, amount: number): Promise<string> {
  const d = await getInfo();
  checkPlayAccess(d.chainId, REAL_MONEY, 'usdc', 'transfer');
  const value = BigInt(Math.round(amount * USDC));
  if (value <= 0n) throw new Error('Enter an amount above 0');
  if (same(to, signer.address)) throw new Error('That is your own wallet');
  if (signer.sendCalls) return signer.sendCalls([{ to: d.usdc, data: encodeFunctionData({ abi: erc20, functionName: 'transfer', args: [getAddress(to), value] }) }]);
  const nonce = keccak256(toHex(`${signer.address}:${to}:${value}:${Date.now()}:${Math.random()}`));
  const validBefore = BigInt(Math.floor(Date.now() / 1000) + 600);
  const sig = await signer.signTypedData({
    domain: { name: 'USD Coin', version: '2', chainId: d.chainId, verifyingContract: d.usdc },
    types: { TransferWithAuthorization: [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }] },
    primaryType: 'TransferWithAuthorization', message: { from: signer.address, to: getAddress(to), value, validAfter: 0n, validBefore, nonce },
  } as TypedDataDefinition);
  const { v, r, s } = parseSignature(sig);
  const { hash } = await post<{ hash: string }>('/usdc-transfer', { from: signer.address, to, value: value.toString(), validAfter: '0', validBefore: validBefore.toString(), nonce, v: Number(v), r, s });
  return hash;
}

/** Local fork only: 100 test USDC from the relay's faucet (moved from a real USDC holder on the fork). */
export const faucetUsdc = async (owner: Address, signer?: { authToken?: () => Promise<string | null> } | null) =>
  post<{ usdc: number }>('/faucet', { owner }, (await signer?.authToken?.()) ?? null);

// ------------------------------------------------------------------ prices (Pyth Pro on Base, via the relay)
export type Marks = Record<string, { symbol: string; price: number; ts: number }>;
/** Latest signed Pyth Pro prices posted on Base mainnet, per Pyth Pro feed id (the relay's tape). */
export async function readMarks(): Promise<Marks> {
  const r = await fetch(`${NET.sponsor}/mkt/pyth/marks`);
  if (!r.ok) throw new Error(`Pyth prices: the relay answered HTTP ${r.status}`);
  const j = (await r.json()) as { marks?: Marks };
  return j.marks ?? {};
}
/** A coin's latest price (USD), or null when the tape has none fresher than a minute. */
export async function priceOf(coin: number): Promise<number | null> {
  const m = (await readMarks())[String(COIN_FEEDS[coin])];
  return m && Date.now() - m.ts < 60_000 ? m.price : null;
}
export const basePriceOf = priceOf;
/** The newest signed Pyth Pro update for a coin, for moves the player sends with a price (start a Royale, squad trades). */
export async function priceUpdate(coin: number): Promise<Hex> {
  const r = await fetch(`${NET.sponsor}/pyth/update?feed=${COIN_FEEDS[coin]}`);
  const j = (await r.json().catch(() => ({}))) as { update?: Hex; error?: string };
  if (!r.ok || !j.update) throw new Error(j.error ?? `No signed price for ${COIN_SYMBOLS[coin]} right now`);
  return j.update;
}

/** Live P&L in basis points, same rule as ClashyArena (knockout floor at -100%). */
export function pnlBps(entry: number, price: number, side: number, lev: number) {
  if (!entry) return 0;
  const move = ((price - entry) * 10_000) / entry;
  return Math.max(-10_000, (side === 2 ? -move : move) * lev);
}

export const random32 = (): Hex => toHex(crypto.getRandomValues(new Uint8Array(32)));
/** The sealed-pick hash ClashyArena checks: keccak(arena, chain id, duel, player, coin, side, leverage, salt). */
export async function pickHash(id: bigint, player: Address, coin: number, side: number, lev: number, salt: Hex): Promise<Hex> {
  const d = await getInfo();
  return keccak256(encodeAbiParameters(
    [{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'address' }, { type: 'uint8' }, { type: 'uint8' }, { type: 'uint16' }, { type: 'bytes32' }],
    [d.arena, BigInt(d.chainId), id, player, coin, side, lev, salt],
  ));
}

// ------------------------------------------------------------------ duels
export const DUEL_STATUS = ['Open', 'Matched', 'Coin rolled', 'Live', 'Finished', 'Settled', 'Cancelled'] as const;
export type DuelView = {
  /** The duel id as a string (the key screens store and compare). */
  key: string; id: bigint; mode: number;
  creator: Address; joiner: Address; stake: number; status: number; coin: number; coins: [number, number];
  lenSecs: number; expiresAt: number; side: number[]; lev: number[]; picksCommitted: number; picksRevealed: number;
  vrfPending: boolean; entryPrice: number; exitPrice: number; entryPrices: [number, number]; exitPrices: [number, number];
  startTs: number; endTs: number; pnlBps: number[]; ko: number; winner: number; matchedAt: number; armedAt: number; poolMask: number; duelLev: number;
  /** Always false on Base (kept so screens written for the Solana rollup keep compiling). */
  onEr: false;
};
type RawDuel = {
  creator: Address; joiner: Address; stake: bigint; poolMask: number; mode: number; status: number; lenSecs: number; expiresAt: number; matchedAt: number;
  armedAt: number; startTs: number; endTs: number; picksCommitted: number; picksRevealed: number; vrfPending: boolean; winner: number; ko: number; duelLev: number;
  coin: readonly number[]; side: readonly number[]; lev: readonly number[]; entryPrice: readonly bigint[]; exitPrice: readonly bigint[]; pnlBps: readonly bigint[]; koAt: readonly bigint[];
};
export function toDuelView(id: bigint, x: RawDuel): DuelView {
  const now = Date.now() / 1000;
  const bell = x.startTs + x.lenSecs;
  // the app's "finished" step: knocked out or past the bell, waiting for the keeper's settle transaction
  const finished = x.status === 3 && (x.koAt[0]! > 0n || x.koAt[1]! > 0n || now >= bell);
  const winner = x.status === 5 && x.winner === 0 ? 3 : x.winner;
  const px = (v: bigint) => Number(v) / 1e6;
  return {
    key: id.toString(), id, mode: x.mode, creator: x.creator, joiner: x.joiner, stake: Number(x.stake), status: finished ? 4 : x.status,
    coin: x.coin[0]!, coins: [x.coin[0]!, x.coin[1]!], lenSecs: x.lenSecs, expiresAt: Number(x.expiresAt), side: [...x.side], lev: [...x.lev],
    picksCommitted: x.picksCommitted, picksRevealed: x.picksRevealed, vrfPending: x.vrfPending,
    entryPrice: px(x.entryPrice[0]!), exitPrice: px(x.exitPrice[0]!), entryPrices: [px(x.entryPrice[0]!), px(x.entryPrice[1]!)], exitPrices: [px(x.exitPrice[0]!), px(x.exitPrice[1]!)],
    startTs: Number(x.startTs), endTs: Number(x.endTs), pnlBps: x.pnlBps.map(Number), ko: x.ko, winner, matchedAt: Number(x.matchedAt), armedAt: Number(x.armedAt),
    poolMask: x.poolMask, duelLev: x.duelLev, onEr: false,
  };
}
export async function readDuel(id: bigint | string): Promise<DuelView | null> {
  const n = BigInt(id);
  if (n >= BigInt(await read('arena', 'duelCount'))) return null;
  return toDuelView(n, (await read('arena', 'duel', [n])) as RawDuel);
}
/** Every duel (newest last); fine at fork scale, an indexer replaces it on mainnet. */
export async function allDuels(max = 400): Promise<DuelView[]> {
  const n = Number(await read('arena', 'duelCount'));
  const ids = Array.from({ length: Math.min(n, max) }, (_, i) => BigInt(n - Math.min(n, max) + i));
  const rows = await readMany(ids.map((id) => ({ k: 'arena' as const, fn: 'duel', args: [id] })));
  return rows.map((r, i) => toDuelView(ids[i]!, r as RawDuel));
}
/** Open duels on the challenge board, newest first. */
export async function openDuels(): Promise<DuelView[]> {
  const now = Date.now() / 1000;
  return (await allDuels()).filter((d) => d.status === 0 && d.expiresAt > now).sort((a, b) => Number(b.id - a.id));
}

// ------------------------------------------------------------------ Royale
/** Royale steps as the screens number them (ClashyRoyale's OPEN 0, LIVE 3, FINISHED 4, SETTLED 5, CANCELLED 6). */
export const TOUR_STATUS = ['Lobby', 'Live', 'Finished', 'Settled', 'Cancelled'] as const;
const TOUR_STEP: Record<number, number> = { 0: 0, 3: 1, 4: 2, 5: 3, 6: 4 };
export type TourView = {
  key: string; id: bigint; creator: Address; entry: number; coin: number; maxPlayers: number; count: number; poolMask: number;
  players: Address[]; lives: number[]; calls: number[]; startLives: number; alive: number; round: number; maxRounds: number;
  roundSecs: number; roundPrice: number; roundStartedAt: number; createdAt: number; status: number; vrfPending: boolean; onEr: false;
};
export async function readTour(id: bigint | string): Promise<TourView | null> {
  const n = BigInt(id);
  if (n >= BigInt(await read('royale', 'tourCount'))) return null;
  const t = await read('royale', 'tour', [n]);
  return {
    key: n.toString(), id: n, creator: t.creator, entry: Number(t.entry), coin: t.coin, maxPlayers: t.maxPlayers, count: t.count, poolMask: t.poolMask,
    players: [...t.players], lives: [...t.lives], calls: [...t.calls], startLives: t.startLives, alive: t.alive, round: t.round, maxRounds: t.maxRounds,
    roundSecs: t.roundSecs, roundPrice: Number(t.roundPrice) / 1e6, roundStartedAt: Number(t.roundStartedAt), createdAt: Number(t.createdAt), status: TOUR_STEP[t.status] ?? t.status, vrfPending: t.vrfPending, onEr: false,
  };
}
export async function allTours(max = 200): Promise<TourView[]> {
  const n = Number(await read('royale', 'tourCount'));
  const out: TourView[] = [];
  for (let i = Math.max(0, n - max); i < n; i++) { const t = await readTour(BigInt(i)); if (t) out.push(t); }
  return out;
}

// ------------------------------------------------------------------ players
export type PlayerRecord = { rating: number; rp: number; wins: number; losses: number; streak: number; bestStreak: number; clan: number };
/** A player's on-chain record (Elo, rank points, wins, losses, streaks), or null before their first profile or game. */
export async function readPlayer(owner: Address): Promise<PlayerRecord | null> {
  const p = await read('profiles', 'players', [owner]);
  const [exists, rating, rp, wins, losses, streak, bestStreak, clan] = p as [boolean, number, number, number, number, number, number, number];
  return exists ? { rating, rp, wins, losses, streak, bestStreak, clan } : null;
}

/** Squad names are stored as bytes24, zero-padded UTF-8. */
export const clanName = (b: Hex | string) => {
  const hex = (b.startsWith('0x') ? b.slice(2) : b).replace(/(00)+$/, '');
  try { return decodeURIComponent(hex.replace(/(..)/g, '%$1')); } catch { return hex; }
};
export const handleText = clanName;

export const short = (s: string) => `${s.slice(0, 6)}…${s.slice(-4)}`;
/** Where a transaction can be looked up: Basescan on mainnet; the local fork has no public explorer. */
export const txUrl = (hash: string) => (IS_MAINNET ? `https://basescan.org/tx/${hash}` : null);
export const addrUrl = (a: string) => (IS_MAINNET ? `https://basescan.org/address/${a}` : null);

/** The first `eventName` a Clashy contract emitted in this transaction (e.g. the new duel's DuelOpened). */
export async function eventFrom(hash: string, k: ContractKey, eventName: string): Promise<Record<string, any>> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const c = await chainClient();
  const r = await c.waitForTransactionReceipt({ hash: hash as Hex });
  const { parseEventLogs } = await import('viem');
  const ev = parseEventLogs({ abi: ABI[k] as Abi, logs: r.logs, eventName: eventName as never }) as unknown as { args: Record<string, unknown> }[];
  if (!ev[0]) throw new Error(`${eventName} not found in ${hash}`);
  return ev[0].args;
}
