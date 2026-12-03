import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cases, simulationOverrides, type SimGame } from '../src/simulate-mainnet.ts';
import { ENGINE_TRADE } from '../../../app/src/games/kit/trade.ts';
import { ADDR } from '../src/config.ts';
const proof = JSON.parse(readFileSync(new URL('../../../docs/proof/mainnet-sim.json', import.meta.url), 'utf8')) as { chainId: number; signed: boolean; entries: SimGame[]; marketCatalog: Parameters<typeof cases>[0]; quizCatalog: Parameters<typeof cases>[1] };

test('proof covers every engine and all three mirrors with no claimed mainnet signature', () => {
  assert.equal(cases(proof.marketCatalog, proof.quizCatalog).length, 153);
  assert.deepEqual([...new Set(cases(proof.marketCatalog, proof.quizCatalog).filter((x) => x.kind === 'engine').map((x) => x.engine))].sort(), Object.keys(ENGINE_TRADE).sort());
  assert.equal(proof.chainId, 8453);
  assert.equal(proof.signed, false);
  assert.deepEqual(proof.entries.map((x) => x.game).sort(), cases(proof.marketCatalog, proof.quizCatalog).map((x) => x.game).sort());
});
for (const c of cases(proof.marketCatalog, proof.quizCatalog)) test(`${c.game}: every leg passed or carries an honest closed/refused reason`, () => {
  const e = proof.entries.find((x) => x.game === c.game)!;
  assert.equal(e.legs.length, c.legs.length);
  if (!e.pass) assert.ok(e.reason);
  else assert.ok(e.legs.some((l) => l.pass && l.venue === 'veranta'), `${e.game}: a stock-token fallback alone is not a passed perp game`);
  for (const l of e.legs) {
    if (l.pass) {
      assert.equal(l.status, 'passed');
      assert.ok(l.gas?.length && l.gas.every((g) => BigInt(g.gasUsed) > 0n));
      assert.ok(l.usd! > 0 && l.entry! > 0 && l.payout! >= 0 && l.block! > 0 && l.time);
      if (l.venue === 'veranta') {
        assert.ok(l.collateral! > 0 && l.lev! > 0);
        assert.equal(l.timeOverride, true);
        assert.match(l.priceUpdate!.txHash, /^0x[0-9a-f]{64}$/i);
        assert.ok(l.priceUpdate!.block > 0 && l.priceUpdate!.publishTime > 0);
        assert.ok(l.priceUpdate!.ageSecAtRun >= 0 && l.priceUpdate!.ageSecAtRun <= 86400);
        assert.equal(Date.parse(l.time!) / 1000, Math.floor(l.priceUpdate!.publishTime) + 1);
        assert.ok(l.closePriceUpdate!.publishTime >= l.priceUpdate!.publishTime);
        assert.ok(l.stateBlock! > 0);
        if (c.legs[e.legs.indexOf(l)]?.side === 'follow') {
          assert.ok(l.follow, 'follow legs record both genuine updates');
          assert.ok(l.follow.gapSec >= 45 && l.follow.gapSec <= 900);
          for (const u of [l.follow.newest, l.follow.older]) { assert.match(u.txHash, /^0x[0-9a-f]{64}$/i); assert.ok(u.block > 0 && u.publishTime > 0); }
          assert.ok(Math.abs(l.follow.newest.publishTime - l.follow.older.publishTime - l.follow.gapSec) < 1e-5);
          assert.match(l.note!, /follows the last signed move \(\d+ s\)/);
        }
      }
    } else {
      assert.ok(l.status === 'closed' || l.status === 'refused', l.reason ?? 'Unexpected simulation failure');
      assert.match(l.reason!, /\S+/);
      if (l.status === 'closed') { assert.ok(l.schedule); assert.ok(l.fallback?.pass || l.fallback?.reason); }
    }
  }
});
test('simulation funding changes only the trader balance and USDC mapping slot 9, never bytecode', () => {
  const o = simulationOverrides('0x0000000000000000000000000000000000001234');
  assert.equal(Object.keys(o[ADDR.usdc]!.stateDiff!).length, 1);
  assert.ok(!JSON.stringify(o).includes('"code"'));
});
