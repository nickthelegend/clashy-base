#!/usr/bin/env bash
# The web app for Base mainnet (docs/MAINNET.md, step 7). Refuses to build without the settings it needs, and never with
# the device test wallet. Real-money screens stay closed unless CLASHY_REAL_MONEY=1 (Nick's go).
#   set -a; . deploy/mainnet.env; set +a; bash scripts/build-web-mainnet.sh     -> app/dist-mainnet
set -euo pipefail
: "${CLASHY_DOMAIN:?Setup required: CLASHY_DOMAIN (the site, e.g. play.clashy.fun)}"
: "${EXPO_PUBLIC_PRIVY_APP_ID:?Setup required: EXPO_PUBLIC_PRIVY_APP_ID (Privy dashboard; allowed origin https://$CLASHY_DOMAIN)}"
if [ "${EXPO_PUBLIC_CLASHY_DEV_WALLET:-}" = "1" ]; then echo "Refusing: EXPO_PUBLIC_CLASHY_DEV_WALLET=1 is the fork's test wallet" >&2; exit 1; fi
REAL=0
if [ "${CLASHY_REAL_MONEY:-0}" = "1" ]; then REAL=1; echo "Real-money screens ON (CLASHY_REAL_MONEY=1)"; else echo "Real-money screens off (set CLASHY_REAL_MONEY=1 with Nick's go)"; fi
cd "$(dirname "$0")/../app"
EXPO_PUBLIC_CLASHY_RPC="${CLASHY_PUBLIC_RPC:-https://mainnet.base.org}" \
EXPO_PUBLIC_CLASHY_CHAIN_ID=8453 \
EXPO_PUBLIC_CLASHY_NET=Base \
EXPO_PUBLIC_CLASHY_RELAY="https://${CLASHY_DOMAIN}/relay" \
EXPO_PUBLIC_CLASHY_SOCIAL="https://${CLASHY_DOMAIN}/social" \
EXPO_PUBLIC_CLASHY_REAL_MONEY="$REAL" \
  npx expo export --platform web --output-dir dist-mainnet
echo "Built app/dist-mainnet for https://${CLASHY_DOMAIN} (serve it with CLASHY_WEB_DIST=./app/dist-mainnet)"
