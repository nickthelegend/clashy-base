# Testing

Every test that touches a chain runs against a **fork of Base mainnet** with real contracts. There are no mocked
clients, stub RPCs or fake prices:
- **USDC:** Circle's FiatToken at `0x8335…2913`, moved from a real holder.
- **Prices:** real signed Pyth Pro updates, checked by the real verifier `0xACeA…F481`.
- **Randomness:** the real Pyth Entropy `0x6E7D…81bb`.
- **Stocks:** Coinbase's B20 stock tokens, traded in their live Uniswap v3 pools.

Counts below are from real runs on Nov 24–25 2026.

| Suite | Command | Result |
|---|---|---|
| Contracts on a Base fork (`packages/contracts`) | `~/.foundry/bin/base-forge test` | **28 / 28 pass** |
| End to end and US geofence through the running relay (`packages/relay/test/*.test.ts`) | `node --test packages/relay/test/e2e.test.ts packages/relay/test/geo.test.ts` | **4 / 4 pass** |
| Social server (`server/test`) | `cd server && node --test --test-concurrency=1 test/api.test.ts` | **4 / 4 pass** |

## Contract tests (28)

`test/Fork.t.sol`, `test/Games.t.sol`. They fork Base at block 61,376,179 and replay **524 signed Pyth Pro updates
that other apps posted on Base mainnet** in blocks 61,376,180–61,377,979 (6 minutes). Each update in
`test/fixtures/pyth-pro-base.json` keeps its transaction hash. `script/pyth-pro-tape.py` and `script/make-fixture.py`
rebuild the fixture from any block range. A made-up update can't pass: the verifier checks Pyth's signature.

| Area | Tests |
|---|---|
| Knockout duel | a move under one basis point still has a winner (decided at 1e-12, not rounded bps); settles at the bell on real prices (entry and exit equal the signed bytes, rake to treasury, Elo moves); the first player knocked out loses (a real 0.1% move at 1000×, proven with the update where it happened); fixed leverage enforced |
| Coin clash | each player's own coin priced from its own feed |
| Royale | a full game on real prices (lives, survivors, pot split, settle once) |
| Squads | chest shares, a share-weighted vote, a trade at a signed price, a war won on return, solvency |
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

- The app's screens were run on the fork in the production web build, with real moves: sign-up, three duels (one
  refunded after it missed its price window, two settled or live), a Stash buy of real NVDAc, a squad with a deposit, a
  passed vote and a live chest trade, plus a coin clash (NVIDIA vs ETH) won and shared to the calls board. See `grokbot/shots/clashy-base/INDEX.md`. There's no automated UI test.
- The Expo dev build logs a React "Do not call Hooks inside useEffect" warning at startup. It doesn't show in the
  production build, and its cause isn't found yet.
- Base mainnet: not deployed (BLOCKED on a funded deployer).
