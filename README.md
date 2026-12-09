# Clashy on Base

**Trade against people, not the house.** Clashy is a PvP trading game: 1v1 clashes on live crypto and stock prices,
Royale tables, and squads with shared chests and wars. Stakes are USDC, gas is on us, and every move is a Base
transaction. Entry for **Base Stocks Maxxing · Meme & Community Economies** (due Dec 12 2026, 23:59 UTC).

> **Where this code comes from.** Clashy was built in November 2026 for Solana (MagicBlock's Blitz v10).
> Its screens, game kit, art and social server were imported from our own repo (`projects/clashy` at e833c62). This is
> the first commit here, and it is disclosed. During Stocks Maxxing we replaced the whole chain layer with Base:
> - new Solidity contracts;
> - a relay and keeper;
> - Pyth Pro prices and Pyth Entropy randomness;
> - a USDC escrow;
> - Coinbase's tokenized stocks;
> - the app's wallet and reads.
>
> No Solana code is left in this repo.

## Demo

Video: _slot for the demo film (Nick records and posts it on X, tagging @buildonbase)_.

## Proof

| What | Where |
|---|---|
| Contracts on Base mainnet, with Basescan links | [Deployments](#deployments), filled in by the launch command |
| Every launch transaction (deploy, hand-out, sweep) | `docs/proof/mainnet.json`, written by the launch command |
| The launch, dry-run on a fork of Base mainnet answering as chain 8453 | [docs/proof/mainnet-dryrun.json](docs/proof/mainnet-dryrun.json) |
| The read-only preflight against Base mainnet (Nov 29) | [docs/proof/mainnet-preflight.txt](docs/proof/mainnet-preflight.txt) |
| A real perp behind every engine's game: opened, read back and closed on forks pinned at genuine signed prices (32/32 + 3 mirrors) | [docs/proof/desk-e2e.json](docs/proof/desk-e2e.json) |
| All 153 games simulated unsigned against Base mainnet state (151/153) | [docs/proof/mainnet-sim.json](docs/proof/mainnet-sim.json) |
| Nick's player-signed mainnet run: button, cost and BaseScan landing per trade | [docs/MAINNET-RUN.md](docs/MAINNET-RUN.md) |
| Every engine and screen judged with a still | [docs/JUDGE-DEC3.md](docs/JUDGE-DEC3.md), stills in `docs/judge/dec4/` |
| Test counts and commands | [TESTING.md](TESTING.md) |
| Self-judging on the event's rubric | [docs/JUDGE.md](docs/JUDGE.md) |

## Status (Dec 9 2026)

- **Everything runs on a local fork of Base mainnet.** It uses real USDC, the real Pyth Pro verifier, real signed prices
  read from Base mainnet, the real Pyth Entropy contract, and real Uniswap pools for Coinbase's tokenized stocks.
- **Not on Base mainnet yet.** It is **BLOCKED** on one funded address: 0.015 ETH and 50 USDC (about $75 on Nov 29).
  The eight contracts measure 19.3M gas, about 0.000116 ETH at Base's gas. Nothing goes on mainnet without Nick's go.
  See [What's blocked](#whats-blocked).
- **Going live is one command once Nick funds it:** `CLASHY_MAINNET=1 node packages/relay/src/golive.ts deploy`. It
  runs a read-only preflight against Base mainnet, deploys, reads every setting back, hands the relayer, keeper and
  desk their share, writes `docs/proof/mainnet.json`, fills the table under [Deployments](#deployments) and returns
  the deployer's leftover to the treasury. The whole runbook has been dry-run on a fork that answers as Base mainnet
  (`node packages/relay/src/rehearse.ts`): the launch, the relay in mainnet mode, a settled coin clash, the squad pot,
  a background-trade round on each venue, and the sweep. [docs/MAINNET.md](docs/MAINNET.md) has every step;
  [docs/NICK.md](docs/NICK.md) is the short list of Nick's steps.
- **Every game takes a real perp, proven per engine (Dec 4).**
  - **Pinned forks:** each of the 32 engines' games opened a Veranta perp on its own market, read it back from Veranta's
    TradingStorage and closed it, on a Base fork pinned at a genuine signed Pyth Pro update. So did the 1v1 clash,
    Royale and squad-war mirrors: 32/32 engines and 3/3 mirrors ([docs/proof/desk-e2e.json](docs/proof/desk-e2e.json)).
  - **Unsigned simulation:** all 153 games against Base mainnet archive state, in US market hours. 151/153 completed
    the open, close and payout; the other 2 met Veranta's API answering 503 at that moment
    ([docs/proof/mainnet-sim.json](docs/proof/mainnet-sim.json)).
  - **Nick's run sheet:** each mainnet trade's button, cost and BaseScan landing place
    ([docs/MAINNET-RUN.md](docs/MAINNET-RUN.md)).
- **Tests:** 34/34 contract tests on the fork (the squad pot included), the relay suites against the running stack, and
  4/4 social server tests. [TESTING.md](TESTING.md) has the dated counts, the commands, and the live-head tests that
  fail when other apps' signed prices on Base pause.
- **US players are blocked** from anything with real money (the event's rule). The relay refuses every money move
  from the US and its territories (HTTP 451), going by the proxy's country header (Cloudflare's CF-IPCountry). On
  mainnet it fails closed when no country is present. `/geo` tells the app, which shows why. The game copy and the
  responsible-play floor are unchanged from Clashy: 18+, daily stake limit, breaks.

## How each game trades on Base

Each game sends its call to Clashy's trade router. On Base mainnet with `CLASHY_DESK_LIVE` unset, the player reviews the unsigned calls and presses **Sign the perp**, then **Sign the close** at the bell, in their own wallet. The game continues independently. The fork retains its desk-funded path. Veranta perps come first. Stock longs can buy the underlying token, and a leg without a working venue or a timely signed price shows its setup reason. On mainnet in player mode the player's wallet supplies collateral and carries its P&L; on the fork the desk does. The result screen shows the transactions
([screenshot](docs/screens/trade-card-375.jpg)).

| The game's call | The trade on Base |
|---|---|
| A long or short on a market Veranta lists: crypto, and stocks while US markets are open | A **Veranta** (formerly Avantis) perp, from the transaction Veranta's tx-builder API returns. Each leg is sized to at least the pair's minimum (a $100 position at up to its max leverage: $2.04 on ETH at 50x, $10.20 on VVV at 10x, $20.40 on a stock at 5x) |
| A stock long while Veranta's stock perp is closed | The **Coinbase B20 stock itself**, bought on **Uniswap v3** and sold back at the bell. The note says why it isn't a perp |
| A call with no direction (range, bingo, sync, candle shapes, Tap Grid, the quizzes, Who's that chart, both-ways and flat picks) | A `follow` perp: the newest signed Pyth price and the newest quote 45–900 seconds older pick the side. The card shows "follows the last signed move (61 s)" and records both source transactions |
| Rewind (past candles) | Your higher/lower call, put on the live market |
| **1v1 clashes, Royale tables, squad-war positions** (on chain) | The keeper mirrors each from Clashy's desk wallet: both duel players' sides, the Royale coin (follow), each squad position. Opened when the game goes live, closed when it settles. Clashy's own money, never the players' stakes |
| No working venue (a meme token Veranta doesn't list, no fresh signed price) | No fake fill: the leg says **Setup required** and why |

- **How it's wired:** the game kit's `begin(endsAt, legs)` (`app/src/games/kit/trade.ts`) for practice games; the
  keeper (`packages/relay/src/keeper.ts`) for on-chain games; the desk is `packages/relay/src/desk.ts`.
- **Proof (Dec 4):** each engine's game, on its own market, on a fork pinned at a genuine signed price: 32/32 engines and
  3/3 on-chain mirrors opened, read back and closed ([docs/proof/desk-e2e.json](docs/proof/desk-e2e.json)). Per-engine
  scores with stills are in [docs/JUDGE-DEC3.md](docs/JUDGE-DEC3.md).
- **On the fork:** Veranta's operator doesn't fill orders on a fork, so the desk sends the operator's own fill with a
  real signed Pyth price posted on Base seconds earlier. On mainnet it waits for Veranta's operator.
- **Mainnet player mode:** no desk key is needed. Contracts must be deployed and Nick must connect a funded Base wallet; every open and close needs his signature. See [the generated run sheet](docs/MAINNET-RUN.md) and [unsigned live proof](docs/proof/mainnet-sim.json). The legacy live desk remains BLOCKED on its funded wallet and Nick's go. Each leg takes its even share of the $10 base budget or its market minimum, whichever is larger, within `CLASHY_DESK_MAX_USD` (default $25) per round and $100 per wallet per day. Legs beyond the hard maximum are explicitly not traded. Collateral returns at close with P&L and fees applied.
- **Not used: Limitless.** Its questions run for hours or days, so none settles with a round.

## Built on Base (re-checked Dec 9)

`base.test.ts` (Builder Code suffix, x402, Basenames) and `base-account.test.ts` pass 2/2 each on the Dec 9 fork run ([TESTING.md](TESTING.md)).

| Base piece | What Clashy does with it | Where | Status |
|---|---|---|---|
| **Builder Codes (ERC-8021)** | Every transaction the relayer, keeper and desk send ends with Clashy's code (schema 0, byte for byte as ox's `Attribution.toDataSuffix`); Base Account batches carry it as the `dataSuffix` capability | `packages/relay/src/attribution.ts`, `app/src/chain/base-account.ts` | Works (fork test reads the suffix back). The real code is **BLOCKED** on Nick registering Clashy on Base Dashboard (`CLASHY_BUILDER_CODE`) |
| **Base Account** | "Sign in with Base" in Privy's wallet list. A Base Account's moves go straight to the contracts as one EIP-5792 `wallet_sendCalls` batch (approve exactly the stake, then the move) | `app/src/chain/wallet.web.tsx`, `base-account.ts` | Built, typechecked; needs the Privy app id and Base mainnet (Base Account doesn't run on a local fork) |
| **Paymaster (CDP)** | Base Account batches ask a CDP Paymaster (ERC-7677 `paymasterService`) to sponsor gas, so those players hold only USDC too. Privy and browser-wallet players are already gasless through the relay | `base-account.ts` | **Setup required:** `EXPO_PUBLIC_CDP_PAYMASTER_URL` (CDP account) |
| **Basenames** | Profiles show a player's Basename instead of 0x…, from ENS's L2 reverse registrar (ENSIP-19) and Basenames' L2 resolver, accepted only when it resolves back to the same address | `packages/relay/src/basenames.ts`, `/basename/:address`, `app/src/chain/basename.ts` | Works (jesse.base.eth read back on the fork) |
| **x402** | `GET /x402/tape` sells the newest signed Pyth Pro update for every feed on Base for 0.001 USDC. Agents pay with an EIP-3009 authorization; the relay verifies and settles it itself (no ETH needed by the payer) | `packages/relay/src/x402.ts` | Works on the fork (settled on chain, replay and short payments refused) |
| **CDP** | The Paymaster above. CDP's hosted x402 facilitator isn't used: the relay settles itself | – | Paymaster: Setup required |
| **Coinbase B20 stocks, Uniswap v3, Pyth Pro on Base, Veranta** | Stock legs, signed prices, perps | `desk.ts`, `tape.ts`, the contracts | Works on the fork |
| **The Meme track's partners** (Stonks, o1, Feel.cash, Hydropump, BaseStonk, Bankr) | Not used: each needs a token launched on its launchpad, and Clashy launches no token | – | Nick's call |

## How judges can verify usage

`GET /relay/stats` on the hosted app (`/stats` on the local relay) gives the deployment name, chain ID and scanned block range. A fork or rehearsal reports `forkOf: 8453`. `playingWallets` counts each distinct duel participant, Royale entrant or squad-pot entrant once. The broader `wallets` total also includes profile and social activity. `usdc.staked` counts gross duel stakes and Royale entries, including stakes later refunded. `squadPot` reports entries, USDC claimed and USDC burned. The desk’s Veranta orders do not add player wallets to these totals.

## What runs where

| Piece | What it does | On Base |
|---|---|---|
| `ClashyArena` | **Knockout duel** and **Coin clash**. Pyth Entropy rolls one coin for both, or each player seals their own. Picks are sealed, then revealed. The first player knocked out (-100% at their leverage) loses; otherwise the better P&L at the bell wins. The pot minus 3% goes to the winner | USDC escrow, every step a tx |
| `ClashyRoyale` | 2–16 players and one Entropy-rolled coin. Each round everyone calls up or down; a wrong or missing call costs a life. The players left on the most lives split the pot | USDC escrow |
| `ClashyClans` | **Squads**: a USDC chest with shares, members' trade proposals and share-weighted votes, chest trades scored at signed prices, and **squad wars** (the clan skirmish) that stake part of two chests | USDC escrow |
| `ClashySquadPot` | **Squad pot**: each squad's daily clash goal. Members add 1 USDC per clash they played in the last 24 h. Hit the goal and the pot splits by entries; miss it and a fifth burns (sent to the dead address) and the rest rolls into the next pot | USDC escrow |
| `ClashyProfiles` | Unique handle, avatar, Elo, rank points, streaks, plus the player's own daily limit and breaks, enforced on every stake | |
| `ClashySocial` | The public calls board and squad chat, as events | |
| `ClashyStash` | A savings jar: manual saves, round-ups and a share of wins. It buys and sells **Coinbase's tokenized stocks** (NVDAc, AAPLc, AMZNc, GOOGLc, METAc, MSFTc) through Uniswap v3 | real B20 stock tokens |
| `ERC2771Forwarder` | Players sign typed data; the relay sends it and pays the gas. USDC moves in by permit | |
| `packages/relay` | Gasless sends, the fork faucet, the keeper (starts, knocks out and settles games), the **Pyth-on-Base tape**, and the **trade desk** (background trades for practice games) | off chain; the desk trades on Veranta and Uniswap |
| `server/` | DMs, follows and notifications (off chain on purpose: private and high-volume) | off chain |

**Prices are signed and checked on chain.** Other Base apps (Veranta's keepers) post signed Pyth Pro updates in Base
mainnet transactions, about one every 0.4 s. The relay reads them from Base blocks. ClashyArena verifies each update
with Pyth Pro's verifier (`0xACeA…F481`) and only accepts one stamped inside its step's window:
- the **entry**: within 15 s after both picks are revealed;
- a **knockout**: any time between the start and the bell, and the earliest one counts;
- the **exit**: within 15 s after the bell.

The keeper can delay a game, but it can't choose a price.

**Randomness is Pyth Entropy.** On mainnet it uses Pyth's default provider (`0x52De…6506`). Pyth's keeper doesn't
watch a local fork, so on the fork our relay registers as an Entropy provider with its own hash chain and reveals as
one. That runs through the real Entropy contract.

**Every move is on chain.** With 200 ms Base blocks there's no need for off-chain moves: open, join, seal, reveal,
start, knockout, settle, Royale calls, squad votes, posts and chat are all Base transactions. Between moves, the app
draws the live P&L line from the same Pyth prices. That line is what you watch; settlement uses only the signed price.

Verified addresses and the full reasoning: `research/base-stocksmaxxing/clashy-base-plan.md` in the grokbot workspace.

## Deployments

| Network | Status | Contracts |
|---|---|---|
| Base mainnet fork (local, chain id 31337) | Runs on demand | `node packages/relay/src/deploy.ts` writes `deployments/fork.json` (forwarder, profiles, arena, royale, clans, social, stash) |
| Mainnet rehearsal (local fork answering as 8453) | Runs on demand | `node packages/relay/src/rehearse.ts`: the real deploy path with throwaway wallets; `deployments/rehearsal.json` is gitignored |
| Base mainnet (8453) | **Not deployed**: waits on one funded wallet and Nick's go ([docs/MAINNET.md](docs/MAINNET.md)) | `golive.ts deploy` fills the table below |

<!-- mainnet-contracts -->
Filled in by `CLASHY_MAINNET=1 node packages/relay/src/golive.ts deploy` (addresses, Basescan links, and every
transaction in `docs/proof/mainnet.json`). The dry run of that exact command on a fork of Base mainnet is in
[docs/proof/mainnet-dryrun.json](docs/proof/mainnet-dryrun.json).
<!-- /mainnet-contracts -->

## Run it

Everything in Docker, on a fork of Base mainnet (the chain, the deploy, the relay, the social server and the
web build; [docs/SYSTEM-DESIGN.md](docs/SYSTEM-DESIGN.md)):

```bash
docker compose up -d --build                           # then open http://127.0.0.1:8080
docker compose -f docker-compose.yml -f docker-compose.mainnet.yml up -d --build   # On the configured VM after deployment (docs/MAINNET.md)
```

Or natively:

```bash
bash scripts/fork.sh                                   # Base mainnet fork on :8762
node packages/relay/src/deploy.ts                      # deploy to the fork (keys in packages/relay/.fork, gitignored)
node packages/relay/src/index.ts                       # relay + keeper + tape on :8797
PORT=8798 node server/src/index.ts                     # social server
cd app && bash ../scripts/app-web.sh                   # Expo web (dev) against the fork, device test wallet
node scripts/serve-web.mjs                             # or serve the production build (app/dist) on :8082
node packages/relay/test/rival.ts                      # a second real wallet that joins your open duel
node packages/relay/src/golive.ts check                # read-only preflight against Base mainnet (no keys needed)
node packages/relay/src/rehearse.ts                    # the whole mainnet launch on a chain-8453 fork, throwaway wallets
NETWORK=mainnet bash scripts/build-web.sh              # the hosted web build for Base mainnet (NETWORK=fork for the fork)
```

Tests: `cd packages/contracts && ~/.foundry/bin/base-forge test` (Foundry's Base build: Coinbase's B20 stock
tokens are Base precompiles that stock Foundry can't run), and `node --test packages/relay/test/e2e.test.ts` against
the running stack.

## Layout

| Path | What |
|---|---|
| `app/` | The Expo app (iOS, Android, web): clashes, 150 practice games, Royale, squads, chat, Stash, profile |
| `packages/contracts/` | Foundry: the six contracts, fork tests, the Pyth Pro tape fixture and how it was made |
| `packages/relay/` | Relay, keeper, tape, fork deploy, end-to-end test |
| `server/` | Social server (DMs, follows, notifications, bios), Base wallet sign-in |
| `web/`, `landing/` | Landing pages |
| `assets/`, `docs/` | Art, game design, the game kit, the games list |

## Practice prices on Base

The 150 practice games and the order-book desk read Base sources:
- signed Pyth Pro prices posted on Base;
- Veranta's (ex-Avantis) Base perps list;
- Coinbase Exchange's public L2 books for crypto (paper fills walk the real book);
- GeckoTerminal for Base memecoins and Coinbase's tokenized-stock pools.

Each price carries its source. A market with no real book on Base says so, and Clashy never makes up depth.

## What's blocked

| Need | For |
|---|---|
| One funded address (the deployer, made by `golive.ts wallets`): 0.015 ETH and 50 USDC, plus a treasury address | The deploy (~0.000116 ETH measured), and the hand-out: the relayer's gas and Entropy fees for about 250 duels (~$0.04 each, measured), the keeper's gas, and the desk's gas and USDC float |
| Pyth Pro API key (free Pyth Terminal account) | The relay fetches its own signed prices every second. Without one, games wait on prices other Base apps post; those usually come several a second but pause at times (the rehearsal waited 123 s), and a 15 s window that falls in a gap refunds the game. Also opens coins beyond those posted on Base (TSLA, Base memes) |
| Privy app id and origins | Email/Google sign-in. Until then: a browser wallet on Base (Coinbase Wallet, MetaMask), or the device test wallet on the fork |
| A server and DNS | Hosting the relay, keeper and social server |
| A Base archive RPC with a key (`BASE_RPC_URL`) | Forks and the pinned-fork proofs: the free public node began refusing archive reads without a personal token on Dec 9. Mainnet itself doesn't need archive reads |
| A Builder Code (Base Dashboard) | `CLASHY_BUILDER_CODE` / `EXPO_PUBLIC_CLASHY_BUILDER_CODE`: attribution on every transaction |
| A CDP Paymaster URL (CDP account) | `EXPO_PUBLIC_CDP_PAYMASTER_URL`: gasless play for Base Account players |
| Nick's go | Mainnet (`CLASHY_MAINNET=1`), background trades on mainnet (`CLASHY_DESK_LIVE=1`), real-money play (geofenced), any token |

## Credits

3D art generated with ChatGPT. Stock logos come from Coinbase's tokenized-stock list; the VVV logo is from CoinGecko.
MIT License, Copyright (c) 2026 Nivesh Gajengi.
