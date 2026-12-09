# Clashy on Base: judged against the event's own rubric (Dec 1 2026)

Event: Base Stocks Maxxing, track **Meme and Community Economies** ($61,000 in prizes), due **Dec 12 2026, 23:59 UTC**
(base.org/stocksmaxxing, read Nov 29).

## The rubric

Base's own announcement (X thread, Nov 5 2026: x.com/base/status/2118282384437022894):

| Criterion | Weight | Base's words |
|---|---|---|
| Traction | 50% | "real usage, verified onchain" |
| Product | 25% | "utility, creativity, execution" |
| Build in public | 25% | "dated progress posts and community growth" |

The Official Rules (§7) weight criteria equally unless the Quest Page sets other weights. The Quest Page doesn't list
them, so the 50/25/25 split is Base's announcement, not rule text. §13: manipulating traction metrics disqualifies.

## Score on Dec 9 (still before mainnet)

| Criterion | Score | Why |
|---|---|---|
| Traction (50%) | **0/10** | Still no mainnet deploy, so there is no on-chain usage to verify. It waits on one funded address (0.015 ETH + 50 USDC) and Nick's go; `golive.ts check` reads 9 pass, 2 warn, 7 blocked (keys and treasury), 0 fail at Base block 68,261,769 |
| Product (25%) | **8.5/10** | Up from 8. Every one of the 32 engines' games is now proven to open, read back and close a real Veranta perp on its own market, on forks pinned at genuine signed prices (32/32, plus the 3 on-chain mirrors). All 153 games were simulated unsigned against Base mainnet (151/153; 2 hit a Veranta API 503). Every engine and screen was judged with a still and fixed to 8 or more except Stash (7.5). See [JUDGE-DEC3.md](JUDGE-DEC3.md) |
| Build in public (25%) | **3/10** | The public repo has dated commits. The Dec 10–12 posts are drafted with a proof file each ([X-POSTS.md](X-POSTS.md)), but nothing is posted; posting is Nick's |
| **Weighted** | **~2.9/10** | Traction is half the score and starts at the deploy. Product is near its ceiling before mainnet |

**What moves it, in order:**
1. **Nick funds the deployer and says go (traction).** Then `golive.ts deploy` and the hosted app. Even a few days of
   real clashes are verifiable on chain through `/stats`.
2. **Nick posts the three drafts and the film (build in public).** Each post carries a real still or proof.
3. **Product, the last half point:** sign one perp per engine family on mainnet from `MAINNET-RUN.md`, so the film
   shows BaseScan links rather than fork blocks.

## Score today (Dec 1, before mainnet)

| Criterion | Score | Why |
|---|---|---|
| Traction (50%) | **0/10** | No mainnet deploy, so there is no on-chain usage to verify. Everything so far ran on forks. |
| Product (25%) | **8/10** | All 32 engines request a desk trade. Actual fills depend on the venue, budget and signed prices. The fork and production hosting configurations each resolve with one Compose command. See below. |
| Build in public (25%) | **3/10** | The repo is public as of Nov 29 (github.com/nickthelegend/clashy-base), with dated commits. There are no dated X posts tagging @buildonbase yet; posting is Nick's call. |
| **Weighted** | **~2.8/10** | Half the score is traction, and traction starts at the deploy. Nothing else can lift it to 9 before launch. |

The film is judged separately, because judges watch it before they open the repo. **4/10 today: it isn't rendered.**
- The draft (`research/films/clashy-base/FILM-DRAFT-TRADES.md`, beats updated Nov 29) tells the story first: a game,
  then the trade behind it.
- It shows real product UI, real chain transactions, and a 1v1 clash with its mirror perp and a Basename.
- Against Nick's rules it still needs:
  - to open on the live landing, with the product inside the first 15 s;
  - no terminal shot;
  - Chatterbox voice only;
  - recording in US market hours, so the NVDA beat is a perp.
- It needs mainnet for real Basescan links. On a fork the explorer links don't resolve.

What the product score rests on, all reproducible from this repo:
- A complete PvP game: 150 practice games on 32 engines, 1v1 clashes, Royale, squads, chat and calls.
- Every move is a Base transaction, gasless through ERC-2771 with USDC permits.
- Prices are signed Pyth Pro updates checked on chain, each step inside its time window.
- The meme mechanic in one line: hit the squad's daily clash goal and the pot splits; miss it and a fifth burns
  (`ClashySquadPot`).
- Every engine requests a Veranta perp first. A stock long can take the B20 fallback when the perp is unavailable or too expensive. A refused leg carries its reason. The Nov 29 fork suite exercised one sample lineup per engine and the duel and Royale mirrors.
- Tests on forks of Base mainnet:
  - 34/34 contract tests;
  - the relay end-to-end;
  - the mainnet-path desk test;
  - the whole launch as a dry run (`docs/proof/mainnet-dryrun.json`).
- One launch command, proven on a fork answering as chain 8453 (`golive.ts deploy`). It deploys, verifies, hands
  each wallet its share, writes the proof file, fills the README table and sweeps the deployer.

Added in round 2 (Nov 29):
- **Perp routing for every engine.**
  - Perps come first; stocks use Veranta's stock perps while US markets are open.
  - Calls with no direction follow the market's last minute of signed prices, and the note says which way.
  - The keeper mirrors 1v1 clashes, Royale tables and squad-war positions with real Veranta perps from Clashy's desk.
- **Base, done properly.**
  - Builder Code (ERC-8021) on every transaction the relay sends.
  - Sign in with Base (Base Account through Privy), with EIP-5792 batches and a CDP Paymaster capability.
  - Basenames on profiles.
  - x402 for the signed price tape, settled by the relay.
  - Key-gated pieces say "Setup required".
- **Docker.** One `docker compose up` runs the fork, deploy, relay, social and web. There is a mainnet
  override, and docs/SYSTEM-DESIGN.md covers components, data flow, failure modes and the scaling path.
- **The repo is public**, after a full-history secrets audit.

What keeps the product score from 9:
- Stock perps on mainnet need a $21 round (Veranta's $100 minimum position at 5x), over the $10 default cap. So
  mainnet stock longs buy the B20 token unless Nick raises `CLASHY_DESK_USD`.
- Base Account and the Paymaster can't run on a local fork. They are built and typechecked, but have never been run.
- No outside review of the contracts.
- Two paths no fork can prove:
  - Veranta's own operator filling the desk's orders;
  - Pyth Entropy's keeper answering Royale and Quick-match rolls.
  Both are first seen on mainnet.
- The demo film isn't rendered. The draft is `research/films/clashy-base/FILM-DRAFT-TRADES.md` in the grokbot
  workspace.
- Phones need the Privy Expo build. Until then, mainnet play is web only.

## Evidence added Dec 1

- The read-only preflight checked Base block 64,421,148. Veranta listed 221 pairs and both BTC and ETH were open. The public tape had no signed updates in the 60 blocks sampled. The preflight sent no transactions. [Full results](proof/mainnet-preflight-2026-12-01.txt)

- The desk budgets the final collateral for each leg, including a pair minimum or a B20 fallback. Concurrent requests for one run ID enter the same queue before the duplicate check.
- The Base Account path checks the relay’s region decision immediately before requesting a mainnet batch. The app checks its real-money switch before signing a new stake or investment. The wallet checks every returned receipt before reporting success. These controls cover moves submitted through Clashy. The public contracts are permissionless. Live Base Account and Paymaster receipts still need Nick’s configured deployment.
- The fork launches with empty activity. The mainnet Compose override builds the web app with public settings and starts Caddy, web, relay and social. Configuration tests cover both service sets and missing settings. A production HTTPS launch still needs hosting and DNS.
- `/stats` labels the deployment and fork origin. `playingWallets` deduplicates duel participants, Royale entrants and squad-pot entrants. Profile-only wallets stay in the broader `wallets` total. Duel and Royale stakes and payouts use contract events. Squad-pot entries, claims and burns are reported separately.
- An x402 buyer gets the price snapshot available before payment. The relay refuses payment when there are no recent signed updates. Verification results and the remaining price-feed dependency are in [TESTING.md](../TESTING.md).

## Score after the launch (Nick funds one address and runs one command)

| Criterion | Realistic | What moves it |
|---|---|---|
| Traction | 4–6/10 | Real, non-US players in duels, Royale and squad pots, counted by `/relay/stats` from contract events (distinct wallets only). Never our own wallets looping (§13). Background trades run on Clashy's desk wallet, so they show real Veranta and Uniswap volume. They are not player traction, and the copy must not count them as players. |
| Product | 8/10 | The same, plus Basescan-verified source and the first mainnet fills seen. |
| Build in public | 5–7/10 | A dated post every day or two tagging @buildonbase, each with a real clip or a Basescan link. |
| **Weighted** | **~5–6/10** | Few Meme-track entries are a real PvP game with on-chain settlement and a burn mechanic you can explain in one line. |

## Fixed in this pass (Nov 29)

- **One funding address.** `golive.ts wallets` makes the four keys in `deploy/mainnet.env` and prints only the
  addresses. The deploy hands the relayer, keeper and desk their share from the deployer.
- **Background trades on mainnet.**
  - They wait for Veranta's own operator fill, and find its transaction.
  - They are capped at $10 a round and $100 of stake a UTC day.
  - They stay off until `CLASHY_DESK_LIVE=1`.
- **The deploy's paper trail.**
  - Every deploy transaction goes into `docs/proof/mainnet.json`.
  - The README table fills itself with Basescan links.
  - `golive.ts basescan` publishes the source.
- **A sweep.** `golive.ts sweep` returns every role's USDC, stocks and ETH to the treasury, and refuses while the
  desk has an open position.
- **A `NETWORK=mainnet` web build** (`scripts/build-web.sh`).
- **The dry run.** It now covers the squad pot, a desk round on each venue, the round cap, the hand-out and the sweep.

## Still open (only Nick can close these)

Fund the deployer; get a Pyth Pro key, a Privy app id, a VM, a domain and Cloudflare; give the go for mainnet and
for `CLASHY_DESK_LIVE=1`; record and post the film; fill in the form. All are in [NICK.md](NICK.md), in order.
