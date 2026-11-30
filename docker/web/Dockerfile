FROM node:22-slim AS build
WORKDIR /app/app
COPY app/package.json app/pnpm-lock.yaml ./
RUN corepack enable && corepack prepare pnpm@10.29.2 --activate && pnpm install --frozen-lockfile
COPY app ./
COPY scripts/build-web.sh scripts/build-web-mainnet.sh /app/scripts/
ARG NETWORK=fork
ARG CLASHY_DOMAIN
ARG CLASHY_PUBLIC_RPC
ARG CLASHY_REAL_MONEY=0
ARG EXPO_PUBLIC_PRIVY_APP_ID
ARG EXPO_PUBLIC_CLASHY_BUILDER_CODE
ARG EXPO_PUBLIC_CDP_PAYMASTER_URL
RUN bash ../scripts/build-web.sh && if [ "$NETWORK" = mainnet ]; then mv dist-mainnet dist; fi

FROM nginx:1.27-alpine
COPY docker/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/app/dist /usr/share/nginx/html
