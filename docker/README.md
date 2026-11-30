# Clashy on Base in Docker

`docker compose up -d --build` runs the whole stack on a fork of Base mainnet. The services start in this order:

1. `chain`: Base's anvil forking Base mainnet.
2. `deploy`: a one-shot job that runs `forge build` and deploys the contracts.
3. `relay`: gasless sends, the keeper, the Pyth-on-Base tape, the trade desk, x402 and Basenames.
4. `social`: profiles, follows and chat.
5. `web`: the Expo web build behind nginx, on :8080.

For an empty fork with historical signed prices, run `CLASHY_REPLAY_FORK=1 docker compose up -d --build` on a fresh stack. The chain starts at Base block 61,376,179. The relay reads original transactions as the fork clock advances. The default launch uses the live Base tape.

Images:
- `docker/fork/Dockerfile`: Base's own Foundry build (`base/base-anvil` v1.1.0) on Node 26. The `chain` and `deploy` services use it.
- `packages/relay/Dockerfile`: the relay.
- `server/Dockerfile`: the social server.
- `docker/web/Dockerfile`: the web build.

Base mainnet, after `golive.ts deploy`:

```bash
docker compose -f docker-compose.yml -f docker-compose.mainnet.yml up -d --build
```

The relay reads `deployments/base.json` and its keys from `.env`, the
web image builds the `NETWORK=mainnet` export, and Caddy serves HTTPS for `CLASHY_DOMAIN`.

Verified Nov 29 2026 on the Mac (Docker 29.1.5):
- every image built;
- `chain`, `deploy` and `seed` ran;
- `relay`, `social` and `web` were healthy;
- the relay e2e, the desk e2e and the Base test passed against the containers (TESTING.md).

Design, failure modes and the scaling path: [docs/SYSTEM-DESIGN.md](../docs/SYSTEM-DESIGN.md).
