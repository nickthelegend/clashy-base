// The trade desk: every practice game takes a real trade on Base in the background (Nov 27), a perp first (Nov 29).
//
// When a round starts the app sends the game's call as legs ({ sym, side }); the desk opens a real position for each
// leg, sized by the stake, and closes it when the round ends:
//   - long or short on a market Veranta (formerly Avantis) lists  -> a Veranta perp, opened with the transaction
//     Veranta's own tx-builder API returns (https://tx-builder.veranta.xyz), collateral = the stake, leverage just
//     enough to clear the pair's minimum position. Stocks too (NVDA, AAPL...): Veranta's stock perps, while open;
//   - long on a Coinbase tokenized stock (B20) while Veranta's stock perp is closed (outside US hours)
//                                                                  -> the stock itself, bought with USDC through
//     Uniswap v3 SwapRouter02 and sold back at the bell. The leg's note says why it isn't a perp.
//   - side `follow` (a game whose call has no direction)          -> the side the market took over the last minute of
//     signed Pyth Pro prices on Base (the relay's tape): a long if it rose, a short if it fell. The note says which.
// Prediction markets (Limitless) are not used: their questions run for hours or days, so none settles with a round.
//
// Veranta fills a market order in a second step: its operator calls executeMarketOrder with a signed Pyth Pro price.
// On Base mainnet the operator does that by itself. A fork has no operator, so on the fork the desk sends that same
// call from the operator's address (impersonated; fork only), carrying a real signed Pyth Pro update that Veranta's
// keepers posted on Base seconds earlier (the relay's tape). Veranta's contracts check the signature and price
// exactly as they do on mainnet. Nothing is filled in: a leg with no venue, a closed market or no fresh signed price
// is refused with the reason, and the app shows it as "Setup required".
//
// The desk trades from its own wallet:
//   - fork (chain 31337): a generated key in .fork/desk-key.json, given test USDC by setting its balance;
//   - Base mainnet (chain 8453): CLASHY_DESK_KEY, funded by `golive.ts deploy` from the one funding wallet, and switched
//     on only by CLASHY_DESK_LIVE=1 (Nick's go). Veranta's own operator fills the orders; the desk waits for the fill.
//     Every round is capped at CLASHY_DESK_USD (default $10) and every UTC day at CLASHY_DESK_DAILY_USD (default $100 of
//     stake opened), so practice play can never drain the desk;
//   - the mainnet dry run (chain 8453 on a local fork, rehearse.ts) takes the mainnet path, except that nobody fills
//     Veranta orders on a fork, so there the desk sends the operator's fill itself, as on the fork.
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createWalletClient, encodeAbiParameters, encodeFunctionData, formatUnits, http, keccak256, maxUint256, pad, parseAbi, parseEventLogs, toHex, type Address, type Chain, type Hex, type PublicClient } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { ADDR, STOCKS } from './config.ts';
import { newest, firstAfter, tapeTime } from './tape.ts';
import { attributed } from './attribution.ts';
import { gamePairSymbol } from '../../../app/src/games/pools.ts';

export type Side = 'long' | 'short';
export type Leg = { sym: string; side: Side | 'follow' };
export type OpenLeg = {
  sym: string; side: Side; venue: 'veranta' | 'uniswap';
  /** USDC put in (the stake's share for this leg) */
  usd: number;
  /** Veranta: the collateral left after its opening fee */
  collateral?: number;
  /** what was bought: the pair, or the stock token */
  market: string;
  lev?: number; pairIndex?: number; tradeIndex?: number; token?: Address; fee?: number; units?: string;
  entry: number;
  /** how the desk chose this leg: the followed move, or why a stock long isn't a perp */
  note?: string;
  openTx: Hex; fillTx?: Hex;
  closeTx?: Hex; closeFillTx?: Hex; exit?: number; payout?: number; pnl?: number;
  error?: string;
};
export type DeskRun = { id: string; game: string; at: number; legs: (OpenLeg | (Leg & { setup: string }))[]; closedAt?: number };

const VERANTA = 'https://tx-builder.veranta.xyz';
/** Veranta's contracts on Base (GET /addresses). */
export const VRT = {
  router: '0x44914408af82bC9983bbb330e3578E1105e11d4e' as Address,
  storage: '0x8a311D7048c35985aa31C131B9A13e03a5f7422d' as Address,
  /** an operator address seen sending executeMarketOrder on Base mainnet (Nov 27 2026); impersonated on the fork only */
  operator: '0x47811ea3eba7fc33550ec370bcfdc661b586cd4d' as Address,
};
export const QUOTER_V2 = '0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a' as Address;
export const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function approve(address,uint256) returns (bool)', 'function allowance(address,address) view returns (uint256)', 'event Transfer(address indexed from, address indexed to, uint256 value)']);
/** Topic of the router's event for a new market order (trader indexed; data words: pair index, open flag, order id, …). */
export const ORDER_TOPIC = '0xdf4eefe414d2dc9d6c031eb82661052d92b0a4f41e6b8a291d45045a000b90a3';
export const vrtAbi = parseAbi([
  'function executeMarketOrder(uint256 orderId, bytes[] priceUpdateData, uint8 kind, (int256 a, uint256 b, int256 c, bool d, int256 e, bool f, int256 g) x) payable',
  'function openTrades(address trader, uint256 pairIndex, uint256 index) view returns (address trader, uint256 pairIndex, uint256 index, uint256 collateral, uint256 openedAt, uint256 openPrice, bool buy, uint256 leverage, uint256 tp, uint256 sl, uint256 timestamp)',
  'function firstEmptyTradeIndex(address trader, uint256 pairIndex) view returns (uint256)',
  'function openTradesCount(address trader, uint256 pairIndex) view returns (uint256)',
]);
/** The operator's kind and settings arguments, as Veranta's operator sends them on Base mainnet (decoded Nov 27). */
export const FILL_KIND = 1;
export const FILL_X = { a: 100_000_000n, b: 0n, c: 0n, d: true, e: 0n, f: false, g: 0n } as const;
export const routerAbi = parseAbi(['struct P { address tokenIn; address tokenOut; uint24 fee; address recipient; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }', 'function exactInputSingle(P params) payable returns (uint256)']);
export const quoterAbi = parseAbi(['struct Q { address tokenIn; address tokenOut; uint256 amountIn; uint24 fee; uint160 sqrtPriceLimitX96; }', 'function quoteExactInputSingle(Q params) returns (uint256 amountOut, uint160, uint32, uint256)']);

export class DeskRefused extends Error { status = 400; }

export type Pair = { index: number; from: string; to: string; symbol: string; isPairListed: boolean; closeOnly: boolean; pairMinLevPosUSDC: number; leverages: { minLeverage: number; maxLeverage: number }; lazerFeed?: { feedId: number }; feed?: { attributes?: { assetType?: string } }; schedule?: { isOpen: boolean } };

/** Resolve the same aliases and FX crosses the app's runtime catalog displays. */
export function pairForSymbol(pairs: Pair[], sym: string) {
  return pairs.find((p) => p.isPairListed && !p.closeOnly && p.lazerFeed && (p.to === 'USD' || p.feed?.attributes?.assetType === 'fx') && !/_UPSIDE/i.test(p.from) && gamePairSymbol(p) === sym.toUpperCase());
}

export async function vget<T>(path: string): Promise<T> {
  let r: Response;
  try { r = await fetch(`${VERANTA}${path}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) }); } catch { throw new DeskRefused("Can't reach Veranta's API"); }
  const j = (await r.json().catch(() => null)) as { ok?: boolean; data?: T; error?: { message?: string } } | null;
  if (!r.ok || !j?.ok || !j.data) throw new DeskRefused(`Veranta's API: ${j?.error?.message ?? `HTTP ${r.status}`}`);
  return j.data;
}

const isLocal = (rpc: string) => /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(rpc);
/** Mainnet limits (env, USD): the most one round puts in, and the most the desk opens in a UTC day. */
export function deskLimits() {
  const round = Number(process.env.CLASHY_DESK_USD ?? 10);
  const day = Number(process.env.CLASHY_DESK_DAILY_USD ?? 100);
  if (![round, day].every((v) => Number.isFinite(v) && v >= 0.01 && Number.isSafeInteger(Math.round(v * 100)))) {
    throw new DeskRefused('Setup required: CLASHY_DESK_USD and CLASHY_DESK_DAILY_USD must be finite positive dollar limits of at least one cent');
  }
  return { round, day };
}

export function usesForkOperator(chainId: number, rpc: string, rehearsal = false) {
  return chainId === 31337 || (chainId === 8453 && rehearsal && isLocal(rpc));
}

export function createDesk(o: { pub: PublicClient; chain: Chain; rpc: string; isFork: boolean; rehearsal?: boolean; unsigned?: boolean; keyPath: string; logPath: string; log: (s: string) => void }) {
  const { pub, chain, rpc, isFork, log } = o;
  /** Who sends Veranta's fill: the desk itself where no operator runs (the fork, and the dry run's local mainnet fork). */
  const playOperator = usesForkOperator(chain.id, rpc, o.rehearsal);
  const live = isFork || process.env.CLASHY_DESK_LIVE === '1';
  let account: ReturnType<typeof privateKeyToAccount> | null = null;
  if (o.unsigned) { /* Read-only planner: never load or generate a signing key. */ } else if (isFork) {
    if (!existsSync(o.keyPath)) { mkdirSync(dirname(o.keyPath), { recursive: true }); writeFileSync(o.keyPath, JSON.stringify({ desk: generatePrivateKey() }), { mode: 0o600 }); }
    account = privateKeyToAccount((JSON.parse(readFileSync(o.keyPath, 'utf8')) as { desk: Hex }).desk);
  } else if (process.env.CLASHY_DESK_KEY) {
    account = privateKeyToAccount(process.env.CLASHY_DESK_KEY as Hex);
  }
  // every desk transaction carries Clashy's Base Builder Code (ERC-8021) when CLASHY_BUILDER_CODE is set
  const wallet = account ? attributed(createWalletClient({ account, chain, transport: http(rpc) })) : null;
  const runs = new Map<string, DeskRun>();
  if (existsSync(o.logPath)) for (const l of readFileSync(o.logPath, 'utf8').split('\n')) { try { const r = JSON.parse(l) as DeskRun; runs.set(r.id, r); } catch { /* skip */ } }
  const save = (r: DeskRun) => { runs.set(r.id, r); mkdirSync(dirname(o.logPath), { recursive: true }); appendFileSync(o.logPath, JSON.stringify(r) + '\n'); };

  let q: Promise<unknown> = Promise.resolve();
  const serial = <T,>(f: () => Promise<T>): Promise<T> => { const p = q.then(f, f); q = p.catch(() => undefined); return p; };

  let pairs: { at: number; p: Promise<Pair[]> } | null = null;
  const loadPairs = () => {
    if (!pairs || Date.now() - pairs.at > 10 * 60_000) { pairs = { at: Date.now(), p: vget<Pair[]>('/v2/pairs') }; pairs.p.catch(() => { pairs = null; }); }
    return pairs.p;
  };

  const ready = (): string | null => {
    if (!wallet) return isFork ? 'Setup required: the desk wallet did not load' : 'Setup required: background trades on Base mainnet need the desk wallet (CLASHY_DESK_KEY)';
    if (!live) return "Setup required: background trades on Base mainnet are off until CLASHY_DESK_LIVE=1 (Nick's go)";
    return null;
  };

  /** Stake opened per UTC day (mainnet cap), rebuilt from the run log. */
  const dayKey = (t: number) => new Date(t).toISOString().slice(0, 10);
  const spentToday = () => { const k = dayKey(Date.now()); let n = 0; for (const r of runs.values()) if (dayKey(r.at) === k) for (const l of r.legs) if (!('setup' in l)) n += l.usd; return n; };

  /** Fork: gas and test USDC for the desk. Every chain: the two approvals, sent once. Mainnet: checks it can pay. */
  let funded: Promise<void> | null = null;
  const fund = () => (funded ??= (async () => {
    const me = account!.address;
    if (!isFork) {
      await canPay(1);
      await approvals(me);
      log(`desk ${me.slice(0, 8)} approved Veranta and Uniswap on Base`);
      return;
    }
    await pub.request({ method: 'anvil_setBalance' as never, params: [me, '0x8AC7230489E80000'] as never }); // 10 ETH, fork only
    const bal = await pub.readContract({ address: ADDR.usdc, abi: erc20, functionName: 'balanceOf', args: [me] });
    if (bal < 1_000_000_000n) {
      // FiatToken keeps balances in mapping slot 9; setting it is the fork's faucet for the desk (fork only)
      const slot = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [me, 9n]));
      await pub.request({ method: 'anvil_setStorageAt' as never, params: [ADDR.usdc, slot, pad(toHex(10_000_000_000n))] as never });
    }
    await approvals(me);
    log(`desk ${me.slice(0, 8)} funded on the fork`);
  })().catch((e) => { funded = null; throw e; }));
  /** Mainnet, before every round: gas plus Veranta's execution fee, and the round's USDC. */
  const canPay = async (usd: number) => {
    const me = account!.address;
    const [eth, usdc] = await Promise.all([pub.getBalance({ address: me }), pub.readContract({ address: ADDR.usdc, abi: erc20, functionName: 'balanceOf', args: [me] })]);
    if (eth < 20_000_000_000_000n) throw new DeskRefused(`The desk wallet ${me} has ${formatUnits(eth, 18)} ETH: it needs gas and Veranta's execution fee (top it up)`);
    if (usdc < BigInt(Math.ceil(usd * 1e6))) throw new DeskRefused(`The desk wallet ${me} has ${formatUnits(usdc, 6)} USDC, under this round's $${usd}: top it up`);
  };
  const approvals = async (me: Address) => {
    for (const spender of [VRT.storage, ADDR.swapRouter02]) {
      const a = await pub.readContract({ address: ADDR.usdc, abi: erc20, functionName: 'allowance', args: [me, spender] });
      if (a < 10n ** 30n) await wait(await wallet!.writeContract({ address: ADDR.usdc, abi: erc20, functionName: 'approve', args: [spender, maxUint256] }));
    }
  };

  const wait = async (hash: Hex) => {
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 60_000 });
    if (r.status !== 'success') throw new DeskRefused(`Transaction ${hash} reverted`);
    return r;
  };
  const usdcIn = (logs: { address: Address; topics: Hex[]; data: Hex }[]) => {
    const ev = parseEventLogs({ abi: erc20, logs: logs as never, eventName: 'Transfer' }) as unknown as { address: Address; args: { to: Address; value: bigint } }[];
    return ev.filter((e) => e.address.toLowerCase() === ADDR.usdc.toLowerCase() && e.args.to.toLowerCase() === account!.address.toLowerCase()).reduce((a, e) => a + e.args.value, 0n);
  };

  /**
   * The signed Pyth Pro update Veranta fills with: the newest one on the tape holding the pair's feed, under 10 s old.
   * The updates other apps post on Base pause at times, so this waits up to 20 s for one (as Veranta's operator waits
   * for a price), then refuses.
   */
  const freshUpdate = async (feedId: number, sym: string) => {
    for (let waited = 0; ; waited += 500) {
      const u = newest(feedId);
      const age = u ? tapeTime() - u.tsMicros / 1000 : Infinity;
      if (u && age >= 0 && age <= 10_000) return { update: u.update, price: u.prices.get(feedId)! };
      if (waited >= 20_000) throw new DeskRefused(`No signed ${sym} price on Base in the last 10 s (waited 20 s), so Veranta can't fill`);
      await new Promise((r) => setTimeout(r, 500));
    }
  };

  /**
   * Mainnet: Veranta's operator fills the order by itself. Waits up to 45 s for `done()` (the position opened or
   * closed), then finds the operator's executeMarketOrder transaction for this order id in the blocks since `from`.
   */
  const awaitOperator = async (orderId: bigint, from: bigint, done: () => Promise<boolean>): Promise<Hex | undefined> => {
    for (let t = 0; !(await done()); t += 1000) {
      if (t >= 45_000) throw new DeskRefused(`Veranta's operator has not filled order ${orderId} after 45 s`);
      await new Promise((r) => setTimeout(r, 1000));
    }
    const id = orderId.toString(16).padStart(64, '0');
    const head = await pub.getBlockNumber();
    for (let b = from; b <= head; b++) {
      const blk = await pub.getBlock({ blockNumber: b, includeTransactions: true });
      const tx = blk.transactions.find((x) => x.to?.toLowerCase() === VRT.router.toLowerCase() && x.input.startsWith('0x') && x.input.slice(10, 74) === id);
      if (tx) return tx.hash;
    }
    return undefined; // filled (the position shows it), but the fill transaction wasn't found in the scanned blocks
  };

  /** Sends Veranta's fill for a pending order (the operator's own call; impersonated, local forks only). */
  const fillOrder = async (orderId: bigint, update: Hex): Promise<Hex> => {
    const data = encodeFunctionData({ abi: vrtAbi, functionName: 'executeMarketOrder', args: [orderId, [update], FILL_KIND, FILL_X] });
    await pub.request({ method: 'anvil_impersonateAccount' as never, params: [VRT.operator] as never });
    await pub.request({ method: 'anvil_setBalance' as never, params: [VRT.operator, '0xDE0B6B3A7640000'] as never });
    try {
      await pub.call({ account: VRT.operator, to: VRT.router, data, value: 1n }).catch((e: Error & { shortMessage?: string }) => { throw new DeskRefused(`Veranta refused the fill: ${e.shortMessage ?? e.message}`); });
      const hash = await pub.request({ method: 'eth_sendTransaction' as never, params: [{ from: VRT.operator, to: VRT.router, data, value: '0x1', gas: '0x2DC6C0' }] as never }) as Hex;
      await wait(hash);
      return hash;
    } finally {
      await pub.request({ method: 'anvil_stopImpersonatingAccount' as never, params: [VRT.operator] as never });
    }
  };
  const orderIdOf = (logs: { address: Address; topics: Hex[]; data: Hex }[]) => {
    const e = logs.find((x) => x.address.toLowerCase() === VRT.router.toLowerCase() && x.topics[0] === ORDER_TOPIC);
    if (!e || e.data.length < 2 + 64 * 3) throw new DeskRefused("Veranta's router logged no order");
    return BigInt(`0x${e.data.slice(2 + 64 * 2, 2 + 64 * 3)}`);
  };

  const pairOf = async (sym: string) => {
    const p = pairForSymbol(await loadPairs(), sym);
    if (!p || !p.isPairListed) return { why: `Veranta doesn't list ${sym}` } as const;
    if (p.closeOnly) return { why: `Veranta's ${p.symbol} is close-only` } as const;
    if (p.schedule && !p.schedule.isOpen) return { why: `Veranta's ${p.symbol} market is closed right now` } as const;
    if (!p.lazerFeed) return { why: `Veranta's ${p.symbol} has no Pyth Pro feed` } as const;
    return { p } as const;
  };

  /** Where a leg trades, or why it can't. */
  /**
   * A `follow` leg's side: the market's move over the last minute of signed Pyth Pro prices on Base (newest update vs
   * the first one 45 to 90 s earlier). Up or flat is a long, down a short.
   */
  const follow = async (sym: string): Promise<{ side: Side; note: string } | { why: string }> => {
    const p = pairForSymbol(await loadPairs(), sym);
    if (!p?.lazerFeed) return { why: `No signed ${sym} price on Base to follow (Veranta doesn't list it)` };
    const now = newest(p.lazerFeed.feedId);
    if (!now || tapeTime() - now.tsMicros / 1000 > 15_000) return { why: `No fresh signed ${sym} price on Base to follow` };
    const t = now.tsMicros / 1e6;
    const then = firstAfter(p.lazerFeed.feedId, Math.floor(t - 90), Math.floor(t - 45));
    if (!then) return { why: `The tape has no ${sym} price from a minute ago yet, so there is no move to follow` };
    const a = then.prices.get(p.lazerFeed.feedId)!, b = now.prices.get(p.lazerFeed.feedId)!;
    const pct = ((b - a) / a) * 100;
    const secs = Math.round(t - then.tsMicros / 1e6);
    const side: Side = b >= a ? 'long' : 'short';
    return { side, note: `No direction in the call: ${sym} ${pct >= 0 ? 'rose' : 'fell'} ${Math.abs(pct).toFixed(3)}% in the last ${secs} s of signed Pyth prices, so a ${side}` };
  };

  const route = async (leg: { sym: string; side: Side }): Promise<{ venue: 'uniswap'; stock: (typeof STOCKS)[number]; note: string } | { venue: 'veranta'; pair: Pair } | { why: string }> => {
    const stock = STOCKS.find((s) => s.symbol === leg.sym);
    const r = await pairOf(leg.sym);
    if (!('why' in r)) return { venue: 'veranta', pair: r.p };
    if (stock && leg.side === 'long') return { venue: 'uniswap', stock, note: `${r.why}, so the desk bought the Coinbase stock token instead of a perp` };
    return { why: stock ? `${r.why}, and a stock can't be shorted on Uniswap` : r.why! };
  };

  /** The least collateral Veranta takes on a pair: its minimum position at the pair's max leverage, plus 2%. */
  const minCollateral = (p: Pair) => Math.ceil(((p.pairMinLevPosUSDC * 1.02) / p.leverages.maxLeverage) * 100) / 100;

  const openVeranta = async (leg: { sym: string; side: Side }, pair: Pair, usd: number): Promise<OpenLeg> => {
    const me = account!.address;
    const { price } = await freshUpdate(pair.lazerFeed!.feedId, leg.sym);
    const lev = Math.min(pair.leverages.maxLeverage, Math.max(pair.leverages.minLeverage, 2, Math.ceil((pair.pairMinLevPosUSDC * 1.02) / usd)));
    const tradeIndex = Number(await pub.readContract({ address: VRT.storage, abi: vrtAbi, functionName: 'firstEmptyTradeIndex', args: [me, BigInt(pair.index)] }));
    const tx = await vget<{ to: Address; data: Hex; value: string }>(`/v2/trade/open?pairIndex=${pair.index}&trader=${me}&side=${leg.side}&orderType=market&collateralUsdc=${usd}&leverage=${lev}&openPrice=${price}&slippagePercent=1&skipValidation=true`);
    if (tx.to.toLowerCase() !== VRT.router.toLowerCase()) throw new DeskRefused(`Veranta's API sent a transaction to ${tx.to}, not its router`);
    const openTx = await wallet!.sendTransaction({ to: tx.to, data: tx.data, value: BigInt(tx.value) });
    const rc = await wait(openTx);
    const orderId = orderIdOf(rc.logs as never);
    const isOpen = async () => (await pub.readContract({ address: VRT.storage, abi: vrtAbi, functionName: 'openTrades', args: [me, BigInt(pair.index), BigInt(tradeIndex)] }))[0].toLowerCase() === me.toLowerCase();
    const fillTx = playOperator ? await fillOrder(orderId, (await freshUpdate(pair.lazerFeed!.feedId, leg.sym)).update) : await awaitOperator(orderId, rc.blockNumber, isOpen);
    const t = await pub.readContract({ address: VRT.storage, abi: vrtAbi, functionName: 'openTrades', args: [me, BigInt(pair.index), BigInt(tradeIndex)] });
    if (t[0].toLowerCase() !== me.toLowerCase()) throw new DeskRefused(`Veranta filled order ${orderId} but no ${pair.symbol} position is open at index ${tradeIndex}`);
    return { sym: leg.sym, side: leg.side, venue: 'veranta', usd, collateral: Number(formatUnits(t[3], 6)), market: pair.symbol, lev: Number(t[7]) / 1e10, pairIndex: pair.index, tradeIndex, entry: Number(t[5]) / 1e10, openTx, fillTx };
  };

  const closeVeranta = async (l: OpenLeg) => {
    const me = account!.address;
    const t = await pub.readContract({ address: VRT.storage, abi: vrtAbi, functionName: 'openTrades', args: [me, BigInt(l.pairIndex!), BigInt(l.tradeIndex!)] });
    if (t[0].toLowerCase() !== me.toLowerCase()) throw new DeskRefused(`The ${l.market} position is no longer open (liquidated or closed)`);
    const pair = (await loadPairs()).find((x) => x.index === l.pairIndex)!;
    const { price } = await freshUpdate(pair.lazerFeed!.feedId, l.sym);
    const tx = await vget<{ to: Address; data: Hex; value: string }>(`/v2/trade/close?pairIndex=${l.pairIndex}&trader=${me}&tradeIndex=${l.tradeIndex}&collateralToCloseUsdc=${formatUnits(t[3], 6)}&expectedPrice=${price}&skipValidation=true`);
    if (tx.to.toLowerCase() !== VRT.router.toLowerCase()) throw new DeskRefused(`Veranta's API sent a transaction to ${tx.to}, not its router`);
    const before = await pub.readContract({ address: ADDR.usdc, abi: erc20, functionName: 'balanceOf', args: [me] });
    const closeTx = await wallet!.sendTransaction({ to: tx.to, data: tx.data, value: BigInt(tx.value) });
    const rc = await wait(closeTx);
    const orderId = orderIdOf(rc.logs as never);
    const isClosed = async () => (await pub.readContract({ address: VRT.storage, abi: vrtAbi, functionName: 'openTrades', args: [me, BigInt(l.pairIndex!), BigInt(l.tradeIndex!)] }))[0].toLowerCase() !== me.toLowerCase();
    const closeFillTx = playOperator ? await fillOrder(orderId, (await freshUpdate(pair.lazerFeed!.feedId, l.sym)).update) : await awaitOperator(orderId, rc.blockNumber, isClosed);
    // the payout: USDC Veranta paid the desk in its fill (or, when the fill tx wasn't found, the desk's balance change)
    const got = closeFillTx ? usdcIn((await pub.getTransactionReceipt({ hash: closeFillTx })).logs as never)
      : (await pub.readContract({ address: ADDR.usdc, abi: erc20, functionName: 'balanceOf', args: [me] })) - before;
    const payout = Number(formatUnits(got, 6));
    return { closeTx, closeFillTx, exit: price, payout, pnl: payout - l.usd };
  };

  const quote = async (tokenIn: Address, tokenOut: Address, amountIn: bigint, fee: number) => {
    const r = await pub.simulateContract({ address: QUOTER_V2, abi: quoterAbi, functionName: 'quoteExactInputSingle', args: [{ tokenIn, tokenOut, amountIn, fee, sqrtPriceLimitX96: 0n }] });
    return r.result[0];
  };
  const swap = async (tokenIn: Address, tokenOut: Address, amountIn: bigint, fee: number) => {
    const out = await quote(tokenIn, tokenOut, amountIn, fee);
    const hash = await wallet!.writeContract({ address: ADDR.swapRouter02, abi: routerAbi, functionName: 'exactInputSingle', args: [{ tokenIn, tokenOut, fee, recipient: account!.address, amountIn, amountOutMinimum: (out * 99n) / 100n, sqrtPriceLimitX96: 0n }] });
    const r = await wait(hash);
    const ev = parseEventLogs({ abi: erc20, logs: r.logs as never, eventName: 'Transfer' }) as unknown as { address: Address; args: { to: Address; value: bigint } }[];
    const got = ev.filter((e) => e.address.toLowerCase() === tokenOut.toLowerCase() && e.args.to.toLowerCase() === account!.address.toLowerCase()).reduce((a, e) => a + e.args.value, 0n);
    return { hash, got };
  };

  const openStock = async (leg: Leg, s: (typeof STOCKS)[number], usd: number): Promise<OpenLeg> => {
    const amountIn = BigInt(Math.round(usd * 1e6));
    const { hash, got } = await swap(ADDR.usdc, s.token, amountIn, s.fee);
    if (got === 0n) throw new DeskRefused(`Uniswap returned no ${s.symbol}c`);
    return { sym: leg.sym, side: 'long', venue: 'uniswap', usd, market: `${s.symbol}c (Uniswap v3, ${s.fee / 1e4}% pool)`, token: s.token, fee: s.fee, units: got.toString(), entry: usd / Number(formatUnits(got, 8)), openTx: hash };
  };
  const closeStock = async (l: OpenLeg) => {
    const units = BigInt(l.units!);
    if (await pub.readContract({ address: l.token!, abi: erc20, functionName: 'allowance', args: [account!.address, ADDR.swapRouter02] }) < units) {
      await wait(await wallet!.writeContract({ address: l.token!, abi: erc20, functionName: 'approve', args: [ADDR.swapRouter02, maxUint256] }));
    }
    const { hash, got } = await swap(l.token!, ADDR.usdc, units, l.fee!);
    const payout = Number(formatUnits(got, 6));
    return { closeTx: hash, exit: payout / Number(formatUnits(units, 8)), payout, pnl: payout - l.usd };
  };

  async function plan(legs: Leg[], usd: number, remainingCents = Math.floor(deskLimits().round * 100)) {
      // follow legs take the market's last minute; then every leg is routed (a perp first)
      const sided = await Promise.all(legs.map(async (leg) => (leg.side === 'follow' ? follow(leg.sym).catch((e: Error) => ({ why: e.message })) : { side: leg.side, note: undefined })));
      const routed = await Promise.all(legs.map((leg, i) => { const s = sided[i]!; return 'why' in s ? Promise.resolve(s) : route({ sym: leg.sym, side: s.side }).catch((e: Error) => ({ why: e.message })); }));
      const live = routed.filter((r) => !('why' in r)).length;
      // the stake is split across the legs that can trade
      const each = live ? Math.floor((usd / live) * 100) / 100 : 0;
      // Veranta's smallest position is pairMinLevPosUSDC (about $100) at up to the pair's max leverage, so a leg is
      // raised to that pair's minimum collateral (VVV at 10x: $10.20; a stock at 5x: $20.40). On mainnet the round cap
      // still holds: a stock long too small for its perp buys the B20 stock instead; anything else is refused.
      const sizes: number[] = [];
      for (const [i, leg] of legs.entries()) {
        const side = sided[i]!;
        const route = routed[i]!;
        if ('why' in route) continue;
        const share = Math.min(Math.round(each * 100), remainingCents);
        let cents = share;
        if (route.venue === 'veranta') {
          const minimum = Math.round(minCollateral(route.pair) * 100);
          if (minimum <= remainingCents) {
            cents = Math.max(share, minimum);
          } else {
            const why = `Veranta's ${route.pair.symbol} needs $${(minimum / 100).toFixed(2)}, over the remaining desk budget of $${(remainingCents / 100).toFixed(2)}`;
            const stock = STOCKS.find((x) => x.symbol === leg.sym);
            if (!share || !stock || 'why' in side || side.side !== 'long') {
              routed[i] = { why };
              continue;
            }
            routed[i] = { venue: 'uniswap', stock, note: `${why}, so the desk bought the Coinbase stock token instead of a perp` };
          }
        }
        if (!cents) {
          routed[i] = { why: 'No collateral left in the desk budget for this leg' };
          continue;
        }
        sizes[i] = cents / 100;
        remainingCents -= cents;
      }
      const total = sizes.reduce((sum, n) => sum + Math.round(n * 100), 0) / 100;
      return { sided, routed, sizes, total };
  }

  /** Opens every leg of a round. Legs that can't trade carry the reason; the others carry their transactions. */
  async function open(b: { run?: string; game?: string; legs?: Leg[]; usd?: number }): Promise<DeskRun> {
    const why = ready();
    if (why) throw new DeskRefused(why);
    const id = String(b.run ?? '');
    if (!/^[\w-]{4,80}$/.test(id)) throw new DeskRefused('run must be the practice run id');
    const legs = (b.legs ?? []).slice(0, 8);
    if (!legs.length) throw new DeskRefused('legs: at least one { sym, side }');
    for (const l of legs) if (typeof l?.sym !== 'string' || !/^[A-Za-z0-9.]{1,16}$/.test(l.sym) || (l.side !== 'long' && l.side !== 'short' && l.side !== 'follow')) throw new DeskRefused('each leg is { sym, side: long | short | follow }');
    const asked = Number(b.usd);
    if (!Number.isFinite(asked) || asked < 1 || asked > 1000) throw new DeskRefused('usd must be between 1 and 1000');
    // practice stakes are play money; on mainnet the desk's real stake per round is capped
    const usd = isFork ? asked : Math.min(asked, deskLimits().round);
    return serial(async () => {
      if (runs.has(id)) throw new DeskRefused('That run already traded');
      let budgetCents = Infinity;
      if (!isFork) {
        const { round, day } = deskLimits();
        const leftCents = Math.floor(day * 100 + 1e-9) - Math.round(spentToday() * 100);
        budgetCents = Math.min(Math.floor(round * 100 + 1e-9), leftCents);
        if (leftCents < Math.round(usd * 100)) throw new DeskRefused(`Today's background-trade budget is used up ($${deskLimits().day} a day); trades resume at 00:00 UTC`);
      }
      await fund();
      const run: DeskRun = { id, game: String(b.game ?? '').slice(0, 40), at: Date.now(), legs: [] };
      const { sided, routed, sizes, total } = await plan(legs, usd, budgetCents);
      if (!isFork && total > 0) await canPay(total);
      for (const [i, leg] of legs.entries()) {
        const r = routed[i]!, s = sided[i]!;
        if ('why' in r) { run.legs.push({ sym: leg.sym, side: 'why' in s ? leg.side : s.side, setup: r.why }); continue; }
        const sidedLeg = { sym: leg.sym, side: (s as { side: Side }).side };
        const note = [(s as { note?: string }).note, r.venue === 'uniswap' ? r.note : undefined].filter(Boolean).join('. ') || undefined;
        try {
          const o = r.venue === 'uniswap' ? await openStock(sidedLeg, r.stock, sizes[i]!) : await openVeranta(sidedLeg, r.pair, sizes[i]!);
          run.legs.push(note ? { ...o, note } : o);
        } catch (e) { run.legs.push({ ...sidedLeg, setup: (e as Error).message }); }
      }
      save(run);
      log(`desk open ${id} ${run.legs.map((l) => ('setup' in l ? `${l.sym} ${l.side}: ${l.setup}` : `${l.side} ${l.market} ${l.openTx.slice(0, 10)}`)).join(' · ')}`);
      return run;
    });
  }

  /** Closes a round's open legs at the bell. */
  async function close(b: { run?: string }): Promise<DeskRun> {
    const why = ready();
    if (why) throw new DeskRefused(why);
    const run = runs.get(String(b.run ?? ''));
    if (!run) throw Object.assign(new DeskRefused('No trades for that run'), { status: 404 });
    if (run.closedAt) return run;
    return serial(async () => {
      for (const l of run.legs) {
        if ('setup' in l || l.closeTx) continue;
        try { Object.assign(l, l.venue === 'uniswap' ? await closeStock(l) : await closeVeranta(l)); } catch (e) { l.error = (e as Error).message; }
      }
      run.closedAt = Date.now();
      save(run);
      log(`desk close ${run.id} ${run.legs.map((l) => ('setup' in l ? '' : `${l.market} ${l.pnl?.toFixed(3) ?? l.error}`)).join(' · ')}`);
      return run;
    });
  }

  const get = (id: string) => runs.get(id) ?? null;
  return { open, close, get, ready, plan, loadPairs, freshUpdate, follow, orderIdOf, awaitOperator, fillOrder, address: () => account?.address ?? null, limits: () => (isFork ? null : { ...deskLimits(), spentToday: spentToday() }) };
}
