# Clashy on Base: demo film plan (Dec 9 2026; not rendered yet)

This replaces the Nov 29 draft (`grokbot/research/films/clashy-base/FILM-DRAFT-TRADES.md`).

**The entry:** Base Stocks Maxxing, Meme track, due **Dec 12 2026, 23:59 UTC**. The entry is a demo film posted on X
tagging @buildonbase, plus the form.

**What's changed since the Nov 29 draft:**
- That draft's meme-race beat showed a refused leg ("Veranta doesn't list…"). Every meme game now opens a real perp on
  its own coin, so the beat now shows the trade.

**Rules this film follows:**
- open on the live product within 15 s;
- the whole story first, then the product on black;
- show the whole app, never a tight card zoom;
- capture live, never a replay;
- voice from local Chatterbox only;
- no caption boxes;
- ≤ 3:00;
- measure every zoom (≤ 1.35×).

**Look and sound:**
- **Look:** the locked clay look, with the indigo mascot.
- **Music:** Clashy's own scored bed, not shared with any other entry.

## When to record

- **Stock beats need US market hours** (14:33–21:00 UTC): Veranta's stock perps are closed outside them, and the app
  says so.
- **Signed prices:**
  - **With Nick's Pyth Pro key:** a price arrives every second.
  - **Without it:** the app uses the signed prices other apps post on Base, which can pause for a minute. Record
    crypto beats when the tape is fresh, which the trade card shows.
- **Fork or mainnet:**
  - **Before the mainnet deploy:** every trade is on a Base mainnet fork, and the film says "on a Base fork" wherever
    the card does.
  - **After Nick signs from [MAINNET-RUN.md](MAINNET-RUN.md):** use real BaseScan links instead.

## Story (0:00–0:40)

| Time | On screen (live) | Voice |
|---|---|---|
| 0:00–0:08 | The Games tab; a thumb taps **Pump or Dump · DOGE** | "This is a game. Up or down on Dogecoin." |
| 0:08–0:18 | Tap UP. Under the game the trade card flips to **TRADE OPEN**, "DOGE/USD perp on Veranta" | "And this is a real trade. The moment I call it, Clashy opens a Dogecoin perp on Base." |
| 0:18–0:28 | Black. Three lines, one at a time: UP → long · DOWN → short · no direction → follows the last minute | "Every game works the same way." |
| 0:28–0:40 | The bell, the result card, the trade card **SETTLED** with its transactions | "At the bell, the game and the trade close together." |

## Product tour (0:40–2:30)

Each beat is a game whose engine is proven in `docs/proof/desk-e2e.json`.

| Time | Game (engine) | What's on screen | Proof |
|---|---|---|---|
| 0:40–1:00 | **Cap King** (race) | Pick the meme that climbs most. The trade card opens a WIF perp | Fork block 65848726 |
| 1:00–1:20 | **Liq Hunt** (knockout) | SHORT at high leverage, with the KO line on the chart | RENDER short, block 65874226 |
| 1:20–1:40 | **Draft Duel** (draft) | Three picks become three perps, the stake split three ways | LINK, NEAR and TAO, block 65854736 |
| 1:40–1:55 | **Tightrope** (range) | No direction, so the leg reads "follows the last minute of signed Pyth prices" | SOL follow, block 65851726 |
| 1:55–2:10 | **Big Tech Royale** (royale, US hours) | Eight seats, hearts and a live AMZN price | Sim pass |
| 2:10–2:30 | **A 1v1 clash** | Both players lock in; the keeper mirrors both calls with real perps; the opponent shows as a Basename | ETH long and short, block 65881371 |

## Close (2:30–2:55)

| Time | On screen | Voice |
|---|---|---|
| 2:30–2:45 | The Games page scrolling: 150 games | "A hundred and fifty games. Thirty-two engines. Every one proven with a real perp on Base." |
| 2:45–2:55 | The landing page, "Not for US users" | "Clashy. Games that trade, on Base." |

## Proof beat (optional, if Nick signs before Dec 12)

Show one BaseScan page from `MAINNET-RUN.md`: the perp's open, then its close.

## Lines the voice must not cross

- **"On Base mainnet" is only for transactions Nick signed.** Everything else is "on a Base fork".
- **The background trade is Clashy's desk.** It isn't the player's money: players play with practice money until real
  play is switched on.
- **No US users.**
