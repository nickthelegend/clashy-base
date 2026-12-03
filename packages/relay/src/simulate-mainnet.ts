// Read-only Base proof. No wallet client or private key is used by this CLI.
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, existsSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPublicClient, decodeFunctionResult, encodeAbiParameters, encodeFunctionData, formatUnits, http, keccak256, pad, toHex, type Address, type Hex, type PublicClient } from 'viem';
import { ADDR, STOCKS, chainFor } from './config.ts';
import { createDesk, erc20, FILL_KIND, FILL_X, QUOTER_V2, quoterAbi, routerAbi, VRT, vrtAbi, vget, pairForSymbol, type Leg, type Pair } from './desk.ts';
import { decodeUpdates, rpcClient, rpcBatch, signedMove, type FollowProof, type TapeUpdate } from './tape.ts';
import { GAMES } from '../../../app/src/games/catalog.ts';
import { gameMarkets, gameLineup, type GameMarket } from '../../../app/src/games/pools.ts';
import { loadQuizCoins, type QuizCoin } from '../../../app/src/games/quiz-pool.ts';
import { mkt } from './mkt.ts';
import { ENGINE_TRADE } from '../../../app/src/games/kit/trade.ts';

export type UnsignedTx = { to: Address; data: Hex; value: string };
export type SimCall = UnsignedTx & { from: Address; gas?: Hex };
type CallResult = { status: Hex; returnData: Hex; gasUsed: Hex; logs: { address: Address; topics: Hex[]; data: Hex }[]; error?: { message: string; data?: Hex } };
type SimBlock = { number: Hex; timestamp: Hex; calls: CallResult[] };
export type SimLeg = { sym: string; side: string; venue?: string; market?: string; usd?: number; lev?: number; collateral?: number; entry?: number; payout?: number; pass: boolean; status: 'passed' | 'closed' | 'refused' | 'failed'; reason?: string; schedule?: unknown; gas?: { block: number; call: string; gasUsed: string; value: string }[]; block?: number; time?: string; fallback?: SimLeg; note?: string; priceUpdate?: PriceProof; closePriceUpdate?: PriceProof; timeOverride?: boolean; stateBlock?: number; follow?: FollowProof };
export type PriceProof = { txHash: string; block: number; publishTime: number; ageSecAtRun: number };
const priceProof = (u: TapeUpdate): PriceProof => ({ txHash: u.tx, block: u.block, publishTime: Math.floor(u.tsMicros / 1e6), ageSecAtRun: (Date.now() * 1000 - u.tsMicros) / 1e6 });
export type SimGame = { game: string; engine?: string; kind: 'engine' | 'mirror'; pass: boolean; reason?: string; legs: SimLeg[] };
export const proofPath = resolve('docs/proof/mainnet-sim.json');
const qty = (x: bigint | number | string) => toHex(BigInt(x));
const call = (from: Address, tx: UnsignedTx): SimCall => ({ from, ...tx, value: qty(tx.value), gas: '0x3d0900' });
const read = (from: Address, to: Address, data: Hex): SimCall => call(from, { to, data, value: '0' });
const enc = (abi: readonly unknown[], functionName: string, args: unknown[]) => encodeFunctionData({ abi, functionName, args } as never);
export const approveTx = (token: Address, spender: Address, amount: bigint): UnsignedTx => ({ to: token, data: enc(erc20, 'approve', [spender, amount]), value: '0' });
export function checked(c: CallResult, label: string) {
  if (!c || c.status !== '0x1' || c.error) throw new Error(`${label}: ${c?.error?.message ?? 'simulation failed'}${c?.error?.data ? ` (${c.error.data})` : ''}`);
  return c;
}
export function simulationOverrides(trader: Address) {
  const slot = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [trader, 9n]));
  return { [trader]: { balance: qty(10n ** 19n) }, [VRT.operator]: { balance: qty(10n ** 18n) }, [ADDR.usdc]: { stateDiff: { [slot]: pad(toHex(1_000_000_000n)) } } };
}
export function unsignedPlanner(pub: PublicClient, rpc: string) {
  return createDesk({ pub, chain: chainFor(8453, rpc), rpc, isFork: false, unsigned: true, keyPath: '', logPath: '', log: () => {} });
}

// Serialize all archive cursor mutations: concurrent follow legs must never leapfrog unseen batches.
let scanQueue: Promise<unknown> = Promise.resolve();
const scanSerial = <T,>(f: () => Promise<T>): Promise<T> => { const p = scanQueue.then(f, f); scanQueue = p.catch(() => undefined); return p; };
export const readLiveTape = (rpc: string, count = 12) => scanSerial(() => readLiveTapeUnlocked(rpc, count));
export const signedHistory = (rpc: string, feed: number, history: boolean | 'round' = false) => scanSerial(() => signedHistoryUnlocked(rpc, feed, history));

/** Genuine signed calldata, newest first, bounded by the Base block clock to 24 hours.
 * Retain archive history independently of the live tape's five-minute retention. */
const archivePath = process.env.CLASHY_SIGNED_ARCHIVE;
const archive: TapeUpdate[] = archivePath && existsSync(archivePath) ? JSON.parse(readFileSync(archivePath, 'utf8')).map((u: Omit<TapeUpdate, 'prices'> & { prices: [number, number][] }) => ({ ...u, prices: new Map(u.prices) })) : [];
const saveArchive = () => { if (archivePath) { mkdirSync(dirname(archivePath), { recursive: true }); writeFileSync(archivePath, JSON.stringify(archive.map((u) => ({ ...u, prices: [...u.prices] })))); } };
export const archiveUpdates = () => archive;

let cursor: number | undefined;
let recentHead: number | undefined = archive.length ? Math.max(...archive.map((u) => u.block)) : undefined;
let cutoffSec = 0;
async function readLiveTapeUnlocked(rpc: string, count = 12): Promise<TapeUpdate[]> {
  const source = process.env.CLASHY_HISTORY_RPC ?? rpc;
  const request = rpcClient(source);
  const head = Number(await request('eth_blockNumber', []));
  // Catch up every intervening block. A fixed six-block tail misses updates between slow API/simulation calls.
  const from = Math.max(0, recentHead === undefined || head < recentHead ? head - count + 1 : Math.min(recentHead + 1, head - count + 1));
  const found: TapeUpdate[] = [];
  for (let end = head; end >= from; end -= 24) {
    const nums = Array.from({ length: Math.min(24, end - from + 1) }, (_, i) => end - i);
    const blocks = await rpcBatch(source, nums.map((n) => ({ method: 'eth_getBlockByNumber', params: [qty(n), true] }))) as { timestamp: string; transactions: { input: string; hash: string }[] }[];
    if (!cutoffSec) cutoffSec = Number(blocks[0]!.timestamp) - 86400;
    for (const [i, b] of blocks.entries()) for (const tx of b.transactions) for (const u of decodeUpdates(tx.input)) {
      const update = { ...u, block: nums[i]!, tx: tx.hash };
      found.push(update);
      if (u.tsMicros / 1e6 >= cutoffSec && !archive.some((a) => a.update === u.update)) archive.push(update);
    }
  }
  if (cursor === undefined) cursor = from - 1;
  recentHead = head;
  archive.sort((a, b) => a.tsMicros - b.tsMicros);
  saveArchive();
  return found;
}
async function signedHistoryUnlocked(rpc: string, feed: number, history: boolean | 'round' = false): Promise<TapeUpdate[]> {
  if (cursor === undefined) await readLiveTapeUnlocked(rpc);
  const select = () => archive.filter((u) => u.prices.has(feed) && u.tsMicros / 1e6 >= Date.now() / 1000 - 86400);
  for (;;) {
    const found = select(), last = found.at(-1);
    if (last && (!history || (history === 'round' ? signedMove(found.filter((u) => u.tsMicros < last.tsMicros - 3e6), feed) : signedMove(found, feed)) || (cursor! >= 0 && archive[0] && (last.tsMicros - archive[0].tsMicros) / 1e6 > 1800))) { saveArchive(); return found; }
    if (cursor! < 0) return found;
    const source = process.env.CLASHY_HISTORY_RPC ?? rpc;
    const end = cursor!, start = Math.max(0, end - 23);
    // Inspect every transaction, not just Veranta fills: other Base apps also post genuine signed updates.
    const blocks = await rpcBatch(source, Array.from({ length: end - start + 1 }, (_, i) => ({ method: 'eth_getBlockByNumber', params: [qty(end - i), true] }))) as { number: string; timestamp: string; transactions: { input: string; hash: string }[] }[];
    for (const b of blocks) {
      if (Number(b.timestamp) < cutoffSec) { cursor = -1; break; }
      for (const tx of b.transactions) for (const u of decodeUpdates(tx.input)) if (u.tsMicros / 1e6 >= cutoffSec && !archive.some((a) => a.update === u.update)) archive.push({ ...u, block: Number(b.number), tx: tx.hash });
      cursor = Number(b.number) - 1;
    }
    if (process.env.CLASHY_SIM_PROGRESS === '1' && Math.floor(end / 240) !== Math.floor(start / 240)) console.log(`Archive: feed ${feed}, through Base ${start}, ${archive.length} signed updates`);
    archive.sort((a, b) => a.tsMicros - b.tsMicros);
    saveArchive();
  }
}

/** Base rejects time overrides before latest (-38021). Pin genuine archive state immediately before
 * the signed timestamp rather than pretending a historical override ran against latest state. */
const parentCache = new Map<bigint, Awaited<ReturnType<PublicClient['getBlock']>>>();
export async function parentBefore(pub: PublicClient, time: bigint) {
  const cached = parentCache.get(time);
  if (cached) return cached;
  const head = await pub.getBlock();
  if (head.timestamp <= time) return head;
  let lo = 0n, hi = head.number;
  while (hi - lo > 1n) {
    const mid = (hi + lo) / 2n, b = await pub.getBlock({ blockNumber: mid });
    if (b.timestamp <= time) lo = mid; else hi = mid;
  }
  const block = await pub.getBlock({ blockNumber: lo });
  parentCache.set(time, block);
  return block;
}

export async function simulateLeg(pub: PublicClient, rpc: string, trader: Address, leg: { sym: string; side: 'long' | 'short' }, usd: number, pair?: Pair, stock?: (typeof STOCKS)[number]): Promise<SimLeg> {
  const planner = unsignedPlanner(pub, rpc);
  const rpcCall = rpcClient(rpc, 60_000);
  const request = async (method: string, params: unknown[]) => {
    for (let attempt = 0; ; attempt++) {
      try { return await rpcCall(method, params); }
      catch (e) {
        const why = (e as Error).message;
        if (attempt >= 2 || !/timeout|aborted|fetch failed|HTTP (429|5\d\d)/i.test(why)) throw new Error(`${method}: ${why}`);
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      }
    }
  };
  const balance = read(trader, ADDR.usdc, enc(erc20, 'balanceOf', [trader]));
  const history = pair ? await signedHistory(rpc, pair.lazerFeed!.feedId) : [];
  const updateAt = history.at(-1);
  if (pair && !updateAt) throw new Error(`No signed ${leg.sym} update in Base history in the last 24 h`);
  const openTime = updateAt ? BigInt(Math.floor(updateAt.tsMicros / 1e6)) : undefined;
  const parent = openTime === undefined ? await pub.getBlock() : await parentBefore(pub, openTime);
  let closeAt = updateAt;
  let expectedOrder: bigint | undefined, expectedClose: bigint | undefined;
  const blocks: { calls: SimCall[]; stateOverrides?: unknown; blockOverrides?: unknown }[] = [];
  const labels: string[][] = [];
  const add = (names: string[], calls: SimCall[]) => { labels.push(names); blocks.push({ calls }); };
  // Prefix probes discover contract-generated order ids and net collateral. The final call replays the entire
  // lifecycle together at latest, then checks the ids again (latest may have advanced during API calls).
  const simulate = async (final = false) => {
    blocks.forEach((b, i) => { const t = i < 2 ? (openTime ?? parent.timestamp) : closeAt ? BigInt(Math.max(Number(openTime!) + 2, Math.floor(closeAt.tsMicros / 1e6))) : parent.timestamp; b.blockOverrides = { time: qty(t + BigInt(i < 2 ? i + 1 : i - 1)) }; });
    blocks[0]!.stateOverrides = simulationOverrides(trader);
    const result = await request('eth_simulateV1', [{ blockStateCalls: blocks, validation: false, traceTransfers: false }, qty(parent.number!)]) as SimBlock[];
    if (final && expectedOrder !== undefined && planner.orderIdOf(result[0]!.calls[2]!.logs) !== expectedOrder) throw new Error('Base advanced the order id during preparation; rerun against latest');
    if (final && expectedClose !== undefined && planner.orderIdOf(result[2]!.calls[0]!.logs) !== expectedClose) throw new Error('Base advanced the close order id during preparation; rerun against latest');
    result.forEach((b, i) => b.calls.forEach((c, j) => checked(c, labels[i]![j]!)));
    if (BigInt(result[0]!.calls[0]!.returnData) !== 1_000_000_000n) throw new Error('FiatToken slot 9 override did not yield 1000 USDC');
    return result;
  };
  const gas = (r: SimBlock[]) => r.flatMap((b, i) => b.calls.map((c, j) => ({ block: i + 1, call: labels[i]![j]!, gasUsed: BigInt(c.gasUsed).toString(), value: BigInt(blocks[i]!.calls[j]!.value).toString() })));
  const amount = BigInt(Math.round(usd * 1e6));
  let lev: number | undefined, position: readonly unknown[] | undefined;
  if (pair) {
    const price = updateAt!.prices.get(pair.lazerFeed!.feedId)!, update = updateAt!.update;
    lev = Math.min(pair.leverages.maxLeverage, Math.max(pair.leverages.minLeverage, 2, Math.ceil(pair.pairMinLevPosUSDC * 1.02 / usd)));
    const index = await pub.readContract({ address: VRT.storage, abi: vrtAbi, functionName: 'firstEmptyTradeIndex', args: [trader, BigInt(pair.index)] });
    const posCall = read(trader, VRT.storage, enc(vrtAbi, 'openTrades', [trader, BigInt(pair.index), index]));
    const tx = await vget<UnsignedTx>(`/v2/trade/open?pairIndex=${pair.index}&trader=${trader}&side=${leg.side}&orderType=market&collateralUsdc=${usd}&leverage=${lev}&openPrice=${price}&slippagePercent=1&skipValidation=true`);
    if (tx.to.toLowerCase() !== VRT.router.toLowerCase()) throw new Error('Unexpected Veranta router');
    add(['balance override', 'approve', 'open'], [balance, call(trader, approveTx(ADDR.usdc, VRT.storage, amount)), call(trader, tx)]);
    let result = await simulate();
    const order = planner.orderIdOf(result[0]!.calls[2]!.logs); expectedOrder = order;
    const fill = (id: bigint, signed = update) => call(VRT.operator, { to: VRT.router, data: enc(vrtAbi, 'executeMarketOrder', [id, [signed], FILL_KIND, FILL_X]), value: '1' });
    add(['fill', 'openTrades'], [fill(order), posCall]);
    result = await simulate();
    position = decodeFunctionResult({ abi: vrtAbi, functionName: 'openTrades', data: result[1]!.calls[1]!.returnData });
    const t = position as readonly [Address, bigint, bigint, bigint, bigint, bigint, boolean, bigint];
    if (t[0].toLowerCase() !== trader.toLowerCase()) throw new Error('Veranta refused/refunded the open: no position after operator execution');
    if ( t[6] !== (leg.side === 'long') || Number(t[7]) / 1e10 !== lev || t[3] <= 0n || t[3] > amount) throw new Error('Simulated position owner/side/leverage/collateral mismatch');
    await readLiveTape(rpc, 12);
    closeAt = (await signedHistory(rpc, pair.lazerFeed!.feedId)).at(-1)!;
    const closePrice = closeAt.prices.get(pair.lazerFeed!.feedId)!;
    const close = await vget<UnsignedTx>(`/v2/trade/close?pairIndex=${pair.index}&trader=${trader}&tradeIndex=${index}&collateralToCloseUsdc=${formatUnits(t[3], 6)}&expectedPrice=${closePrice}&skipValidation=true`);
    if (close.to.toLowerCase() !== VRT.router.toLowerCase()) throw new Error('Unexpected close router');
    add(['close'], [call(trader, close)]);
    result = await simulate();
    const closeOrder = planner.orderIdOf(result[2]!.calls[0]!.logs); expectedClose = closeOrder;
    add(['close fill', 'closed openTrades', 'payout balance'], [fill(closeOrder, closeAt.update), posCall, balance]);
    result = await simulate(true);
    if (planner.orderIdOf(result[0]!.calls[2]!.logs) !== order || planner.orderIdOf(result[2]!.calls[0]!.logs) !== closeOrder) throw new Error('Base advanced the order id during preparation; rerun against latest');
    const finalPosition = decodeFunctionResult({ abi: vrtAbi, functionName: 'openTrades', data: result[1]!.calls[1]!.returnData });
    if (finalPosition[0].toLowerCase() !== trader.toLowerCase() || finalPosition[6] !== (leg.side === 'long') || Number(finalPosition[7]) / 1e10 !== lev || finalPosition[3] <= 0n || finalPosition[3] > amount) throw new Error('Final simulated position owner/side/leverage/collateral mismatch');
    const closed = decodeFunctionResult({ abi: vrtAbi, functionName: 'openTrades', data: result[3]!.calls[1]!.returnData });
    if (closed[0].toLowerCase() === trader.toLowerCase()) throw new Error('Position remained open after close fill');
    return { ...leg, priceUpdate: priceProof(updateAt!), closePriceUpdate: priceProof(closeAt!), timeOverride: true, stateBlock: Number(parent.number), venue: 'veranta', market: pair.symbol, usd, lev, collateral: Number(finalPosition[3]) / 1e6, entry: Number(finalPosition[5]) / 1e10, payout: Number(BigInt(result[3]!.calls[2]!.returnData) - (1_000_000_000n - amount)) / 1e6, pass: true, status: 'passed', gas: gas(result), block: Number(result[0]!.number) - 1, time: new Date(Number(result[0]!.timestamp) * 1000).toISOString() };
  }
  if (!stock) throw new Error('No venue');
  const quote = await pub.simulateContract({ address: QUOTER_V2, abi: quoterAbi, functionName: 'quoteExactInputSingle', args: [{ tokenIn: ADDR.usdc, tokenOut: stock.token, amountIn: amount, fee: stock.fee, sqrtPriceLimitX96: 0n }] });
  const swap = (tokenIn: Address, tokenOut: Address, amountIn: bigint, min: bigint) => call(trader, { to: ADDR.swapRouter02, data: enc(routerAbi, 'exactInputSingle', [{ tokenIn, tokenOut, fee: stock.fee, recipient: trader, amountIn, amountOutMinimum: min, sqrtPriceLimitX96: 0n }]), value: '0' });
  const tokenBalance = read(trader, stock.token, enc(erc20, 'balanceOf', [trader]));
  add(['balance override', 'approve', 'buy', 'stock balance'], [balance, call(trader, approveTx(ADDR.usdc, ADDR.swapRouter02, amount)), swap(ADDR.usdc, stock.token, amount, quote.result[0] * 99n / 100n), tokenBalance]);
  let result = await simulate();
  const units = BigInt(result[0]!.calls[3]!.returnData);
  if (units <= 0n) throw new Error('No B20 tokens bought');
  add(['approve stock', 'sell', 'payout balance', 'stock balance after close'], [call(trader, approveTx(stock.token, ADDR.swapRouter02, units)), swap(stock.token, ADDR.usdc, units, 1n), balance, tokenBalance]);
  result = await simulate(true);
  if (BigInt(result[1]!.calls[3]!.returnData) !== 0n) throw new Error('Stock remains after roundtrip');
  return { ...leg, venue: 'uniswap', market: `${stock.symbol}c`, usd, entry: usd / (Number(units) / 1e8), payout: Number(BigInt(result[1]!.calls[2]!.returnData) - (1_000_000_000n - amount)) / 1e6, pass: true, status: 'passed', gas: gas(result), block: Number(result[0]!.number) - 1, time: new Date(Number(result[0]!.timestamp) * 1000).toISOString() };
}

export const cases = (markets: readonly GameMarket[] = [], quiz: readonly QuizCoin[] = []) => [
  ...GAMES.map((g, i) => { const pool = gameLineup(g, markets, quiz); const at = i % Math.max(1, pool.length); const lineup = g.p?.pairs ? pool : [...pool.slice(at), ...pool.slice(0, at)]; return { game: g.id, engine: g.engine, kind: 'engine' as const, legs: lineup.length ? ENGINE_TRADE[g.engine].sample(lineup) : [] }; }),
  { game: 'mirror-duel', engine: 'mirror-duel', kind: 'mirror' as const, legs: [{ sym: 'ETH', side: 'long' }, { sym: 'ETH', side: 'short' }] as Leg[] },
  { game: 'mirror-royale', engine: 'mirror-royale', kind: 'mirror' as const, legs: [{ sym: 'ETH', side: 'follow' }] as Leg[] },
  { game: 'mirror-squad', engine: 'mirror-squad', kind: 'mirror' as const, legs: [{ sym: 'ETH', side: 'long' }] as Leg[] },
];
export async function main() {
  const rpc = process.env.CLASHY_SIM_RPC ?? 'https://mainnet.base.org';
  const pub = createPublicClient({ chain: chainFor(8453, rpc), transport: http(rpc, { timeout: 60_000, retryCount: 3 }) });
  if (await pub.getChainId() !== 8453) throw new Error('Setup required: unsigned proof RPC must be live Base (8453)');
  const tape = await readLiveTape(rpc);
  const planner = unsignedPlanner(pub as PublicClient, rpc);
  const entries: SimGame[] = [];
  const catalog = await mkt('/veranta/v2/pairs');
  if (catalog.status !== 200) throw new Error(`Veranta catalog HTTP ${catalog.status}`);
  const markets = gameMarkets(JSON.parse(catalog.body).data);
  let quizError = '';
  const quiz = await loadQuizCoins(async (path) => {
    if (process.env.CLASHY_SIM_MARKET_RELAY) { const r = await fetch(`${process.env.CLASHY_SIM_MARKET_RELAY}/mkt/gecko${path}`); if (!r.ok) throw new Error(`GeckoTerminal cache HTTP ${r.status}`); return r.json(); }
    const r = await mkt(`/gecko${path}`); if (r.status !== 200) throw new Error(`GeckoTerminal HTTP ${r.status}`); return JSON.parse(r.body);
  }, markets, true).catch((e: Error) => { quizError = e.message; return [] as QuizCoin[]; });
  for (const c of cases(markets, quiz)) {
    const entry: SimGame = { game: c.game, engine: c.engine, kind: c.kind, pass: false, legs: [] };
    try {
      if (!c.legs.length) throw new Error(quizError || (quiz.some((q) => q.holderError) ? `Holder counts unavailable: ${[...new Set(quiz.map((q) => q.holderError).filter(Boolean))].join('; ')}` : 'No listed Veranta market with a feed and the required quiz facts for this game'));
      await readLiveTape(rpc, 6);
      const sided = await Promise.all(c.legs.map(async (l) => {
        if (l.side !== 'follow') return { side: l.side, note: undefined };
        const pair = pairForSymbol(await planner.loadPairs(), l.sym);
        if (!pair?.lazerFeed) throw new Error(`No Veranta feed for ${l.sym}`);
        const h = await signedHistory(rpc, pair.lazerFeed.feedId, true);
        const move = signedMove(h, pair.lazerFeed.feedId);
        if (!move) throw new Error(`No signed ${l.sym} update at least 45 s and at most 15 minutes before its newest signed update in the last 24 h`);
        return move;
      }));
      const p = await planner.plan(c.legs.map((l, i) => ({ ...l, side: sided[i]!.side })), Math.min(5, Number(process.env.CLASHY_DESK_USD ?? 10)));
      for (const [i, l] of c.legs.entries()) {
        const r = p.routed[i]!, s = sided[i]!;
        const stock = STOCKS.find((x) => x.symbol === l.sym);
        const closedPair = stock ? [pairForSymbol(await planner.loadPairs(), l.sym)].find((x) => x?.schedule?.isOpen === false) : undefined;
        if (stock && closedPair) {
          let fallback: SimLeg;
          try { fallback = await simulateLeg(pub as PublicClient, rpc, `0x${randomBytes(20).toString('hex')}`, { sym: l.sym, side: 'long' }, Math.max(0.01, Math.floor(Math.min(5, Number(process.env.CLASHY_DESK_USD ?? 10)) / c.legs.length * 100) / 100), undefined, stock); }
          catch (e) { fallback = { sym: l.sym, side: 'long', pass: false, status: 'refused', reason: `Setup required: ${(e as Error).message.split('\n')[0]}` }; }
          entry.legs.push({ ...l, pass: false, status: 'closed', reason: `Veranta ${closedPair.symbol} is closed; B20 fallback is long-only`, schedule: closedPair.schedule, fallback }); continue;
        }
        if ('why' in r || 'why' in s) {
          const why = String('why' in r ? r.why : 'why' in s ? s.why : '');
          entry.legs.push({ ...l, usd: 0, pass: false, status: 'refused', reason: why.startsWith('Not traded:') ? why : `Setup required: ${why}` }); continue;
        }
        const trader = `0x${randomBytes(20).toString('hex')}` as Address;
        try {
          let result: SimLeg | undefined;
          for (let attempt = 0; attempt < 3; attempt++) {
            try { result = await simulateLeg(pub as PublicClient, rpc, trader, { sym: l.sym, side: s.side }, p.sizes[i]!, r.venue === 'veranta' ? r.pair : undefined, r.venue === 'uniswap' ? r.stock : undefined); break; }
            catch (e) { if (attempt === 2 || !/advanced.*order id/.test((e as Error).message)) throw e; await readLiveTape(rpc, 6); }
          }
          if (!result) throw new Error('No lifecycle result');
          if ('follow' in s) result.follow = s.follow;
          result.note = [s.note, r.venue === 'uniswap' ? r.note : undefined].filter(Boolean).join('. ') || undefined;
          const pair = pairForSymbol(await planner.loadPairs(), l.sym);
          if (pair?.schedule?.isOpen === false && STOCKS.some((x) => x.symbol === l.sym)) entry.legs.push({ ...l, pass: false, status: 'closed', reason: 'Veranta stock market closed', schedule: pair.schedule, fallback: result });
          else entry.legs.push(result);
        } catch (e) {
          const reason = (e as Error).message.split('\n')[0];
          const pair = pairForSymbol(await planner.loadPairs(), l.sym);
          const signed = pair?.lazerFeed ? archive.findLast((u) => u.prices.has(pair.lazerFeed!.feedId)) : undefined;
          entry.legs.push({ ...l, ...(signed ? { priceUpdate: priceProof(signed), timeOverride: true } : {}), pass: false, status: /mismatch|remained|override did not|remains after/.test(reason) ? 'failed' : 'refused', reason: `Setup required: ${reason}` });
        }
      }
      entry.pass = !!entry.legs[0]?.pass && entry.legs[0].venue === 'veranta';
      if (!entry.pass) entry.reason = entry.legs.filter((l) => !l.pass).map((l) => `${l.sym}: ${l.reason}`).join('; ') || `No perp opened: ${entry.legs.map((l) => l.note || l.reason || `${l.market} completed a stock-token roundtrip only`).join('; ')}`;
    } catch (e) { entry.reason = `Setup required: ${(e as Error).message.split('\n')[0]}`; entry.legs = c.legs.map((l) => ({ ...l, pass: false, status: 'refused', reason: entry.reason })); }
    entries.push(entry);
    mkdirSync(dirname(proofPath), { recursive: true });
    writeFileSync(resolve('docs/proof/mainnet-sim-progress.json'), JSON.stringify({ generatedAt: new Date().toISOString(), entries }, null, 2) + '\n');
    console.log(`${entry.pass ? 'PASS' : 'BLOCKED'} ${c.game}${entry.reason ? `: ${entry.reason}` : ''}`);
  }
  const proof = { generatedAt: new Date().toISOString(), chainId: 8453, rpc, signed: false, marketCatalog: markets, quizCatalog: quiz, tapeUpdates: tape.length, requestedUsd: 5, baseShareUsd: Number(process.env.CLASHY_DESK_USD ?? 10), roundCapUsd: Number(process.env.CLASHY_DESK_MAX_USD ?? 25), preparation: 'Unsigned eth_simulateV1 with genuine signed archive prices (up to 24 h), open/fill times publishTime +1/+2 seconds and a later genuine close update when available. Base rejects timestamps before latest (-38021), so each lifecycle uses archive state immediately before its signed price; stateBlock records the parent. This is not a latest-state proof.', totals: { games: entries.length, passed: entries.filter((e) => e.pass).length, blocked: entries.filter((e) => !e.pass).length, legs: entries.reduce((n, e) => n + e.legs.length, 0), perpLegsPassed: entries.flatMap((e) => e.legs).filter((l) => l.pass && l.venue === 'veranta').length, stockRoundtripsPassed: entries.flatMap((e) => e.legs).filter((l) => (l.fallback ?? l).pass && (l.fallback ?? l).venue === 'uniswap').length, simulatedPayoutUsdc: entries.flatMap((e) => e.legs).reduce((n, l) => n + (l.payout ?? l.fallback?.payout ?? 0), 0) }, entries };
  mkdirSync(dirname(proofPath), { recursive: true }); writeFileSync(proofPath, JSON.stringify(proof, null, 2) + '\n');
  const progress = resolve('docs/proof/mainnet-sim-progress.json');
  if (existsSync(progress)) unlinkSync(progress);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch((e) => { console.error(`BLOCKED: ${e.message}`); process.exitCode = 1; });
