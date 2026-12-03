import test from 'node:test';
import assert from 'node:assert/strict';
import { tradeHeading } from '../../../app/src/games/kit/trade-status.ts';
const filled = { venue: 'veranta', openTx: 'open', fillTx: 'fill' };
test('refused, unsigned and unfilled runs never claim an open or settled trade', () => {
  for (const k of ['ready', 'open', 'closed', 'closing', 'failed']) {
    assert.equal(tradeHeading(k, { legs: [{ setup: 'No signed SOL price' }] }), 'No trade on Base');
    assert.equal(tradeHeading(k, { legs: [{ ...filled, fillTx: undefined }] }), k === 'ready' ? 'Waiting for the Base fill' : 'No confirmed trade on Base');
  }
});
test('settlement requires every filled leg to have a successful close fill', () => {
  const closed = { ...filled, closeTx: 'close', closeFillTx: 'closed' };
  assert.equal(tradeHeading('closed', { legs: [filled] }), 'Trade did not close');
  assert.equal(tradeHeading('failed', { legs: [filled] }), 'Trade still open on Base');
  assert.equal(tradeHeading('closed', { legs: [closed, filled] }), 'Trade did not close');
  assert.equal(tradeHeading('closed', { legs: [closed, { setup: 'Closed market' }] }), 'Trade settled on Base');
  assert.equal(tradeHeading('closed', { legs: [{ ...closed, error: 'An earlier close attempt failed' }] }), 'Trade settled on Base');
  assert.equal(tradeHeading('closed', { legs: [closed], status: { open: 'success', fill: 'success', close: 'success', closed: 'reverted' } }), 'Trade did not close');
  assert.equal(tradeHeading('closed', { legs: [{ venue: 'uniswap', openTx: 'buy', closeTx: 'sell' }] }), 'Trade settled on Base');
});
