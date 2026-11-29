# The Expo web build, then nginx. NETWORK=fork (default) points the app at the local stack on 127.0.0.1; for Base
# mainnet build it with scripts/build-web.sh NETWORK=mainnet (it checks the domain and the Privy app id) and mount the
# output instead (docker-compose.mainnet.yml).
FROM node:22-slim AS build
WORKDIR /app/app
COPY app/package.json app/pnpm-lock.yaml ./
RUN corepack enable && corepack prepare pnpm@10.29.2 --activate && pnpm install --frozen-lockfile
COPY app ./
ARG EXPO_PUBLIC_CLASHY_RPC=http://127.0.0.1:8762
ARG EXPO_PUBLIC_CLASHY_RELAY=http://127.0.0.1:8797
ARG EXPO_PUBLIC_CLASHY_SOCIAL=http://127.0.0.1:8798
ENV EXPO_PUBLIC_CLASHY_RPC=$EXPO_PUBLIC_CLASHY_RPC EXPO_PUBLIC_CLASHY_RELAY=$EXPO_PUBLIC_CLASHY_RELAY EXPO_PUBLIC_CLASHY_SOCIAL=$EXPO_PUBLIC_CLASHY_SOCIAL \
    EXPO_PUBLIC_CLASHY_NET="Base mainnet fork (local)" EXPO_PUBLIC_CLASHY_DEV_WALLET=1
RUN npx expo export --platform web --output-dir dist

FROM nginx:1.27-alpine
COPY docker/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/app/dist /usr/share/nginx/html
