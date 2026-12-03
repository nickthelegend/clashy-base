// Background trades on the Base fork (Nov 27): one round per engine through the trade desk, and every trade read back
// from chain. Needs the fork (bash scripts/fork.sh, port 8762) and Base mainnet reachable for the signed Pyth tape and
// Veranta's API. Nothing is mocked: the legs come from each engine's own mapping (app/src/games/kit/trade.ts), the
// perps are Veranta's real contracts on the fork, the stocks are bought on Uniswap v3's real pools.
//   node --test test/desk.test.ts
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPublicClient, encodeAbiParameters, http, keccak256, pad, parseAbi, toHex, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { chainFor, ADDR, STOCKS } from '../src/config.ts';
import { runTape, newest, tapeTime, tapeUpdates } from '../src/tape.ts';
import { createDesk, VRT, vrtAbi, type OpenLeg } from '../src/desk.ts';
import { GAMES } from '../../../app/src/games/catalog.ts';
import { gameMarkets, gameLineup } from '../../../app/src/games/pools.ts';
import { loadQuizCoins, type QuizCoin } from '../../../app/src/games/quiz-pool.ts';
import { mkt } from '../src/mkt.ts';
import { ENGINE_TRADE } from '../../../app/src/games/kit/trade.ts';

const RPC = process.env.CLASHY_RPC ?? 'http://127.0.0.1:8762';
const chain = chainFor(31337, RPC);
const pub = createPublicClient({ chain, transport: http(RPC), pollingInterval: 250 });
const dir = mkdtempSync(join(tmpdir(), 'clashy-desk-'));
const desk = createDesk({ pub: pub as never, chain, rpc: RPC, isFork: true, keyPath: join(dir, 'key.json'), logPath: join(dir, 'runs.jsonl'), log: () => {} });
const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)']);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: Record<string, unknown>[] = [];
let quiz: QuizCoin[] = [];
let quizError = '';
const cachedMarket = async (path: string) => { const r = await fetch(`${process.env.CLASHY_RELAY ?? 'http://127.0.0.1:8797'}/mkt${path}`); if (!r.ok) throw new Error(`Market cache ${path}: HTTP ${r.status}`); return r.json(); };
let markets: ReturnType<typeof gameMarkets> = [];
const saveResults = () => { mkdirSync(new URL('../../../docs/proof/', import.meta.url), { recursive: true }); writeFileSync(new URL('../../../docs/proof/desk-e2e.json', import.meta.url), JSON.stringify({ generatedAt: new Date().toISOString(), replay: process.env.CLASHY_REPLAY_FORK === '1', results }, null, 2) + '\n'); };

before(async () => {
  assert.equal(await pub.getChainId().catch(() => { throw new Error(`No fork at ${RPC}: start it with bash scripts/fork.sh`); }), 31337, 'desk e2e signs only on the local chain-31337 fork');
  const catalog = await mkt('/veranta/v2/pairs');
  assert.equal(catalog.status, 200);
  markets = gameMarkets(JSON.parse(catalog.body).data);
  quiz = await loadQuizCoins((path) => cachedMarket(`/gecko${path}`), markets, true).catch((e: Error) => { quizError = e.message; return []; });
  void runTape(process.env.CLASHY_UPSTREAM_RPC ?? 'https://base-rpc.publicnode.com', { forkRpc: RPC });
  for (let i = 0; i < 240 && !(newest(1) && newest(2)); i++) await sleep(500);
  assert.ok(newest(1) && newest(2), 'the Pyth-on-Base tape has signed BTC and ETH prices');
  // follow legs compare against the price a minute ago, so the tape needs a minute and a half of history first
  const span = () => { const u = tapeUpdates(); return u.length ? (u[u.length - 1]!.tsMicros - u[0]!.tsMicros) / 1e6 : 0; };
  const caughtUp = () => [1, 2].every((id) => tapeTime() - (newest(id)?.tsMicros ?? 0) / 1000 <= 10_000);
  for (let i = 0; i < 360 && (span() < 95 || !caughtUp()); i++) await sleep(500);
  assert.ok(span() >= 95, `the tape holds ${span().toFixed(0)} s of signed prices`);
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
  assert.ok(!l.error, l.error ?? 'close succeeded');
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

  test(`${engine}: ${t.what} -> real trade on the fork, opened, read back, closed at the bell`, { timeout: 180_000 }, async () => {
    const games = GAMES.filter((g) => g.engine === engine);
    const game = games[i % games.length]!;
    const pool = gameLineup(game, markets, quiz);
    const lineup = game.p?.pairs ? pool : [...pool.slice(i % Math.max(pool.length, 1)), ...pool.slice(0, i % Math.max(pool.length, 1))];
    const legs = t.sample(lineup);
    const record: Record<string, unknown> = { engine, game: game.id, lineup, requested: legs, opened: false, readBack: false, closed: false };
    results.push(record); saveResults();
    try {
    assert.ok(lineup.length, `No eligible Veranta markets for ${game.id}${quizError ? `: ${quizError}` : ''}`);
    const run = await desk.open({ run: `e2e-${engine}-${Date.now()}`, game: game.id, legs, usd: 10 });
    record.legs = run.legs;
    record.opened = run.legs.some((l) => !('setup' in l) && l.venue === 'veranta');
    record.refused = run.legs.filter((l) => 'setup' in l); saveResults();
    assert.equal(run.legs.length, legs.length, 'every leg is accounted for');
    const open = run.legs.filter((l): l is OpenLeg => !('setup' in l));
    for (const l of run.legs) if ('setup' in l) assert.match(l.setup, /\S/, 'a refused leg says why');
    assert.ok(open.length >= 1, `at least one leg traded (${run.legs.map((l) => ('setup' in l ? l.setup : l.market)).join('; ')})`);
    assert.ok(open.some((l) => l.venue === 'veranta'), `${engine} opened a perp: ${JSON.stringify(run.legs)}`);
    for (const l of open) {
      const asked = legs.find((x) => x.sym === l.sym && (x.side === l.side || x.side === 'follow'))!;
      if (asked.side === 'follow') assert.match(l.note ?? '', /(rose|fell) [\d.]+% in the last \d+ s of signed Pyth prices, so a (long|short)/, 'a follow leg says which move it took');
      else assert.equal(l.side, asked.side);
      assert.ok(l.venue === 'veranta' || /closed/.test(l.note ?? ''), `${l.market}: a perp, or a stock bought only because its perp is closed`);
      await checkOpen(l);
    }
    record.readBack = true; saveResults();
    await sleep(2000); // the round
    const closed = await desk.close({ run: run.id });
    for (const l of closed.legs) if (!('setup' in l)) await checkClosed(l);
    record.closed = true; record.legs = closed.legs; traded++;
    } catch (e) { record.reason = (e as Error).message; throw e; } finally { saveResults(); }
  });
}


test('every engine with a direction traded, and every game opened a real perp', () => {
  assert.equal(traded, engines.length, 'all engines traded');
});

test('a stock long is Veranta\'s stock perp while it is open, else the B20 stock on Uniswap with the reason; a market Veranta does not list is refused', { timeout: 120_000 }, async () => {
  const run = await desk.open({ run: `e2e-route-${Date.now()}`, game: 'route', legs: [{ sym: 'AAPL', side: 'long' }, { sym: 'NOTAMARKET', side: 'long' }], usd: 5 });
  const [stockLeg, refused] = run.legs;
  assert.ok(stockLeg && !('setup' in stockLeg), stockLeg && 'setup' in stockLeg ? stockLeg.setup : 'No stock route result');
  const a = stockLeg as OpenLeg, b = refused as { setup: string };
  if (a.venue === 'veranta') assert.match(a.market, /AAPL/);
  else {
    assert.equal(a.token, STOCKS.find((s) => s.symbol === 'AAPL')!.token);
    assert.match(a.note ?? '', /market is closed right now, so the desk bought the Coinbase stock token instead of a perp/);
  }
  await checkOpen(a);
  if (a.venue === 'veranta') assert.ok(a.usd >= 5, 'the stock perp may need more collateral than the requested stake on the fork');
  else assert.equal(a.usd, 5, 'the whole stake goes to the stock leg');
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
  const request = { run: id, legs: [{ sym: 'ETH', side: 'short' as const }], usd: 10 };
  const [first, duplicate] = await Promise.allSettled([desk.open(request), desk.open(request)]);
  assert.equal(first.status, 'fulfilled');
  assert.ok(duplicate.status === 'rejected' && /already traded/.test(duplicate.reason.message));
  await desk.close({ run: id });
});

test('off the fork the desk refuses until it has a funded wallet and the go', async () => {
  const saved = process.env.CLASHY_DESK_KEY;
  delete process.env.CLASHY_DESK_KEY;
  const main = createDesk({ pub: pub as never, chain, rpc: RPC, isFork: false, keyPath: join(dir, 'none.json'), logPath: join(dir, 'none.jsonl'), log: () => {} });
  await assert.rejects(main.open({ run: 'e2e-main-1', legs: [{ sym: 'ETH', side: 'long' }], usd: 10 }), /Setup required: background trades on Base mainnet need the desk wallet/);
  if (saved) process.env.CLASHY_DESK_KEY = saved;
  assert.equal(ADDR.usdc, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913');
});

test('the mainnet path (live switch, real balances, the $10 round cap and the daily cap), run on the fork', { timeout: 180_000 }, async () => {
  // a desk that isn't the fork desk: CLASHY_DESK_KEY, no faucet, its USDC put there up front (as golive.ts deploy hands it out)
  const key = generatePrivateKey();
  const me = privateKeyToAccount(key).address;
  const saved = { k: process.env.CLASHY_DESK_KEY, live: process.env.CLASHY_DESK_LIVE, day: process.env.CLASHY_DESK_DAILY_USD, round: process.env.CLASHY_DESK_USD };
  process.env.CLASHY_DESK_KEY = key;
  delete process.env.CLASHY_DESK_LIVE;
  process.env.CLASHY_DESK_DAILY_USD = '15';
  process.env.CLASHY_DESK_USD = '10';
  try {
    const off = createDesk({ pub: pub as never, chain, rpc: RPC, isFork: false, keyPath: join(dir, 'm.json'), logPath: join(dir, 'm.jsonl'), log: () => {} });
    await assert.rejects(off.open({ run: 'e2e-main-off', legs: [{ sym: 'ETH', side: 'long' }], usd: 10 }), /CLASHY_DESK_LIVE=1/);
    process.env.CLASHY_DESK_LIVE = '1';
    const m = createDesk({ pub: pub as never, chain, rpc: RPC, isFork: false, keyPath: join(dir, 'm.json'), logPath: join(dir, 'm.jsonl'), log: () => {} });
    // no ETH, no USDC: refused with what to top up
    await assert.rejects(m.open({ run: 'e2e-main-empty', legs: [{ sym: 'ETH', side: 'long' }], usd: 10 }), /ETH: it needs gas/);
    await pub.request({ method: 'anvil_setBalance' as never, params: [me, '0x2386F26FC10000'] as never }); // 0.01 ETH
    const slot = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [me, 9n]));
    await pub.request({ method: 'anvil_setStorageAt' as never, params: [ADDR.usdc, slot, pad(toHex(30_000_000n))] as never }); // 30 USDC
    // asks $40: the round puts in $10
    const run = await m.open({ run: `e2e-main-${Date.now()}`, game: 'cap', legs: [{ sym: 'ETH', side: 'short' }], usd: 40 });
    const [l] = run.legs as OpenLeg[];
    assert.ok(l && !('setup' in l), `traded: ${JSON.stringify(run.legs)}`);
    assert.equal(l.usd, 10, 'the mainnet round cap');
    await checkOpenFor(l, me);
    await m.close({ run: run.id });
    assert.equal(m.limits()!.spentToday, 10);
    // The $1 request fits today's remaining dollar, but an ETH perp needs more.
    process.env.CLASHY_DESK_DAILY_USD = '11';
    const small = await m.open({ run: 'e2e-main-minimum', legs: [{ sym: 'ETH', side: 'short' }], usd: 1 });
    const refused = small.legs[0]!;
    assert.ok('setup' in refused && /remaining desk budget/.test(refused.setup));
    assert.equal(m.limits()!.spentToday, 10);
    process.env.CLASHY_DESK_DAILY_USD = '15';
    // $10 more would pass the $15 daily cap
    await assert.rejects(m.open({ run: `e2e-main-cap-${Date.now()}`, legs: [{ sym: 'ETH', side: 'long' }], usd: 10 }), /budget is used up/);
    // A VVV minimum and a stock fallback share the same remaining $11.
    process.env.CLASHY_DESK_USD = '11';
    process.env.CLASHY_DESK_DAILY_USD = '21';
    const mixed = await m.open({ run: 'e2e-main-mixed', legs: [{ sym: 'VVV', side: 'long' }, { sym: 'AAPL', side: 'long' }], usd: 10 });
    const [perp, stock] = mixed.legs;
    assert.ok(perp && !('setup' in perp) && perp.venue === 'veranta');
    assert.ok(stock && !('setup' in stock) && stock.venue === 'uniswap');
    await checkOpenFor(perp, me);
    await ok(stock.openTx);
    assert.equal(Math.round((perp.usd + stock.usd) * 100), 1100);
    assert.equal(m.limits()!.spentToday, 21);
    const closed = await m.close({ run: mixed.id });
    for (const leg of closed.legs) if (!('setup' in leg)) await ok(leg.closeTx);
  } finally {
    for (const [k, v] of [['CLASHY_DESK_KEY', saved.k], ['CLASHY_DESK_LIVE', saved.live], ['CLASHY_DESK_DAILY_USD', saved.day], ['CLASHY_DESK_USD', saved.round]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

async function checkOpenFor(l: OpenLeg, me: `0x${string}`) {
  await ok(l.openTx);
  const t = await pub.readContract({ address: VRT.storage, abi: vrtAbi, functionName: 'openTrades', args: [me, BigInt(l.pairIndex!), BigInt(l.tradeIndex!)] });
  assert.equal(t[0].toLowerCase(), me.toLowerCase(), 'the position is open for the mainnet desk wallet');
}
