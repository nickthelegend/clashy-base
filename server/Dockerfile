# Clashy social server. Two runtime dependencies: viem (checks sign-in signatures) and the Postgres driver (used only
# when CLASHY_DATABASE_URL is set);
# otherwise SQLite on the /data volume. Node runs the TypeScript directly.
FROM node:24-alpine
WORKDIR /srv
ENV NODE_ENV=production PORT=8798 CLASHY_DATA=/data NODE_NO_WARNINGS=1
COPY server/package.json server/pnpm-lock.yaml ./
RUN corepack enable && corepack prepare pnpm@10.29.2 --activate && pnpm install --frozen-lockfile --prod
COPY server/src ./src
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8798
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8798/health || exit 1
CMD ["node", "src/index.ts"]
