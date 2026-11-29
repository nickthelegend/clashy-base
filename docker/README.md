# Clashy on Base in Docker

`docker compose up -d --build` runs the whole stack on a fork of Base mainnet. The services start in this order:

1. `chain`: Base's anvil forking Base mainnet.
2. `deploy`: a one-shot job that runs `forge build` and deploys the contracts.
3. `relay`: gasless sends, the keeper, the Pyth-on-Base tape, the trade desk, x402 and Basenames.
4. `seed`: a one-shot job that loads demo players, clashes and posts.
5. `social`: profiles, follows and chat.
6. `web`: the Expo web build behind nginx, on :8080.

Images:
- `docker/fork/Dockerfile`: Base's own Foundry build (`base/base-anvil` v1.1.0) on Node 26. The `chain`, `deploy` and
  `seed` services all use it.
- `packages/relay/Dockerfile`: the relay.
- `server/Dockerfile`: the social server.
- `docker/web/Dockerfile`: the web build.

Base mainnet, after `golive.ts deploy`:

```bash
docker compose -f docker-compose.yml -f docker-compose.mainnet.yml up -d
```

This leaves out the chain, deploy and seed jobs. The relay reads `deployments/base.json` and its keys from `.env`, the
web container serves the `NETWORK=mainnet` build, and Caddy serves HTTPS for `CLASHY_DOMAIN`.

Verified Nov 29 2026 on the Mac (Docker 29.1.5):
- every image built;
- `chain`, `deploy` and `seed` ran;
- `relay`, `social` and `web` were healthy;
- the relay e2e, the desk e2e and the Base test passed against the containers (TESTING.md).

Design, failure modes and the scaling path: [docs/SYSTEM-DESIGN.md](../docs/SYSTEM-DESIGN.md).
