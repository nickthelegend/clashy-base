// Background trades on the Base fork (Nov 27): one round per engine through the trade desk, and every trade read back
// from chain. Needs the fork (bash scripts/fork.sh, port 8762) and Base mainnet reachable for the signed Pyth tape and
// Veranta's API. Nothing is mocked: the legs come from each engine's own mapping (app/src/games/kit/trade.ts), the
// perps are Veranta's real contracts on the fork, the stocks are bought on Uniswap v3's real pools.
//   node --test test/desk.test.ts
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPublicClient, http, parseAbi, type Hex } from 'viem';
import { chainFor, ADDR, STOCKS } from '../src/config.ts';
import { runTape, newest } from '../src/tape.ts';
import { createDesk, VRT, vrtAbi, type OpenLeg } from '../src/desk.ts';
import { ENGINE_TRADE, NO_TRADE } from '../../../app/src/games/kit/trade.ts';

const RPC = process.env.CLASHY_RPC ?? 'http://127.0.0.1:8762';
const chain = chainFor(31337, RPC);
const pub = createPublicClient({ chain, transport: http(RPC), pollingInterval: 250 });
const dir = mkdtempSync(join(tmpdir(), 'clashy-desk-'));
const desk = createDesk({ pub: pub as never, chain, rpc: RPC, isFork: true, keyPath: join(dir, 'key.json'), logPath: join(dir, 'runs.jsonl'), log: () => {} });
const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)']);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/**
 * Lineups the engines roll from. The first market is crypto, since a one-leg short on a stock goes to Veranta's stock perp,
 * which only has signed prices during US market hours. Stocks come in as later legs (draft, picks) and in the route test.
 */
const LINEUPS = [['ETH', 'BTC', 'NVDA'], ['BTC', 'ETH', 'AAPL'], ['ETH', 'NVDA', 'BTC']];

before(async () => {
  await pub.getChainId().catch(() => { throw new Error(`No fork at ${RPC}: start it with bash scripts/fork.sh`); });
  runTape(process.env.CLASHY_UPSTREAM_RPC ?? 'https://base-rpc.publicnode.com', { log: () => {} });
  for (let i = 0; i < 60 && !(newest(1) && newest(2)); i++) await sleep(500);
  assert.ok(newest(1) && newest(2), 'the Pyth-on-Base tape has signed BTC and ETH prices');
});

const ok = async (h?: Hex) => { assert.ok(h, 'a transaction hash'); assert.equal((await pub.getTransactionReceipt({ hash: h })).status, 'success', `${h} succeeded on chain`); };

/** A traded leg, read back from chain: the Veranta position (side, leverage, collateral) or the stock in the wallet. */
async function checkOpen(l: OpenLeg) {
  await ok(l.openTx);
  const me = desk.address()!;
  if (l.venue === 'veranta') {
    await ok(l.fillTx);
    const t = await pub.readContract({ address: VRT.storage, abi: vrtAbi, functionName: 'openTrades', args: [me, BigInt(l.pairIndex!), BigInt(l.tradeIndex!)] });
    assert.equal(t[0].toLowerCase(), me.toLowerCase(), `${l.market} position is open for the desk`);
    assert.equal(t[6], l.side === 'long', `${l.market} is a ${l.side}`);
    assert.equal(Number(t[7]) / 1e10, l.lev);
    assert.ok(Number(t[3]) / 1e6 * l.lev! >= 100, 'clears the pair minimum position');
  } else {
    const bal = await pub.readContract({ address: l.token!, abi: erc20, functionName: 'balanceOf', args: [me] });
    assert.ok(bal >= BigInt(l.units!), `the desk holds the ${l.market} it bought`);
  }
}
async function checkClosed(l: OpenLeg) {
  assert.ok(!l.error, l.error);
  await ok(l.closeTx);
  if (l.venue === 'veranta') {
    await ok(l.closeFillTx);
    const t = await pub.readContract({ address: VRT.storage, abi: vrtAbi, functionName: 'openTrades', args: [desk.address()!, BigInt(l.pairIndex!), BigInt(l.tradeIndex!)] });
    assert.notEqual(t[0].toLowerCase(), desk.address()!.toLowerCase(), `${l.market} position is closed`);
  }
  assert.ok(l.payout! > 0 && l.payout! < l.usd * 1.5, `${l.market} paid out ${l.payout} USDC for ${l.usd} in`);
  assert.ok(Math.abs(l.pnl! - (l.payout! - l.usd)) < 1e-9);
}

const engines = Object.entries(ENGINE_TRADE);
let traded = 0;
for (const [i, [engine, t]] of engines.entries()) {
  const legs = t.sample(LINEUPS[i % LINEUPS.length]!);
  if (!legs.length) {
    test(`${engine}: no direction, so no trade (NO_TRADE says why)`, () => { assert.ok(NO_TRADE[engine as keyof typeof NO_TRADE], `${engine} explains why it trades nothing`); });
    continue;
  }
  test(`${engine}: ${t.what} -> real trade on the fork, opened, read back, closed at the bell`, { timeout: 180_000 }, async () => {
    const run = await desk.open({ run: `e2e-${engine}-${Date.now()}`, game: engine, legs, usd: 10 });
    assert.equal(run.legs.length, legs.length, 'every leg is accounted for');
    const open = run.legs.filter((l): l is OpenLeg => !('setup' in l));
    for (const l of run.legs) if ('setup' in l) assert.match(l.setup, /\S/, 'a refused leg says why');
    assert.ok(open.length >= 1, `at least one leg traded (${run.legs.map((l) => ('setup' in l ? l.setup : l.market)).join('; ')})`);
    for (const l of open) {
      assert.equal(l.side, legs.find((x) => x.sym === l.sym && x.side === l.side)!.side);
      await checkOpen(l);
    }
    await sleep(2000); // the round
    const closed = await desk.close({ run: run.id });
    for (const l of closed.legs) if (!('setup' in l)) await checkClosed(l);
    traded++;
  });
}

test('every engine with a direction traded', () => { assert.equal(traded, engines.filter(([, t]) => t.sample(LINEUPS[0]!).length).length); });

test('a stock long is the B20 stock on Uniswap; a market Veranta does not list is refused with the reason', { timeout: 60_000 }, async () => {
  const run = await desk.open({ run: `e2e-route-${Date.now()}`, game: 'route', legs: [{ sym: 'AAPL', side: 'long' }, { sym: 'NOTAMARKET', side: 'long' }], usd: 5 });
  const [a, b] = run.legs as [OpenLeg, { setup: string }];
  assert.equal(a.venue, 'uniswap');
  assert.equal(a.token, STOCKS.find((s) => s.symbol === 'AAPL')!.token);
  assert.equal(a.usd, 5, 'the whole stake goes to the leg that can trade');
  assert.match(b.setup, /doesn't list NOTAMARKET/);
  await desk.close({ run: run.id });
});

test('bad requests are refused and a run trades once', async () => {
  await assert.rejects(desk.open({ run: 'x', legs: [{ sym: 'ETH', side: 'long' }], usd: 10 }), /run must be/);
  await assert.rejects(desk.open({ run: 'e2e-bad-1', legs: [], usd: 10 }), /at least one/);
  await assert.rejects(desk.open({ run: 'e2e-bad-2', legs: [{ sym: 'ETH', side: 'up' as never }], usd: 10 }), /side: long \| short/);
  await assert.rejects(desk.open({ run: 'e2e-bad-3', legs: [{ sym: 'ETH', side: 'long' }], usd: 5000 }), /usd must be/);
  await assert.rejects(desk.close({ run: 'never-opened' }), /No trades for that run/);
  const id = `e2e-once-${Date.now()}`;
  await desk.open({ run: id, legs: [{ sym: 'ETH', side: 'short' }], usd: 10 });
  await assert.rejects(desk.open({ run: id, legs: [{ sym: 'ETH', side: 'short' }], usd: 10 }), /already traded/);
  await desk.close({ run: id });
});

test('off the fork the desk refuses until it has a funded wallet and the go', async () => {
  const saved = process.env.CLASHY_DESK_KEY;
  delete process.env.CLASHY_DESK_KEY;
  const main = createDesk({ pub: pub as never, chain, rpc: RPC, isFork: false, keyPath: join(dir, 'none.json'), logPath: join(dir, 'none.jsonl'), log: () => {} });
  await assert.rejects(main.open({ run: 'e2e-main-1', legs: [{ sym: 'ETH', side: 'long' }], usd: 10 }), /Setup required/);
  if (saved) process.env.CLASHY_DESK_KEY = saved;
  assert.equal(ADDR.usdc, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913');
});
