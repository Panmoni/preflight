#!/usr/bin/env bash
# Compile contracts/AgentSpendGuard.sol into contracts/AgentSpendGuard.json (abi + bytecode),
# which the app and tests load. The JSON is committed, so only a change to the contract needs
# Foundry (forge). Cancun target: Hedera's EVM and every Bloxchain network support it.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
forge build --root "$root" --contracts contracts --out "$out" --cache-path "$out/cache" \
  --use 0.8.35 --evm-version cancun --optimize --optimizer-runs 200 --skip test --skip script >/dev/null
node -e '
const a = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
const out = { contractName: "AgentSpendGuard", solc: "0.8.35", evmVersion: "cancun", abi: a.abi, bytecode: a.bytecode.object };
require("fs").writeFileSync(process.argv[2], JSON.stringify(out, null, 2) + "\n");
' "$out/AgentSpendGuard.sol/AgentSpendGuard.json" "$root/contracts/AgentSpendGuard.json"
echo "wrote contracts/AgentSpendGuard.json"
