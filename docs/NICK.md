# For Nick: Base Stocks Maxxing, Clashy

Checked on the event page and the Official Rules, Nov 27 2026 (base.org/stocksmaxxing, base.org/stocksmaxxing/rules);
deadline and form re-read Nov 29.

## Your steps, in order (only you can do these)

The contract launch was rehearsed on a local fork (`docs/proof/mainnet-dryrun.json`). Run the commands from
the repo root.

1. **Make the wallets** (about 1 minute). This prints four addresses, never a key:
   ```bash
   cp deploy/mainnet.env.example deploy/mainnet.env && chmod 600 deploy/mainnet.env
   node packages/relay/src/golive.ts wallets
   ```
   Then copy `deploy/mainnet.env` into your password manager: it is the only copy of the keys.
2. **Fill in the rest of `deploy/mainnet.env`** in an editor:
   - `CLASHY_TREASURY`: your own wallet or a Safe;
   - `CLASHY_PYTH_PRO_KEY`: free at app.pyth.com;
   - `CLASHY_DOMAIN`, `CLASHY_APP_ORIGIN` and `EXPO_PUBLIC_PRIVY_APP_ID`;
   - `CLASHY_SOCIAL_SECRET`: `openssl rand -hex 32`;
   - optional, Base's own pieces: `CLASHY_BUILDER_CODE` and `EXPO_PUBLIC_CLASHY_BUILDER_CODE` (register Clashy on Base
     Dashboard, Settings, Builder Code), and `EXPO_PUBLIC_CDP_PAYMASTER_URL` (a CDP Paymaster, so Base Account players
     play gasless). Without them those pieces say "Setup required" and everything else works.
3. **Fund ONE address**, the deployer that step 1 printed, on Base with **0.015 ETH and 50 USDC** (about $75 on
   Nov 29). Check that it's enough at today's gas; every line should say PASS (two WARNs are fine: the background-trades
   switch, and stock prices outside US hours):
   ```bash
   set -a; . deploy/mainnet.env; set +a; node packages/relay/src/golive.ts check
   ```
4. **Deploy** (your go). One command: it deploys, verifies, funds the relayer, keeper and desk, writes
   `docs/proof/mainnet.json`, fills the README table and sweeps the deployer's leftover to the treasury:
   ```bash
   set -a; . deploy/mainnet.env; set +a; CLASHY_MAINNET=1 node packages/relay/src/golive.ts deploy
   ```
5. **Optional: publish the source on Basescan.** Needs a free Etherscan v2 key in `BASESCAN_API_KEY`:
   ```bash
   set -a; . deploy/mainnet.env; set +a; node packages/relay/src/golive.ts basescan
   ```
6. **Server.** On a small VM behind Cloudflare (proxied), with only Cloudflare's IPs allowed on 80/443:
   Put the public `deployments/base.json` from step 4 on the VM. Set the runtime role keys and settings from step 2 in the VM's private `.env`. Keep the deployer key on the deployment machine.
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.mainnet.yml up -d --build
   ```
   Compose builds the mainnet web app and starts HTTPS, the relay and the social server.
   On the VM, run the smoke test against the loopback relay. Cloudflare sets the actual visitor’s country on public requests.
   ```bash
   node packages/relay/src/golive.ts smoke --relay http://127.0.0.1:8797
   ```
   Details: docs/MAINNET.md, steps 6 to 8.
7. **Background trades** (your go): set `CLASHY_DESK_LIVE=1` on the server and restart the relay. They are capped at
   $10 a round and $100 a day.
8. **Real-money play** (your go): set `CLASHY_REAL_MONEY=1` in the VM’s `.env` and rerun the Compose command in step 6, then play the first $1 clash with a
   friend from outside the US.
9. **Submit by Dec 12, 23:59 UTC:**
   - post the drafts in [X-POSTS.md](X-POSTS.md) on Dec 10, 11 and 12, each with its still (build in public is 25% of the score);
   - post the demo video on X tagging **@buildonbase**;
   - fill in the form with the X post link and the track (draft: `HACKATHON_SUBMISSION_FORM.md`).
10. **Sign the proof trades** (optional, for real BaseScan links in the film): [docs/MAINNET-RUN.md](MAINNET-RUN.md)
    lists each game's trade, the button you press (**Sign the perp**, then **Sign the close** at the bell), its cost at
    measured gas, and where the BaseScan link lands. Agents never sign on Base.

The repo has been public since Nov 29, and each commit is pushed as it lands (you authorised that on Dec 9).

To get everything back later (it prints what it would send without `CLASHY_SWEEP=1`):

```bash
set -a; . deploy/mainnet.env; set +a; CLASHY_SWEEP=1 node packages/relay/src/golive.ts sweep --roles desk,keeper,relayer,deployer
```

## The deadline

**December 12, 2026, 11:59 PM UTC.** It is not Dec 5. The page's timeline shows "Dec 12: Submit your project", and the FAQ
says the form is due "by 11:59 PM UTC on December 12, 2026". The Official Rules give the Quest Period as Nov 5 to
Dec 12, 2026, with all times in UTC. The "Dec 5" came from stale text on the application form.

## How to submit (only Nick can do these)

1. Post on X with a video demo (a Loom recording is fine) that explains how Clashy works, and tag **@buildonbase**.
2. Fill in the submission form linked from the event page (not linked yet on Nov 27). The entry isn't complete until the form is in. The form must
   say clearly what was built during the season, Nov 5 to Dec 12. HACKATHON_SUBMISSION_FORM.md has the draft.
3. One submission per track. A project can win in one track only.

## The Meme and Community Economies track

- **Prizes:** $61,000 in prizes; 9 launchpad partners add their own on top.
- **Brief (the page's own words):** "Build new ways to organize memes and communities around tokenized equities."
- **What the public page doesn't show:** per-track example ideas or "Show us" guidance, or the judging criteria.
  - The rules say these live in each track's section of the event page. That section doesn't appear in the page's
    HTML. It may sit behind "Apply Now", or a partner support group may have it.
  - The rules say the judges score against the event page's criteria, weighted equally unless the page says
    otherwise.

Why Clashy fits:
- squads are communities with a shared USDC chest;
- the calls board and squad wars organise people around stocks;
- the Stash buys Coinbase's tokenized stocks;
- and now every practice game takes a real trade on Base as you play.

## Rules that touch Clashy

| Rule (Official Rules / FAQ) | Where Clashy stands |
|---|---|
| Built on, or meaningfully integrated with, Base | Base only: Veranta perps, Uniswap v3, Coinbase's B20 stocks, Pyth on Base, USDC |
| "projects that enable trading for US users are not eligible" | US geofence in the relay (strict on mainnet: no country header, no money moves) |
| Testnet entries are fine ("Testnet Submissions will not be judged less favorably") | Core game settlement and desk routing have fork evidence. Mainnet play needs your funded deployer and approval. Base Account sponsorship needs a live wallet receipt. |
| No claim of endorsement by Base, a partner, a token issuer or a listed company | Copy names venues as sources only |
| Comply with securities, derivatives, gaming and prediction-market laws | Practice money in games. The background trades come from Clashy's own desk wallet, not the player's |
| A token launched Aug 5 to Nov 4 is a different category | Clashy has no token |
| §13: manipulating traction disqualifies; no traction thresholds are published | Never loop our own wallets; the e2e and the desk run on the fork only |

## Background trades (built Nov 27)

What you asked for: "we gotta take trades and make sure it takes trades in the back when we play games".

- **What happens:** each game requests a position matching its call and asks the desk to close at the bell. A missing signed price, insufficient budget or unavailable venue can leave a leg unfilled. The result screen shows each transaction.
- **Where each call goes:**
  - a long or short → a **Veranta** (formerly Avantis) perp;
  - a long on a Coinbase stock → the listed perp when open and affordable, otherwise the **B20 stock** through **Uniswap v3** if the remaining budget covers it;
  - a short on a stock → Veranta's perp for it.
- **Not used: Limitless.** Its questions run for hours or days, so none settles with a 30-second round.
- **Games with no direction:** the desk follows the most recent minute of signed prices. A missing price produces a setup reason.
- **Missing venue:** a market with no working venue shows "Setup required" with the reason. Examples: a meme token
  Veranta doesn't list, a closed stock market, no signed price on Base in the last 10 s.
- **On the fork:** Veranta's operator doesn't fill orders on a fork, so the desk sends the operator's own fill call
  itself. That call carries a real signed Pyth price posted on Base seconds earlier (details in
  `packages/relay/src/desk.ts`). On mainnet Veranta's operator fills by itself.
- **Mainnet (Nov 29):**
  - The desk has its own wallet, `CLASHY_DESK_KEY`, funded by the deploy with 0.002 ETH and 50 USDC.
  - It stays off until `CLASHY_DESK_LIVE=1`.
  - It waits for Veranta's own operator to fill each order.
  - It is capped at $10 a round and $100 of stake a UTC day.
  - It refuses, with the reason, when it can't pay.
  - The dry run proves this path on a chain-8453 fork, except the operator's fill (the desk sends it there).

## Squad pot (built Nov 28)

The squad pot is the meme-track mechanic, one line: "Hit your squad's daily clash goal and the pot splits; miss it and a
fifth burns." It is the `ClashySquadPot` contract, built on the squads and the Arena; the squad screen shows it.

- **Tests:** 6 fork tests on real clashes (34/34 in all), and the relay e2e adds a clash to the pot gaslessly.
- **The burn:** USDC has no public burn, so "burn" means sending it to the dead address, out of circulation for good.
- **Mainnet:** it's in the deploy. With it, the eight contracts measure 19.3M gas, about 0.000116 ETH at Base's gas on
  Nov 29 (`golive.ts check`).

## Decisions for you

- **Mainnet background trades**, whose wallet trades:
  - **a Clashy desk wallet (recommended):** players keep practice money and Clashy carries the risk;
  - **the player's own USDC:** this turns every game into real-money trading, which needs the geofence, a terms
    review and far more care.
- **Push, the X post and the video:** yours.
