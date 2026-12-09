# Clashy on Base: Stocks Maxxing submission worksheet

Rules read on Nov 23–24 2026: https://www.base.org/stocksmaxxing and https://www.base.org/stocksmaxxing/rules. The
partner prize terms, each with its source, are in `grokbot/research/base-stocksmaxxing/clashy-base-partners.md`.

**Nothing has been submitted or posted.** Nick publishes the X post and fills in the form himself. The public repository is linked below.

| Field | Value / Nick's action |
|---|---|
| Track | **Meme & Community Economies** (one submission per track per team; a project wins in one track only) |
| Project name | Clashy |
| One line | Trade against people, not the house: 1v1 clashes, Royale and squad wars on live crypto and stock prices, with USDC stakes on Base |
| X post | Nick posts a public X post with the demo video, tagging @buildonbase. The Quest Page asks for a Loom demo |
| Form | The Quest page's FAQ says: complete the submission form by **11:59 PM UTC on December 12, 2026** (re-read Nov 29). The only form linked is still the "Apply Now" Google Form (docs.google.com/forms/d/1zotYvkeAtDjR2MKk3qNxyNIAfJ_IPQtzTtjNhOAF8js); the rules say the form takes the X post link and the track |
| Network | The rules allow testnet deployments and say they're judged no worse. Traction (50% of the Meme track) is "real usage, verified onchain", so mainnet is the plan; the fork is a fallback for the demo only |
| Repo | https://github.com/nickthelegend/clashy-base (public since Nov 29, after a full-history secrets audit) |
| Base pieces | Builder Code (ERC-8021) on every relay transaction; Sign in with Base (Base Account) with EIP-5792 batches and a CDP Paymaster; Basenames on profiles; x402 for the signed price tape; Coinbase B20 stocks, Veranta perps and Pyth Pro on Base. Key-gated ones say Setup required (README, Built on Base) |
| Run it | `docker compose up -d --build` (the whole stack on a Base mainnet fork; docs/SYSTEM-DESIGN.md) |
| Live app | BLOCKED: needs a server, a domain and Cloudflare, plus the mainnet deploy (docs/NICK.md, step 6) |
| Contracts on Base | BLOCKED: one funded address (0.015 ETH + 50 USDC, about $75), a Pyth Pro key, and Nick's go. Then one command, `CLASHY_MAINNET=1 node packages/relay/src/golive.ts deploy`, which fills the README table and `docs/proof/mainnet.json`. Dry-run on a fork of Base mainnet: `docs/proof/mainnet-dryrun.json` |
| Proof for judges | Every engine's game opened, read back and closed a real Veranta perp on a Base fork pinned at a genuine signed price: 32/32 engines plus the 3 on-chain mirrors (`docs/proof/desk-e2e.json`). An unsigned simulation of all 153 games against Base mainnet state: 151/153 (`docs/proof/mainnet-sim.json`). After the deploy, the README table carries Basescan links. Also TESTING.md and docs/JUDGE.md |
| Video | Slot in the README (Demo). The draft script is in the grokbot workspace; Nick records and posts it |
| US users | Blocked: the relay refuses US money moves (HTTP 451, CF-IPCountry), the app explains, the Terms say so |
| Built during the season (the form must say) | The whole Base chain layer (Nov 23–26), and the background trades in every game: the relay's trade desk on Veranta and Uniswap v3, one hook in the game kit, a 36-test fork e2e (Nov 27–28); the squad pot contract and screen (Nov 28); the one-command mainnet launch, the background trades' mainnet path and the dry run (Nov 29); a perp behind every game, routed to its own market and proven per engine on pinned forks, plus the player-signed mainnet run sheet (Dec 1–4). Deadline confirmed: Dec 12 2026, 23:59 UTC (docs/NICK.md) |
| Token | None. Launching one is optional for the Base prize; every token-launchpad partner prize needs one, and Nick decides |

## Description draft (≤ 1,500 characters)

Clashy is a PvP trading game on Base. You don't play the house; you play people. Quick match: two players stake USDC,
Pyth Entropy rolls one coin (BTC, ETH, VVV or a stock like NVDA), each seals long or short at the same leverage, and
the clock runs. The first one knocked out loses. Otherwise the better P&L at the bell takes the pot, minus 3%. Royale
puts up to 16 players on one coin, calling every round; wrong calls cost lives. Squads pool USDC into a chest, vote on
trades together, and stake their chests in wars.

Every move is a Base transaction, and gas is on us: players sign, our relay pays, and stakes move in by USDC permit.
Prices are signed Pyth Pro updates checked on chain by Pyth's verifier, with a time window per step (entry, knockout,
bell), so nobody, us included, can pick a price. The Stash side feature saves round-ups and a share of wins into
Coinbase's tokenized stocks through Uniswap.

Each squad has a daily clash goal and a pot: hit it and the pot splits, miss it and a fifth burns.

Every practice game takes a real trade behind it. The call goes to a Veranta perp on its own market, and stock longs can buy the Coinbase stock on Uniswap v3. All 32 game engines were proven on forks of Base pinned at genuine signed prices, and all 153 games were simulated against Base mainnet. Players see the transactions or the reason a leg could not fill.

Built on Base: USDC, Pyth Pro, Pyth Entropy, Veranta, Coinbase tokenized stocks, Uniswap v3, ERC-2771.

## X post draft (Nick edits and posts)

Every trading app makes you fight the house. Clashy makes you fight people.

1v1 clashes on BTC, ETH and NVDA, Royale tables, squad wars. USDC stakes on @base, signed Pyth prices, gas on us.

@buildonbase #StocksMaxxing

[demo video]

## Build-in-public ($6,000, community vote)

A daily post tagging @buildonbase, each with a real still or a proof. The Dec 10–12 drafts, each tied to its proof
file, are in [docs/X-POSTS.md](docs/X-POSTS.md). Nick approves and posts them.
