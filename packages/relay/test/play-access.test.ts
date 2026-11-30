import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPlayAccess, checkBaseAccountRegion } from '../../../app/src/chain/play-access.ts';

test('mainnet stakes, investments and sends require the real-money build switch', () => {
  for (const [contract, move] of [
    ['arena', 'openDuel'], ['arena', 'joinDuel'], ['royale', 'createTour'], ['royale', 'joinTour'],
    ['royale', 'requestTourCoin'], ['clans', 'depositChest'], ['clans', 'declareWar'], ['clans', 'acceptWar'],
    ['clans', 'executeProposal'], ['squadPot', 'enter'], ['stash', 'save'], ['stash', 'invest'], ['usdc', 'transfer'],
  ]) {
    assert.throws(() => checkPlayAccess(8453, false, contract, move), /Real-money play is closed/);
    checkPlayAccess(8453, true, contract, move);
    checkPlayAccess(31337, false, contract, move);
  }
  for (const [contract, move] of [['profiles', 'createProfile'], ['social', 'post'], ['arena', 'abortDuel'], ['squadPot', 'claim'], ['stash', 'withdraw']]) {
    checkPlayAccess(8453, false, contract, move);
  }
});

test('a direct Base Account send requires a confirmed region and a strict relay decision', () => {
  checkBaseAccountRegion({ country: 'IN', blocked: false, mode: 'strict' });
  for (const country of [null, '', 'XX']) {
    assert.throws(() => checkBaseAccountRegion({ country, blocked: false, mode: 'strict' }), /confirm your region/);
  }
  for (const mode of ['off', 'header']) {
    assert.throws(() => checkBaseAccountRegion({ country: 'DE', blocked: false, mode }), /confirm your region/);
  }
  assert.throws(() => checkBaseAccountRegion({ country: 'US', blocked: true, mode: 'strict' }), /unavailable|available in your region/);
});
