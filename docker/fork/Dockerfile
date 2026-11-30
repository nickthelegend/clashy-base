# The local Base mainnet fork and its one-shot jobs, in one image: Base's own build of Foundry (base/base-anvil v1.1.0,
# anvil with Base's precompiles such as the B20 stock tokens) plus Node 26 for the deployment script.
#   chain   anvil --base, forking Base mainnet at chain id 31337 (nothing signed here is valid on Base)
#   deploy  forge build, then packages/relay/src/deploy.ts against the chain (writes deployments/fork.json and the fork keys)
FROM node:26-slim
ARG TARGETARCH
ARG BASE_FOUNDRY=v1.1.0
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git && rm -rf /var/lib/apt/lists/* \
 && arch=$([ "$TARGETARCH" = "arm64" ] && echo arm64 || echo amd64) \
 && curl -fsSL "https://github.com/base/base-anvil/releases/download/${BASE_FOUNDRY}/foundry_${BASE_FOUNDRY}_linux_${arch}.tar.gz" | tar -xz -C /usr/local/bin anvil forge cast \
 && anvil --version
ENV FOUNDRY_BASE=true
WORKDIR /app
# Deployment needs viem (the relay's only dependency) and the contracts
COPY packages/relay/package.json packages/relay/pnpm-lock.yaml packages/relay/
RUN npm i -g pnpm@10.29.2 && cd packages/relay && pnpm install --frozen-lockfile --prod
COPY packages/contracts packages/contracts
RUN cd packages/contracts && forge build
COPY packages/relay/src packages/relay/src
COPY scripts/fork.sh scripts/fork.sh
ENV CLASHY_ANVIL_BIN=/usr/local/bin/anvil CLASHY_FORK_HOST=0.0.0.0
EXPOSE 8762
CMD ["bash", "scripts/fork.sh"]
