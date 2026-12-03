import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { GAMES } from '../../../app/src/games/catalog.ts';
import { gameMarkets, eligiblePool, gameLineup, POOLS } from '../../../app/src/games/pools.ts';
import { ENGINE_TRADE } from '../../../app/src/games/kit/trade.ts';
import { loadQuizCoins } from '../../../app/src/games/quiz-pool.ts';
import { pairForSymbol } from '../src/desk.ts';
import { mkt } from '../src/mkt.ts';
test('every catalog game and lineup rolls only real listed Veranta feeds from the shared cache', async () => {
  const r = await mkt('/veranta/v2/pairs');
  assert.equal(r.status, 200);
  const pairs = JSON.parse(r.body).data;
  const markets = gameMarkets(pairs), allowed = new Set(markets.map((m) => m.sym));
  const quiz = await loadQuizCoins(async (path) => { const r = await fetch(`${process.env.CLASHY_RELAY ?? 'http://127.0.0.1:8797'}/mkt/gecko${path}`); assert.equal(r.status, 200); return r.json(); }, markets, true);
  for (const g of GAMES) {
    const pool = eligiblePool(g.pool, markets), lineup = gameLineup(g, markets, quiz);
    assert.ok(pool.length, g.id);
    if (!lineup.length && g.p?.metric === 'holders') { assert.ok(quiz.length && quiz.every((q) => !q.holders && q.holderError), `${g.id}: missing facts carry their source error`); continue; }
    assert.ok(lineup.length, g.id);
    for (const sym of pool) assert.ok(pairForSymbol(pairs, sym), `${g.id}: ${sym} resolves to its actual listed pair`);
    for (const l of ENGINE_TRADE[g.engine].sample(lineup)) assert.ok(allowed.has(l.sym), `${g.id}: ${l.sym}`);
  }
  for (const s of ['DEGEN', 'TOSHI', 'KEYCAT', 'PEPE', 'SHIB', 'BONK']) assert.ok(!eligiblePool('memes', markets).includes(s), `${s} is not listed`);
  assert.equal(eligiblePool('memes', gameMarkets(pairs.map((p: object) => ({ ...p, isPairListed: false })))).length, 0);
});
test('bundled real logo assets cover the current runtime pools and all asset references exist', async () => {
  const r = await mkt('/veranta/v2/pairs');
  assert.equal(r.status, 200);
  const markets = gameMarkets(JSON.parse(r.body).data);
  const source = readFileSync(new URL('../../../app/src/ui/coin-logos.ts', import.meta.url), 'utf8');
  const syms = new Set([...Object.keys(POOLS).flatMap((p) => eligiblePool(p, markets)), ...GAMES.flatMap((g) => eligiblePool(g.pool, markets))]);
  for (const sym of syms) assert.match(source, new RegExp(`(?:"${sym}"|\\b${sym})\\s*:`), sym);
  for (const [, path] of source.matchAll(/require\(['"]([^'"]+)['"]\)/g)) assert.ok(existsSync(new URL(path!, new URL('../../../app/src/ui/coin-logos.ts', import.meta.url))), path);
});
