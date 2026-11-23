# Clashy's relay on Base: Node 26 runs the TypeScript directly; the only dependency is viem.
FROM node:26-slim
WORKDIR /app/packages/relay
COPY packages/relay/package.json packages/relay/pnpm-lock.yaml ./
RUN corepack enable && pnpm install --frozen-lockfile --prod
COPY packages/relay/src ./src
ENV CLASHY_RELAY_PORT=8797
EXPOSE 8797
CMD ["node", "src/index.ts"]
