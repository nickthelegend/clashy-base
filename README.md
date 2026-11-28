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
| Test counts and commands | [TESTING.md](TESTING.md) |
| Self-judging on the event's rubric | [docs/JUDGE.md](docs/JUDGE.md) |

## Status (Nov 29 2026)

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
- **Tests:** 34/34 contract tests on the fork (the squad pot included), 4/4 relay tests against the running stack (end to end plus the US
  geofence), 36/36 background-trade tests (one round per engine, read back from chain), and 4/4 social server tests.
  [TESTING.md](TESTING.md) has the real counts and commands.
- **US players are blocked** from anything with real money (the event's rule). The relay refuses every money move
  from the US and its territories (HTTP 451), going by the proxy's country header (Cloudflare's CF-IPCountry). On
  mainnet it fails closed when no country is present. `/geo` tells the app, which shows why. The game copy and the
  responsible-play floor are unchanged from Clashy: 18+, daily stake limit, breaks.

## Every game takes a real trade (Nov 27)

Play any practice game and Clashy's desk takes the same call on Base in the background, sized by your stake. The trade
closes with the round, and the result screen shows every transaction ([screenshot](docs/screens/trade-card-375.jpg)).

| The game's call | The trade on Base |
|---|---|
| A long or short on a market Veranta lists (crypto, stocks, FX, metals) | A **Veranta** (formerly Avantis) perp, from the transaction Veranta's tx-builder API returns. Collateral = the stake; leverage just enough to clear the pair's minimum position |
| A long on a Coinbase tokenized stock (NVDA, AAPL, AMZN, GOOGL, META, MSFT) | The **B20 stock itself**, bought with USDC on **Uniswap v3** and sold back at the bell |
| A short on a stock | Veranta's perp for that stock (US market hours) |
| No working venue (a meme token Veranta doesn't list, a closed market, no fresh signed price) | No fake fill: the leg says **Setup required** and why |
| A call with no direction (10 of the 32 engines: range, bingo, sync, the instant quizzes, past charts, candle shapes, tapgrid) | No trade, and the card says why |

- **How it's wired:** one place in the game kit, `begin(endsAt, legs)` (`app/src/games/kit/trade.ts`), so every engine
  gets it. The desk is `packages/relay/src/desk.ts`.
- **Tests:** a fork e2e plays one round per engine and reads each trade back from chain: **36/36**
  ([TESTING.md](TESTING.md#background-trades-nov-2728-2026)).
- **On the fork:** Veranta's operator doesn't fill orders on a fork, so the desk sends the operator's own fill with a real
  signed Pyth price posted on Base seconds earlier.
- **Mainnet:** BLOCKED on a funded desk wallet and Nick's go.
- **Not used: Limitless.** Its questions run for hours or days, so none settles with a round.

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

```bash
bash scripts/fork.sh                                   # Base mainnet fork on :8762
node packages/relay/src/deploy.ts                      # deploy to the fork (keys in packages/relay/.fork, gitignored)
node packages/relay/src/index.ts                       # relay + keeper + tape on :8797
PORT=8798 node server/src/index.ts                     # social server
cd app && bash ../scripts/app-web.sh                   # Expo web (dev) against the fork, device test wallet
node scripts/serve-web.mjs                             # or serve the production build (app/dist) on :8082
node packages/relay/test/rival.ts                      # a second real wallet that joins your open duel
node packages/relay/test/seed.ts                       # fork only: 3 wallets post calls, start a squad, open a clash and a Royale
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
| Nick's go | Mainnet (`CLASHY_MAINNET=1`), background trades on mainnet (`CLASHY_DESK_LIVE=1`), real-money play (geofenced), any token |

## Credits

3D art generated with ChatGPT. Stock logos come from Coinbase's tokenized-stock list; the VVV logo is from CoinGecko.
MIT License, Copyright (c) 2026 Nivesh Gajengi.
