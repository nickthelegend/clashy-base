import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cases, simulationOverrides, type SimGame } from '../src/simulate-mainnet.ts';
import { ENGINE_TRADE } from '../../../app/src/games/kit/trade.ts';
import { ADDR } from '../src/config.ts';
const proof = JSON.parse(readFileSync(new URL('../../../docs/proof/mainnet-sim.json', import.meta.url), 'utf8')) as { chainId: number; signed: boolean; entries: SimGame[] };

test('proof covers every engine and all three mirrors with no claimed mainnet signature', () => {
  assert.equal(cases().length, 153);
  assert.deepEqual([...new Set(cases().filter((x) => x.kind === 'engine').map((x) => x.engine))].sort(), Object.keys(ENGINE_TRADE).sort());
  assert.equal(proof.chainId, 8453);
  assert.equal(proof.signed, false);
  assert.deepEqual(proof.entries.map((x) => x.game).sort(), cases().map((x) => x.game).sort());
});
for (const c of cases()) test(`${c.game}: every leg passed or carries an honest closed/refused reason`, () => {
  const e = proof.entries.find((x) => x.game === c.game)!;
  assert.equal(e.legs.length, c.legs.length);
  if (!e.pass) assert.ok(e.reason);
  for (const l of e.legs) {
    if (l.pass) {
      assert.equal(l.status, 'passed');
      assert.ok(l.gas?.length && l.gas.every((g) => BigInt(g.gasUsed) > 0n));
      assert.ok(l.usd! > 0 && l.entry! > 0 && l.payout! >= 0 && l.block! > 0 && l.time);
      if (l.venue === 'veranta') assert.ok(l.collateral! > 0 && l.lev! > 0);
    } else {
      assert.ok(l.status === 'closed' || l.status === 'refused', l.reason);
      assert.match(l.reason!, /\S+/);
      if (l.status === 'closed') { assert.ok(l.schedule); assert.ok(l.fallback?.pass || l.fallback?.reason); }
    }
  }
});
test('simulation funding changes only the trader balance and USDC mapping slot 9, never bytecode', () => {
  const o = simulationOverrides('0x0000000000000000000000000000000000001234');
  assert.equal(Object.keys(o[ADDR.usdc].stateDiff).length, 1);
  assert.ok(!JSON.stringify(o).includes('"code"'));
});
