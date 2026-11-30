#!/usr/bin/env bash
# A local fork of Base mainnet for rehearsals (never mainnet): base-anvil (Foundry's Base build, Base mode on by default), chain id 31337 so nothing
# signed here (USDC permits, forwarder requests) is valid on Base mainnet. Port 8762. A block every second keeps the
# chain clock current, so price windows are checked against real time.
set -euo pipefail
PORT="${CLASHY_FORK_PORT:-8762}"
set -- --chain-id 31337
if [[ "${CLASHY_REPLAY_FORK:-0}" == 1 ]]; then
  # Same real Base block as the Foundry suite, with the timestamp from its header.
  set -- "$@" --fork-block-number 61376179 --timestamp 1795465611
fi
exec "${HOME}/.foundry/bin/base-anvil" --fork-url "${BASE_RPC_URL:-https://mainnet.base.org}" "$@" \
  --port "$PORT" --host 127.0.0.1 --silent --prune-history --block-time 1
