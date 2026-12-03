import test from 'node:test';
import assert from 'node:assert/strict';
import { replayPriceReady } from '../src/tape.ts';
import { usesForkOperator } from '../src/desk.ts';

test('production always waits for the venue operator, including on a loopback Base RPC', () => {
  assert.equal(usesForkOperator(8453, 'http://localhost:8545'), false);
  assert.equal(usesForkOperator(8453, 'https://mainnet.base.org', true), false);
  assert.equal(usesForkOperator(8453, 'http://127.0.0.1:8763', true), true);
  assert.equal(usesForkOperator(31337, 'http://chain:8762'), true);
});

test('archive delivery waits for the complete signed timestamp, including its fractional second', () => {
  assert.equal(replayPriceReady({ tsMicros: 1_795_467_979_050_000 }, 1_795_467_979_000), false);
  assert.equal(replayPriceReady({ tsMicros: 1_795_467_979_050_000 }, 1_795_467_980_000), true);
  assert.equal(replayPriceReady({ tsMicros: 1_795_467_980_000_000 }, 1_795_467_979_000), false);
  assert.equal(replayPriceReady({ tsMicros: 1_795_467_968_000_000 }, 1_795_467_979_000), true);
});
