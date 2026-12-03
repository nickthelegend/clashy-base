import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicClient, http } from 'viem';
import { createDesk, deskLimits, pairForSymbol } from '../src/desk.ts';
import { chainFor } from '../src/config.ts';
const rpc = 'https://mainnet.base.org';
const planner = createDesk({ pub: createPublicClient({ transport: http(rpc) }) as never, chain: chainFor(8453, rpc), rpc, isFork: false, unsigned: true, keyPath: '', logPath: '', log: () => {} });

test('real pair minima increase each even share within the separate hard maximum', async () => {
  const pairs = await planner.loadPairs();
  const plan = await planner.plan([{ sym: 'XRP', side: 'long' }, { sym: 'DOGE', side: 'short' }], 10);
  for (const [i, sym] of ['XRP', 'DOGE'].entries()) {
    const p = pairForSymbol(pairs, sym)!;
    assert.ok(p, `${sym} is listed`);
    const minimum = Math.ceil(p.pairMinLevPosUSDC * 1.02 / p.leverages.maxLeverage * 100) / 100;
    assert.equal(plan.sizes[i], Math.max(5, minimum));
  }
  assert.ok(plan.total <= deskLimits().max);
});
test('a market minimum is never reduced to spend a remainder; later legs are explicitly skipped in game order', async () => {
  const saved = process.env.CLASHY_DESK_MAX_USD;
  process.env.CLASHY_DESK_MAX_USD = '15';
  try {
    const plan = await planner.plan([{ sym: 'VVV', side: 'long' }, { sym: 'VVV', side: 'short' }, { sym: 'ETH', side: 'long' }], 10);
    assert.ok(plan.sizes[0]! >= 10.2);
    assert.ok(plan.total <= 15);
    for (const route of plan.routed.slice(1)) assert.ok('why' in route && route.why === 'Not traded: round maximum $15 reached');
    assert.equal(plan.sizes[1], undefined);
    assert.equal(plan.sizes[2], undefined);
    const daily = await planner.plan([{ sym: 'VVV', side: 'long' }], 1, 100);
    assert.equal(daily.total, 0);
    assert.ok('why' in daily.routed[0]! && /daily cap/.test(daily.routed[0].why));
  } finally { if (saved === undefined) delete process.env.CLASHY_DESK_MAX_USD; else process.env.CLASHY_DESK_MAX_USD = saved; }
});
