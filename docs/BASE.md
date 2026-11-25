# Clashy on Base: system design

## The pieces

```
 Players (iOS / Android / web)            Clashy relay (packages/relay, one small VM)                 Base
 Privy or a Base wallet ──signs typed──►  /relay: checks the request, simulates, sends ──────────►  ERC2771Forwarder
 data, holds USDC only, no ETH            pays gas and the Entropy fee                               ├─ ClashyArena   duels, coin clash
                                          tape: reads Base blocks, decodes signed Pyth Pro updates  ├─ ClashyRoyale  Royale
                                          keeper: start / knockout / settle / rounds / wars ───────► ├─ ClashyClans   squads, chests, wars
                                          /mkt: practice market data cache                           ├─ ClashyProfiles handles, Elo, limits
                                          /faucet (fork only)                                        ├─ ClashySocial  calls board, squad chat
 Social server (server/): DMs, follows, notifications, bios (SQLite or Postgres)                    └─ ClashyStash   savings + Coinbase stocks
                                                                                                    Pyth Pro verifier · Pyth Entropy · USDC · Uniswap v3
```

## A clash, step by step

| Step | Who sends it | What's checked on chain |
|---|---|---|
| `openDuel` | creator (signed, relayed), USDC by permit | the creator's own daily limit and break, stake ≥ 1 USDC, the pool, the leverage |
| `joinDuel` | joiner; the relay pays Pyth Entropy's fee | the same limits; Entropy is asked for the coin |
| Entropy callback | Pyth Entropy | only Entropy can call it; the coin = random mod pool size |
| `commitPick` ×2 | both players | `keccak(arena, chain, duel, player, coin, side, lev, salt)`, within 10 min of the match |
| `revealPick` ×2 | both players | matches the sealed hash, the duel's leverage, the coin |
| `startDuel` | keeper, or anyone | signed Pyth Pro update, verified by Pyth's verifier, stamped within 15 s after both reveals |
| `claimKnockout` | keeper, or anyone | signed update stamped between the start and the bell; that player's P&L ≤ -100% at it |
| `settleDuel` | keeper, or anyone | after a knockout + 10 s, the first knocked out loses; else a signed update within 15 s after the bell; pot minus 3% to the winner; Elo and streaks |
| `abortDuel` | anyone | no roll, no pick or no reveal within the window: refund (or the revealer wins); never priced by bell + 15 min: refund |

## Prices without a key

Pyth's free Hermes API now needs an API key. Other Base apps (Veranta's keepers) post signed Pyth Pro updates in
their transactions about every 0.4 s, for BTC, ETH, VVV, NVDA, AAPL, AMZN, GOOGL, META and more. The relay reads
them from Base blocks. Because each one is signed by Pyth and checked by Pyth's verifier on Base, using them is as
trustworthy as fetching them ourselves. With a Pyth API key, the relay could stream any feed at 200 ms instead.

## Costs (estimates, Base mainnet at today's gas)

Measured on Nov 25 2026. Gas is from fork receipts; the deploy was estimated against Base mainnet at 0.006 gwei with
`node packages/relay/src/cost.ts`, which also adds the L1 data fee from Base's GasPriceOracle.

| Item | Gas | Cost |
|---|---|---|
| Deploy the seven contracts plus setup calls | 17.9M | **0.00011 ETH** all in (~$0.19) |
| One duel: open 270k, join 245k, 2 seals 79k, 2 reveals 78k, start 125k, settle 197k, 2 USDC permits ~60k | ~1.27M | ~0.0000076 ETH (~$0.013) |
| Pyth Entropy fee per coin roll (mainnet default provider) | — | 0.000015 ETH (~$0.026) |
| A Royale call / a squad deposit / a profile | 69k / 114k / 164k | under $0.002 each |
| Relay, keeper and social server | — | one small VM (~€6/month) |

So a fully gasless duel costs Clashy about **$0.04**, and 0.01 ETH in the relay funds roughly 250 duels.

## Mainnet gate

1. Nick's go and a funded deployer (0.001 ETH covers the deploy).
2. The relay behind Cloudflare, so CF-IPCountry is set. The geofence is built: it refuses US money moves with 451, fails
   closed on mainnet without a country, and the Terms say so.
3. An external review of the contracts (the fork tests cover the attacks listed in TESTING.md).
4. Pyth's default Entropy provider in the config (the deploy script does this on chain id 8453).
5. A Pyth Pro API key on the relay, so games don't wait on prices other Base apps post.

The exact steps, and the rehearsal that runs them on a fork answering as chain 8453: [MAINNET.md](MAINNET.md).
