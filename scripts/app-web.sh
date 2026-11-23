#!/usr/bin/env bash
# Expo web against the local Base fork stack: the fork (8762), the relay (8797) and the social server (8798).
# The device test wallet signs (no Privy app on the fork). Run from app/.
set -euo pipefail
export EXPO_PUBLIC_CLASHY_RPC="${EXPO_PUBLIC_CLASHY_RPC:-http://127.0.0.1:8762}"
export EXPO_PUBLIC_CLASHY_RELAY="${EXPO_PUBLIC_CLASHY_RELAY:-http://127.0.0.1:8797}"
export EXPO_PUBLIC_CLASHY_SOCIAL="${EXPO_PUBLIC_CLASHY_SOCIAL:-http://127.0.0.1:8798}"
export EXPO_PUBLIC_CLASHY_NET="${EXPO_PUBLIC_CLASHY_NET:-Base mainnet fork (local)}"
export EXPO_PUBLIC_CLASHY_DEV_WALLET="${EXPO_PUBLIC_CLASHY_DEV_WALLET:-1}"
cd "$(dirname "$0")/../app"
exec npx expo start --web --port "${PORT:-8082}"
