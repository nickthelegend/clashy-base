import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { decodeUpdates, saleFeeds } from '../src/tape.ts';

const fixture = JSON.parse(readFileSync(new URL('../../contracts/test/fixtures/pyth-pro-base.json', import.meta.url), 'utf8'));
const updates = fixture.updates.flatMap((row: { update: string; block: number; tx: string }) =>
  decodeUpdates(row.update).map((u) => ({ ...u, block: row.block, tx: row.tx })));

test('an empty, expired or future tape has nothing to sell', () => {
  const start = updates[0].tsMicros / 1000;
  const end = updates.at(-1).tsMicros / 1000;
  assert.equal(saleFeeds([], start), null);
  assert.equal(saleFeeds(updates, start - 1), null);
  assert.equal(saleFeeds(updates, end + 300_000), null);
});

test('the paid snapshot contains the newest signed bytes for each available feed', () => {
  const now = updates.at(-1).tsMicros / 1000;
  const feeds = saleFeeds(updates, now)!;
  const recent = updates.filter((u: { tsMicros: number }) => u.tsMicros / 1000 > now - 300_000);
  assert.equal(Object.keys(feeds).length, new Set(recent.flatMap((u: { prices: Map<number, number> }) => [...u.prices.keys()])).size);
  const btc = recent.findLast((u: { prices: Map<number, number> }) => u.prices.has(1));
  assert.equal(feeds['1']!.update, btc.update);
  assert.equal(feeds['1']!.price, btc.prices.get(1));
  assert.deepEqual(saleFeeds([...updates].reverse(), now), feeds);
});
