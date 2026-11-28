# For Nick: Base Stocks Maxxing, Clashy

Checked on the event page and the Official Rules, Nov 27 2026 (base.org/stocksmaxxing, base.org/stocksmaxxing/rules).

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
| Testnet entries are fine ("Testnet Submissions will not be judged less favorably") | Everything is proven on a local fork of Base mainnet; mainnet is BLOCKED on your wallets and your go (docs/MAINNET.md) |
| No claim of endorsement by Base, a partner, a token issuer or a listed company | Copy names venues as sources only |
| Comply with securities, derivatives, gaming and prediction-market laws | Practice money in games. The background trades come from Clashy's own desk wallet, not the player's |
| A token launched Aug 5 to Nov 4 is a different category | Clashy has no token |
| §13: manipulating traction disqualifies; no traction thresholds are published | Never loop our own wallets; the e2e and the desk run on the fork only |

## Background trades (built Nov 27)

What you asked for: "we gotta take trades and make sure it takes trades in the back when we play games".

- **What happens:** every practice game now opens a real position on Base that matches the round's call, sized by the
  stake, and closes it when the round ends. The result screen shows each transaction.
- **Where each call goes:**
  - a long or short → a **Veranta** (formerly Avantis) perp;
  - a long on a Coinbase stock → the **B20 stock**, bought through **Uniswap v3**;
  - a short on a stock → Veranta's perp for it.
- **Not used: Limitless.** Its questions run for hours or days, so none settles with a 30-second round.
- **Games with no direction:** ten of the 32 engines open no position. They are listed in `app/src/games/kit/trade.ts`; the
  trade card says why each one trades nothing.
- **Missing venue:** a market with no working venue shows "Setup required" with the reason. Examples: a meme token
  Veranta doesn't list, a closed stock market, no signed price on Base in the last 10 s.
- **On the fork:** Veranta's operator doesn't fill orders on a fork, so the desk sends the operator's own fill call
  itself. That call carries a real signed Pyth price posted on Base seconds earlier (details in
  `packages/relay/src/desk.ts`). On mainnet Veranta's operator fills by itself.
- **Mainnet:** the desk refuses until it has its own funded wallet (`CLASHY_DESK_KEY`) and your go.

## Squad pot (built Nov 28)

The squad pot is the meme-track mechanic, one line: "Hit your squad's daily clash goal and the pot splits; miss it and a
fifth burns." It is the `ClashySquadPot` contract, built on the squads and the Arena; the squad screen shows it.

- **Tests:** 6 fork tests on real clashes (34/34 in all), and the relay e2e adds a clash to the pot gaslessly.
- **The burn:** USDC has no public burn, so "burn" means sending it to the dead address, out of circulation for good.
- **Mainnet:** the deploy cost measured before it was added doesn't include this contract; `golive.ts check` shows
  the new cost at today's gas.

## Decisions for you

- **Mainnet background trades**, whose wallet trades:
  - **a Clashy desk wallet (recommended):** players keep practice money and Clashy carries the risk;
  - **the player's own USDC:** this turns every game into real-money trading, which needs the geofence, a terms
    review and far more care.
- **Push, the X post and the video:** yours.
