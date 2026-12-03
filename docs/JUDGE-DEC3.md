# Clashy on Base: every game and screen judged (Dec 3 2026)

Nick asked for real perps behind every game, trades on Base mainnet that he signs himself, and every game and screen
judged with evidence. Judged by Claude, not on a curve.

- **Evidence:** a still for each game and screen (`docs/judge/dec3/`) and a proof for each game:
  - the unsigned simulation against live Base mainnet state (`docs/proof/mainnet-sim.json`);
  - the fork e2e (TESTING.md).
- **How the stills were made:**
  - The web build came from `HEAD` (`51ee59c`). It ran against a fork of Base mainnet with the contracts freshly
    deployed and the demo seed.
  - Playwright took the shots: 375 px for every game and screen, 1440 px for the main screens.
  - None of the 69 stills overflows horizontally.
- **Contact sheets:** `docs/judge/dec3/sheets/`.

## The headline: perps behind games don't hold up yet

1. **On live mainnet state, 9 of 153 games simulate a full perp** (open, fill, close, close-fill):
   - by the round-1 simulation (`5c1b9f7`);
   - per engine, most are 0/n.

   The failures:

   | Legs | Why |
   |---|---|
   | 93 | Signed-price window: the simulation required a price under 10 s old, but on mainnet Veranta's operator fills with its own price. A simulation bug, fixed in round 2 |
   | 45 | Games roll markets Veranta doesn't list (DEGEN, TOSHI, KEYCAT, the Base tokens in the cap quizzes) |
   | 27 | Follow legs with no fresh price |
2. **On the fork, only BTC and ETH perps fill reliably.**
   - Veranta's keepers post signed BTC and ETH prices on Base every 10–14 s. The other 170+ feeds were 2–4 minutes
     old on Dec 3.
   - So a real round on SOL got no perp: Knockout, played live, is in `proof-knockout-sol-no-trade.jpg`.
   - The Nov 29 desk e2e passed 37/37 only because its lineups were ETH and BTC.
   - Fix options:
     - Nick's free Pyth Pro key (every feed, every second), which is BLOCKED on Nick;
     - the archive replay fork;
     - on mainnet, Veranta's own operator.
3. **The trade card says "TRADE SETTLED ON BASE" when nothing traded.** That card is in the same still. It's
   misleading, so it gets fixed.
4. **Coin logos are placeholders.** Only BTC, ETH and the stocks have real logos. SOL, DOGE, SUI, HYPE, PUMP, PENGU and
   the rest are a letter in a circle. That costs every game that rolls them.

## Games, one per engine (score /10, before the round-2 fixes)

Perp proof:
- **mainnet sim** is the engine's passing games out of its total on live mainnet state;
- **fork** is the Nov 29 desk e2e on ETH/BTC lineups, or a live round.

| Engine | Game judged (still) | What it trades | Perp proof today | UI | Score | Fix (round 2 item) |
|---|---|---|---|---|---|---|
| updown | Pump or Dump (`g-updown-pump-or-dump`) | UP long, DOWN short | sim 1/9; KEYCAT isn't listed | Clean; placeholder logo | **5** | pools (2), logos (5) |
| race | Meme Sprint (`g-race-meme-sprint`) | long the pick | sim 0/13; TOSHI, SHIB unlisted | Clean; four placeholder logos | **4.5** | 2, 5 |
| cashout | Rug Radar | long the market ridden | sim 0/6; DOGE price stale | Good chart; placeholder logo | **5** | 1, 4, 5 |
| snipe | Peak Tap | side of the window | sim 0/5; TOSHI unlisted | Good | **5** | 2, 5 |
| draft | Meme Mix | long ×3 | sim 0/5; mostly unlisted memes | Grid good; eight placeholder logos | **4.5** | 2, 5 |
| podium | Meme Podium | long first place | sim 0/5; DEGEN unlisted | Good | **5** | 2, 5 |
| range | Vol Volley | follow perp | sim 1/6 | Good band chart | **6** | 1, 4, 5 |
| compare | Cap Clash | long pick, short other | sim 0/4; Base tokens not on Veranta | Real token logos; good | **4.5** | 2 |
| capguess | Cap or No Cap | follow | sim 0/2; Base token | Strong hero card | **5** | 2 |
| touch | Moon Touch | long or short to the target | sim 1/4 | Good tiles | **6** | 1, 4, 5 |
| survive | Dump Dodge | your side at your leverage | sim 1/4 | Good | **6** | 1, 4, 5 |
| bracket | Meme Madness | long the champion | sim 0/4; unlisted memes | Bracket readable; placeholder logos | **4.5** | 2, 5 |
| elim | Last Meme Standing | long the pick | sim 0/4 | Good | **4.5** | 2, 5 |
| ko | Knockout | your side | sim 0/3; a live SOL round got no perp | Strong | **5.5** | 1, 3, 4 |
| addonce | Pyramid | your side (ETH) | sim 0/2; fork passes on ETH | Strong | **6.5** | 1 |
| flip | Flip (BTC) | your side | sim 0/3; fork passes on BTC | Strong | **6.5** | 1 |
| leader | Leader Lag (stocks) | long the backed one | sim 0/2; a stock perp needs $20.40 and US hours | Opens on "Gathering the last few minutes… 2 s of 2:00", a 2-minute wait | **4.5** | 1, 4 |
| guess | Close Auction (GOOGL) | the guessed side | sim 0/4; stock | Good slider | **5.5** | 1, 4 |
| royale | Big Tech Royale (MSTR) | your first call | sim 0/4; stock | Good table | **5.5** | 1, 4 |
| bingo | Price Bingo | follow the first market | sim 0/4 | Good card | **5.5** | 1, 4, 5 |
| tapgrid | Tap Grid (BTC) | follow | sim 0/5; fork passes on BTC | Distinctive, good | **6.5** | 1 |
| picks | More or Less | More long, Less short | sim 0/5; TAO, SUI, HYPE prices stale | Good; five placeholder logos | **5** | 1, 4, 5 |
| tower | Price Tower (BTC) | your first floor | sim 0/5 | Good | **6.5** | 1 |
| roulette | Move Roulette (BTC) | biggest chip's side | sim 1/5 | Good | **7** | 1 |
| rewind | Rewind (BTC) | your call, on the live market | sim 1/5 | Strong real chart | **7** | 1 |
| whochart | Meme Lineup | follow your pick | sim 0/4; TOSHI unlisted | Good mystery chart | **5** | 2, 5 |
| candle | Candle Call (BTC) | follow | sim 0/5 | Good | **6.5** | 1 |
| path | Path Pick (SOL) | first leg's side | sim 0/4; SOL price stale | Good; placeholder logo | **5.5** | 1, 4, 5 |
| sync | In Sync (BTC/SOL) | follow both | sim 0/4 | Good dual chart | **6** | 1, 4, 5 |
| timer | Meme Timer (PUMP) | your side | sim 0/4 | Good | **5.5** | 1, 4, 5 |
| streak | Hot Streak (SOL) | first call | sim 1/7 | Good; placeholder logo | **5.5** | 1, 4, 5 |
| mines | Red Mines | follow the first tile | sim 0/4 | 16 tiles, 15 placeholder logos | **5** | 1, 4, 5 |

On-chain games (the keeper mirrors them with real perps):

| Game | Proof today | Score |
|---|---|---|
| 1v1 clash | mirror sim 1/1; fork e2e passed Nov 29 (two VVV perps) | **8** |
| Royale | mirror sim 0/1 (follow price); fork e2e passed Nov 29 (an ETH perp) | **6.5** |
| Squad war | mirror sim 1/1; the keeper's war test (`979159b`) | **8** |

**No game scores 8 except the clash and squad-war mirrors.** Every engine is in the round-2 fix list.

## Screens (still at 375 px; at 1440 px where named)

| Screen | Still | What's there | Score | Fix |
|---|---|---|---|---|
| Home, first visit | `s375_` | Pick your name and your look; Clashy pays the fees | 8 | – |
| Play (Arena) | `s375_arena`, `s1440_arena` | Clash with a waiting rival, 150 games, Royale, squad war | 8.5 | – |
| Squads tab | `s375_clans`, `s1440_clans` | A stray rail of "+" buttons pushes the content right; the house art is clipped at 1440 | **6** | 6 |
| Chats | `s375_chats` | Clean empty state | 8 | – |
| Profile | `s375_profile`, `s1440_profile` | Stash art, net worth, P&L | 8 | – |
| Games | `s375_games`, `s1440_games` | Shelves, filters, search | 8.5 | – |
| Practice | `s375_practice`, `s1440_practice` | At 1440 the markets failed: "GeckoTerminal is rate limiting reads" | **6.5** | 7 |
| Leaderboard | `s375_leaderboard` | Empty podium; the ladder | 8 | – |
| Wallet | `s375_wallet`, `s1440_wallet` | Fine at 375; at 1440 a left column with the right half empty | **7** | 6 |
| Portfolio | `s375_portfolio`, `s1440_portfolio` | Same at 1440 | 7 | 6 |
| Clash setup | `s375_onchain`, `s1440_onchain` | Four game types, stake, payout. Left-aligned at 1440 | 7.5 | 6 |
| Royale setup | `s375_onchain-royale`, `s1440_onchain-royale` | Seats, hearts, an open table | 8 | 6 at 1440 |
| Squad war (on-chain squad) | `s375_onchain-clan` | Empty state, same rail as the Squads tab | 6.5 | 6 |
| Stash | `s375_stash` | Gated: "Pick your name on Home first" | 7.5 | – |
| Weekly Cup | `s375_cup` | Countdown, empty board | 8 | – |
| Clash (deep link) | `s375_clash` | Same as Clash setup | 7.5 | – |
| Discover squads | `s375_squads_discover` | Top squads, search | 8 | – |
| Search | `s375_search` | Players, squads, stocks with real logos | 8.5 | – |
| Inbox | `s375_inbox` | Streak card, empty state | 8 | – |
| Settings | `s375_settings` | Money, play safe, social | 8.5 | – |
| Help | `s375_help` | How Clashy works, FAQ | 8 | – |
| Stickers | `s375_stickers` | Four packs, 80 stickers | 9 | – |
| Edit profile | `s375_edit-profile` | A big empty grey avatar circle above the picker | 7 | – |
| Squad chat | `s375_clan-chat` | Empty state | 8 | – |
| Welcome | `s375_welcome` | Onboarding slide, mascot | 8.5 | – |
| Terms | `s375_legal_terms` | Draft, flagged for a lawyer | 8 | – |

## The film (one table)

There is no rendered Clashy Base film. Only the draft exists: `research/films/clashy-base/FILM-DRAFT-TRADES.md` in the
grokbot workspace. So the film scores **0/10 as a deliverable**. Its plan, judged against Nick's film rules:

| Rule | Draft | Score |
|---|---|---|
| Opens on the live product within 15 s | Opens on the Games tab live, but not on the landing | 6 |
| Story first, then the product | Yes: "this is a game, and this is a real trade" | 7 |
| Real product UI, not CLI | One beat was a terminal; replaced on Nov 29 with a real clash | 7 |
| Shows the whole app, full-width screens | Games, clash, profile; Squads, Stash and Cup are missing | 5 |
| Proof beats: explorer, receipts | On the fork the BaseScan links don't resolve. Needs Nick's mainnet trades (MAINNET-RUN.md) | 3 |
| Every game takes a perp, shown honestly | Today a SOL round shows "Setup required", so it can't be filmed yet | 3 |
| Voice: Chatterbox only; scored music; measured zooms | Not recorded | – |
| ≤ 3:00 compliant cut | Planned at 2:55 | 7 |
| **Plan** | | **5/10** |

What it takes to film it:
- round 2 merged, so the games' perps fill;
- Nick's mainnet trades from MAINNET-RUN.md, for real BaseScan links;
- recording in US market hours, for a stock perp;
- Claude records it, per the Dec 2 rule.

## Next

Round 2 (`research/next/CODEX-CLASHY-BASE-DEC3-R2.md`) covers:
1. the simulation's price window;
2. perp-able market pools;
3. an honest trade-card header;
4. per-engine fork proofs on real game markets;
5. real coin logos;
6. the Squads rail and the desktop sub-screens;
7. GeckoTerminal caching.

After it lands, the stills are retaken and this table is re-scored.
