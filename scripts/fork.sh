#!/usr/bin/env bash
# A local fork of Base mainnet for rehearsals (never mainnet): base-anvil (Foundry's Base build, Base mode on by default), chain id 31337 so nothing
# signed here (USDC permits, forwarder requests) is valid on Base mainnet. Port 8762. A block every second keeps the
# chain clock current, so price windows are checked against real time.
set -euo pipefail
export FOUNDRY_BASE=true
anvil_bin="${CLASHY_ANVIL_BIN:-${HOME}/.foundry/bin/base-anvil}"
args=(--fork-url "${BASE_RPC_URL:-https://mainnet.base.org}" --chain-id 31337)
# The base-anvil wrapper adds --base itself; the versioned binary needs the flag.
if [[ "$(basename "$anvil_bin")" != base-anvil ]]; then args=(--base "${args[@]}"); fi
if [[ "${CLASHY_REPLAY_FORK:-0}" == 1 ]]; then
  args+=(--fork-block-number "${CLASHY_FORK_BLOCK:-61376179}" --timestamp "${CLASHY_FORK_TIMESTAMP:-1795465611}")
fi
# CLASHY_FORK_BLOCK_TIME=0 mines only on each transaction (anvil rejects --block-time 0), so a pinned fork's clock
# stays where the test warps it.
block_time="${CLASHY_FORK_BLOCK_TIME:-1}"
if [[ "$block_time" != 0 ]]; then args+=(--block-time "$block_time"); fi
exec "$anvil_bin" "${args[@]}" \
  --port "${CLASHY_FORK_PORT:-8762}" --host "${CLASHY_FORK_HOST:-127.0.0.1}" --silent --prune-history "$@"
