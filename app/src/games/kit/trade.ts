// Background trades (Nov 27): every round's call becomes a real trade on Base. An engine hands its call to
// `g.begin(endsAt, legs)` as legs, one { sym, side } per position. The game screen sends them to the relay's desk
// (packages/relay/src/desk.ts), which routes each one:
//   - a long or short on a market Veranta lists -> a Veranta perp;
//   - a long on a Coinbase tokenized stock     -> the B20 stock itself, through Uniswap v3.
// The desk closes the trades when the round ends, and the result card shows every transaction.
// A game whose call has no direction (a band, a shape with no side, a quiz on past charts) passes no legs and says
// why (NO_TRADE). This file is plain TypeScript with no React, so the relay's fork e2e imports it too.
import type { EngineId } from '../types';
import type { Side } from './markets';

export type Leg = { sym: string; side: Side };

export const legLong = (sym: string): Leg => ({ sym, side: 'long' });
export const legShort = (sym: string): Leg => ({ sym, side: 'short' });
/** UP (true) is a long, DOWN a short. */
export const legFor = (sym: string, up: boolean): Leg => ({ sym, side: up ? 'long' : 'short' });

/** Engines whose call has no direction to trade, and what the trade card says instead. */
export const NO_TRADE: Partial<Record<EngineId, string>> = {
  range: 'A band call (stay inside or break out) has no direction, so no position is opened.',
  bingo: 'A bingo card has no single direction, so no position is opened.',
  sync: 'Same way or split has no direction, so no position is opened.',
  compare: 'An instant quiz on today’s moves has no round to hold a position through.',
  capguess: 'An instant market-cap quiz has no round to hold a position through.',
  mines: 'Mines reveals today’s moves at once, so there is no round to hold a position through.',
  candle: 'A candle-shape call (wick, half, body or size) has no direction, so no position is opened.',
  tapgrid: 'Tap Grid cells are tapped after the round opens, so there is no call to trade when it starts.',
  rewind: 'Rewind plays on past candles, so there is nothing live to trade.',
  whochart: 'Who’s that chart plays on past charts, so there is nothing live to trade.',
};

/**
 * What each engine trades, for the docs, the trade card and the e2e. `sample` builds the legs a real round of that
 * engine would send from a lineup of markets (the e2e passes live symbols).
 */
export const ENGINE_TRADE: Record<EngineId, { what: string; sample: (m: string[]) => Leg[] }> = {
  updown: { what: 'UP opens a long, DOWN a short', sample: ([a]) => [legLong(a!)] },
  race: { what: 'a long on the market you pick', sample: ([a]) => [legLong(a!)] },
  range: { what: 'nothing (no direction)', sample: () => [] },
  touch: { what: 'a long for a target above, a short for one below', sample: ([a]) => [legShort(a!)] },
  cashout: { what: 'a long on the market you ride', sample: ([a]) => [legLong(a!)] },
  survive: { what: 'the side you pick at your leverage (both ways trades nothing)', sample: ([a]) => [legLong(a!)] },
  guess: { what: 'a long if you guess a rise, a short if a fall (nothing at 0 or in peak mode)', sample: ([a]) => [legShort(a!)] },
  streak: { what: 'your first call: UP a long, DOWN a short', sample: ([a]) => [legLong(a!)] },
  podium: { what: 'a long on your first place', sample: ([a]) => [legLong(a!)] },
  draft: { what: 'a long on each of your three markets', sample: ([a, b, c]) => [legLong(a!), legLong(b ?? a!), legLong(c ?? a!)] },
  snipe: { what: 'the round’s side: buy the dip is a long, sell the top a short', sample: ([a]) => [legLong(a!)] },
  compare: { what: 'nothing (instant)', sample: () => [] },
  capguess: { what: 'nothing (instant)', sample: () => [] },
  ko: { what: 'the side you take against Clashy Bot', sample: ([a]) => [legShort(a!)] },
  royale: { what: 'your first call: UP a long, DOWN a short', sample: ([a]) => [legLong(a!)] },
  flip: { what: 'the side you open with', sample: ([a]) => [legLong(a!)] },
  addonce: { what: 'the side you open', sample: ([a]) => [legShort(a!)] },
  bingo: { what: 'nothing (no direction)', sample: () => [] },
  bracket: { what: 'a long on your champion (your final pick)', sample: ([a]) => [legLong(a!)] },
  elim: { what: 'a long on your pick', sample: ([a]) => [legLong(a!)] },
  leader: { what: 'a long on the market you back (chase the leader, or fade onto the laggard)', sample: ([a]) => [legLong(a!)] },
  tapgrid: { what: 'nothing (cells are tapped after the round opens)', sample: () => [] },
  picks: { what: 'each price line: More a long, Less a short (move lines trade nothing)', sample: ([a, b]) => [legLong(a!), legShort(b ?? a!)] },
  tower: { what: 'your first floor: UP only a long, DOWN only a short (FLAT or both trades nothing)', sample: ([a]) => [legLong(a!)] },
  mines: { what: 'nothing (instant)', sample: () => [] },
  roulette: { what: 'your biggest chip: a rise slot a long, a fall slot a short', sample: ([a]) => [legLong(a!)] },
  rewind: { what: 'nothing (past candles)', sample: () => [] },
  whochart: { what: 'nothing (past charts)', sample: () => [] },
  candle: { what: 'nothing (a shape call, no direction)', sample: () => [] },
  path: { what: 'the first leg of your path: up a long, down a short', sample: ([a]) => [legShort(a!)] },
  sync: { what: 'nothing (no direction)', sample: () => [] },
  timer: { what: 'the side you pick', sample: ([a]) => [legLong(a!)] },
};
