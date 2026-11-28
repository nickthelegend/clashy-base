# Clashy on Base mainnet: the runbook

Base Stocks Maxxing is due **Dec 12 2026, 23:59 UTC** (base.org/stocksmaxxing, read Nov 25).

**Nothing in this file has been run against Base mainnet.** Every step has been rehearsed on a local fork that answers
as Base mainnet (chain id 8453). `node packages/relay/src/rehearse.ts` repeats the whole run with throwaway wallets
(step 3). Going live waits on the items in step 0, and on Nick's go.

## 0. What Nick provides

| # | What | Why | Cost |
|---|---|---|---|
| 1 | **A deployer wallet** with 0.001 ETH on Base | Deploys and owns the eight contracts | Measured before the squad pot was added: 17.8M gas ≈ **0.00011 ETH** (~$0.19); the pot adds one more deploy, still well under 0.001 ETH |
| 2 | **A relayer wallet** with 0.01 ETH | Pays gas for every player move, plus Pyth Entropy's fee for each coin roll | ≈ $0.04 a duel, so ~250 duels |
| 3 | **A keeper wallet** with 0.002 ETH | Starts, knocks out and settles games | ≈ $0.004 a duel |
| 4 | **A treasury address** | Receives the 3% rake. Nick's own wallet, or better, a Safe | — |
| 5 | **A Pyth Pro API key** | The relay fetches its own signed prices every second. Without one, games depend on prices other Base apps post. On Nov 25 those came about 4 a second, but the rehearsal waited 123 s for one, and a 15 s window that falls in a gap refunds the game | Free ([app.pyth.com](https://app.pyth.com), "View your API key") |
| 6 | **A Privy app id**, with allowed origin `https://<domain>` | Email and Google sign-in on web. The device test wallet is refused on mainnet | Free tier |
| 7 | **A small VM, a domain, and Cloudflare** in front | Hosts the relay, keeper, social server and web app. Cloudflare's `CF-IPCountry` header drives the US block | ~€6 a month |
| 8 | **Sponsor USDC**, optional | A float for first players or prizes. Real money, Nick's call | — |
| 9 | **Nick's go** | Mainnet, and real-money play (geofenced) | — |

Total ETH to fund: **0.013 ETH** (~$22). In the rehearsal, priced at mainnet's gas on Nov 25:
- the deploy used 0.000107 ETH;
- 14 relayed moves (two profiles, a whole coin clash, and a Quick match opened and joined) used 0.0000117 ETH of gas,
  plus 0.000015 ETH for the one Entropy roll;
- the keeper's start and settle used 0.0000023 ETH.

Decisions, with the recommended path:
- **Token:** none.
- **X posts:** Nick posts from @ClashyFun when he chooses.

## 1. Wallets and settings

Make three fresh wallets in a wallet app Nick controls. Use them for nothing else. Fund them as in step 0.

```bash
cp deploy/mainnet.env.example deploy/mainnet.env
chmod 600 deploy/mainnet.env
```

Fill in `deploy/mainnet.env` in an editor. It's gitignored. Never paste it into a chat, a log or a commit. Every command
below loads it the same way:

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
1. funds three throwaway wallets with exactly the amounts in step 0;
2. runs **the same `golive.ts deploy`** as step 5;
3. starts the relay in mainnet mode (no faucet, strict US block, Pyth's default Entropy provider) and runs the smoke
   test;
4. plays a real coin clash between two wallets with no ETH, settled by the keeper on signed Pyth prices read from Base
   seconds earlier;
5. checks that a US move is refused, and that a Quick-match roll goes to Pyth's default provider;
6. reports what each wallet spent at mainnet's live gas price.

It stops everything it started. Expect `REHEARSAL PASSED`.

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

Run without any settings (Nov 25), it passes 8 checks, warns that the Pyth Pro key is missing, and shows 5 BLOCKED,
one per missing wallet or the treasury. Go on only when every line says PASS. A WARN for stock prices outside US market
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

It writes `deployments/base.json`, then reads every setting back (`golive.ts verify`). The deploy refuses to run twice:
a second run stops while `deployments/base.json` exists.

Afterwards:
- Commit `deployments/base.json` (public addresses only).
- Fill the README's deployment table with Basescan links.
- **Optional, needs a Basescan API key:** verify the source on Basescan. Run
  `forge verify-contract --chain base --etherscan-api-key $BASESCAN_API_KEY <address> src/<Name>.sol:<Name>` from
  `packages/contracts`, once per contract, passing the constructor arguments from `deployments/base.json` with
  `--constructor-args`.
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
cp deploy/mainnet.env.example .env     # fill in on the server; the relay reads its keys from here
docker compose --profile prod up -d    # relay + keeper + tape, social server, web, Caddy (HTTPS)
```

DNS for `CLASHY_DOMAIN` goes through **Cloudflare, proxied** (orange cloud), so every request carries `CF-IPCountry`.
**Firewall the VM so only Cloudflare's IP ranges reach ports 80 and 443** (or turn on Authenticated Origin Pulls).
Otherwise someone could reach the server directly and fake the country header. With no header at all, the relay
refuses money moves (strict mode).

## 7. Web app

```bash
set -a; . deploy/mainnet.env; set +a
bash scripts/build-web-mainnet.sh      # -> app/dist-mainnet; set CLASHY_WEB_DIST=./app/dist-mainnet on the server
```

The script refuses to build without `CLASHY_DOMAIN` and `EXPO_PUBLIC_PRIVY_APP_ID`, and refuses the test wallet. The
app's own guards still apply on mainnet:
- the device test wallet is refused even if a build flag turns it on;
- money screens stay closed unless `CLASHY_REAL_MONEY=1`.

Phones need the Privy Expo build. Until then, the phone app shows "Setup required" on mainnet.

## 8. Smoke test

```bash
node packages/relay/src/golive.ts smoke --relay https://<CLASHY_DOMAIN>/relay
```

Expected results:
- `/info` reports Base mainnet, the faucet off and the relayer funded;
- the relay's own Pyth Pro prices are under 10 s old;
- the faucet is refused;
- the US and "no country" are blocked, and DE is open.

## 9. Open the doors (Nick's go)

1. Rebuild the web app with `CLASHY_REAL_MONEY=1` (step 7).
2. Play the first clash: Nick and one friend, $1 each, from outside the US.
3. Check both moves and the settle on Basescan.
4. Watch `GET /relay/stats`: traction counted from the contracts' events, distinct wallets only.
5. Top up the relayer when `/info` shows less than 0.005 ETH.

## Still open before real money

- **An outside review of the contracts.** The fork tests cover the attacks listed in TESTING.md; no one outside has
  reviewed the code.
- **Royale and Quick-match rolls depend on Pyth's Entropy keeper.** It answers on mainnet but doesn't watch a fork, so
  those rolls have only been answered by our own provider on the fork. The first real Quick match on mainnet is the
  first end-to-end check of Pyth's keeper.
- **The Pyth Pro API path** (`runProTape` in `packages/relay/src/tape.ts`) follows Pyth's documented REST API. It has
  never run, because there's no key yet. The first relay start with a key logs whether updates flow, and the smoke test
  fails if they don't.
