// Background trades (Nov 27; every game since Nov 29): every round becomes a real perp trade on Base. An engine
// hands its call to `g.begin(endsAt, legs)` as legs, one { sym, side } per position. The game screen sends them to
// the relay's desk (packages/relay/src/desk.ts), which routes each one:
//   - a long or short on a market Veranta lists -> a Veranta perp (stocks too: NVDA, AAPL... while US markets are open);
//   - a stock long while Veranta's stock market is closed -> the Coinbase B20 stock itself, through Uniswap v3.
// The desk closes the trades when the round ends, and the result card shows every transaction.
// A game whose call has no direction (a band, a shape with no side, a quiz) sends a `follow` leg on its market: the
// desk reads the last minute of signed Pyth prices on Base and opens a long if the market rose, a short if it fell,
// and says so on the trade card (ENGINE_TRADE says what each engine sends). This file is plain TypeScript with no React, so
// the relay's fork e2e imports it too.
import type { EngineId } from '../types';
import type { Side } from './markets';

/** `follow`: the call has no direction, so the desk takes the market's last-minute move (ENGINE_TRADE). */
export type Leg = { sym: string; side: Side | 'follow' };

export const legLong = (sym: string): Leg => ({ sym, side: 'long' });
export const legShort = (sym: string): Leg => ({ sym, side: 'short' });
/** UP (true) is a long, DOWN a short. */
export const legFor = (sym: string, up: boolean): Leg => ({ sym, side: up ? 'long' : 'short' });
/** No direction in the call: the desk follows the market's last minute. */
export const legFollow = (sym: string): Leg => ({ sym, side: 'follow' });

/** Kept for old imports: no engine trades nothing any more. */
export const NO_TRADE: Partial<Record<EngineId, string>> = {};

/**
 * What each engine trades, for the docs, the trade card and the e2e. `sample` builds the legs a real round of that
 * engine would send from a lineup of markets (the e2e passes live symbols).
 */
export const ENGINE_TRADE: Record<EngineId, { what: string; sample: (m: string[]) => Leg[] }> = {
  updown: { what: 'UP opens a long, DOWN a short', sample: ([a]) => [legLong(a!)] },
  race: { what: 'a long on the market you pick', sample: ([a]) => [legLong(a!)] },
  range: { what: 'a perp that follows the market’s last minute (a band has no direction)', sample: ([a]) => [legFollow(a!)] },
  touch: { what: 'a long for a target above, a short for one below', sample: ([a]) => [legShort(a!)] },
  cashout: { what: 'a long on the market you ride', sample: ([a]) => [legLong(a!)] },
  survive: { what: 'the side you pick at your leverage (both ways follows the last minute)', sample: ([a]) => [legLong(a!)] },
  guess: { what: 'a long if you guess a rise, a short if a fall (0 or peak mode follows the last minute)', sample: ([a]) => [legShort(a!)] },
  streak: { what: 'your first call: UP a long, DOWN a short', sample: ([a]) => [legLong(a!)] },
  podium: { what: 'a long on your first place', sample: ([a]) => [legLong(a!)] },
  draft: { what: 'a long on each of your three markets', sample: ([a, b, c]) => [legLong(a!), legLong(b ?? a!), legLong(c ?? a!)] },
  snipe: { what: 'the round’s side: buy the dip is a long, sell the top a short', sample: ([a]) => [legLong(a!)] },
  compare: { what: 'a long on the one you say moved more, a short on the other, held for the session', sample: ([a, b]) => [legLong(a!), legShort(b ?? a!)] },
  capguess: { what: 'a perp that follows the first market’s last minute, held for the session', sample: ([a]) => [legFollow(a!)] },
  ko: { what: 'the side you take against Clashy Bot', sample: ([a]) => [legShort(a!)] },
  royale: { what: 'your first call: UP a long, DOWN a short', sample: ([a]) => [legLong(a!)] },
  flip: { what: 'the side you open with', sample: ([a]) => [legLong(a!)] },
  addonce: { what: 'the side you open', sample: ([a]) => [legShort(a!)] },
  bingo: { what: 'a perp that follows the first market’s last minute', sample: ([a]) => [legFollow(a!)] },
  bracket: { what: 'a long on your champion (your final pick)', sample: ([a]) => [legLong(a!)] },
  elim: { what: 'a long on your pick', sample: ([a]) => [legLong(a!)] },
  leader: { what: 'a long on the market you back (chase the leader, or fade onto the laggard)', sample: ([a]) => [legLong(a!)] },
  tapgrid: { what: 'a perp that follows the market’s last minute', sample: ([a]) => [legFollow(a!)] },
  picks: { what: 'each price line: More a long, Less a short (move lines follow their market’s last minute)', sample: ([a, b]) => [legLong(a!), legShort(b ?? a!)] },
  tower: { what: 'your first floor: UP only a long, DOWN only a short (FLAT or both follows the last minute)', sample: ([a]) => [legLong(a!)] },
  mines: { what: 'a perp that follows the first tile’s market, held for the session', sample: ([a]) => [legFollow(a!)] },
  roulette: { what: 'your biggest chip: a rise slot a long, a fall slot a short', sample: ([a]) => [legLong(a!)] },
  rewind: { what: 'your call on the past chart, put on the live market: higher a long, lower a short', sample: ([a]) => [legShort(a!)] },
  whochart: { what: 'a perp that follows your pick’s last minute', sample: ([a]) => [legFollow(a!)] },
  candle: { what: 'a perp that follows the market’s last minute (a shape has no direction)', sample: ([a]) => [legFollow(a!)] },
  path: { what: 'the first leg of your path: up a long, down a short', sample: ([a]) => [legShort(a!)] },
  sync: { what: 'a perp on each market, following its last minute', sample: ([a, b]) => [legFollow(a!), legFollow(b ?? a!)] },
  timer: { what: 'the side you pick', sample: ([a]) => [legLong(a!)] },
};
