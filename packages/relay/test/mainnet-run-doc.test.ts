import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GAMES } from '../../../app/src/games/catalog.ts';
import { ENGINE_TRADE } from '../../../app/src/games/kit/trade.ts';
const root = new URL('../../../', import.meta.url);
test('generated run sheet covers all games, mirror screens and exact proof fields', () => {
  const doc = readFileSync(new URL('docs/MAINNET-RUN.md', root), 'utf8');
  for (const g of GAMES) assert.ok(doc.includes(`/games/${g.id}`), g.id);
  for (const field of ['runs[].legs[].openTx', 'fillTx', 'closeTx', 'closeFillTx', 'https://basescan.org/tx/<hash>', 'Sign the perp', 'Sign the close', '/onchain-clan', '/onchain-royale']) assert.ok(doc.includes(field), field);
  assert.equal(doc.split('\n').filter((s) => s.startsWith('| ') && !s.startsWith('| Game')).length, 153);
});
test('live pricing and coverage totals stay honest when a route is blocked', () => {
  const proof = JSON.parse(readFileSync(new URL('docs/proof/mainnet-sim.json', root), 'utf8'));
  const costs = JSON.parse(readFileSync(new URL('docs/proof/mainnet-run-costs.json', root), 'utf8'));
  assert.ok(BigInt(costs.gasPriceWei) > 0n && costs.ethUsd > 0);
  assert.ok(Date.parse(costs.pricedAt) > 0);
  assert.equal(costs.order.length, Object.keys(ENGINE_TRADE).length + 3);
  const engines = new Set(costs.order.map((id: string) => proof.entries.find((e: { game: string }) => e.game === id).engine));
  for (const e of Object.keys(ENGINE_TRADE)) assert.ok(engines.has(e), e);
  if (costs.order.some((id: string) => !proof.entries.find((e: { game: string }) => e.game === id).pass)) assert.equal(costs.complete, false);
});
