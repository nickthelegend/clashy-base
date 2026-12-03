import test from 'node:test';
import assert from 'node:assert/strict';
import { signedHistory, readLiveTape } from '../src/simulate-mainnet.ts';
import { signedMove } from '../src/tape.ts';

test('ETH follow resolves from every genuine signed update in the scanned Base history', { timeout: 180_000 }, async () => {
  const rpc = process.env.CLASHY_HISTORY_RPC ?? 'https://mainnet.base.org';
  await readLiveTape(rpc);
  const history = await signedHistory(rpc, 2, true);
  const move = signedMove(history, 2);
  assert.ok(move, 'Setup required: genuine signed ETH history must include a quote 45–900 seconds older');
  assert.ok(move.follow.gapSec >= 45 && move.follow.gapSec <= 900);
  const newest = history.at(-1)!;
  const older = history.findLast((u) => newest.tsMicros - u.tsMicros >= 45e6 && newest.tsMicros - u.tsMicros <= 900e6)!;
  assert.equal(move.follow.newest.txHash, newest.tx);
  assert.equal(move.follow.older.txHash, older.tx);
  assert.equal(move.side, newest.prices.get(2)! >= older.prices.get(2)! ? 'long' : 'short');
  for (const quote of [move.follow.newest, move.follow.older]) {
    assert.match(quote.txHash, /^0x[0-9a-f]{64}$/i);
    assert.ok(quote.block > 0 && quote.publishTime > 0);
  }
});
