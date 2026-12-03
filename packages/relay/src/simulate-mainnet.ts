// Read-only Base proof. No wallet client or private key is used by this CLI.
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPublicClient, decodeFunctionResult, encodeAbiParameters, encodeFunctionData, formatUnits, http, keccak256, pad, toHex, type Address, type Hex, type PublicClient } from 'viem';
import { ADDR, STOCKS, chainFor } from './config.ts';
import { createDesk, erc20, FILL_KIND, FILL_X, QUOTER_V2, quoterAbi, routerAbi, VRT, vrtAbi, vget, type Leg, type Pair } from './desk.ts';
import { decodeUpdates, newest, tapeTime, rpcClient, type TapeUpdate } from './tape.ts';
import { GAMES } from '../../../app/src/games/catalog.ts';
import { ENGINE_TRADE } from '../../../app/src/games/kit/trade.ts';

export type UnsignedTx = { to: Address; data: Hex; value: string };
export type SimCall = UnsignedTx & { from: Address; gas?: Hex };
type CallResult = { status: Hex; returnData: Hex; gasUsed: Hex; logs: { address: Address; topics: Hex[]; data: Hex }[]; error?: { message: string; data?: Hex } };
type SimBlock = { number: Hex; timestamp: Hex; calls: CallResult[] };
export type SimLeg = { sym: string; side: string; venue?: string; market?: string; usd?: number; lev?: number; collateral?: number; entry?: number; payout?: number; pass: boolean; status: 'passed' | 'closed' | 'refused' | 'failed'; reason?: string; schedule?: unknown; gas?: { block: number; call: string; gasUsed: string; value: string }[]; block?: number; time?: string; fallback?: SimLeg; note?: string };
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

/** Bounded backfill, using the production tape decoder and ingestion path; no background process. */
export async function readLiveTape(rpc: string, count?: number): Promise<TapeUpdate[]> {
  const request = rpcClient(rpc);
  const head = Number(await request('eth_blockNumber', []));
  if (count === undefined) {
    const [a, b] = await Promise.all([request('eth_getBlockByNumber', [qty(head), false]), request('eth_getBlockByNumber', [qty(head - 50), false])]) as { timestamp: string }[];
    const seconds = Math.max(1, Number(a!.timestamp) - Number(b!.timestamp));
    count = Math.min(900, Math.max(65, Math.ceil(125 * 50 / seconds)));
  }
  const out: TapeUpdate[] = [];
  for (let i = count - 1; i >= 0; i -= 5) {
    const nums = Array.from({ length: Math.min(5, i + 1) }, (_, k) => head - i + k);
    const blocks = await Promise.all(nums.map(async (n) => ({ n, b: await request('eth_getBlockByNumber', [qty(n), true]) as { transactions: { input: string; hash: string }[] } })));
    for (const { n, b } of blocks) for (const tx of b.transactions) for (const u of decodeUpdates(tx.input)) out.push({ ...u, block: n, tx: tx.hash });
  }
  return out.sort((a, b) => a.tsMicros - b.tsMicros);
}

export async function simulateLeg(pub: PublicClient, rpc: string, trader: Address, leg: { sym: string; side: 'long' | 'short' }, usd: number, pair?: Pair, stock?: (typeof STOCKS)[number]): Promise<SimLeg> {
  const planner = unsignedPlanner(pub, rpc);
  const request = rpcClient(rpc);
  const balance = read(trader, ADDR.usdc, enc(erc20, 'balanceOf', [trader]));
  const parent = await pub.getBlock();
  let expectedOrder: bigint | undefined, expectedClose: bigint | undefined;
  const blocks: { calls: SimCall[]; stateOverrides?: unknown; blockOverrides?: unknown }[] = [];
  const labels: string[][] = [];
  const add = (names: string[], calls: SimCall[]) => { labels.push(names); blocks.push({ calls }); };
  // Prefix probes discover contract-generated order ids and net collateral. The final call replays the entire
  // lifecycle together at latest, then checks the ids again (latest may have advanced during API calls).
  const simulate = async (final = false) => {
    const latest = final ? await pub.getBlock() : parent;
    blocks.forEach((b, i) => { b.blockOverrides = { time: qty(latest.timestamp + BigInt(i + 1)) }; });
    blocks[0]!.stateOverrides = simulationOverrides(trader);
    const result = await request('eth_simulateV1', [{ blockStateCalls: blocks, validation: false, traceTransfers: false }, final ? 'latest' : qty(parent.number)]) as SimBlock[];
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
    const last = newest(pair.lazerFeed!.feedId);
    if (!last || tapeTime() - last.tsMicros / 1000 > 10_000) throw new Error(`No signed ${leg.sym} price on Base in the last 10 s in the sampled live blocks`);
    const { price, update } = await planner.freshUpdate(pair.lazerFeed!.feedId, leg.sym);
    lev = Math.min(pair.leverages.maxLeverage, Math.max(pair.leverages.minLeverage, 2, Math.ceil(pair.pairMinLevPosUSDC * 1.02 / usd)));
    const index = await pub.readContract({ address: VRT.storage, abi: vrtAbi, functionName: 'firstEmptyTradeIndex', args: [trader, BigInt(pair.index)] });
    const posCall = read(trader, VRT.storage, enc(vrtAbi, 'openTrades', [trader, BigInt(pair.index), index]));
    const tx = await vget<UnsignedTx>(`/v2/trade/open?pairIndex=${pair.index}&trader=${trader}&side=${leg.side}&orderType=market&collateralUsdc=${usd}&leverage=${lev}&openPrice=${price}&slippagePercent=1&skipValidation=true`);
    if (tx.to.toLowerCase() !== VRT.router.toLowerCase()) throw new Error('Unexpected Veranta router');
    add(['balance override', 'approve', 'open'], [balance, call(trader, approveTx(ADDR.usdc, VRT.storage, amount)), call(trader, tx)]);
    let result = await simulate();
    const order = planner.orderIdOf(result[0]!.calls[2]!.logs); expectedOrder = order;
    const fill = (id: bigint) => call(VRT.operator, { to: VRT.router, data: enc(vrtAbi, 'executeMarketOrder', [id, [update], FILL_KIND, FILL_X]), value: '1' });
    add(['fill', 'openTrades'], [fill(order), posCall]);
    result = await simulate();
    position = decodeFunctionResult({ abi: vrtAbi, functionName: 'openTrades', data: result[1]!.calls[1]!.returnData });
    const t = position as readonly [Address, bigint, bigint, bigint, bigint, bigint, boolean, bigint];
    if (t[0].toLowerCase() !== trader.toLowerCase()) throw new Error('Veranta refused/refunded the open: no position after operator execution');
    if ( t[6] !== (leg.side === 'long') || Number(t[7]) / 1e10 !== lev || t[3] <= 0n || t[3] > amount) throw new Error('Simulated position owner/side/leverage/collateral mismatch');
    const close = await vget<UnsignedTx>(`/v2/trade/close?pairIndex=${pair.index}&trader=${trader}&tradeIndex=${index}&collateralToCloseUsdc=${formatUnits(t[3], 6)}&expectedPrice=${price}&skipValidation=true`);
    if (close.to.toLowerCase() !== VRT.router.toLowerCase()) throw new Error('Unexpected close router');
    add(['close'], [call(trader, close)]);
    result = await simulate();
    const closeOrder = planner.orderIdOf(result[2]!.calls[0]!.logs); expectedClose = closeOrder;
    add(['close fill', 'closed openTrades', 'payout balance'], [fill(closeOrder), posCall, balance]);
    result = await simulate(true);
    if (planner.orderIdOf(result[0]!.calls[2]!.logs) !== order || planner.orderIdOf(result[2]!.calls[0]!.logs) !== closeOrder) throw new Error('Base advanced the order id during preparation; rerun against latest');
    const finalPosition = decodeFunctionResult({ abi: vrtAbi, functionName: 'openTrades', data: result[1]!.calls[1]!.returnData });
    if (finalPosition[0].toLowerCase() !== trader.toLowerCase() || finalPosition[6] !== (leg.side === 'long') || Number(finalPosition[7]) / 1e10 !== lev || finalPosition[3] <= 0n || finalPosition[3] > amount) throw new Error('Final simulated position owner/side/leverage/collateral mismatch');
    const closed = decodeFunctionResult({ abi: vrtAbi, functionName: 'openTrades', data: result[3]!.calls[1]!.returnData });
    if (closed[0].toLowerCase() === trader.toLowerCase()) throw new Error('Position remained open after close fill');
    return { ...leg, venue: 'veranta', market: pair.symbol, usd, lev, collateral: Number(finalPosition[3]) / 1e6, entry: Number(finalPosition[5]) / 1e10, payout: Number(BigInt(result[3]!.calls[2]!.returnData) - (1_000_000_000n - amount)) / 1e6, pass: true, status: 'passed', gas: gas(result), block: Number(result[0]!.number) - 1, time: new Date(Number(result[0]!.timestamp) * 1000).toISOString() };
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

const POOLS: Record<string, string[]> = { majors: ['ETH', 'BTC', 'SOL'], alts: ['SUI', 'LINK', 'AAVE'], memes: ['DEGEN', 'TOSHI', 'DOGE'], stocks: ['NVDA', 'AAPL', 'MSFT'], indexes: ['SPY', 'QQQ'], commodities: ['GOLD', 'SILVER', 'WTIOIL'], fx: ['EURUSD', 'GBPUSD', 'USDJPY'] };
export const cases = () => [
  ...GAMES.map((g) => {
    const pools = Array.isArray(g.pool) ? g.pool : [g.pool];
    const configured = (g.p?.pairs as string[][] | undefined)?.[0] ?? pools.flatMap((p) => POOLS[p] ?? [p]);
    const lineup = configured.length ? configured : ['ETH', 'BTC', 'SOL'];
    return { game: g.id, engine: g.engine, kind: 'engine' as const, legs: ENGINE_TRADE[g.engine].sample(lineup) };
  }),
  { game: 'mirror-duel', engine: 'mirror-duel', kind: 'mirror' as const, legs: [{ sym: 'ETH', side: 'long' }, { sym: 'ETH', side: 'short' }] as Leg[] },
  { game: 'mirror-royale', engine: 'mirror-royale', kind: 'mirror' as const, legs: [{ sym: 'ETH', side: 'follow' }] as Leg[] },
  { game: 'mirror-squad', engine: 'mirror-squad', kind: 'mirror' as const, legs: [{ sym: 'ETH', side: 'long' }] as Leg[] },
];
export async function main() {
  const rpc = process.env.CLASHY_SIM_RPC ?? 'https://mainnet.base.org';
  const pub = createPublicClient({ chain: chainFor(8453, rpc), transport: http(rpc) });
  if (await pub.getChainId() !== 8453) throw new Error('Setup required: unsigned proof RPC must be live Base (8453)');
  const { ingestTapeUpdate } = await import('./tape.ts');
  const tape = await readLiveTape(rpc);
  tape.forEach(ingestTapeUpdate);
  const planner = unsignedPlanner(pub as PublicClient, rpc);
  const entries: SimGame[] = [];
  for (const c of cases()) {
    const entry: SimGame = { game: c.game, engine: c.engine, kind: c.kind, pass: false, legs: [] };
    try {
      (await readLiveTape(rpc, 6)).forEach(ingestTapeUpdate);
      const p = await planner.plan(c.legs, Math.min(5, Number(process.env.CLASHY_DESK_USD ?? 10)));
      for (const [i, l] of c.legs.entries()) {
        const r = p.routed[i]!, s = p.sided[i]!;
        const stock = STOCKS.find((x) => x.symbol === l.sym);
        const closedPair = stock ? (await planner.loadPairs()).find((x) => x.from === l.sym && x.schedule?.isOpen === false) : undefined;
        if (stock && closedPair) {
          let fallback: SimLeg;
          try { fallback = await simulateLeg(pub as PublicClient, rpc, `0x${randomBytes(20).toString('hex')}`, { sym: l.sym, side: 'long' }, Math.max(0.01, Math.floor(Math.min(5, Number(process.env.CLASHY_DESK_USD ?? 10)) / c.legs.length * 100) / 100), undefined, stock); }
          catch (e) { fallback = { sym: l.sym, side: 'long', pass: false, status: 'refused', reason: `Setup required: ${(e as Error).message.split('\n')[0]}` }; }
          entry.legs.push({ ...l, pass: false, status: 'closed', reason: `Veranta ${closedPair.symbol} is closed; B20 fallback is long-only`, schedule: closedPair.schedule, fallback }); continue;
        }
        if ('why' in r || 'why' in s) { entry.legs.push({ ...l, pass: false, status: 'refused', reason: `Setup required: ${'why' in r ? r.why : 'why' in s ? s.why : ''}` }); continue; }
        const trader = `0x${randomBytes(20).toString('hex')}` as Address;
        try {
          let result: SimLeg | undefined;
          for (let attempt = 0; attempt < 3; attempt++) {
            try { result = await simulateLeg(pub as PublicClient, rpc, trader, { sym: l.sym, side: s.side }, p.sizes[i]!, r.venue === 'veranta' ? r.pair : undefined, r.venue === 'uniswap' ? r.stock : undefined); break; }
            catch (e) { if (attempt === 2 || !/advanced.*order id/.test((e as Error).message)) throw e; (await readLiveTape(rpc, 6)).forEach(ingestTapeUpdate); }
          }
          if (!result) throw new Error('No lifecycle result');
          result.note = [s.note, r.venue === 'uniswap' ? r.note : undefined].filter(Boolean).join('. ') || undefined;
          const pair = (await planner.loadPairs()).find((x) => x.from === l.sym);
          if (pair?.schedule?.isOpen === false && STOCKS.some((x) => x.symbol === l.sym)) entry.legs.push({ ...l, pass: false, status: 'closed', reason: 'Veranta stock market closed', schedule: pair.schedule, fallback: result });
          else entry.legs.push(result);
        } catch (e) { const reason = (e as Error).message.split('\n')[0]; entry.legs.push({ ...l, pass: false, status: /mismatch|remained|override did not|remains after/.test(reason) ? 'failed' : 'refused', reason: `Setup required: ${reason}` }); }
      }
      entry.pass = entry.legs.length > 0 && entry.legs.every((l) => l.pass || (l.status === 'closed' && l.fallback?.pass));
      if (!entry.pass) entry.reason = entry.legs.filter((l) => !l.pass).map((l) => `${l.sym}: ${l.reason}`).join('; ');
    } catch (e) { entry.reason = `Setup required: ${(e as Error).message.split('\n')[0]}`; entry.legs = c.legs.map((l) => ({ ...l, pass: false, status: 'refused', reason: entry.reason })); }
    entries.push(entry);
    console.log(`${entry.pass ? 'PASS' : 'BLOCKED'} ${c.game}${entry.reason ? `: ${entry.reason}` : ''}`);
  }
  const proof = { generatedAt: new Date().toISOString(), chainId: 8453, rpc, signed: false, tapeUpdates: tape.length, requestedUsd: 5, roundCapUsd: Number(process.env.CLASHY_DESK_USD ?? 10), preparation: 'Unsigned prefix probes at a pinned real parent block discover order ids and net collateral; the final eth_simulateV1 replays and verifies the complete lifecycle at latest.', totals: { games: entries.length, passed: entries.filter((e) => e.pass).length, blocked: entries.filter((e) => !e.pass).length, legs: entries.reduce((n, e) => n + e.legs.length, 0), simulatedPayoutUsdc: entries.flatMap((e) => e.legs).reduce((n, l) => n + (l.payout ?? l.fallback?.payout ?? 0), 0) }, entries };
  mkdirSync(dirname(proofPath), { recursive: true }); writeFileSync(proofPath, JSON.stringify(proof, null, 2) + '\n');
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch((e) => { console.error(`BLOCKED: ${e.message}`); process.exitCode = 1; });
