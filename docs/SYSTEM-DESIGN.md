# Clashy on Base: system design (Nov 29 2026)

Clashy is a PvP trading game on Base. Players clash on live prices (1v1 duels, Royale tables, squad wars, 150 practice
games). Each game requests a perp. With the mainnet desk off, the player signs the unsigned open and close in their own wallet; the fork uses its desk-funded path. Stock longs can use a Coinbase stock token, and unfillable legs report why. Players hold only
USDC: Clashy's relay pays their gas.

## Components

| Service (docker-compose) | What it is | State | Port |
|---|---|---|---|
| `chain` | Base's own anvil (`base/base-anvil` v1.1.0, B20 precompiles) forking Base mainnet, chain id 31337. Local stack only | in memory | 8762 |
| `deploy` | One-shot job: `forge build`, then the eight contracts (`packages/relay/src/deploy.ts`) | `deployments/fork.json`, `packages/relay/.fork/keys.json` | – |
| `relay` | Node 26, viem only (`packages/relay/src`). Its parts are listed below | `.data/desk-*.jsonl` (volume), the tape in memory | 8797 |
| `social` | Profiles, follows, DMs, squad chat (`server/`) | SQLite on a volume, or Postgres (`CLASHY_DATABASE_URL`) | 8798 |
| `web` | The Expo web build behind nginx (SPA fallback) | static | 8080 |
| `caddy` | HTTPS for `CLASHY_DOMAIN` (mainnet override) | certificates on a volume | 80/443 |

The relay's parts:
- **forwarder relay:** ERC-2771 forward requests plus USDC permits; the relay pays gas and Entropy fees.
- **keeper:** starts, knocks out and settles games with signed Pyth Pro prices.
- **tape:** reads the Pyth Pro updates Veranta's keepers post on Base about every 0.4 s.
- **desk:** routes each game’s call to Veranta or a supported stock fallback and records fills and refusals.
- **x402:** the paid signed-price tape.
- **Basenames:** lookup.
- **Builder Code:** attribution on every transaction it sends.

On chain (Base): `ClashyForwarder`, `ClashyProfiles`, `ClashyArena` (duels), `ClashyRoyale`, `ClashyClans` (squads and wars), `ClashySocial`, `ClashyStash`, `ClashySquadPot`. They use these outside contracts:
- **USDC:** stakes, permits and EIP-3009.
- **Pyth Pro verifier:** every price is checked on chain, and each step must fall inside its time window.
- **Pyth Entropy:** coin rolls.
- **Veranta:** perps.
- **Uniswap v3 and Coinbase B20 stocks:** the stock fallback.
- **Basenames:** ENS's L2 reverse registrar and Basenames' L2 resolver.

## Data flow

1. **A move.** In the app, the player signs an ERC-2771 request, plus a USDC permit for exactly the stake. Then:
   - `POST /relay` checks that the target is a Clashy contract and the function is a player function;
   - the relayer sends `ClashyForwarder.execute`, with Clashy's Builder Code as an ERC-8021 suffix;
   - the contract sees the player as `_msgSender()`.

   A Base Account player instead sends the same call straight to the contract as one EIP-5792 batch: approve, then
   the move. A CDP Paymaster sponsors the gas when `EXPO_PUBLIC_CDP_PAYMASTER_URL` is set.
2. **Prices.** The tape reads Base blocks and decodes the signed Pyth Pro updates in them. The keeper picks the first
   update after each game step and posts it. The contract verifies the signature and the timestamp window, so the
   keeper can delay a game but can't change its result.
3. **Background perps.** The game screen sends the round's call as legs to `/desk/open`, and the desk routes each leg:
   - a long or short on a Veranta pair becomes a Veranta perp, built with Veranta's tx-builder API and sent to its
     router. Stocks become Veranta stock perps while US markets are open;
   - a stock long while that market is closed buys the B20 stock on Uniswap v3;
   - a call with no direction becomes a `follow` leg: the move between the newest signed quote and the newest quote 45–900 seconds older picks
     the side.

   In mainnet player mode, `/desk/build` and `/desk/build-close` require a wallet ownership signature bound to the action, chain and full request. They return unsigned calls and simulated gas; the app asks for transaction signatures only through the trade-card buttons. `/desk/record` and `/desk/record-close` verify receipts, order ownership, operator fills and the position. Reservations in the persisted player log enforce a per-wallet UTC daily cap. The four verified hashes go to `docs/proof/mainnet-run.json` (`runs[].legs[]`).

   The legacy desk closes at the bell. On chain, the keeper mirrors duels (each player's side), Royale tables (follow) and
   squad-war positions the same way. The desk trades from its own wallet, never with players' stakes. On mainnet it
   uses a $10 base share, raises legs to their market minimums within a $25 hard round maximum (`CLASHY_DESK_MAX_USD`), and retains the $100 daily cap, and stays off until `CLASHY_DESK_LIVE=1`.
4. **x402.** `GET /x402/tape` answers 402 with the requirements: the USDC price, the payTo address and the EIP-3009
   domain.
   - The client signs `TransferWithAuthorization` and retries with `X-PAYMENT`.
   - The relay verifies the signer, amount, recipient, time window, balance and unused nonce, then settles it on chain.
   - It serves the newest signed update per feed, with `X-PAYMENT-RESPONSE`.
5. **Social.** The social server signs players in with a wallet signature. Posts and chat live there; calls and
   positions are read from chain.

## Failure modes and what the system does

| Failure | Effect | Handling |
|---|---|---|
| Signed prices stop landing on Base (seen Nov 25: 123 s) | Games can't start or settle; desk refuses | Keeper waits; duels and tours refund after 15 min without a price (`abortDuel`); desk says "No signed X price in the last 10 s". Mainnet adds the Pyth Pro API as a second source (`CLASHY_PYTH_PRO_KEY`) |
| Relay down | No gasless moves, no keeper | Games are on chain: anyone can call the keeper's functions with a public signed price; refunds after the timeout. `restart: unless-stopped` |
| Relayer out of ETH | Moves refused | `/info` shows `relayerEth`; `golive.ts check` and the smoke test flag it; `sweep`/hand-out top-ups |
| Veranta API or operator down | Desk legs fail | Leg marked "Setup required" with the reason; the game itself never depends on the desk |
| Veranta stock perp closed (weekends, nights) | No stock perp | Stock long goes to the B20 token on Uniswap with a note; stock short refused with the reason |
| Desk wallet drained | Trades refused | Per-round and per-day caps; `canPay` refuses with "top it up"; `sweep` refuses while a position is open |
| Chain reorg / stuck tx | Duplicate or missing writes | Keeper keys every write (`start-<id>`), one nonce queue, retries on the next pass; desk runs are idempotent per run id |
| US visitor | Legal | `/geo` and the 451 geofence on money moves |
| x402 replay or forged payment | Free tape | Signature check, USDC's own nonce (`authorizationState`), amount and payTo checks; 402 with the reason |
| Social server data loss | Lost posts and chat | SQLite on a named volume; Postgres for mainnet; game state is on chain regardless |

## Scaling path

1. **Today: one VM.** All services run on a small VM behind Cloudflare, with docker compose and the mainnet override.
   The relay is a single process with one nonce queue per wallet. That handles hundreds of moves a minute.
2. **More relayers.** Split the relayer key into N keys with one queue each, and shard players by address hash. The
   forwarder accepts any sender, so no contract changes. The keeper stays a single writer, or splits by game type.
3. **The tape as its own service.** One tape reader publishes updates over WebSocket to many relay replicas. Sell it
   through x402 at the edge.
4. **Stateless relay replicas** behind a load balancer: move the desk's run log and the rate limits to Postgres or
   Redis, and keep the social server on Supabase Postgres.
5. **The desk as its own worker**, with a queue between `/desk/open` and the venue calls, so the venue's latency
   never touches the game. Per-venue circuit breakers.
6. **Read paths through an indexer**, for leaderboards and history (Ponder, or Goldsky on Base). The app reads
   events from there instead of `eth_getLogs`.

## Running it

```bash
docker compose up -d --build                                             # the whole stack on a Base mainnet fork
docker compose -f docker-compose.yml -f docker-compose.mainnet.yml up -d  # Base mainnet (after golive.ts deploy)
```
