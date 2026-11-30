import assert from 'node:assert/strict';
import test from 'node:test';
import { builderSuffix, confirmedBatchHash } from '../../../app/src/chain/base-account.ts';
import { toDataSuffix } from '../src/attribution.ts';

test('the Base Account and relay agree on valid Builder Codes', () => {
  for (const code of ['bc_clashyfork', 'a'.repeat(32)]) assert.equal(builderSuffix(code), toDataSuffix([code]));
  assert.equal(builderSuffix(''), null);
  for (const code of ['a,b', 'white space', 'é', 'a'.repeat(33)]) assert.throws(() => builderSuffix(code), /Builder Code/);
});

test('a Base Account batch reports success only with valid receipts for all calls', () => {
  const receipt = { transactionHash: '0x78a9f35924a4335d40578ed433b277b724f0a56c35e081fb5b4374cd1122be1d' as const, status: '0x1' };
  const batch = { status: 200, atomic: true, chainId: '0x2105' as const, receipts: [receipt] };
  assert.equal(confirmedBatchHash(batch, 8453), receipt.transactionHash);
  assert.equal(confirmedBatchHash({ status: 'CONFIRMED', receipts: [receipt] }, 8453), receipt.transactionHash);
  assert.equal(confirmedBatchHash({ status: 100 }, 8453), null);
  for (const status of [400, 500, 600]) assert.throws(() => confirmedBatchHash({ status }, 8453), /failed/);
  assert.throws(() => confirmedBatchHash(batch, 31337), /different chain/);
  assert.throws(() => confirmedBatchHash({ ...batch, atomic: false }, 8453), /non-atomic/);
  assert.throws(() => confirmedBatchHash({ ...batch, receipts: [] }, 8453), /no receipt/);
  assert.throws(() => confirmedBatchHash({ ...batch, receipts: [{ ...receipt, status: '0x0' }, receipt] }, 8453), /reverted/);
  assert.throws(() => confirmedBatchHash({ ...batch, receipts: [{ ...receipt, transactionHash: '0x' }] }, 8453), /invalid transaction hash/);
});
