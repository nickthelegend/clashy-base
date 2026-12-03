// Builds unsigned calls and verifies player receipts. This module never constructs a signing wallet.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { encodeFunctionData, formatUnits, parseEventLogs, type Address, type Hex, type PublicClient } from 'viem';
import { deskAuthMessage } from '../../../app/src/chain/desk-auth.ts';
import { ADDR } from './config.ts';
import { builderSuffix } from './attribution.ts';
import { createDesk, deskLimits, DeskRefused, erc20, QUOTER_V2, quoterAbi, routerAbi, VRT, vrtAbi, vget, type Leg, type OpenLeg } from './desk.ts';
import { approveTx, type UnsignedTx } from './simulate-mainnet.ts';
import { chainFor } from './config.ts';

export type Auth = { address: Address; expires: number; signature: Hex };
export type PlayerTx = UnsignedTx & { gasUsed: string; label: 'approve' | 'open' | 'close' };
export type PlayerLeg = Partial<Omit<OpenLeg, 'side'>> & Leg & { usd: number; transactions: PlayerTx[]; closeTransactions?: PlayerTx[]; setup?: string; tradeIndex?: number; expectedUnits?: string; orderId?: string; closeOrderId?: string };
export type PlayerRun = { id: string; game: string; trader: Address; at: number; chain: number; legs: PlayerLeg[]; reservedUsd?: number; closedAt?: number };
type Body = { run?: string; trader?: Address; auth?: Auth; game?: string; legs?: Leg[]; usd?: number; leg?: number; hash?: Hex };
const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const enc = (abi: readonly unknown[], functionName: string, args: unknown[]) => encodeFunctionData({ abi, functionName, args } as never);
const withSuffix = (tx: UnsignedTx): UnsignedTx => { const s = builderSuffix(); return { to: tx.to, data: s ? `${tx.data}${s.slice(2)}` as Hex : tx.data, value: BigInt(tx.value).toString() }; };

export function createPlayerDesk(o: { pub: PublicClient; rpc: string; chainId: number; logPath: string; proofPath: string }) {
  const { pub, rpc, chainId } = o;
  const planner = createDesk({ pub, chain: chainFor(chainId, rpc), rpc, isFork: false, unsigned: true, keyPath: '', logPath: '', log: () => {} });
  const runs = new Map<string, PlayerRun>();
  if (existsSync(o.logPath)) for (const line of readFileSync(o.logPath, 'utf8').split('\n')) { try { const r = JSON.parse(line) as PlayerRun; runs.set(r.id, r); } catch { /* partial trailing record */ } }
  const save = (r: PlayerRun) => { runs.set(r.id, r); mkdirSync(dirname(o.logPath), { recursive: true }); appendFileSync(o.logPath, JSON.stringify(r) + '\n'); };
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T,>(fn: () => Promise<T>) => { const p = queue.then(fn, fn); queue = p.catch(() => undefined); return p; };
  async function authorize(action: string, b: Body) {
    if (!b.trader || !/^0x[0-9a-f]{40}$/i.test(b.trader) || !b.auth || !same(b.trader, b.auth.address)) throw new DeskRefused('trader must be the connected wallet’s own address');
    const { expires, signature } = b.auth;
    if (!Number.isSafeInteger(expires) || expires < Date.now() || expires > Date.now() + 5 * 60_000) throw new DeskRefused('Wallet ownership proof expired; sign again');
    if (!await pub.verifyMessage({ address: b.trader, message: deskAuthMessage(action, chainId, b as Record<string, unknown>, expires), signature }).catch(() => false)) throw new DeskRefused('trader must be the connected wallet’s own address (invalid wallet proof)');
    if (!/^[\w-]{4,80}$/.test(b.run ?? '')) throw new DeskRefused('run must be the practice run id');
    return b.trader;
  }
  function own(b: Body) {
    const r = runs.get(b.run!);
    if (!r || !same(r.trader, b.trader)) throw new DeskRefused('No trades for this wallet and run');
    return r;
  }
  const remaining = (trader: Address) => {
    const today = new Date().toISOString().slice(0, 10);
    const spent = [...runs.values()].filter((r) => same(r.trader, trader) && new Date(r.at).toISOString().slice(0, 10) === today).reduce((n, r) => n + (r.reservedUsd === undefined ? r.legs.reduce((a, l) => a + (l.setup ? 0 : Math.round(l.usd * 100)), 0) : Math.round(r.reservedUsd * 100)), 0);
    return Math.max(0, Math.floor(deskLimits().day * 100) - spent);
  };
  async function estimate(trader: Address, txs: (UnsignedTx & { label: PlayerTx['label'] })[]): Promise<PlayerTx[]> {
    const calls = txs.map((t) => ({ from: trader, to: t.to, data: t.data, value: `0x${BigInt(t.value).toString(16)}`, gas: '0x3d0900' }));
    const result = await pub.request({ method: 'eth_simulateV1' as never, params: [{ blockStateCalls: [{ calls }], validation: false }, 'latest'] as never }) as unknown as { calls: { status: string; gasUsed: string; error?: { message: string } }[] }[];
    return txs.map((t, i) => {
      const c = result[0]?.calls[i];
      if (c?.status !== '0x1' || c.error) throw new DeskRefused(`Setup required: ${t.label} simulation refused: ${c?.error?.message ?? 'no successful result'}`);
      return { ...t, gasUsed: BigInt(c.gasUsed).toString() };
    });
  }
  const allowance = (token: Address, trader: Address, spender: Address) => pub.readContract({ address: token, abi: erc20, functionName: 'allowance', args: [trader, spender] });
  async function transactions(trader: Address, tx: UnsignedTx, token: Address, spender: Address, amount: bigint, label: 'open' | 'close') {
    const txs: (UnsignedTx & { label: PlayerTx['label'] })[] = [];
    if (await allowance(token, trader, spender) < amount) txs.push({ ...withSuffix(approveTx(token, spender, amount)), label: 'approve' });
    txs.push({ ...withSuffix(tx), label });
    return estimate(trader, txs);
  }
  const swapTx = (trader: Address, tokenIn: Address, tokenOut: Address, fee: number, amountIn: bigint, min: bigint): UnsignedTx => ({ to: ADDR.swapRouter02, data: enc(routerAbi, 'exactInputSingle', [{ tokenIn, tokenOut, fee, recipient: trader, amountIn, amountOutMinimum: min, sqrtPriceLimitX96: 0n }]), value: '0' });
  const quote = async (tokenIn: Address, tokenOut: Address, amountIn: bigint, fee: number) => (await pub.simulateContract({ address: QUOTER_V2, abi: quoterAbi, functionName: 'quoteExactInputSingle', args: [{ tokenIn, tokenOut, amountIn, fee, sqrtPriceLimitX96: 0n }] })).result[0];

  async function build(b: Body) {
    const trader = await authorize('build', b);
    return serial(async () => {
      const previous = runs.get(b.run!);
      if (previous) { own(b); if (previous.reservedUsd || !previous.legs.every((l) => l.setup && !l.openTx)) return previous; }
      if (!Array.isArray(b.legs) || b.legs.length < 1 || b.legs.length > 8 || b.legs.some((l) => !/^[A-Za-z0-9.]{1,16}$/.test(l.sym) || !['long', 'short', 'follow'].includes(l.side))) throw new DeskRefused('legs: 1–8 valid { sym, side: long | short | follow }');
      if (!Number.isFinite(b.usd) || b.usd! < 1 || b.usd! > 1000) throw new DeskRefused('usd must be between 1 and 1000');
      const { round, max } = deskLimits();
      const budget = Math.min(Math.floor(max * 100), remaining(trader));
      if (budget < Math.round(Math.min(b.usd!, round) * 100)) throw new DeskRefused('This wallet’s daily trade budget is used up; resumes at 00:00 UTC');
      const plan = await planner.plan(b.legs, Math.min(b.usd!, round), budget);
      const run: PlayerRun = { id: b.run!, game: String(b.game ?? '').slice(0, 80), at: Date.now(), trader, chain: chainId, legs: [] };
      const indices = new Map<number, number>();
      for (const [i, l] of b.legs.entries()) {
        const r = plan.routed[i]!, s = plan.sided[i]!;
        const usd = plan.sizes[i] ?? 0;
        if ('why' in r || 'why' in s) { run.legs.push({ ...l, usd: 0, transactions: [], setup: 'why' in r ? r.why : 'why' in s ? s.why : '' }); continue; }
        const leg: PlayerLeg = { sym: l.sym, side: s.side, usd, transactions: [], venue: r.venue, ...('follow' in s ? { follow: s.follow } : {}), note: [s.note, r.venue === 'uniswap' ? r.note : undefined].filter(Boolean).join('. ') || undefined };
        try {
          const amount = BigInt(Math.round(usd * 1e6));
          if (r.venue === 'veranta') {
            const p = r.pair;
            const { price } = await planner.freshUpdate(p.lazerFeed!.feedId, l.sym);
            const lev = Math.min(p.leverages.maxLeverage, Math.max(p.leverages.minLeverage, 2, Math.ceil(p.pairMinLevPosUSDC * 1.02 / usd)));
            const tradeIndex = indices.get(p.index) ?? Number(await pub.readContract({ address: VRT.storage, abi: vrtAbi, functionName: 'firstEmptyTradeIndex', args: [trader, BigInt(p.index)] }));
            indices.set(p.index, tradeIndex + 1);
            const tx = await vget<UnsignedTx>(`/v2/trade/open?pairIndex=${p.index}&trader=${trader}&side=${s.side}&orderType=market&collateralUsdc=${usd}&leverage=${lev}&openPrice=${price}&slippagePercent=1&skipValidation=true`);
            if (!same(tx.to, VRT.router)) throw new DeskRefused('Veranta returned an unexpected router');
            Object.assign(leg, { pairIndex: p.index, tradeIndex, lev, market: p.symbol, entry: price, collateral: usd });
            leg.transactions = await transactions(trader, tx, ADDR.usdc, VRT.storage, amount, 'open');
          } else {
            const units = await quote(ADDR.usdc, r.stock.token, amount, r.stock.fee);
            Object.assign(leg, { token: r.stock.token, fee: r.stock.fee, market: `${r.stock.symbol}c`, expectedUnits: units.toString(), entry: usd / (Number(units) / 1e8), collateral: usd });
            leg.transactions = await transactions(trader, swapTx(trader, ADDR.usdc, r.stock.token, r.stock.fee, amount, units * 99n / 100n), ADDR.usdc, ADDR.swapRouter02, amount, 'open');
          }
        } catch (e) { leg.setup = `Setup required: ${(e as Error).message.split('\n')[0]}`; leg.transactions = []; }
        run.legs.push(leg);
      }
      run.reservedUsd = run.legs.reduce((n, l) => n + (l.setup ? 0 : Math.round(l.usd * 100)), 0) / 100;
      save(run); // includes reservations: concurrent builds and process restarts cannot evade the daily cap
      return run;
    });
  }
  const position = (r: PlayerRun, l: PlayerLeg) => pub.readContract({ address: VRT.storage, abi: vrtAbi, functionName: 'openTrades', args: [r.trader, BigInt(l.pairIndex!), BigInt(l.tradeIndex!)] });
  async function buildClose(b: Body) {
    await authorize('build-close', b);
    return serial(async () => {
      const r = own(b);
      for (const l of r.legs) {
        if (!l.setup && !l.openTx) { l.setup = 'No open was recorded before closing was requested'; continue; }
        if (l.setup || !l.openTx || !l.fillTx && l.venue === 'veranta' || l.closeFillTx || l.venue === 'uniswap' && l.closeTx) continue;
        if (l.venue === 'veranta') {
          const t = await position(r, l);
          if (!same(t[0], r.trader)) throw new DeskRefused('Position already closed or liquidated');
          const pair = (await planner.loadPairs()).find((p) => p.index === l.pairIndex)!;
          const { price } = await planner.freshUpdate(pair.lazerFeed!.feedId, l.sym);
          const tx = await vget<UnsignedTx>(`/v2/trade/close?pairIndex=${l.pairIndex}&trader=${r.trader}&tradeIndex=${l.tradeIndex}&collateralToCloseUsdc=${formatUnits(t[3], 6)}&expectedPrice=${price}&skipValidation=true`);
          if (!same(tx.to, VRT.router)) throw new DeskRefused('Veranta returned an unexpected close router');
          l.closeTransactions = await estimate(r.trader, [{ ...withSuffix(tx), label: 'close' }]);
        } else {
          const units = BigInt(l.units!);
          const out = await quote(l.token!, ADDR.usdc, units, l.fee!);
          l.closeTransactions = await transactions(r.trader, swapTx(r.trader, l.token!, ADDR.usdc, l.fee!, units, out * 99n / 100n), l.token!, ADDR.swapRouter02, units, 'close');
        }
      }
      save(r); return r;
    });
  }
  function incoming(logs: { address: Address; topics: Hex[]; data: Hex }[], token: Address, trader: Address) {
    const transfers = parseEventLogs({ abi: erc20, logs: logs as never, eventName: 'Transfer' }) as unknown as { address: Address; args: { to: Address; value: bigint } }[];
    return transfers.filter((x) => same(x.address, token) && same(x.args.to, trader)).reduce((n, x) => n + x.args.value, 0n);
  }
  function proof(r: PlayerRun) {
    if (chainId !== 8453) return;
    const data = existsSync(o.proofPath) ? JSON.parse(readFileSync(o.proofPath, 'utf8')) as { runs: PlayerRun[] } : { runs: [] };
    const i = data.runs.findIndex((x) => x.id === r.id && same(x.trader, r.trader));
    if (i < 0) data.runs.push(r); else data.runs[i] = r;
    mkdirSync(dirname(o.proofPath), { recursive: true });
    writeFileSync(`${o.proofPath}.tmp`, JSON.stringify(data, null, 2) + '\n'); renameSync(`${o.proofPath}.tmp`, o.proofPath);
  }
  async function record(b: Body, closing = false) {
    await authorize(closing ? 'record-close' : 'record', b);
    return serial(async () => {
      const r = own(b), l = r.legs[b.leg!];
      if (!Number.isInteger(b.leg) || !l || l.setup || !/^0x[0-9a-f]{64}$/i.test(b.hash ?? '')) throw new DeskRefused('leg and hash must identify a built trade');
      const txs = closing ? l.closeTransactions : l.transactions;
      if (!txs?.length) throw new DeskRefused('Build the transaction before recording it');
      const existing = closing ? l.closeTx : l.openTx;
      if (existing && existing !== b.hash) throw new DeskRefused('This leg already recorded a different transaction');
      if (closing && (l.venue === 'uniswap' ? l.closeTx : l.closeFillTx) || !closing && (l.venue === 'uniswap' ? l.openTx : l.fillTx)) return r;
      const rc = await pub.waitForTransactionReceipt({ hash: b.hash!, timeout: 60_000 });
      if (rc.status !== 'success') throw new DeskRefused('Player transaction reverted');
      if (l.venue === 'veranta') {
        const log = rc.logs.find((x) => same(x.address, VRT.router) && x.topics[0] === '0xdf4eefe414d2dc9d6c031eb82661052d92b0a4f41e6b8a291d45045a000b90a3' && same(`0x${x.topics[1]?.slice(-40)}`, r.trader));
        if (!log || BigInt(`0x${log.data.slice(2, 66)}`) !== BigInt(l.pairIndex!) || BigInt(`0x${log.data.slice(66, 130)}`) !== (closing ? 0n : 1n)) throw new DeskRefused('Receipt has no matching order for this wallet, pair and action');
        if (!closing) {
          const transfers = parseEventLogs({ abi: erc20, logs: rc.logs as never, eventName: 'Transfer' }) as unknown as { address: Address; args: { from: Address; value: bigint } }[];
          const deposited = transfers.filter((x) => same(x.address, ADDR.usdc) && same(x.args.from, r.trader)).reduce((n, x) => n + x.args.value, 0n);
          if (deposited !== BigInt(Math.round(l.usd * 1e6))) throw new DeskRefused('Order collateral deposit differs from this wallet’s built trade');
        }
        const id = planner.orderIdOf([log] as never);
        Object.assign(l, closing ? { closeTx: b.hash, closeOrderId: id.toString() } : { openTx: b.hash, orderId: id.toString() }); save(r); proof(r);
        const done = async () => same((await position(r, l))[0], r.trader) !== closing;
        let fill: Hex | undefined;
        // Impersonation is confined to an explicitly verified chain-31337 local fork.
        if (chainId === 31337 && /^http:\/\/(127\.0\.0\.1|localhost)(:|\/)/.test(rpc) && await pub.getChainId() === 31337) {
          const pair = (await planner.loadPairs()).find((p) => p.index === l.pairIndex)!;
          fill = await planner.fillOrder(id, (await planner.freshUpdate(pair.lazerFeed!.feedId, l.sym)).update);
        } else fill = await planner.awaitOperator(id, rc.blockNumber, done);
        if (!fill || !await done()) throw new DeskRefused('Setup required: operator fill is not yet verified; retry recording this hash');
        const fr = await pub.getTransactionReceipt({ hash: fill });
        if (fr.status !== 'success') throw new DeskRefused('Operator fill reverted');
        if (closing) {
          l.closeFillTx = fill; l.payout = Number(incoming(fr.logs as never, ADDR.usdc, r.trader)) / 1e6; l.pnl = l.payout - l.usd;
        } else {
          const t = await position(r, l);
          if (t[6] !== (l.side === 'long') || Number(t[7]) / 1e10 !== l.lev || t[3] <= 0n || t[3] > BigInt(Math.round(l.usd * 1e6))) throw new DeskRefused('Filled position side, leverage or collateral differs from built trade');
          l.fillTx = fill; l.collateral = Number(t[3]) / 1e6; l.entry = Number(t[5]) / 1e10;
        }
      } else {
        const tx = await pub.getTransaction({ hash: b.hash! });
        const last = txs[txs.length - 1]!;
        const direct = same(tx.from, r.trader) && same(tx.to ?? '', last.to) && tx.input === last.data && tx.value === BigInt(last.value);
        // A smart-wallet batch is submitted by an EntryPoint or bundler. Verify the wallet's exact token spend
        // instead of treating the bundler as the trader. The output must also satisfy the built quote's floor.
        const tokenIn = closing ? l.token! : ADDR.usdc;
        const wanted = closing ? BigInt(l.units!) : BigInt(Math.round(l.usd * 1e6));
        const spent = parseEventLogs({ abi: erc20, logs: rc.logs as never, eventName: 'Transfer' }) as unknown as { address: Address; args: { from: Address; value: bigint } }[];
        const walletSpend = spent.filter((x) => same(x.address, tokenIn) && same(x.args.from, r.trader)).reduce((n, x) => n + x.args.value, 0n);
        if (!direct && (!await pub.getCode({ address: r.trader }) || walletSpend !== wanted)) throw new DeskRefused('Stock receipt must spend this wallet’s exact built amount');
        if (closing) { l.closeTx = b.hash; l.payout = Number(incoming(rc.logs as never, ADDR.usdc, r.trader)) / 1e6; l.pnl = l.payout - l.usd; }
        else { const units = incoming(rc.logs as never, l.token!, r.trader); if (units < BigInt(l.expectedUnits!) * 99n / 100n) throw new DeskRefused('Stock received is below the built minimum'); l.units = units.toString(); l.openTx = b.hash; }
      }
      if (closing && r.legs.every((x) => x.setup || !x.openTx || (x.venue === 'veranta' ? x.closeFillTx : x.closeTx))) r.closedAt = Date.now();
      save(r); proof(r); return r;
    });
  }
  return { build, buildClose, record: (b: Body) => record(b), recordClose: (b: Body) => record(b, true), get: (id: string) => runs.get(id) ?? null };
}
