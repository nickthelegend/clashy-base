# Clashy on Base mainnet: the runbook

Base Stocks Maxxing is due **Dec 12 2026, 23:59 UTC** (base.org/stocksmaxxing, read Nov 25).

**Nothing in this file has been run against Base mainnet.** Every step has been rehearsed on a local fork that answers
as Base mainnet (chain id 8453). `node packages/relay/src/rehearse.ts` repeats the whole run with throwaway wallets
(step 3). Going live waits on the items in step 0, and on Nick's go.

## 0. What Nick provides

| # | What | Why |
|---|---|---|
| 1 | **ETH and USDC in ONE address**, the deployer (step 1 prints it). The exact amounts are in the budget below | The deploy hands the relayer, keeper and desk their share from it |
| 2 | **A treasury address** | Receives the 3% rake and every sweep. Nick's own wallet, or better, a Safe |
| 3 | **A Pyth Pro API key** | The relay fetches its own signed prices every second. Without one, games depend on prices other Base apps post. On Nov 25 those came about 4 a second, but the rehearsal waited 123 s for one, and a 15 s window that falls in a gap refunds the game. Free at [app.pyth.com](https://app.pyth.com) ("View your API key") |
| 4 | **A Privy app id**, with allowed origin `https://<domain>` | Email and Google sign-in on web. The device test wallet is refused on mainnet. Free tier |
| 5 | **A small VM, a domain, and Cloudflare** in front | Hosts the relay, keeper, social server and web app. Cloudflare's `CF-IPCountry` header drives the US block. About €6 a month |
| 6 | **Optional: a Basescan (Etherscan v2) API key** | `golive.ts basescan` publishes the source. Free |
| 7 | **Nick's go**, three times | The deploy (`CLASHY_MAINNET=1`), background trades (`CLASHY_DESK_LIVE=1`), and real-money play (`CLASHY_REAL_MONEY=1`, geofenced) |

### Budget

ETH is priced at **$1,645.48** (Coinbase spot, Nov 29 2026, 20:15 UTC). Gas is measured in the dry run
(`docs/proof/mainnet-dryrun.json`), priced at Base mainnet's base fee and tip at the end of that run.

| Line | Amount | USD | Refundable? | Source |
|---|---|---|---|---|
| Deploy: 8 contracts and their wiring (29 transactions) | 0.000116 ETH | $0.19 | No, it's gas | Dry run: 19.4M gas from the deployer |
| Deploy headroom (the preflight asks for 3× the estimate) | 0.000231 ETH | $0.38 | Yes: the deploy sweeps it back to the treasury | `golive.ts check` |
| Owner reserve, left in the deployer | 0.0002 ETH | $0.33 | Yes, with `golive.ts sweep` | `CLASHY_OWNER_RESERVE_ETH` |
| Relayer float (players' gas and Entropy fees) | 0.01 ETH | $16.45 | Partly: spent as people play, the rest by sweep | Dry run: 22 relayed moves cost 0.000017 ETH, plus 0.000015 ETH for each Royale or Quick-match roll |
| Keeper (starts, knockouts, settles) | 0.002 ETH | $3.29 | Partly, as above | Dry run: 3 transactions cost 0.0000024 ETH |
| Desk gas (background trades) | 0.002 ETH | $3.29 | Partly, as above | Dry run: 9 transactions (approvals, plus a two-leg round) cost 0.0000089 ETH. Veranta's execution fee is 0 (`executionFeeWei` in its tx-builder answer) |
| Desk USDC float | 50 USDC | $50.00 | Yes, minus trading costs | Dry run: one $10 round cost $0.11 (an ETH perp −$0.079 on $5, NVDAc on Uniswap −$0.030 on $5). The $100-a-day cap bounds a day's loss at $100 |
| Hand-out margin (gas for up to four transfers) | 0.00005 ETH | $0.08 | Yes, swept with the headroom | `launch.ts` |
| **Fund the deployer with** | **0.0144 ETH minimum (send 0.015) + 50 USDC** | **about $75** | | The dry run funded exactly 0.0144 ETH and 50 USDC and passed. The extra 0.0006 ETH covers a gas rise between check and deploy |

Free accounts: the Pyth Pro key (app.pyth.com), Privy, and an Etherscan v2 key for Basescan. Monthly: a small VM (about
€6). A domain: the registrar's price.

## 1. Wallets and settings

```bash
cp deploy/mainnet.env.example deploy/mainnet.env
chmod 600 deploy/mainnet.env
node packages/relay/src/golive.ts wallets
```

`wallets` fills the four empty keys (deployer, relayer, keeper, desk) with fresh ones and prints **only their
addresses**, plus the one address to fund and how much. It never overwrites a key that's already there. Then:
- back up `deploy/mainnet.env` in a password manager; it is the only copy of the keys;
- fill in the rest in an editor: `CLASHY_TREASURY`, `CLASHY_PYTH_PRO_KEY`, the domain, Privy and the social secret.

It's gitignored. Never paste it into a chat, a log or a commit. Every command below loads it the same way:

```bash
set -a; . deploy/mainnet.env; set +a
```

## 2. Build and test

```bash
cd packages/contracts && ~/.foundry/bin/base-forge build && ~/.foundry/bin/base-forge test && cd ../..
```

Expect 34/34 tests. If the contracts changed, also run `python3 packages/contracts/script/abi.py`; the preflight catches
a mismatch either way.

## 3. Rehearse (no money, about 5 minutes)

```bash
node packages/relay/src/rehearse.ts
```

It starts a fork of Base mainnet on 127.0.0.1:8763 that answers as chain 8453, so every script takes its mainnet path.
It then:
1. makes four throwaway wallets and funds **only the deployer**, with exactly the budget above (the USDC comes from a
   real holder on the fork);
2. runs **the same `golive.ts deploy`** as step 5: preflight, deploy, verify, the hand-out, the proof file, the
   README table (on a copy) and the deployer's sweep;
3. starts the relay in mainnet mode (no faucet, strict US block, Pyth's default Entropy provider, background trades
   on with `CLASHY_DESK_LIVE=1`) and runs the smoke test;
4. plays a real coin clash between two wallets with no ETH, settled by the keeper on signed Pyth prices read from Base
   seconds earlier, and checks that a US move is refused;
5. puts that clash into a squad pot from both players, gasless;
6. sends a Quick-match roll to Pyth's default Entropy provider;
7. runs one background-trade round with a Veranta perp leg and a B20-stock leg on Uniswap. It asks for $50 and checks
   that the $10 round cap holds. On this fork the desk sends Veranta's operator fill itself, because nobody fills
   on a fork; on mainnet Veranta's operator does;
8. runs `golive.ts sweep` for the desk, keeper and relayer, and checks that only gas dust is left;
9. reports what each wallet spent at mainnet's live gas price.

It writes `docs/proof/mainnet-dryrun.json` and stops everything it started. Expect `REHEARSAL PASSED`.

## 4. Preflight (read-only)

```bash
set -a; . deploy/mainnet.env; set +a
node packages/relay/src/golive.ts check
```

It reads, and never sends:
- the chain;
- USDC's permit domain;
- the Pyth Pro verifier and its fee;
- Pyth Entropy's default provider and fee;
- signed Pyth Pro prices posted on Base;
- the Pyth Pro API key (one call);
- a quote of 10 USDC into each Coinbase stock through Uniswap;
- that the build matches the relay's ABIs;
- the deploy cost at today's gas;
- each wallet's balance;
- the treasury.

Run without any settings (Nov 29, saved in `docs/proof/mainnet-preflight.txt`), it passes 9 checks and fails none. It
warns twice: the Pyth Pro key is missing, and background trades are off. It shows 7 BLOCKED: one per missing key, the
distinct-keys check, the funding wallet and the treasury. Go on only when every line says PASS. A WARN for stock prices outside US market
hours is fine.

## 5. Deploy (Nick's go)

```bash
set -a; . deploy/mainnet.env; set +a
CLASHY_MAINNET=1 node packages/relay/src/golive.ts deploy
```

This runs the preflight again and stops before sending anything if a check fails. Then `deploy.ts --name base`
deploys and wires the eight contracts:
- Forwarder, Profiles, Arena, Royale, Clans, Social, Stash, SquadPot;
- the eight coins and the six Coinbase stocks;
- Pyth's default Entropy provider;
- a 0.00001 ETH float per game for Pyth's verification fee (0 today).

It writes `deployments/base.json`, then reads every setting back (`golive.ts verify`). Then, in the same command:
1. the deployer hands the relayer 0.01 ETH, the keeper 0.002 ETH, and the desk 0.002 ETH and 50 USDC; it sends only
   what each is short of;
2. `docs/proof/mainnet.json` gets every address, every deploy and hand-out transaction and the verify result, each
   with its Basescan link;
3. the README's deployment table is filled with Basescan links;
4. the deployer's leftover ETH goes back to the treasury. It keeps 0.0002 ETH for owner calls.

The deploy refuses to run twice: a second run stops while `deployments/base.json` exists.

Afterwards:
- Commit `deployments/base.json`, `docs/proof/mainnet.json` and the README (public addresses only).
- **Optional, needs a Basescan API key:** publish the source with `node packages/relay/src/golive.ts basescan`. It
  runs `forge verify-contract` for each of the eight contracts, rebuilding the constructor arguments from
  `deployments/base.json`. Without the key it prints the exact commands.
- **Optional:** move ownership of Arena and Profiles to a Safe. They're `Ownable2Step`: call
  `transferOwnership(<safe>)`, then `acceptOwnership()` from the Safe. Stash's owner is fixed at deploy, so it stays the
  deployer.

What the owner can do: change the treasury, the rake (capped at 10%), the Entropy provider, the callback gas and the
price window (`setConfig`); add or replace coins; list stocks; mark contracts as games. The owner can't move player
funds. There's no pause switch. Stopping the relay stops gasless play, but games already running can still be started,
settled or refunded by anyone, because those steps are permissionless.

## 6. Server

On a small VM (Docker and git):

```bash
git clone <repo> clashy-base && cd clashy-base
# Place the public deployments/base.json from step 5 here. Configure the VM's private .env
# with the relay, keeper and desk roles, social secret, domain and public web settings.
# The deployer key stays on the deployment machine.
docker compose -f docker-compose.yml -f docker-compose.mainnet.yml up -d --build
```

DNS for `CLASHY_DOMAIN` goes through **Cloudflare, proxied** (orange cloud), so every request carries `CF-IPCountry`.
**Firewall the VM so only Cloudflare's IP ranges reach ports 80 and 443** (or turn on Authenticated Origin Pulls).
Otherwise someone could reach the server directly and fake the country header. With no header at all, the relay
refuses money moves (strict mode).

## 7. Web app

The Compose command above builds the app for chain 8453, embeds the public Privy, Paymaster and Builder Code settings, and serves it behind Caddy. The fork version runs locally with `docker compose up -d --build`. For the standalone web export use `NETWORK=mainnet bash scripts/build-web.sh` after loading the public web settings.

Phones need the Privy Expo build. Until then, the phone app shows "Setup required" on mainnet.

## 8. Smoke test

```bash
# On the VM, exercise the three country cases directly on the loopback-only relay.
node packages/relay/src/golive.ts smoke --relay http://127.0.0.1:8797
# From outside, check that HTTPS reaches the relay and Cloudflare supplies your actual region.
curl --fail "https://${CLASHY_DOMAIN}/relay/geo"
```

Expected results:
- `/info` reports Base mainnet, the faucet off and the relayer funded;
- the relay's own Pyth Pro prices are under 10 s old;
- the faucet is refused;
- the US and "no country" are blocked, and DE is open.

## 9. Open the doors (Nick's go)

Background trades: set `CLASHY_DESK_LIVE=1` in the server's `.env` and restart the relay. Every practice round with a
direction then opens a real position from the desk wallet. Each round uses `CLASHY_DESK_USD` (default $10) as its base share; market minima can raise the total up to `CLASHY_DESK_MAX_USD` (default $25),
and each UTC day at `CLASHY_DESK_DAILY_USD` (default $100 of stake). `/info` shows the desk's address, its state and
today's use. Top the desk up when its USDC runs low; it refuses a round it can't pay for, with the reason.


1. Set `CLASHY_REAL_MONEY=1` in the VM’s `.env` and rerun the Compose command in step 6 to rebuild the web app.
2. Play the first clash: Nick and one friend, $1 each, from outside the US.
3. Check both moves and the settle on Basescan.
4. Watch `GET /relay/stats`: traction counted from the contracts' events, distinct wallets only.
5. Top up the relayer when `/info` shows less than 0.005 ETH.

## 10. Wind down or move funds: the sweep

```bash
set -a; . deploy/mainnet.env; set +a
node packages/relay/src/golive.ts sweep --roles desk,keeper,relayer,deployer                 # prints what it would send
CLASHY_SWEEP=1 node packages/relay/src/golive.ts sweep --roles desk,keeper,relayer,deployer  # sends it to CLASHY_TREASURY
```

It sends each wallet's USDC (and, for the desk, any Coinbase stock it holds), then its ETH minus the gas for that
transfer, to the treasury. The deployer keeps the 0.0002 ETH owner reserve. It refuses for the desk while Veranta shows
an open position. Stop the relay first, so no round opens one mid-sweep. Each send is added to `docs/proof/mainnet.json`.

## Still open before real money

- **An outside review of the contracts.** The fork tests cover the attacks listed in TESTING.md; no one outside has
  reviewed the code.
- **Veranta's operator filling the desk's orders.** On a fork the desk sends the fill itself; on mainnet it waits up to
  45 s for Veranta's operator, then reports the leg as failed. The first mainnet round is the first check of that.
- **Royale and Quick-match rolls depend on Pyth's Entropy keeper.** It answers on mainnet but doesn't watch a fork, so
  those rolls have only been answered by our own provider on the fork. The first real Quick match on mainnet is the
  first end-to-end check of Pyth's keeper.
- **The Pyth Pro API path** (`runProTape` in `packages/relay/src/tape.ts`) follows Pyth's documented REST API. It has
  never run, because there's no key yet. The first relay start with a key logs whether updates flow, and the smoke test
  fails if they don't.
