# Clashy on Base: every game and screen judged (Dec 3, re-judged Dec 4, crawled Dec 9 2026)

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

## Round 3 (Dec 4 2026): judged again, after the fixes

Judged by Claude from new stills and new proofs. The Dec 3 tables below are kept as they were, for the record.

- **Stills:** `docs/judge/dec4/`. There are 70 stills at 375 and 1440 px with 0 horizontal overflows, plus contact sheets in
  `docs/judge/dec4/sheets/`.
  - They come from the fork web build (`NETWORK=fork`) against a live-head Base fork, with the contracts deployed and
    the demo seed.
  - The stock games were reshot at 14:53 UTC, in US market hours. The contact sheets still show their closed-hours
    shots; the single stills are the current ones.
- **Fork proof per engine:** `docs/proof/desk-e2e.json`.
  - Each engine's game opened a real Veranta perp on a Base fork pinned at a genuine signed Pyth Pro update, read the
    position back from TradingStorage, and closed it at a later genuine update.
  - The three on-chain mirrors (1v1 clash, Royale, squad war) ran through the real contracts and the keeper.
- **Mainnet simulation:** `docs/proof/mainnet-sim.json` is an unsigned `eth_simulateV1` of every game's open and
  close against Base archive state, rerun in US hours on Dec 4. **No transaction was signed or sent on Base (8453).**

### The headline: every game now trades a real perp, proven on Base state

1. **Fork: 32/32 engines and 3/3 on-chain mirrors.** Each opened a real Veranta perp on its own game's market, read it
   back and closed it.
   - That was 8/32 on Dec 3, and on Nov 29 the proof covered only ETH and BTC lineups.
   - Each fork is pinned at the block before the genuine signed update it trades on, so the price is the real one at
     that second.
   - Hot Streak (MSTR) and Candle Call (SPCX) needed US hours and were run at 14:40 UTC.
2. **Unsigned mainnet simulation: 151/153 games** (173 perp lifecycles).
   - That was 9/153 on Dec 3, and 91/153 after round 2.
   - The 2 that didn't pass are better-day and more-or-less: Setup required: Veranta's API: HTTP 503. That's Veranta's own API failing at that moment, not a refused perp.
   - Dec 3's "153/153" came from a run made before `8691c7b`, when its meme games traded BTC, so it isn't used here.
3. **Fixed since Dec 3:**
   - The trade card no longer says "settled" when nothing traded.
   - Every coin has its real logo. The Microsoft, ONDO and Fartcoin marks are visible on dark cards (`11a3087`).
   - The Squads rail is fixed, and the desktop sub-screens are centred columns.
   - GeckoTerminal reads go through the relay cache.
   - Leader Lag no longer invents a +701% Sandisk move from a tokenized pool's price (`f53fddc`).
   - Knockout's market line no longer wraps at 375 px (`431b7b3`).
   - Leader Lag and Chase or Fade start on real 1-minute candles instead of a 2-minute wait (`f555fb1`).
   - Edit profile no longer shows an endless skeleton (`9be361f`, `8f3eec3`).
4. **Dec 9: every one of the 150 games crawled at 375 px**, live on the fork stack in US hours.
   - **Clean:** 0 horizontal overflows, 0 NaN, undefined or page errors.
   - **Fixed from that crawl:**
     - Gold, oil and FX games now say why they wait when their signed prices pause, instead of waiting silently
       (`34f6946`).
     - The candle-replay games deal only markets that have candles on Base, so they no longer deal NFLX (`416ff0c`).
     - The relay exits when another process holds its port on 127.0.0.1, instead of being silently shadowed
       (`b6eff63`).
5. **Still unproven: a signed mainnet trade.**
   - Agents never sign on Base (8453). Nick signs each trade himself from `docs/MAINNET-RUN.md`.
   - That needs 0.015 ETH + 50 USDC and his go.
   - Until then the film has no real BaseScan link.

### Games, one per engine (score /10, Dec 4)

How to read the columns:
- **Fork proof:** the game, the market and side traded, and the pinned Base block.
- **Sim:** that engine's passing games out of its total in the US-hours mainnet simulation.

| Engine | Game judged (still) | Fork proof | Sim | UI from the still | Score |
|---|---|---|---|---|---|
| updown | Pump or Dump (`g-updown-pump-or-dump`) | pump-or-dump: DOGE long, block 65847226 | 9/9 | DOGE with its real logo, clean UP/DOWN | **8** |
| race | Meme Sprint (`g-race-meme-sprint`) | cap-king: WIF long, block 65848726 | 13/13 | Four real memes with real logos (Fartcoin's mark is thin, see below) | **8** |
| range | Vol Volley (`g-range-vol-volley`) | tightrope: SOL follow, block 65851726 | 6/6 | Band chart on PUMP, band and payout explicit | **8** |
| touch | Moon Touch (`g-touch-moon-touch`) | moonshot: DOGE short, block 65850231 | 4/4 | Target ladder clear; this roll is Fartcoin, whose real logo reads as an empty circle | **8** |
| cashout | Rug Radar (`g-cashout-rug-radar`) | rocket: ETH long, block 65853231 | 6/6 | TRUMP, 100× and liquidation line read at a glance | **8** |
| survive | Dump Dodge (`g-survive-dump-dodge`) | safe-zone: SOL long, block 65853276 | 4/4 | Leverage cards show payout and liquidation distance | **8** |
| guess | Close Auction (`g-guess-close-auction`, US hours) | price-is-close: BTC short, block 65855301 | 4/4 | ANT live at $115.09, price slider; outside US hours it waits and says why | **8** |
| streak | Hot Streak (`g-streak-hot-streak`) | ticker-tape: MSTR long, block 66021286 | 7/7 | SOL with its real logo, 10 s calls | **8** |
| podium | Meme Podium (`g-podium-meme-podium`) | puzzle-path: TAO long, block 65854736 | 5/5 | Clear 1st/2nd/3rd and payouts | **8** |
| draft | Meme Mix (`g-draft-meme-mix`) | draft-duel: LINK long, NEAR long, TAO long, block 65854736 | 5/5 | Eight real memes in a grid, all priced | **8** |
| snipe | Peak Tap (`g-snipe-peak-tap`) | peak-tap: TRUMP long, block 65856231 | 5/5 | Clear window, tap once, closer wins | **8** |
| compare | Cap Clash (`g-compare-cap-clash`) | better-day: TAO long, ZEC short, block 65856226 | 3/4 | AERO vs VVV with real logos | **8** |
| capguess | Cap or No Cap (`g-capguess-cap-or-no-cap`) | cap-or-no-cap: AERO follow, block 65857731 | 2/2 | Strong hero: VIRTUAL $95M, HIGHER/LOWER | **8.5** |
| ko | Knockout (`g-ko-knockout`) | liq-hunt: RENDER short, block 65874226 | 3/3 | BTC at 1000×, KO distance shown; market line fits one line | **8.5** |
| royale | Big Tech Royale (`g-royale-big-tech-royale`, US hours) | speed-royale: ONDO long, block 65859231 | 4/4 | AMZN live, eight seats with hearts | **8.5** |
| flip | Flip (`g-flip-flip`) | flip: BTC long, block 65861186 | 3/3 | SOL, 100×, clean | **8** |
| addonce | Pyramid (`g-addonce-pyramid`) | pyramid: ETH short, block 65862226 | 2/2 | SOL, 200×, clean | **8** |
| bingo | Price Bingo (`g-bingo-price-bingo`) | bingo-blitz: XRP follow, block 65862231 | 4/4 | SOL/BTC/ETH cards with multipliers | **8** |
| bracket | Meme Madness (`g-bracket-meme-madness`) | bracket-run: BTC long, block 65863881 | 4/4 | Eight-meme bracket readable at 375 px | **8** |
| elim | Last Meme Standing (`g-elim-last-meme`) | survivor: TRUMP long, block 65862231 | 4/4 | Eight real memes, rule in one line | **8** |
| leader | Leader Lag (`g-leader-leader-lag`); Chase or Fade (`g-leader-chase-or-fade`) | leader-lag: TSLA long, block 65862266 | 2/2 | On Dec 4, crypto lineups started at once on real 1-minute candles (Chase or Fade verified at 15 s). On Dec 9, in US hours, five live stocks with real logos ranked over the last 4 minutes and the round started at once | **8.5** |
| tapgrid | Tap Grid (`g-tapgrid-tap-grid`) | meme-grid: PUMP follow, block 65863766 | 5/5 | Distinctive grid with odds per cell | **8.5** |
| picks | More or Less (`g-picks-more-or-less`) | stock-picks: MSFT long, AMZN short, block 65863766 | 4/5 | Five real markets with logos | **8** |
| tower | Price Tower (`g-tower-price-tower`) | perp-tower: TAO long, block 65865231 | 5/5 | ETH floors with UP/DOWN lines on the chart | **8** |
| mines | Red Mines (`g-mines-red-mines`) | red-mines: DOGE follow, block 65865226 | 4/4 | Sixteen real logos, today's worst four are mines | **8.5** |
| roulette | Move Roulette (`g-roulette-move-roulette`) | move-roulette: ETH long, block 65868226 | 5/5 | Six move bands with payouts | **8** |
| rewind | Rewind (`g-rewind-rewind`) | meme-rewind: TRUMP short, block 65866731 | 5/5 | Real ETH 1-minute candles, hidden future | **8.5** |
| whochart | Meme Lineup (`g-whochart-meme-lineup`) | chart-detective: AAPL follow, block 65868271 | 4/4 | Real mystery chart, real meme options | **8** |
| candle | Candle Call (`g-candle-candle-call`) | body-or-wick: SPCX follow, block 66024281 | 5/5 | BTC, body or wick, clean | **8** |
| path | Path Pick (`g-path-path-pick`) | triple-path: ONDO short, block 65868231 | 4/4 | SOL, two 30 s legs, clear path cards | **8** |
| sync | In Sync (`g-sync-in-sync`) | chip-sync: NVDA follow, AMD follow, block 65869766 | 4/4 | SOL and SUI side by side over 3 minutes | **8** |
| timer | Meme Timer (`g-timer-meme-timer`) | time-bomb: SUI long, block 65869726 | 4/4 | USELESS at 50×, exit second huge and clear | **8** |

On-chain games (the keeper mirrors each with a real perp):

| Game | Fork proof | Sim | Score |
|---|---|---|---|
| 1v1 clash | ETH long, ETH short, block 65881371, opened by the keeper and closed at settlement | 1/1 | **8.5** |
| Royale | ETH follow, block 65872931, opened by the keeper and closed at settlement | 1/1 | **8** |
| Squad war | ETH long, block 65874271, opened by the keeper and closed at settlement | 1/1 | **8.5** |

Every engine now scores 8 or more, except where its row says otherwise. Each engine that scored under 8 on Dec 3 had
no perp behind its game or a visible UI fault; each was fixed and then re-proven or reshot.

**Honest notes:**
- **Stock games trade only in US hours.**
  - Veranta's MSTR and SPCX perps (and others) are open only from 14:33 to 21:00 UTC.
  - Outside those hours the stock games say "The US market is closed" and wait for a live price. They make nothing
    up, so a stock round has to be filmed in US hours.
- **Fartcoin's real logo is a thin outline wordmark on black.**
  - It's visible since `11a3087`, but at 34 px it reads as an empty circle.
  - It is the coin's own mark, so it stays as it is and isn't redrawn.
- **Live-head fork tests depend on other apps' price posts.**
  - Without Nick's Pyth Pro key, the fork gets only the signed prices other apps post on Base.
  - On Dec 4 those came 30 s to 4 minutes apart for ETH. The live-head e2e tests that need an ETH price under 10 s
    old failed for that reason (see TESTING.md).
  - The pinned-fork proofs above don't depend on those posts.

### Screens (Dec 4 stills; 375 px, and 1440 px where named)

| Screen | Still | What's there | Score | Change since Dec 3 |
|---|---|---|---|---|
| Home, first visit | `s375_`, `s1440_` | Pick your name and look; Clashy pays the fees | 8 | – |
| Play (Arena) | `s375_arena`, `s1440_arena` | Clash with a waiting rival, 150 Games, Royale, squad war | 8.5 | – |
| Squads tab | `s375_clans`, `s1440_clans` | Join your first squad, popular squads; no stray rail | **8** | was 6: rail fixed |
| Chats | `s375_chats`, `s1440_chats` | Clean empty state | 8 | – |
| Profile | `s375_profile`, `s1440_profile` | Stash art, net worth, P&L | 8 | – |
| Games | `s375_games`, `s1440_games` | Shelves, filters, search | 8.5 | – |
| Practice | `s375_practice`, `s1440_practice` | Markets load at 1440 (NVIDIA $143.27), no rate-limit error | **8** | was 6.5 |
| Leaderboard | `s375_leaderboard`, `s1440_leaderboard` | Podium, ladder | 8 | – |
| Wallet | `s375_wallet`, `s1440_wallet` | Centred column at 1440 | **8** | was 7 |
| Portfolio | `s375_portfolio`, `s1440_portfolio` | Centred column at 1440 | **8** | was 7 |
| Clash setup | `s375_onchain`, `s1440_onchain` | Four game types, stake, payout; centred at 1440 | **8** | was 7.5 |
| Royale setup | `s375_onchain-royale`, `s1440_onchain-royale` | Seats, hearts, payout, open tables | 8 | – |
| Squad war (on-chain squad) | `s375_onchain-clan` | No-squad state with Discover squads | **8** | was 6.5 |
| Stash | `s375_stash` | Gated: "Pick your name on Home first" | 7.5 | – (right gate, plain card) |
| Weekly Cup | `s375_cup` | Countdown, empty board | 8 | – |
| Clash (deep link) | `s375_clash` | Same as Clash setup | 8 | – |
| Discover squads | `s375_squads_discover` | Podium, search, all squads | 8.5 | – |
| Search | `s375_search` | Players, squads, live stocks with real logos | 8.5 | – |
| Inbox | `s375_inbox` | Streak card, empty state | 8 | – |
| Settings | `s375_settings` | Money, play safe, social | 8.5 | – |
| Help | `s375_help` | How Clashy works, FAQ | 8 | – |
| Stickers | `s375_stickers` | Four packs, 80 stickers | 9 | – |
| Edit profile | `s375_edit-profile` | No name yet: "Pick your name on Home first", with Go to Home and a back button | **8** | was 7: endless skeleton |
| Squad chat | `s375_clan-chat` | Join a squad to chat | 8 | – |
| Welcome | `s375_welcome` | Onboarding slide, mascot | 8.5 | – |
| Terms | `s375_legal_terms` | Draft, flagged for a lawyer | 8 | – |

Stash stays at 7.5. Its gate is the right behaviour but a plain text card. It stays as it is: Nick's rule is no
restyle of approved layouts.

### The film (one table, Dec 4)

There is still **no rendered film**, so as a deliverable it scores 0/10. Here is the plan, re-judged against what can
now be shown:

| Rule | Status on Dec 4 | Score |
|---|---|---|
| Opens on the live product within 15 s | The plan opens on the Games tab, live | 7 |
| Story first, then product | "This is a game, and this is a real trade" | 7 |
| Real product UI | Every beat is the app | 8 |
| Whole app, full-width | Squads, Stash and Cup still need beats in the cut | 6 |
| Proof beats (explorer, receipts) | The fork proofs exist, with block numbers and tx hashes in `desk-e2e.json`. Real BaseScan links need Nick's signed trades from `MAINNET-RUN.md` | 4 |
| Every game takes a perp, shown honestly | Now provable for all 32 engines on a pinned fork; stock beats must be recorded in US hours | 8 |
| Voice: Chatterbox; scored music; measured zooms | Not recorded | – |
| ≤ 3:00 compliant cut | Planned at 2:55 | 7 |
| **Plan** | | **6.5/10** (was 5) |

## Round 1 (Dec 3 2026), kept for the record

### The headline: perps behind games don't hold up yet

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

### Games, one per engine (score /10, before the round-2 fixes)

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

### Screens (still at 375 px; at 1440 px where named)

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

### The film (one table)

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

### Next

Round 2 (`research/next/CODEX-CLASHY-BASE-DEC3-R2.md`) covers:
1. the simulation's price window;
2. perp-able market pools;
3. an honest trade-card header;
4. per-engine fork proofs on real game markets;
5. real coin logos;
6. the Squads rail and the desktop sub-screens;
7. GeckoTerminal caching.

After it lands, the stills are retaken and this table is re-scored.
