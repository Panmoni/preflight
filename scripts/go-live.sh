#!/usr/bin/env bash
# George's go-live steps (docs/go-live.md). Prints what it would do unless given --run.
#
#   scripts/go-live.sh usdc-associate [--run]   # associate the testnet agent with USDC
#   scripts/go-live.sh deploy [--run]           # redeploy the testnet service
#   scripts/go-live.sh first-purchase [--run]   # one Standard token check, then the cost row
#
# Secrets come from Infisical `prod`; nothing secret is passed on the command line.
set -euo pipefail

step="${1:-}"
run=false
[[ "${2:-}" == "--run" ]] && run=true

do_or_print() {
  if $run; then "$@"; else printf 'would run:'; printf ' %q' "$@"; printf '\n'; fi
}

case "$step" in
  usdc-associate)
    # The dry run reads the mirror node only; --send submits the association.
    infisical run --env=prod -- pnpm usdc:associate
    do_or_print infisical run --env=prod -- sh -c 'HEDERA_NETWORK=hedera:testnet pnpm usdc:associate --send'
    ;;
  deploy)
    do_or_print infisical run --env=prod -- kamal deploy
    ;;
  first-purchase)
    host="$(infisical run --env=prod -- printenv PREFLIGHT_HOSTNAME)"
    base="https://${host}"
    do_or_print curl -sS -X POST "${base}/v1/try" -H 'content-type: application/json' \
      -d '{"kind":"token","subject":"0.0.429274","tier":"standard"}'
    if $run; then
      echo
      # The buy's cost row: purpose "x402 data for the token check: hbar402:token-snapshot".
      curl -sS "${base}/v1/ledger" | grep -o '"[^"]*hbar402:token-snapshot[^}]*' | head -3 \
        || { echo "No hbar402 cost row yet: check the service log for paid_holders_failed." >&2; exit 1; }
    fi
    ;;
  *)
    sed -n '2,8p' "$0"
    exit 2
    ;;
esac
