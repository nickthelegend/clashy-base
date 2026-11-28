#!/usr/bin/env bash
# The hosted web build, by network:
#   NETWORK=mainnet bash scripts/build-web.sh   Base mainnet (scripts/build-web-mainnet.sh: refuses without the domain,
#                                               the Privy app id, or with the test wallet) -> app/dist-mainnet
#   NETWORK=fork    bash scripts/build-web.sh   the local Base fork stack (device test wallet)  -> app/dist
# The app reads every contract address from the relay's /info, so a build never carries fork addresses onto mainnet.
set -euo pipefail
case "${NETWORK:-}" in
  mainnet) exec bash "$(dirname "$0")/build-web-mainnet.sh" ;;
  fork)
    cd "$(dirname "$0")/../app"
    EXPO_PUBLIC_CLASHY_RPC="${EXPO_PUBLIC_CLASHY_RPC:-http://127.0.0.1:8762}" \
    EXPO_PUBLIC_CLASHY_RELAY="${EXPO_PUBLIC_CLASHY_RELAY:-http://127.0.0.1:8797}" \
    EXPO_PUBLIC_CLASHY_SOCIAL="${EXPO_PUBLIC_CLASHY_SOCIAL:-http://127.0.0.1:8798}" \
    EXPO_PUBLIC_CLASHY_NET="Base mainnet fork (local)" EXPO_PUBLIC_CLASHY_DEV_WALLET=1 \
      npx expo export --platform web --output-dir dist
    ;;
  *) echo "Set NETWORK=mainnet or NETWORK=fork" >&2; exit 1 ;;
esac
