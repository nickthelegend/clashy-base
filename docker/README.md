# Clashy on Base in Docker

`docker compose up -d` runs the relay (gasless sends, the keeper, the Pyth-on-Base price tape), the social server and
the web build (`app/dist`, from `npx expo export --platform web`). The chain is the local Base fork on the host
(`bash scripts/fork.sh`, then `node packages/relay/src/deploy.ts`) or Base mainnet (`CLASHY_RPC`,
`CLASHY_DEPLOYMENT_NAME=mainnet`, keys in `.env`). `--profile prod` adds Caddy with HTTPS for `CLASHY_DOMAIN`.

Images were not built on the Mac (low disk); the services were run natively for every test.
