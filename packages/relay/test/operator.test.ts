import test from 'node:test';
import assert from 'node:assert/strict';
import { usesForkOperator } from '../src/desk.ts';

test('production always waits for the venue operator, including on a loopback Base RPC', () => {
  assert.equal(usesForkOperator(8453, 'http://localhost:8545'), false);
  assert.equal(usesForkOperator(8453, 'https://mainnet.base.org', true), false);
  assert.equal(usesForkOperator(8453, 'http://127.0.0.1:8763', true), true);
  assert.equal(usesForkOperator(31337, 'http://chain:8762'), true);
});
