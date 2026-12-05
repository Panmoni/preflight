#!/usr/bin/env bash
# Creates the four Sepolia keys the Bloxchain treasury guard needs (go-live step 16) and writes
# .env.guard, which `pnpm guard deploy` reads. Prints only addresses, never a private key.
#
#   owner     controls the treasury; can change the allowlist and cap after a timelock
#   agent     the spending key: may pay listed vendors up to the daily cap, nothing else
#   recovery  can recover the treasury; its key goes to ~/.config/preflight/guard-recovery.key
#             (mode 600) for you to move offline, and is NOT written to .env.guard
#   vendor    the one allowlisted payee the on-chain demo pays (a stand-in data seller)
#
# Refuses to overwrite an existing .env.guard. Needs Foundry's cast.
set -euo pipefail
cd "$(dirname "$0")/.."
out=.env.guard
rec=~/.config/preflight/guard-recovery.key
[ ! -e "$out" ] || { echo "$out already exists; not overwriting it" >&2; exit 1; }
command -v cast >/dev/null || { echo "cast not found: install Foundry (foundryup)" >&2; exit 1; }

new() { cast wallet new --json | python3 -c 'import json,sys; w=json.load(sys.stdin)[0]; print(w["address"], w["private_key"])'; }
read -r owner_addr owner_key <<<"$(new)"
read -r agent_addr agent_key <<<"$(new)"
read -r rec_addr rec_key <<<"$(new)"
read -r vendor_addr _ <<<"$(new)"

mkdir -p "$(dirname "$rec")"
( umask 077; printf '%s\n' "$rec_key" >"$rec" )
( umask 077; cat >"$out" <<EOF
GUARD_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com
GUARD_CHAIN_ID=11155111
GUARD_OWNER_PRIVATE_KEY=$owner_key
GUARD_AGENT_PRIVATE_KEY=$agent_key
GUARD_RECOVERY_ADDRESS=$rec_addr
GUARD_VENDOR_ADDRESSES=$vendor_addr
EOF
)
echo "Wrote $out (mode 600) and $rec (mode 600)."
echo
echo "Fund these two from a Sepolia faucet:"
echo "  owner  $owner_addr   about 0.02 Sepolia ETH (deploys the treasury and guard, funds the treasury)"
echo "  agent  $agent_addr   about 0.01 Sepolia ETH (gas for the three demo payments)"
echo
echo "No funds needed:"
echo "  recovery  $rec_addr"
echo "  vendor    $vendor_addr"
