// Each representative catalog game proves a real perp through HTTP on its own pinned archive fork.
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { GAMES } from '../../../app/src/games/catalog.ts';
import { gameMarkets, gameLineup } from '../../../app/src/games/pools.ts';
import { loadQuizCoins, type QuizCoin } from '../../../app/src/games/quiz-pool.ts';
import { ENGINE_TRADE } from '../../../app/src/games/kit/trade.ts';
import { vget, type Pair } from '../src/desk.ts';
import { mkt } from '../src/mkt.ts';
import { pinnedRound, type ForkRecord } from './pinned-fork.ts';
const results: ForkRecord[] = [];
let pairs: Pair[] = [], quiz: QuizCoin[] = [];
let markets: ReturnType<typeof gameMarkets> = [];
const save = () => { mkdirSync(new URL('../../../docs/proof/', import.meta.url), { recursive: true }); writeFileSync(new URL('../../../docs/proof/desk-e2e.json', import.meta.url), JSON.stringify({ generatedAt: new Date().toISOString(), replay: true, chainId: 31337, signedMainnetTransactions: 0, totals: { engines: results.filter((r) => !r.engine.startsWith('mirror-')).length, enginePass: results.filter((r) => !r.engine.startsWith('mirror-') && r.opened && r.readBack && r.closed).length, mirrors: results.filter((r) => r.engine.startsWith('mirror-')).length, mirrorPass: results.filter((r) => r.engine.startsWith('mirror-') && r.opened && r.readBack && r.closed).length, blocked: results.filter((r) => r.blocked).length }, technique: 'Suite design: per-engine chain-31337 archive fork, genuine calldata re-read from Base, real HTTP relay opens, operator fills, position read-back and later signed close. A blocked record is not an executed fork proof.', results }, null, 2) + '\n'); };
before(async () => {
  pairs = await vget<Pair[]>('/v2/pairs'); markets = gameMarkets(pairs);
  // GeckoTerminal's free tier rate-limits a cold cache: wait 30, 60, 90 s and read again before failing
  for (let tries = 0; ; tries++) {
    try { quiz = await loadQuizCoins(async (path) => { const r = await mkt(`/gecko${path}`); if (r.status !== 200) throw new Error(`GeckoTerminal HTTP ${r.status}`); return JSON.parse(r.body); }, markets, true); break; }
    catch (e) { if (tries >= 3 || !/HTTP 429/.test((e as Error).message)) throw e; await new Promise((r) => setTimeout(r, 30_000 * (tries + 1))); }
  }
}, { timeout: 300_000 });
for (const [i, [engine, t]] of Object.entries(ENGINE_TRADE).entries()) test(`${engine}: catalog market perp opened, read back and closed on its pinned fork`, { timeout: 900_000 }, async () => {
  const games = GAMES.filter((g) => g.engine === engine), game = games[i % games.length]!;
  const pool = gameLineup(game, markets, quiz);
  const lineup = game.p?.pairs ? pool : [...pool.slice(i % Math.max(pool.length, 1)), ...pool.slice(0, i % Math.max(pool.length, 1))];
  const record: ForkRecord = { engine, game: game.id, requested: t.sample(lineup), opened: false, readBack: false, closed: false };
  results.push(record); save();
  assert.ok(pool.length, `No eligible runtime markets for ${game.id}`);
  await pinnedRound(record, pairs, save);
});

for (const [engine, requested] of [
  ['mirror-duel', [{ sym: 'ETH', side: 'long' }, { sym: 'ETH', side: 'short' }]],
  ['mirror-royale', [{ sym: 'ETH', side: 'follow' }]],
  ['mirror-squad', [{ sym: 'ETH', side: 'long' }]],
] as const) test(`${engine}: actual on-chain game opens and closes its keeper perp on a pinned fork`, { timeout: 900_000 }, async () => {
  const record: ForkRecord = { engine, game: engine, requested: requested.map((l) => ({ ...l })), opened: false, readBack: false, closed: false };
  results.push(record); save();
  await pinnedRound(record, pairs, save);
});
