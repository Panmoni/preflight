#!/usr/bin/env bash
# Capture each testnet facilitator's settle transaction string (PAN-582).
#
#   scripts/capture-settle-formats.sh [facilitator-url ...]
#
# Defaults to the two testnet facilitators in env.example. For each one it starts a local
# Preflight on testnet with that facilitator alone, a throwaway database and no HCS or ntfy, runs one paid
# `pnpm smoke` against it, prints the settle lines, and stops the service. Needs the .env
# a testnet `pnpm start` and `pnpm smoke` already need (agent account and signing key,
# SMOKE_PAYER_ACCOUNT_ID and SMOKE_PAYER_PRIVATE_KEY). Each run pays one quick check in
# testnet USDC. Exits 0 only when every facilitator's settle names the payment's own transaction.
set -euo pipefail

cd "$(dirname "$0")/.."
urls=("$@")
[ ${#urls[@]} -gt 0 ] || urls=(https://x402.org/facilitator https://api.testnet.blocky402.com)
port=8499
work=$(mktemp -d)
pid=""
failed=0
# A failed run keeps its service and smoke logs, since each run spends testnet USDC.
cleanup() {
  [ -n "$pid" ] && kill "$pid" 2>/dev/null
  wait 2>/dev/null
  if [ "$failed" = 0 ]; then rm -rf "$work"; else echo "logs kept in $work"; fi
}
trap cleanup EXIT

for i in "${!urls[@]}"; do
  url=${urls[$i]}
  echo "== $url"
  # Another server on the port would answer the probe and take the paid call.
  if curl -fsS -o /dev/null "http://localhost:$port/v1/ledger" 2>/dev/null; then
    echo "port $port is already in use; stop that server first"
    failed=1
    exit 1
  fi
  # Empty HCS and ntfy settings keep this throwaway instance off the public topic and the alert channel.
  HEDERA_NETWORK=hedera:testnet FACILITATOR_URLS=$url PORT=$port DATABASE_PATH="$work/capture-$i.sqlite" \
    HCS_TOPIC_ID= HCS_OPERATOR_ID= HCS_OPERATOR_KEY= HCS_SUBMIT_KEY= NTFY_TOPIC= \
    node --env-file-if-exists=.env --import tsx src/index.ts >"$work/service-$i.log" 2>&1 &
  pid=$!
  for _ in $(seq 60); do
    curl -fsS -o /dev/null "http://localhost:$port/v1/ledger" 2>/dev/null && break
    kill -0 "$pid" 2>/dev/null || break
    sleep 1
  done
  if ! curl -fsS -o /dev/null "http://localhost:$port/v1/ledger" 2>/dev/null; then
    echo "service did not start; its log:"; tail -20 "$work/service-$i.log"
    failed=1
  else
    HEDERA_NETWORK=hedera:testnet SMOKE_BASE_URL=http://localhost:$port pnpm -s smoke >"$work/smoke-$i.log" 2>&1 || true
    grep -E '^(Own transaction|Settled|Settle names own transaction|Settle response|Paid call failed)' "$work/smoke-$i.log" || true
    # A settle naming another transaction fails closed; the service logs the facilitator's string.
    grep -h '"settle_tx_mismatch"' "$work/service-$i.log" || true
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "the service exited during the run, so the paid call may have reached another process"
      failed=1
    elif ! grep -q '^Settle names own transaction: yes' "$work/smoke-$i.log"; then
      echo "smoke log tail:"; tail -20 "$work/smoke-$i.log"
      echo "service log tail:"; tail -20 "$work/service-$i.log"
      failed=1
    fi
  fi
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  pid=""
done
exit $failed
