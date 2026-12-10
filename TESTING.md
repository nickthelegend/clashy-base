# Testing

Every test that touches a chain runs against a **fork of Base mainnet** with real contracts. There are no mocked
clients, stub RPCs or fake prices:
- **USDC:** Circle's FiatToken at `0x8335…2913`, moved from a real holder.
- **Prices:** real signed Pyth Pro updates, checked by the real verifier `0xACeA…F481`.
- **Randomness:** the real Pyth Entropy `0x6E7D…81bb`.
- **Stocks:** Coinbase's B20 stock tokens, traded in their live Uniswap v3 pools.

## Dec 9 2026 · round 3

Every count below is from a run on Dec 9, except the desk-on-pinned-forks row (Dec 4). Chain tests used a live-head
Base fork under the machine's chain lock, in two windows (19:04–20:08 and 20:29–21:03 UTC), and the lock was freed
after each.

**The headline proofs:**
- **Every engine's game takes a real perp (Dec 4).** 32/32 engines and 3/3 on-chain mirrors opened a Veranta perp,
  read it back from TradingStorage and closed it, each on a Base fork pinned at a genuine signed Pyth Pro update
  ([docs/proof/desk-e2e.json](docs/proof/desk-e2e.json)). This was 8/32 in round 2.
- **Unsigned mainnet simulation (Dec 4, US hours): 151/153 games.**
  - 173 perp lifecycles completed. The 2 failures hit Veranta's API answering 503.
  - No transaction was signed or sent on Base ([docs/proof/mainnet-sim.json](docs/proof/mainnet-sim.json)).
  - This was 91/153 in round 2.
- **Every game at 375 px (Dec 9): 150/150 crawled** on the fork web build in US hours.
  - 0 horizontal overflows, 0 page errors, 0 NaN/undefined.
  - Seven games were waiting on a price. The two real causes were fixed (`34f6946`, `416ff0c`).
  - [docs/proof/crawl-375-2026-12-09.json](docs/proof/crawl-375-2026-12-09.json)

| Suite | Pass | Fail | When |
|---|---:|---:|---|
| Contracts (`base-forge test`) | 34 | 0 | Dec 9 |
| Social server (`server/test/api.test.ts`) | 4 | 0 | Dec 9 |
| Docker config (`docker/compose.test.mjs`) | 4 | 0 | Dec 9 |
| Desk on pinned forks (`desk.test.ts`: 32 engines + 3 mirrors) | 35 | 0 | Dec 4 |

| Relay file | Pass | Fail | When | Note |
|---|---:|---:|---|---|
| `simulate-mainnet.test.ts` | 155 | 0 | Dec 9 | Checks the Dec 4 simulation proof |
| `mainnet-run-doc.test.ts` | 2 | 0 | Dec 9 | |
| `desk-sizing.test.ts` | 2 | 0 | Dec 9 | |
| `game-pools.test.ts` | 2 | 0 | Dec 9 | Against the running relay |
| `tape-sale.test.ts` | 2 | 0 | Dec 9 | |
| `trade-status.test.ts` | 2 | 0 | Dec 9 | |
| `base-account.test.ts` | 2 | 0 | Dec 9 | |
| `base.test.ts` | 2 | 0 | Dec 9 | x402 with a placeholder Builder Code on the fork; Basenames from Base mainnet records |
| `desk-policy.test.ts` | 3 | 1 | Dec 9 | The stock long: "No signed AAPL price on Base in the last 10 s (waited 75 s), so Veranta can't fill" |
| `e2e.test.ts` | 1 | 2 | Dec 10 | 3/3 on Dec 9. On Dec 10 the fork's upstream refused archive reads (publicnode: "Archive requests require a personal token"); a rerun forked from `mainnet.base.org` timed out instead (0/3). Needs an archive RPC with a key |
| `follow`, `geo`, `operator`, `play-access` | 7 | 0 | Dec 10 | Also 7/7 on Dec 9 |
| `mkt.test.ts` | 3 | 0 | Dec 10 | 2/1 on Dec 9, when DexScreener answered 502 for CASHCAT's price |
| `player-desk.test.ts` | 3 | 1 | Dec 9, Dec 10 | The fork's upstream (`base-rpc.publicnode.com`) began refusing archive reads ("Archive requests require a personal token"), so a receipt lookup on the fork failed. The fork needs an archive RPC with a key; see below |

**Why the live-head failures happen:**
- The live-head tests that fail need an ETH or AAPL price signed less than 10 s earlier.
- Without Clashy's own Pyth Pro key (`CLASHY_PYTH_PRO_KEY`, BLOCKED on Nick), the fork only sees the prices other apps
  post on Base.
- On Dec 9 most feeds on that tape were about 4 minutes old.
- The pinned-fork proofs above don't depend on this: each is pinned at a block with a genuine update.

**Two outside services limited the Dec 9 run:**
- **The fork's upstream RPC:** `base-rpc.publicnode.com` started requiring a personal token for archive reads during
  the run.
  - A live-head fork reads recent state, which mostly still works. Pinned forks and older receipts need archive reads.
  - Before the next pinned-fork run or the film, set `BASE_RPC_URL` to an archive RPC with a key. That key is
    BLOCKED on Nick.
- **GeckoTerminal's free API:** it rate-limits by IP. On Dec 9 this machine's IP was shared with other projects' apps,
  and GeckoTerminal answered 429 after a handful of calls.
  - So the candle-replay games (Tape Rewind, Ticker Detective) showed their honest "rate limiting" error instead of a
    round.
  - The relay caches and budgets these reads (25 a minute) and backs off on a 429. A hosted server has its own IP.

**Commands:**
- Pinned forks: `node --test packages/relay/test/desk.test.ts`.
- Relay files: `CLASHY_RELAY=http://127.0.0.1:<port> node --test packages/relay/test/<file>.test.ts`.
- Relay port: the relay listens on `CLASHY_RELAY_PORT`, default 8797. Since `b6eff63` it exits if another process
  already answers on 127.0.0.1 at that port.

## Dec 3 2026 · round 2 (final)

Unsigned mainnet proof: **91/153 games passed**, **62 blocked**, 177 legs; 104 successful perp lifecycles and 1 successful stock-token roundtrip. No mainnet transaction was signed or sent. Every passed game opened at least one real Veranta perp.

Desk replay: **8/32 engines opened a perp, 8/32 read it back, 8/32 closed successfully**. Exact requested markets, transaction hashes and refusal/error strings are in `docs/proof/desk-e2e.json` and `docs/proof/dec3-tests.json`. Unsupported archive feeds remain failed tests, not skips.

| Suite | Pass | Fail |
|---|---:|---:|
| Contracts | 34 | 0 |
| Relay, all files (desk included) | 193 | 26 |
| Desk alone (included above) | 11 | 26 |
| Social | 4 | 0 |
| Docker config | 4 | 0 |

| Relay file | Pass | Fail |
|---|---:|---:|
| `base-account.test.ts` | 2 | 0 |
| `base.test.ts` | 2 | 0 |
| `desk.test.ts` | 11 | 26 |
| `e2e.test.ts` | 3 | 0 |
| `game-pools.test.ts` | 2 | 0 |
| `geo.test.ts` | 2 | 0 |
| `mainnet-run-doc.test.ts` | 2 | 0 |
| `mkt.test.ts` | 2 | 0 |
| `operator.test.ts` | 2 | 0 |
| `play-access.test.ts` | 2 | 0 |
| `player-desk.test.ts` | 4 | 0 |
| `simulate-mainnet.test.ts` | 155 | 0 |
| `tape-sale.test.ts` | 2 | 0 |
| `trade-status.test.ts` | 2 | 0 |

Final player test uses a relay capped at $4 to force the real AAPL B20 route while ETH still clears its perp minimum. The direct daily-cap/restart checks use the unchanged $10 default. The default $10 relay attempt correctly refused the current AAPL perp feed, absent from the November archive. No mainnet cap was changed. Before the last mirror rerun, the previous fork journal was preserved under the cleanup.journalBackup path and the relay started with a clean trade journal.

App and changed relay TypeScript checks pass; production web export passes. ESLint current and HEAD baseline: {'errors': 286, 'warnings': 122}. Normal Expo lint hit a read-only home cache; the same existing temporary ESLint configuration was used for both trees. Mechanical UI scan returned no findings. Rendered browser checks remain blocked by denied browser access.

The clean simulation scanned every transaction in sampled archive blocks and caught up every intervening forward block. Each successful perp has genuine price-update provenance, time overrides, its archive state parent, positions, gas and payout. Follow legs use the same 45–90-second lookback as the desk; missing history is refused. Base disallows past timestamp overrides against latest (-38021), so this is explicitly an archive-state proof. The run sheet was regenerated with live Base gas and Coinbase ETH spot. Budget and follow-history refusals remain blocked.

Machine-readable suite counts, per-engine totals, commands, configuration and cleanup: `docs/proof/dec3-tests.json`. Full 32-engine fork results: `docs/proof/desk-e2e.json`. Fork/relay/web processes are stopped and the chain lock is released. No mainnet signature, no Docker build, no commits or push.

## December verification

The read-only mainnet preflight at Base block 64,421,148 returned **8 pass, 3 warnings, 7 blocked, 0 failures**. Veranta listed 221 pairs with BTC and ETH open. No signed updates appeared in the 60 Base blocks sampled. The missing role keys, funding and treasury block deployment. Public launch also needs Nick’s go, the Pyth Pro key, Privy app ID and Cloudflare-protected hosting. [Preflight output](docs/proof/mainnet-preflight-2026-12-01.txt)

The fork and mainnet Compose graphs can be checked without a Docker daemon or image pulls with `node --test docker/compose.test.mjs`. The access-switch and paid-tape tests use `node --test packages/relay/test/play-access.test.ts packages/relay/test/tape-sale.test.ts`.

For live fork tests, signed prices depend on the updates other apps publish. **BLOCKED for reliable live windows without `CLASHY_PYTH_PRO_KEY`**. On the Dec 1 local run, the duel missed its entry window, Royale missed its round window, and the desk suite stopped in setup waiting for signed BTC and ETH prices. The revised x402 handler checks the sale snapshot before settling USDC.

For an archive run, export `CLASHY_REPLAY_FORK=1` for `scripts/fork.sh`, the relay and the test processes, then use the same deploy and test commands. Start a fresh chain. The fork starts at Base block 61,376,179, the block used by the contract tests. The tape reads subsequent transactions from Base’s archive RPC and releases them when the fork reaches their original block timestamps. `/info` labels the source. Veranta’s builder and pair availability are queried when the test runs. The x402 test checks the signed bytes against the original Base transaction. Fork fills use the impersonated operator.

## December 3, 2026 — unsigned mainnet proof and player-signing changes

**Partial verification, not an all-green fork run.** No signed mainnet transaction was created or sent, no mainnet signing key was loaded, no Docker image was built, and `.loom/` was unchanged.

`node packages/relay/src/simulate-mainnet.ts` produced **153 records** (150 catalog games covering all 32 engines, plus three mirrors): **9 pass, 144 blocked**, **177 legs**. Twelve legs completed round trips: **10 Veranta perps and 2 B20 swaps**. Successful simulated inputs total **48.32 USDC**, simulated payouts **47.473714 USDC**. Per-call gas, actual parent block/time, positions, payout and individual refusal reasons are in `docs/proof/mainnet-sim.json`. The 155 proof tests validate successes and honest exceptions; they do not mean 155 successful trades.

Preparatory unsigned simulations use a pinned actual parent to discover order IDs/net collateral. The final simulation replays the complete lifecycle in one `eth_simulateV1` call at `latest`, checks for counter races, and retries those races up to three times. The startup backfill sizes its history from actual block timestamps, including Base's subsecond blocks. No protocol code or oracle signature is replaced.

`node --test --test-force-exit packages/relay/test/*.test.ts`: **167 pass, 45 fail, 0 skipped**. Every failure is a missing-stack setup/connection failure: the exclusive chain lock was already held by `orak-v4-solfork validator`, PID 14809, so ports 8762 (fork) and 8797 (relay) were unavailable. The new player open/close HTTP integration and cap/restart checks have **not executed against a fork**.

| Relay file | Pass | Fail |
|---|---:|---:|
| `base-account.test.ts` | 2 | 0 |
| `base.test.ts` | 0 | 2 |
| `desk.test.ts` | 0 | 37 |
| `e2e.test.ts` | 0 | 3 |
| `geo.test.ts` | 0 | 2 |
| `mainnet-run-doc.test.ts` | 2 | 0 |
| `operator.test.ts` | 1 | 0 |
| `play-access.test.ts` | 2 | 0 |
| `player-desk.test.ts` | 3 | 1 |
| `simulate-mainnet.test.ts` | 155 | 0 |
| `tape-sale.test.ts` | 2 | 0 |

Other checks:

| Check | Result |
|---|---|
| `cd packages/relay && npm run test:desk` | 0 pass, 37 fail; fork setup unavailable |
| Contract suites (`Fork.t.sol`, `Games.t.sol`, `SquadPot.t.sol`) | 0 run; **34 blocked** by the occupied machine-wide chain lock |
| `cd server && node --test --test-concurrency=1 test/api.test.ts` | **4 pass, 0 fail** |
| `node --test docker/compose.test.mjs` | **4 pass, 0 fail** |
| `app/node_modules/.bin/tsc --noEmit -p app/tsconfig.json` | **pass** |
| New relay files, tests and index with app aliases / Node types | **pass**; keeper uses a mutable local knockout cache instead of mutating a readonly chain-read tuple |
| Expo web export (`EXPO_NO_DOTENV=1`, temporary Expo cache, two workers) | **pass**, `/tmp/clashy-web` |
| Lint of changed app files with temporary ESLint 9 + Expo 58 config | 31 existing errors, 10 existing warnings; **0 added findings** against HEAD. New player-card and desk-client files have no findings |
| Mechanical UI detector on changed screens/cards | **0 findings** |
| `git diff --check` | **pass** |

The ordinary `npm run lint` attempt was blocked first by Expo's read-only home cache, then by `ERR_PNPM_UNEXPECTED_STORE` while bootstrapping its missing ESLint dependencies. Temporary tooling in `/tmp` allowed comparison without changing project dependencies. Wallet signing and visual checks with a live relay remain unverified because the fork stack is unavailable. Base Account needs Nick's actual mainnet interaction; no mainnet transaction was signed to test it.

The generated `docs/MAINNET-RUN.md` has 153 rows. Its live quote was **6000000 wei/gas** and **$1563.65/ETH** at 2026-12-03T14:27:27.587Z. Required coverage spend is **BLOCKED** by incomplete successful measurements. The measured coverage subset is **$0.099122194** in player execution gas/fees, **$0.780214** in simulated collateral loss and **$45.00** cumulative collateral. L1 data fees and wallet/paymaster overhead are excluded explicitly. `docs/proof/mainnet-run.json` is empty (`runs: []`); it will hold actual order/fill/close/close-fill hashes only.

At hand-over the lock had transferred to `clashy-base-judge 2026-12-03T14:35:40Z stills (native fork stack)`. A final read-only check still found no relay on port 8797. That owner’s fork/lock was left untouched.

**Git BLOCKED:** the sandbox makes `.git` read-only. `git add`/`git commit` failed with `Unable to create .../.git/index.lock: Operation not permitted`. No commits or push occurred. The hand-over directory contains separate A/B/C patches and the exact intended messages with the required trailer.

## Previous runs

Counts below are from real runs on Nov 24–29 2026.

| Suite | Command | Result |
|---|---|---|
| Contracts on a Base fork (`packages/contracts`) | `~/.foundry/bin/base-forge test` | **34 / 34 pass** (Nov 28) |
| End to end and US geofence through the running relay (`packages/relay/test/*.test.ts`) | `node --test packages/relay/test/e2e.test.ts packages/relay/test/geo.test.ts` | **4 / 4 pass**. Nov 28: the e2e's knockout now ends with both players adding the clash to a squad pot through the relay (USDC permit, no ETH) |
| Social server (`server/test`) | `cd server && node --test --test-concurrency=1 test/api.test.ts` | **4 / 4 pass** |
| Background trades: one round per engine through the trade desk, every trade read back from chain (`packages/relay/test/desk.test.ts`) | fork running, then `cd packages/relay && npm run test:desk` | **37 / 37 pass** (Nov 29, round 2, against the Docker stack's fork, 9 min 32 s): all 32 engines trade (no engine sends nothing any more), every engine opened at least one Veranta perp, follow legs say which move they took, the stock route, bad requests, off the fork, and the mainnet path |
| Relay end to end with the keeper's mirror (`packages/relay/test/e2e.test.ts`) | `node --test packages/relay/test/e2e.test.ts` | **2 / 2 pass** (Nov 29, Docker stack). A VVV knockout duel was mirrored by two real VVV/USD perps ($10.20 each, Veranta's minimum at 10x) and closed at the settle. A Royale table was mirrored by a follow perp on ETH/USD. Every open, fill, close and close-fill transaction succeeded on chain |
| Base's own pieces (`packages/relay/test/base.test.ts`) | relay running with `CLASHY_BUILDER_CODE` set, then `node --test packages/relay/test/base.test.ts` | **2 / 2 pass** (Nov 29, Docker stack). **x402:** an agent with USDC and no ETH paid 0.001 USDC for the signed tape, the treasury received it on chain, and a replay, a short payment and a payment to the wrong address all got 402. **Builder Code:** the settlement transaction ends with the ERC-8021 suffix, decoded back to the code. On the fork the code is a placeholder, `bc_clashyfork`; the real one is BLOCKED on Base Dashboard. **Basenames:** `0x2211…7DA9` reads back as `jesse.base.eth` |
| Docker: `docker compose up -d --build` | from the repo root | **Up** (Nov 29, Docker 29.1.5): every image built; `chain` healthy; `deploy` and `seed` exited 0; `relay` and `social` healthy; `web` served the app with no console errors. The three suites above ran against these containers |
| The launch, dry-run on a fork answering as chain 8453 | `node packages/relay/src/rehearse.ts` | **passed** (Nov 29, Base block 63538465): every step in `docs/proof/mainnet-dryrun.json` |
| Read-only preflight against Base mainnet | `node packages/relay/src/golive.ts check` | Nov 29: 9 pass, 2 warn (the Pyth key, background trades off), 7 blocked (four keys, distinct keys, the funding wallet, the treasury), 0 fail (`docs/proof/mainnet-preflight.txt`) |

## Contract tests (34)

`test/Fork.t.sol`, `test/Games.t.sol`, `test/SquadPot.t.sol`. They fork Base at block 61,376,179 and replay **524 signed Pyth Pro updates
that other apps posted on Base mainnet** in blocks 61,376,180–61,377,979 (6 minutes). Each update in
`test/fixtures/pyth-pro-base.json` keeps its transaction hash. `script/pyth-pro-tape.py` and `script/make-fixture.py`
rebuild the fixture from any block range. A made-up update can't pass: the verifier checks Pyth's signature.

| Area | Tests |
|---|---|
| Knockout duel | a move under one basis point still has a winner (decided at 1e-12, not rounded bps); settles at the bell on real prices (entry and exit equal the signed bytes, rake to treasury, Elo moves); the first player knocked out loses (a real 0.1% move at 1000×, proven with the update where it happened); fixed leverage enforced |
| Coin clash | each player's own coin priced from its own feed |
| Royale | a full game on real prices (lives, survivors, pot split, settle once) |
| Squads | chest shares, a share-weighted vote, a trade at a signed price, a war won on return, solvency |
| Squad pot (Nov 28, 6) | Played on real clashes settled at signed prices. A goal hit splits the pot by entries. A miss burns a fifth to the dead address and rolls the rest over; the next day's pot takes in the rollover and pays it out on a hit. Two misses in a row burn each time. The goal is fixed for a day at its first entry. Claims happen once. Refused: a non-member, someone who didn't play the clash, a clash added twice, an unsettled clash, a clash older than 24 h, settling today, settling twice, an empty day, the goal set by a non-captain or out of range, and a claim on a missed day |
| Stash | save, buy real NVDAc in the live Uniswap pool, sell half, shares out to the wallet, take USDC out; an unlisted stock is refused |
| Social and profiles | posts, replies, one like per wallet, members-only squad chat, unique handles |
| Gasless | a wallet with 0 ETH opens a duel through the forwarder with a USDC permit |
| **Attacks** | **stale price** (stamped before the reveal), **late price**, **forged price** (one byte flipped), **replayed move** (the same forward request twice, sealing twice, a reveal that doesn't match), **settle twice** (and abort or cancel after settle), **griefing a match that never starts** (no pick, a withheld reveal, an Entropy answer that never comes, a live duel nobody prices, an expired open challenge), a fake Entropy callback, joining your own duel, the daily limit and a break enforced on chain, a Royale call after the bell, an end price from before the bell, a stranger starting someone's table, a Royale lobby that never starts, a round nobody prices, a stale squad-trade price, double votes, a war without the captain's majority |

## End to end (2)

These run against the live local stack: the fork, `deploy.ts`, then `node packages/relay/src/index.ts`. Two fresh
wallets with **0 ETH** do the following:
1. Take 100 test USDC from the faucet. On the fork only, it moves real USDC out of Aave's reserve by impersonation.
2. Make profiles.
3. Play a **knockout duel**. The roll goes through the real Entropy contract, answered by the relay's own registered
   provider. The keeper starts the duel with a signed Pyth Pro update read from Base mainnet seconds earlier, then
   settles it at the bell.
4. Play a **Royale**: the keeper starts it, resolves the round and settles.
5. Deposit into a **squad chest** with a USDC permit.

Every move is an ERC-2771 request signed the way the app signs it.

Last run (Nov 24 2026, 21:17 UTC):
- **Duel #0:** the coin was VVV, $24.368 → $24.349, and the short won. The keeper started it 5 s after the reveals and
  settled it 10 s after the bell.
- **Royale #0:** the keeper started, resolved and settled it.
- **Squad deposit:** the first deposit minted 1:1 shares.

Relayed moves landed in 12–30 ms, or 0.5–1 s when a USDC permit goes first.

Re-run Nov 25 after the relay changes (Pyth Pro API source, `/info` marks): 4/4. One earlier run failed on a single
fork `eth_call` error while the test polled `duel(0)`; the relay log shows that duel settled normally. The test's wait
loop now retries a failed read and reports the last error if it times out.

## Background trades (Nov 27–28 2026)

Every practice game with a direction takes a real trade on Base while it's played. `packages/relay/test/desk.test.ts`
plays one round per engine through the relay's desk (`packages/relay/src/desk.ts`) on the fork. Each round's legs come
from that engine's own mapping in `app/src/games/kit/trade.ts`.

| Group | Tests | What is checked on chain |
|---|---|---|
| Engines with a direction | 22 | Every leg is opened. A Veranta leg is read back from TradingStorage `openTrades`: owner, side, leverage, and a position over the pair minimum. A stock leg's B20 balance is read from the desk wallet. After the round, every leg is closed: the Veranta position is gone and USDC was paid back. Every transaction succeeded |
| Engines with no direction | 10 | Each one says why in `NO_TRADE`: range, bingo, sync, compare, capguess, mines, rewind, whochart, candle, tapgrid |
| All engines traded | 1 | The count of traded engines matches the engines with a direction |
| Routing | 1 | A stock long buys the B20 token (AAPLc) on Uniswap v3. A market Veranta doesn't list is refused with the reason, and the whole stake goes to the leg that can trade |
| Bad requests | 1 | A bad run id, no legs, a bad side and an oversized stake are each refused, and a run trades only once |
| Off the fork | 1 | Without a desk wallet the desk answers "Setup required" |
| The mainnet path (Nov 29) | 1 | A desk built for mainnet (no faucet, `CLASHY_DESK_KEY`), run on the fork. Without `CLASHY_DESK_LIVE=1` it refuses. With no ETH it refuses and says to top up. With 30 USDC and gas it opens an ETH short asked at $40 and puts in $10 (the round cap), read back from chain, and closes it. With the daily cap at $15, the next $10 round is refused ("budget is used up") |

What's real and what isn't:
- **Perps** are Veranta's (formerly Avantis) real contracts on the fork. Each order is the transaction Veranta's own
  tx-builder API returns.
- **The fill** happens on the fork only. A fork has no Veranta operator, so the desk sends the operator's
  `executeMarketOrder` itself, from the operator's address (impersonated on the fork), with a real signed Pyth Pro update
  posted on Base seconds earlier. Veranta's contracts check that update as they would on mainnet.
- **The first run (Nov 27)** failed 7 rounds with "No signed BTC price on Base in the last 10 s". The updates posted on
  Base pause at times, so the desk now waits up to 20 s for a fresh one. The rerun passed 36/36.
- **The app (Nov 28):** a Micro Scalp round on BTC (DOWN, $10) opened and closed a real 11× BTC/USD short on Veranta on
  the fork. The trade card showed the order, fill, close and close-fill transactions: `docs/screens/trade-card-375.jpg`
  and `trade-card-1440.jpg`, with 0 px horizontal overflow. The first round of a fresh relay took about 50 s to open,
  because it funds the desk wallet and waits for a fresh signed price.

## The launch, dry-run (Nov 29 2026)

`node packages/relay/src/rehearse.ts` on a base-anvil fork of Base mainnet at block 63538465, chain id 8453, with gas
quoted at Base's live 0.005 gwei base fee and 0.001 gwei tip. **REHEARSAL PASSED.** Every step, address and transaction
is in [docs/proof/mainnet-dryrun.json](docs/proof/mainnet-dryrun.json).

1. **Wallets:** four fresh wallets, and only the deployer funded: 0.0144 ETH, plus 50 USDC from a real holder on the
   fork.
2. **`golive.ts deploy`, the launch command:**
   - the preflight passes everything but the Pyth Pro key (WARN);
   - 29 deploy transactions go out, and 6/6 read-back checks pass;
   - the hand-out sends 0.01 ETH to the relayer, 0.002 ETH to the keeper, and 0.002 ETH and 50 USDC to the desk;
   - the deployer's leftover 0.000143 ETH is swept to the treasury;
   - the README table is filled with all eight contracts (on a copy).
3. **The relay in mainnet mode, then `golive.ts smoke`:** 3 pass and 1 BLOCKED (the Pyth Pro key).
4. **A coin clash:**
   - a US move was refused with 451;
   - the run waited 64 s for posted prices;
   - the keeper started it at BTC 59,240.49 / ETH 1,643.42 and settled it; the BTC long won 4.70 USDC;
   - the 0.30 USDC rake reached the treasury.
5. **Squad pot:** both players squad up, the captain sets the goal to 2, and both add the clash gaslessly. Today's pot
   is 2 USDC.
6. **Quick match:** the roll went to Pyth's default Entropy provider, fee 0.000015 ETH.
7. **Background trades in mainnet mode (`CLASHY_DESK_LIVE=1`, the hand-out's USDC):** one round asked $50, and the
   $10 cap split it into $5 a leg.
   - **The ETH short:** a 21× Veranta perp that paid back 4.92 USDC.
   - **The NVDA long:** NVDAc bought on Uniswap's 0.3% pool and sold back for 4.97 USDC.
   - **Checks:** every transaction succeeded, and `/info` counted $10 used today.
   - **The fill:** on this fork the desk sends Veranta's operator fill itself.
8. **`golive.ts sweep`:** the desk, keeper and relayer sent 49.89 USDC and 0.01397 ETH back to the treasury. Each is
   left with under 0.00002 ETH.
9. **Spend at mainnet's gas:**
   - deployer: 34 transactions, 19.4M gas, 0.000116 ETH;
   - relayer: 22 transactions, 0.000017 ETH;
   - keeper: 3 transactions, 0.0000024 ETH;
   - desk: 9 transactions, 0.0000089 ETH.

`golive.ts basescan --name rehearsal` prints the eight `forge verify-contract` calls with constructor arguments
rebuilt from the deployment. They aren't sent: there's no Basescan key, and a fork has no Basescan.

The `NETWORK` switch was checked by hand (Nov 29). `scripts/build-web.sh` with no network, or with `NETWORK=mainnet`
missing the domain or the Privy app id, refuses with "Setup required". With the test wallet on, it refuses.

## Mainnet rehearsal (Nov 25 2026)

`packages/relay/src/rehearse.ts` runs the [runbook](docs/MAINNET.md) on a base-anvil fork of Base mainnet started with
**chain id 8453**, so `deploy.ts`, the relay and the keeper all take their mainnet code paths:
- keys come from the environment;
- there's no faucet;
- the US block is strict;
- rolls go to Pyth's default Entropy provider.

A small RPC front quotes Base mainnet's live tip and gas price. Anvil adds a 1 gwei tip, about 1000× Base's, which
would otherwise make 0.001 ETH look too little. The front also records every transaction, so spend can be priced at
mainnet's gas.

The last run passed:
1. **Wallets:** three throwaway wallets funded with exactly what Nick is asked for (0.001 / 0.01 / 0.002 ETH).
2. **`golive.ts deploy`:** 14 preflight checks pass, plus one WARN for the missing Pyth key. Seven contracts deploy, and
   6/6 read-back checks pass: settings, the eight coins, games wired, the six stocks, the Pyth fee float.
3. **Relay in mainnet mode, then `golive.ts smoke`:** `/info` reports chain 8453 with the faucet refused. The US and "no
   country" are blocked and DE is open. The Pyth Pro prices check shows BLOCKED, because there's no key.
4. **A real coin clash between two wallets with no ETH:**
   - a US move was refused with 451;
   - the run **waited 123 s** for another Base app to post BTC and ETH prices (that wait is the reason for the key);
   - the keeper started the clash at BTC 59,070.78 / ETH 1,655.50 and settled it at the bell (BTC long −0.013%, ETH
     short −0.022%), and the long won 4.70 USDC;
   - the 0.30 USDC rake reached the treasury.
5. **A Quick match:** the roll was requested from Pyth's default provider `0x52De…6506`, with the 0.000015 ETH fee paid
   by the relay. Pyth's keeper doesn't watch a fork, so it isn't answered there.
6. **Spend at mainnet's gas price:**
   - deployer: 28 txs, 17.8M gas, **0.000107 ETH**;
   - relayer: 14 txs, **0.0000117 ETH**;
   - keeper: 2 txs, **0.0000023 ETH**.

## Screens at 375 and 1440 (manual, Nov 25 2026)

The production web build (`app/dist`, served by `scripts/serve-web.mjs`) was checked against the running fork stack in
a real browser. Each route was checked for horizontal page overflow and for `undefined`, `NaN`, `Cannot read` or
`[object` in its text:
- **375 × 812:** all 28 routes pass. The only wide elements are carousels that scroll on purpose.
- **1440 × 900:** 12 routes pass, with 0 px overflow and no bad text: home, clash, the ETH-PERP desk, Royale, squads,
  Stash, the NVIDIA page, wallet, play, profile, leaderboard and chats. The tab screens use the desktop three-column
  layout; game and detail screens stay a centred column.

`node packages/relay/test/seed.ts` fills a fresh fork with real activity through the relay first: three wallets, calls
on the board, a squad with deposits and a chat message, an open clash and a Royale lobby. Screens:
`grokbot/shots/clashy-base/INDEX.md` (375 px) and `grokbot/shots/clashy-base/desktop/` (1440 px).

## Not covered yet

- **Base Account and the CDP Paymaster** (Nov 29): built and typechecked, never run. Base Account only works on Base
  mainnet or Sepolia, not on a local fork, and needs the Privy app id and a Paymaster URL.
- **Stock perps:** Nov 29 was a Sunday, and Veranta's stock markets were closed. So stock legs took the B20 fallback, and
  the routing test checked the "market is closed" note. A stock perp needs a run in US market hours.
- **Squad-war mirrors:** the keeper's code mirrors each open squad position, but no e2e plays a war yet.

- Background trades on Base mainnet: the mainnet path is dry-run on a chain-8453 fork, but there the desk sends
  Veranta's operator fill itself. On mainnet it waits up to 45 s for Veranta's own operator, which hasn't been seen
  end to end yet.
- A short on a stock goes to Veranta's stock perp, which only has signed prices on Base during US market hours. The
  e2e leads with crypto for that reason, and a closed market is refused with the reason.
- Limitless (prediction markets) is not used: its questions run for hours or days, so none settles with a round.

- The app's screens were run on the fork in the production web build, with real moves: sign-up, three duels (one
  refunded after it missed its price window, two settled or live), a Stash buy of real NVDAc, a squad with a deposit, a
  passed vote and a live chest trade, plus a coin clash (NVIDIA vs ETH) won and shared to the calls board. See `grokbot/shots/clashy-base/INDEX.md`. There's no automated UI test.
- The Expo dev build logs a React "Do not call Hooks inside useEffect" warning at startup. It doesn't show in the
  production build, and its cause isn't found yet.
- Base mainnet: not deployed (BLOCKED on one funded address and Nick's go; see docs/NICK.md).
- The Pyth Pro API price source (`runProTape`) follows Pyth's documented REST API but has never run: there's no key
  yet. With a key, the relay logs whether updates flow, and `golive.ts smoke` fails if they don't.
- A Quick-match or Royale roll answered by Pyth's own Entropy keeper. On the fork, our registered provider answers them.
- The mainnet web build (`NETWORK=mainnet bash scripts/build-web.sh`) hasn't been run to the end: it needs the
  domain and the Privy app id. Its refusals were checked.
