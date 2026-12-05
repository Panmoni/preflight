#!/usr/bin/env bash
# Take Preflight live: the scriptable go-live steps, in dependency order (docs/go-live.md).
#
#   scripts/go-live.sh init            # creates the env files below, every name blank, mode 600
#   scripts/go-live.sh                 # dry run: says what each step would do, changes nothing
#   scripts/go-live.sh status          # runs only the verify checks, prints a ✅/⏳ table
#   scripts/go-live.sh --apply         # runs every step whose check does not pass yet
#   scripts/go-live.sh --apply --step 11      # one step
#   scripts/go-live.sh --apply --from 10      # step 10 onwards
#   scripts/go-live.sh --apply --step 10 --force   # run even though its check passes
#   scripts/go-live.sh accounts --apply       # step 2: the four testnet accounts
#
# Every value lives in one local file, ~/.config/preflight/testnet.env (PREFLIGHT_ENV_FILE
# overrides it), plus mainnet.env beside it for the PREFLIGHT_MAINNET_* and MAINNET_* values.
# Both are mode 600 and never committed; the script sources them as bash, and Kamal reads the
# same environment (.kamal/secrets). Steps that make a value write it there. The script never
# prints a secret value; commands are shown with their variable names. Browser-only steps
# print what to do and, under --apply, stop the run until their check passes.
#
# Each step calls the repo's own commands (kamal, pnpm smoke, pnpm identity:register,
# pnpm directory:register, pnpm guard deploy, pnpm ens:records, pnpm usdc:associate, ...).
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"
SELF="$REPO/scripts/go-live.sh"
ENV_FILE="${PREFLIGHT_ENV_FILE:-$HOME/.config/preflight/testnet.env}"
MAINNET_ENV_FILE="${PREFLIGHT_MAINNET_ENV_FILE:-$(dirname "$ENV_FILE")/mainnet.env}"

MODE=dry      # dry | apply | status | init
FROM=1
ONLY=""
FORCE=0
while [ $# -gt 0 ]; do
  case "$1" in
    init) MODE=init ;;
    status) MODE=status ;;
    --apply) MODE=apply ;;
    --step) ONLY="${2:?--step needs a number}"; shift ;;
    --from) FROM="${2:?--from needs a number}"; shift ;;
    --force) FORCE=1 ;;
    accounts) ONLY=2 ;;
    # Subcommands from the first PAN-592 version of this script.
    --run) MODE=apply ;;
    usdc-associate) ONLY=7 ;;
    deploy) ONLY=10; FORCE=1 ;;
    first-purchase) ONLY=13 ;;
    -h|--help) sed -n '2,22p' "$SELF" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown argument: $1 (see --help)" >&2; exit 2 ;;
  esac
  shift
done

# --- The env files ----------------------------------------------------------------------------
is_mainnet_var() { [[ "$1" =~ ^(PREFLIGHT_MAINNET_|MAINNET_) ]]; }
# Names the deploy reads that env.example (the service and its scripts) does not list.
DEPLOY_VARS="PREFLIGHT_VPS_HOST PREFLIGHT_SSH_USER PREFLIGHT_SSH_PORT PREFLIGHT_HOSTNAME CLOUDFLARE_ORIGIN_CERT_PEM CLOUDFLARE_ORIGIN_KEY_PEM"
MAINNET_VARS="PREFLIGHT_MAINNET_ACCOUNT_ID PREFLIGHT_MAINNET_PRIVATE_KEY PREFLIGHT_MAINNET_HOSTNAME MAINNET_SIGNING_PRIVATE_KEY MAINNET_SIGNING_PUBLIC_KEY MAINNET_BUILDER_ACCOUNT_IDS MAINNET_HCS_TOPIC_ID MAINNET_HCS_OPERATOR_ID MAINNET_HCS_OPERATOR_KEY MAINNET_HCS_SUBMIT_KEY"
# The guard's deploy-only values belong in .env.guard, offline: the service refuses to boot
# with GUARD_OWNER_PRIVATE_KEY set, so they never go in the deploy's env file.
GUARD_ONLY='^GUARD_(OWNER_PRIVATE_KEY|AGENT_PRIVATE_KEY|BROADCASTER_PRIVATE_KEY|RECOVERY_ADDRESS|VENDOR_ADDRESSES|DAILY_CAP_ETH|FUND_ETH|TIMELOCK_SECONDS)$'

testnet_names() {
  { grep -oE '^[A-Z][A-Z0-9_]*=' env.example | tr -d =; printf '%s\n' $DEPLOY_VARS; } \
    | awk '!seen[$0]++' | grep -vE "$GUARD_ONLY" | grep -vE '^(PREFLIGHT_MAINNET_|MAINNET_)'
}
file_names() { grep -oE '^[A-Z_][A-Z0-9_]*=' "$1" | tr -d =; }
mode_of() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }

load_env_file() {
  local f=$1 n
  [ -f "$f" ] || return 0
  [ "$(mode_of "$f")" = 600 ] || echo "warning: $f is not mode 600 (chmod 600 $f)" >&2
  set -a; . "$f"; set +a
  # A blank value means unset, so Kamal and the service keep their defaults.
  for n in $(file_names "$f"); do [ -n "${!n:-}" ] || unset "$n"; done
}

# eset KEY=VALUE ...: writes each value to its env file (mainnet names to mainnet.env),
# replacing the key's line, and exports it for the rest of the run. Never prints a value.
eset() {
  local kv k v f tmp
  for kv in "$@"; do
    k=${kv%%=*}; v=${kv#*=}
    if is_mainnet_var "$k"; then f=$MAINNET_ENV_FILE; else f=$ENV_FILE; fi
    [ -f "$f" ] || { echo "  $f missing: run scripts/go-live.sh init" >&2; return 1; }
    tmp=$(mktemp "$f.XXXXXX")
    grep -v "^$k=" "$f" > "$tmp" || true
    printf '%s=%q\n' "$k" "$v" >> "$tmp"
    chmod 600 "$tmp"; mv "$tmp" "$f"
    export "$k=$v"
  done
}

init_file() {
  local f=$1 n added=0; shift
  install -d -m 700 "$(dirname "$f")"
  [ -f "$f" ] || printf '# Preflight go-live values. Never commit this file. scripts/go-live.sh sources it as\n# bash: quote a value with spaces or newlines, e.g. CLOUDFLARE_ORIGIN_KEY_PEM="-----BEGIN ...".\n' > "$f"
  chmod 600 "$f"
  for n in "$@"; do grep -q "^$n=" "$f" || { echo "$n=" >> "$f"; added=$((added + 1)); }; done
  echo "$f (mode 600): $added name(s) added"
}

if [ "$MODE" = init ]; then
  init_file "$ENV_FILE" $(testnet_names)
  init_file "$MAINNET_ENV_FILE" $MAINNET_VARS
  for f in "$ENV_FILE" "$MAINNET_ENV_FILE"; do
    load_env_file "$f"
    empty=""; for n in $(file_names "$f"); do [ -n "${!n:-}" ] || empty="$empty $n"; done
    echo; echo "Empty in $f:"; echo "${empty# }" | fold -s -w 100 | sed 's/^/  /'
  done
  echo; echo "Most stay empty (the service keeps its defaults). scripts/go-live.sh status names the ones each step needs."
  exit 0
fi

ENV_NOTE=""
[ -f "$ENV_FILE" ] || ENV_NOTE="no $ENV_FILE yet: run scripts/go-live.sh init (step 1)"
load_env_file "$ENV_FILE"
load_env_file "$MAINNET_ENV_FILE"

# The host is tucker. By default ssh and Kamal (net-ssh reads the same SSH config) connect to
# the `tucker` host alias, so its key applies; Kamal passes user and port explicitly, so those
# are read from the alias too.
if [ -z "${PREFLIGHT_VPS_HOST:-}" ]; then
  PREFLIGHT_VPS_HOST=tucker
  : "${PREFLIGHT_SSH_USER:=$(ssh -G tucker 2>/dev/null | awk '$1 == "user" { print $2 }')}"
  : "${PREFLIGHT_SSH_PORT:=$(ssh -G tucker 2>/dev/null | awk '$1 == "port" { print $2 }')}"
fi
: "${PREFLIGHT_HOSTNAME:=preflight.panmoni.com}"
export PREFLIGHT_VPS_HOST PREFLIGHT_SSH_USER PREFLIGHT_SSH_PORT PREFLIGHT_HOSTNAME

# --- Helpers ------------------------------------------------------------------------------
USDC_TESTNET=0.0.429274
USDC_MAINNET=0.0.456858
HBAR402_PAYEE=0.0.9841120
SEPOLIA_RPC_DEFAULT=https://ethereum-sepolia-rpc.publicnode.com
LOG_DIR="${TMPDIR:-/tmp}/preflight-go-live"
mkdir -p "$LOG_DIR"

has() { [ -n "${!1:-}" ]; }
missing() { local v out=""; for v in "$@"; do has "$v" || out="$out $v"; done; echo "${out# }"; }
need() { local m; m=$(missing "$@"); [ -z "$m" ] || { WHY="not set: $m"; return 1; }; }
mirror() { [ "${1:-testnet}" = mainnet ] && echo https://mainnet-public.mirrornode.hedera.com || echo https://testnet.mirrornode.hedera.com; }
http_json() { curl -fsS --max-time 15 "$1" 2>/dev/null; }
account_exists() { http_json "$(mirror "$2")/api/v1/accounts/$1" | jq -e '.account' >/dev/null 2>&1; }
# usdc_state <account> <testnet|mainnet> -> "none" | "<balance in atomic units>"
usdc_state() {
  local usdc; [ "${2:-testnet}" = mainnet ] && usdc=$USDC_MAINNET || usdc=$USDC_TESTNET
  http_json "$(mirror "$2")/api/v1/accounts/$1/tokens?token.id=$usdc" \
    | jq -r 'if (.tokens|length)==0 then "none" else (.tokens[0].balance|tostring) end' 2>/dev/null || echo none
}
usdc_funded() { local s; s=$(usdc_state "$1" "$2"); [[ "$s" =~ ^[0-9]+$ ]] && [ "$s" -gt 0 ]; }
base() { echo "https://${PREFLIGHT_HOSTNAME:?}"; }
# fresh <url>: an edge-cache-busting read. Cloudflare served /v1/ledger and the agent card
# hours stale on Dec 5 (PAN-594), so a check reads past any copy it holds.
fresh() { http_json "$1?fresh=$(date +%s%N)"; }
ledger() { fresh "$(base)/v1/ledger"; }
card() { fresh "$(base)/.well-known/agent-card.json"; }
host_ssh() { ssh -o BatchMode=yes -o ConnectTimeout=8 -p "${PREFLIGHT_SSH_PORT:-22}" "${PREFLIGHT_SSH_USER:-deploy}@${PREFLIGHT_VPS_HOST:-unset}" "$@"; }

# act "<description>" "<command>": prints the command (variable names, never values) and,
# under --apply, runs it.
act() {
  if [ "$MODE" = apply ]; then
    echo "  + $2"
    eval "$2"
  else
    echo "  would run: $2"
    [ -z "$1" ] || echo "             ($1)"
  fi
}
manual() { echo "  MANUAL (browser/dashboard, cannot be scripted): $*"; }

# --- Steps --------------------------------------------------------------------------------
# Each step N has: TITLE[N], ISSUE[N], KIND[N] (script|manual|mixed), BLOCK[N] (1 = later
# steps depend on it), vN (verify: return 0 when done; may set WHY) and rN (run).
declare -A TITLE ISSUE KIND BLOCK

TITLE[1]="Create the env file, install deps";      ISSUE[1]="PAN-543"; KIND[1]=script; BLOCK[1]=1
v1() {
  [ -f "$ENV_FILE" ] || { WHY="$ENV_NOTE"; return 1; }
  [ "$(mode_of "$ENV_FILE")" = 600 ] || { WHY="$ENV_FILE is not mode 600"; return 1; }
  [ -d node_modules ] || { WHY="node_modules missing: pnpm install not run"; return 1; }
}
r1() {
  [ -f "$ENV_FILE" ] || act "the env files, every name blank, mode 600; every value below goes there" '"$SELF" init'
  [ -d node_modules ] || act "the repo's pnpm scripts need it" 'git pull --ff-only origin main && pnpm install --frozen-lockfile'
  return 0
}

TITLE[2]="Create the testnet accounts";             ISSUE[2]="PAN-543 PAN-593"; KIND[2]=mixed; BLOCK[2]=1
S2_VARS="PREFLIGHT_ACCOUNT_ID PREFLIGHT_PRIVATE_KEY SMOKE_PAYER_ACCOUNT_ID SMOKE_PAYER_PRIVATE_KEY DEMO_ACCOUNT_ID DEMO_PRIVATE_KEY HCS_OPERATOR_ID HCS_OPERATOR_KEY ERC8004_OWNER_ACCOUNT_ID ERC8004_OWNER_PRIVATE_KEY"
# The four accounts the agent account makes: id var, key var, HBAR, memo. The ERC-8004 owner
# pays contract gas for the registration, so it gets more.
S2_ROLES="SMOKE_PAYER_ACCOUNT_ID:SMOKE_PAYER_PRIVATE_KEY:10:Preflight smoke buyer
DEMO_ACCOUNT_ID:DEMO_PRIVATE_KEY:10:Preflight demo buyer
HCS_OPERATOR_ID:HCS_OPERATOR_KEY:10:Preflight HCS operator
ERC8004_OWNER_ACCOUNT_ID:ERC8004_OWNER_PRIVATE_KEY:25:Preflight ERC-8004 owner"
v2() {
  need $S2_VARS || return 1
  local a; for a in PREFLIGHT_ACCOUNT_ID SMOKE_PAYER_ACCOUNT_ID DEMO_ACCOUNT_ID HCS_OPERATOR_ID ERC8004_OWNER_ACCOUNT_ID; do
    account_exists "${!a}" testnet || { WHY="$a not found on the testnet mirror node"; return 1; }
  done
}
# create_account <id var> <key var> <hbar> <memo>: the new ID and key go from the script's
# stdout straight into the env file, never to the screen.
create_account() {
  local out
  out=$(pnpm -s accounts:create --hbar "$3" --memo "$4")
  eset "$1=$(jq -er .accountId <<<"$out")" "$2=$(jq -er .privateKey <<<"$out")"
  echo "  $1=${!1}"
}
r2() {
  if ! has PREFLIGHT_ACCOUNT_ID || ! has PREFLIGHT_PRIVATE_KEY; then
    manual "portal.hedera.com: create ONE ECDSA testnet account, the agent (the portal funds it with HBAR); store its ID and DER private key in $ENV_FILE as PREFLIGHT_ACCOUNT_ID and PREFLIGHT_PRIVATE_KEY. Then rerun: \`scripts/go-live.sh accounts --apply\` makes the other four from it."
    return 0
  fi
  local id key hbar memo
  while IFS=: read -r id key hbar memo; do
    if has "$id"; then echo "  $id already set"; continue; fi
    act "$memo: a fresh ECDSA account with $hbar HBAR from PREFLIGHT_ACCOUNT_ID; ID and key go into the env file" \
      "create_account $id $key $hbar '$memo'"
  done <<<"$S2_ROLES"
}

TITLE[3]="Generate the response-signing key";       ISSUE[3]="PAN-543"; KIND[3]=script; BLOCK[3]=1
v3() { need SIGNING_PRIVATE_KEY PREFLIGHT_SIGNING_PUBLIC_KEY; }
r3() {
  act "fresh Ed25519 key, DER hex; the value goes straight into the env file, never to the screen" \
    'k=$(mktemp); openssl genpkey -algorithm ed25519 -out "$k"; eset "SIGNING_PRIVATE_KEY=$(openssl pkey -in "$k" -outform DER | xxd -p -c 256)" "PREFLIGHT_SIGNING_PUBLIC_KEY=$(openssl pkey -in "$k" -pubout -outform DER | xxd -p -c 256)"; shred -u "$k"'
}

TITLE[4]="Store the DeepInfra and Anthropic keys";  ISSUE[4]="PAN-544"; KIND[4]=manual; BLOCK[4]=0
v4() { need DEEPINFRA_API_KEY ANTHROPIC_API_KEY; }
r4() { manual "deepinfra.com > API keys, console.anthropic.com > API keys; store them as DEEPINFRA_API_KEY and ANTHROPIC_API_KEY in $ENV_FILE."; }

TITLE[5]="Create the public HCS topic";             ISSUE[5]="PAN-543 PAN-593"; KIND[5]=script; BLOCK[5]=0
v5() { need HCS_TOPIC_ID || return 1; http_json "$(mirror)/api/v1/topics/$HCS_TOPIC_ID" | jq -e '.topic_id' >/dev/null 2>&1 || { WHY="topic $HCS_TOPIC_ID not on the testnet mirror node"; return 1; }; }
r5() {
  need HCS_OPERATOR_ID HCS_OPERATOR_KEY || { echo "  blocked: $WHY (step 2)"; return 0; }
  act "paid by HCS_OPERATOR_ID; submit key HCS_OPERATOR_KEY, no admin key; stores HCS_TOPIC_ID" \
    't=$(pnpm -s hcs:create-topic); [[ "$t" =~ ^0\.0\.[0-9]+$ ]]; eset "HCS_TOPIC_ID=$t"; echo "  HCS_TOPIC_ID=$t"'
}

TITLE[6]="Set the derived config values";           ISSUE[6]="PAN-591"; KIND[6]=script; BLOCK[6]=1
v6() {
  need BUILDER_ACCOUNT_IDS NTFY_TOPIC || return 1
  local a; for a in SMOKE_PAYER_ACCOUNT_ID DEMO_ACCOUNT_ID; do
    has "$a" && { [[ ",$BUILDER_ACCOUNT_IDS," == *",${!a},"* ]] || { WHY="BUILDER_ACCOUNT_IDS lacks $a"; return 1; }; }
  done; return 0
}
r6() {
  need SMOKE_PAYER_ACCOUNT_ID DEMO_ACCOUNT_ID || { echo "  blocked: $WHY (step 2)"; return 0; }
  act "builder accounts: their payments book as revenue_builder, never outside revenue" \
    'eset "BUILDER_ACCOUNT_IDS=$SMOKE_PAYER_ACCOUNT_ID,$DEMO_ACCOUNT_ID"'
  has NTFY_TOPIC || act "a random ntfy.sh topic; subscribe to it in the ntfy app" \
    'eset "NTFY_TOPIC=preflight-$(openssl rand -hex 12)"'
}

TITLE[7]="Associate testnet USDC (3 accounts)";     ISSUE[7]="PAN-543"; KIND[7]=script; BLOCK[7]=1
S7_PAIRS="PREFLIGHT_ACCOUNT_ID:PREFLIGHT_PRIVATE_KEY SMOKE_PAYER_ACCOUNT_ID:SMOKE_PAYER_PRIVATE_KEY DEMO_ACCOUNT_ID:DEMO_PRIVATE_KEY"
v7() {
  need PREFLIGHT_ACCOUNT_ID SMOKE_PAYER_ACCOUNT_ID DEMO_ACCOUNT_ID || return 1
  local p id; for p in $S7_PAIRS; do
    id=${p%%:*}
    [ "$(usdc_state "${!id}" testnet)" != none ] || { WHY="$id not associated with USDC"; return 1; }
  done
}
r7() {
  local p id key; for p in $S7_PAIRS; do
    id=${p%%:*}; key=${p##*:}
    has "$id" || { echo "  blocked: $id missing (step 2)"; continue; }
    [ "$(usdc_state "${!id}" testnet)" = none ] || { echo "  $id already associated"; continue; }
    act "$id pays the association fee" \
      "HEDERA_NETWORK=hedera:testnet PREFLIGHT_ACCOUNT_ID=\"\$$id\" PREFLIGHT_PRIVATE_KEY=\"\$$key\" pnpm usdc:associate --send"
  done
}

TITLE[8]="Fund agent, smoke and demo with USDC";    ISSUE[8]="PAN-591"; KIND[8]=manual; BLOCK[8]=1
v8() {
  need PREFLIGHT_ACCOUNT_ID SMOKE_PAYER_ACCOUNT_ID DEMO_ACCOUNT_ID || return 1
  local a; for a in PREFLIGHT_ACCOUNT_ID SMOKE_PAYER_ACCOUNT_ID DEMO_ACCOUNT_ID; do
    usdc_funded "${!a}" testnet || { WHY="$a holds no testnet USDC"; return 1; }
  done
}
r8() { manual "faucet.circle.com > Hedera testnet: one request each for PREFLIGHT_ACCOUNT_ID, SMOKE_PAYER_ACCOUNT_ID and DEMO_ACCOUNT_ID (one request per address per 24h)."; }

TITLE[9]="Point DNS at tucker, install nginx block"; ISSUE[9]="PAN-542 PAN-593"; KIND[9]=mixed; BLOCK[9]=1
# tucker's nginx runs in a podman container that mounts this directory (relative to the SSH
# user's home) at /etc/nginx/conf.d, and /etc/letsencrypt read-only.
NGINX_CONF_DIR=repos/server-config/nginx/conf.d
ORIGIN_DIR=/etc/letsencrypt/preflight-origin
v9() {
  need PREFLIGHT_VPS_HOST PREFLIGHT_HOSTNAME CLOUDFLARE_ORIGIN_CERT_PEM CLOUDFLARE_ORIGIN_KEY_PEM || return 1
  host_ssh docker info >/dev/null 2>&1 || { WHY="ssh ${PREFLIGHT_SSH_USER:-?}@$PREFLIGHT_VPS_HOST docker info failed"; return 1; }
  host_ssh "sudo -n test -s $ORIGIN_DIR/cert.pem && sudo -n test -s $ORIGIN_DIR/key.pem" 2>/dev/null || { WHY="origin certificate not installed on the host"; return 1; }
  host_ssh "cat $NGINX_CONF_DIR/preflight.conf" 2>/dev/null | cmp -s - deploy/nginx/preflight.conf || { WHY="host nginx lacks the current deploy/nginx/preflight.conf"; return 1; }
  curl -sI --max-time 10 "https://$PREFLIGHT_HOSTNAME/" 2>/dev/null | grep -qi '^server: cloudflare' || { WHY="$PREFLIGHT_HOSTNAME does not answer through Cloudflare yet"; return 1; }
}
# The PEMs travel over SSH on stdin, never on a command line; the key lands root-only.
install_origin_cert() {
  # A dashboard copy-paste can leave blank lines inside a PEM; nginx refuses those.
  printf '%s\n' "$CLOUDFLARE_ORIGIN_CERT_PEM" | sed '/^[[:space:]]*$/d' | host_ssh "sudo install -d -m 755 $ORIGIN_DIR && sudo tee $ORIGIN_DIR/cert.pem >/dev/null"
  printf '%s\n' "$CLOUDFLARE_ORIGIN_KEY_PEM" | sed '/^[[:space:]]*$/d' | host_ssh "sudo sh -c 'umask 077; cat > $ORIGIN_DIR/key.pem'"
}
# Swaps the block in, keeps the previous one until nginx -t passes, and reloads only then.
install_nginx_conf() {
  host_ssh "cat > $NGINX_CONF_DIR/preflight.conf.new" < deploy/nginx/preflight.conf
  host_ssh "cd $NGINX_CONF_DIR && { [ ! -f preflight.conf ] || cp preflight.conf preflight.conf.bak; } && mv preflight.conf.new preflight.conf && if sudo podman exec nginx nginx -t; then sudo podman exec nginx nginx -s reload; else if [ -f preflight.conf.bak ]; then mv preflight.conf.bak preflight.conf; else rm preflight.conf; fi; echo 'nginx -t failed: previous preflight.conf restored, nginx not reloaded' >&2; exit 1; fi"
}
r9() {
  if ! has CLOUDFLARE_ORIGIN_CERT_PEM || ! has CLOUDFLARE_ORIGIN_KEY_PEM; then
    manual "Cloudflare dashboard, panmoni.com: add proxied A records preflight and preflight-mainnet pointing at $(ssh -G "$PREFLIGHT_VPS_HOST" 2>/dev/null | awk '$1 == "hostname" { print $2 }'); SSL/TLS > Origin Server > Create Certificate for preflight.panmoni.com and preflight-mainnet.panmoni.com; paste both PEMs into $ENV_FILE as CLOUDFLARE_ORIGIN_CERT_PEM=\"...\" and CLOUDFLARE_ORIGIN_KEY_PEM=\"...\" (double quotes keep the newlines). Then rerun this step."
    return 0
  fi
  act "the origin certificate goes under $ORIGIN_DIR, the one certificate path the nginx container mounts" 'install_origin_cert'
  act "copies deploy/nginx/preflight.conf to the host, runs nginx -t, reloads nginx only when it passes" 'install_nginx_conf'
}

TITLE[10]="Deploy the testnet service";             ISSUE[10]="PAN-569"; KIND[10]=script; BLOCK[10]=1
v10() {
  need PREFLIGHT_HOSTNAME || return 1
  http_json "$(base)/health" >/dev/null || { WHY="$(base)/health does not answer 200"; return 1; }
  # Host nginx owns ports 80 and 443; kamal-proxy must publish on loopback only.
  local ports; ports=$(host_ssh 'docker port kamal-proxy' 2>/dev/null) || { WHY="could not read kamal-proxy's ports over ssh"; return 1; }
  ! grep -qv -- '-> 127\.0\.0\.1:' <<<"$ports" || { WHY="kamal-proxy publishes a port beyond 127.0.0.1"; return 1; }
}
r10() {
  if host_ssh 'docker ps --format "{{.Names}}"' 2>/dev/null | grep -q '^kamal-proxy$'; then
    act "kamal-proxy already runs: a normal release" 'kamal deploy'
  else
    act "kamal-proxy publishes on 127.0.0.1:8480 only, so host nginx keeps ports 80 and 443" \
      'kamal proxy boot_config set --publish-host-ip 127.0.0.1 --http-port 8480 --https-port 8443'
    act "first deploy: boots kamal-proxy and the app" 'kamal setup'
  fi
  act "" 'curl -fsS "https://$PREFLIGHT_HOSTNAME/health"; echo'
}

TITLE[11]="Paid smoke call to the live box";        ISSUE[11]="PAN-569 PAN-546"; KIND[11]=script; BLOCK[11]=1
v11() { need PREFLIGHT_HOSTNAME || return 1; ledger | jq -e '[.rows[] | select(.kind=="revenue_builder")] | length > 0' >/dev/null 2>&1 || { WHY="no revenue_builder row in /v1/ledger yet"; return 1; }; }
r11() { act "one paid Quick check from the smoke buyer; prints the HashScan link" 'SMOKE_BASE_URL="https://$PREFLIGHT_HOSTNAME" pnpm smoke'; }

TITLE[12]="Turn on Try a check";                    ISSUE[12]="PAN-591"; KIND[12]=mixed; BLOCK[12]=0
v12() { need PREFLIGHT_HOSTNAME || return 1; http_json "$(base)/v1/try" | jq -e '.enabled == true' >/dev/null 2>&1 || { WHY="/v1/try reports enabled:false"; return 1; }; }
r12() {
  need DEMO_ACCOUNT_ID DEMO_PRIVATE_KEY || { echo "  blocked: $WHY (step 2)"; return 0; }
  act "redeploy so the container gets DEMO_ACCOUNT_ID and DEMO_PRIVATE_KEY" 'kamal deploy'
  act "" 'curl -fsS "https://$PREFLIGHT_HOSTNAME/v1/try"; echo'
  manual "then open https://\$PREFLIGHT_HOSTNAME/books, run one Quick check from Try a check, and confirm the verdict shows a HashScan link."
}

TITLE[13]="First x402 data purchase (hbar402)";     ISSUE[13]="PAN-592 PAN-576"; KIND[13]=script; BLOCK[13]=0
v13() { need PREFLIGHT_HOSTNAME || return 1; ledger | jq -e "[.rows[] | select(.kind==\"cost\" and .counterparty==\"$HBAR402_PAYEE\" and .txId != null)] | length > 0" >/dev/null 2>&1 || { WHY="no hbar402 cost row in /v1/ledger yet"; return 1; }; }
r13() {
  # The testnet service buys hbar402's token snapshot itself on every Standard token check, once
  # its deploy carries PREFLIGHT_PRIVATE_KEY (PAN-592); its boot log shows x402_data_buying.
  act "one Standard token check through Try a check; the service buys the holder data and books a cost row" \
    'curl -fsS -X POST "https://$PREFLIGHT_HOSTNAME/v1/try" -H "content-type: application/json" -d '"'"'{"kind":"token","subject":"'"$USDC_TESTNET"'","tier":"standard"}'"'"'; echo'
  manual "ask the Hedera Discord (#x402 or #developer-general) for other Hedera-settled data sellers, with the post in docs/go-live.md step 13."
}

TITLE[14]="Register ERC-8004 identity (testnet)";   ISSUE[14]="PAN-574"; KIND[14]=script; BLOCK[14]=1
v14() {
  need ERC8004_AGENT_ID PREFLIGHT_HOSTNAME || return 1
  card | jq -e --arg id "$ERC8004_AGENT_ID" '(.identity.erc8004.agentId|tostring) == $id' >/dev/null 2>&1 || { WHY="live agent card does not show agent $ERC8004_AGENT_ID (redeploy)"; return 1; }
}
r14() {
  if ! has ERC8004_AGENT_ID; then
    act "dry run against the live registry and the live card" 'PUBLIC_BASE_URL="https://$PREFLIGHT_HOSTNAME" pnpm identity:register'
    act "submits once, stores the printed agent ID in the env file" \
      'PUBLIC_BASE_URL="https://$PREFLIGHT_HOSTNAME" pnpm identity:register --send | tee "$LOG_DIR/erc8004.log"; ERC8004_AGENT_ID=$(sed -nE "s/^  agentId +([0-9]+).*/\1/p" "$LOG_DIR/erc8004.log" | tail -1); test -n "$ERC8004_AGENT_ID"; eset "ERC8004_AGENT_ID=$ERC8004_AGENT_ID"; export ERC8004_AGENT_ID'
  fi
  act "the card and every response carry the agent ID" 'load_env_file "$ENV_FILE" && kamal deploy'
}

TITLE[15]="List Preflight in the HOL directory";    ISSUE[15]="PAN-574"; KIND[15]=script; BLOCK[15]=0
v15() {
  need ERC8004_OWNER_ACCOUNT_ID ERC8004_OWNER_PRIVATE_KEY PREFLIGHT_HOSTNAME || return 1
  [ ! -f data/hol-register-attempt.json ] || { WHY="data/hol-register-attempt.json exists: check the earlier attempt first"; return 1; }
  PUBLIC_BASE_URL="$(base)" pnpm -s directory:register 2>/dev/null | grep -q '^Already listed:' || { WHY="HOL broker does not list the live card yet"; return 1; }
}
r15() {
  act "dry run: logs in to HOL as the owner, prints the credit quote" 'PUBLIC_BASE_URL="https://$PREFLIGHT_HOSTNAME" pnpm directory:register'
  act "registers and prints the listing link; on a credit shortfall it stops and names the credits to buy at hol.org/registry" \
    'PUBLIC_BASE_URL="https://$PREFLIGHT_HOSTNAME" pnpm directory:register --send'
}

TITLE[16]="Deploy the Bloxchain guard (Sepolia)";   ISSUE[16]="PAN-572"; KIND[16]=script; BLOCK[16]=0
v16() {
  need GUARD_CONTRACT_ADDRESS GUARD_ACCOUNT_ADDRESS PREFLIGHT_HOSTNAME || return 1
  ledger | jq -e '.treasuryGuard != null' >/dev/null 2>&1 || { WHY="live /v1/ledger shows no treasury guard (redeploy)"; return 1; }
}
r16() {
  if ! has GUARD_CONTRACT_ADDRESS; then
    [ -f .env.guard ] || { echo "  blocked: .env.guard missing. Create it as docs/go-live.md step 16 says (fresh keys from \`cast wallet new\`), fund the owner and agent addresses from a Sepolia faucet, then rerun this step."; return 0; }
    act "clones the treasury, deploys the guard, runs one paid and two refused payments; stores the four public GUARD_* values in the env file" \
      'pnpm guard deploy | tee "$LOG_DIR/guard.log"; a=$(grep -oE "^GUARD_ACCOUNT_ADDRESS=0x[0-9a-fA-F]{40}" "$LOG_DIR/guard.log" | tail -1 | cut -d= -f2); g=$(grep -oE "^GUARD_CONTRACT_ADDRESS=0x[0-9a-fA-F]{40}" "$LOG_DIR/guard.log" | tail -1 | cut -d= -f2); test -n "$a"; test -n "$g"; eset "GUARD_RPC_URL='"$SEPOLIA_RPC_DEFAULT"'" GUARD_CHAIN_ID=11155111 "GUARD_ACCOUNT_ADDRESS=$a" "GUARD_CONTRACT_ADDRESS=$g"'
  fi
  act "the deploy carries GUARD_*, so /v1/ledger shows the guard's cap, spend and balance" 'load_env_file "$ENV_FILE" && kamal deploy'
}

TITLE[17]="Register preflight.eth and its records"; ISSUE[17]="PAN-577"; KIND[17]=mixed; BLOCK[17]=0
ens_records_ok() {
  ENS_NAME=preflight.eth PUBLIC_BASE_URL="$(base)" ENS_SEPOLIA_RPC_URL="${ENS_SEPOLIA_RPC_URL:-$SEPOLIA_RPC_DEFAULT}" \
    pnpm -s ens:records --check 2>/dev/null | grep -q 'records on preflight.eth match'
}
v17() {
  need ERC8004_AGENT_ID PREFLIGHT_HOSTNAME || return 1
  ens_records_ok || { WHY="ens:records --check does not pass"; return 1; }
  card | jq -e '[.services[]? | select(.name == "ENS" and .endpoint == "preflight.eth")] | length > 0' >/dev/null 2>&1 \
    || { WHY="live agent card does not list preflight.eth (redeploy)"; return 1; }
}
r17() {
  if ! ens_records_ok; then
    act "prints the four text records to set" 'ENS_NAME=preflight.eth PUBLIC_BASE_URL="https://$PREFLIGHT_HOSTNAME" pnpm ens:records'
    manual "sepolia.app.ens.domains: register preflight (pays Sepolia MockUSDC), Records > Edit, add each printed record. Then rerun this step: it stores ENS_NAME and redeploys."
    return 0
  fi
  has ENS_NAME || act "the records match the card: store the name" 'eset ENS_NAME=preflight.eth'
  act "the card's ENS service and the X-Agent-ENS header carry the name" 'load_env_file "$ENV_FILE" && kamal deploy'
}

TITLE[18]="Publish preflight-agent to npm";         ISSUE[18]="PAN-553"; KIND[18]=script; BLOCK[18]=0
v18() { npm view preflight-agent@0.1.0 version >/dev/null 2>&1 || { WHY="preflight-agent@0.1.0 not on npm"; return 1; }; }
r18() {
  npm whoami >/dev/null 2>&1 || echo "  note: run \`npm login\` first (browser); npm may ask for an OTP"
  act "public and permanent" '(cd packages/preflight-agent && pnpm install --frozen-lockfile --ignore-workspace && npm publish --access public)'
}

TITLE[19]="Create the mainnet account and keys";    ISSUE[19]="PAN-552"; KIND[19]=mixed; BLOCK[19]=1
v19() {
  need PREFLIGHT_MAINNET_ACCOUNT_ID PREFLIGHT_MAINNET_PRIVATE_KEY PREFLIGHT_MAINNET_HOSTNAME MAINNET_SIGNING_PRIVATE_KEY MAINNET_SIGNING_PUBLIC_KEY || return 1
  account_exists "$PREFLIGHT_MAINNET_ACCOUNT_ID" mainnet || { WHY="mainnet account not on the mirror node"; return 1; }
}
r19() {
  has PREFLIGHT_MAINNET_ACCOUNT_ID || manual "create a mainnet account with its own ECDSA key (HashPack or another wallet), send it a few HBAR; store PREFLIGHT_MAINNET_ACCOUNT_ID and PREFLIGHT_MAINNET_PRIVATE_KEY in $MAINNET_ENV_FILE. Set PREFLIGHT_MAINNET_HOSTNAME=preflight-mainnet.panmoni.com there; its proxied DNS record and the origin certificate come from step 9."
  has MAINNET_SIGNING_PRIVATE_KEY || act "mainnet's own Ed25519 response-signing key, straight into the env file" \
    'k=$(mktemp); openssl genpkey -algorithm ed25519 -out "$k"; eset "MAINNET_SIGNING_PRIVATE_KEY=$(openssl pkey -in "$k" -outform DER | xxd -p -c 256)" "MAINNET_SIGNING_PUBLIC_KEY=$(openssl pkey -in "$k" -pubout -outform DER | xxd -p -c 256)"; shred -u "$k"'
}

TITLE[20]="Associate, deploy mainnet, set UAID";    ISSUE[20]="PAN-552"; KIND[20]=script; BLOCK[20]=1
v20() {
  need PREFLIGHT_MAINNET_HOSTNAME HCS14_UAID || return 1
  fresh "https://$PREFLIGHT_MAINNET_HOSTNAME/v1/ledger" | jq -e '.network == "hedera:mainnet"' >/dev/null 2>&1 || { WHY="mainnet /v1/ledger not answering hedera:mainnet"; return 1; }
}
r20() {
  if [ "$(usdc_state "${PREFLIGHT_MAINNET_ACCOUNT_ID:-0.0.0}" mainnet)" = none ]; then
    act "mainnet USDC association, paid in HBAR by the mainnet agent" \
      'HEDERA_NETWORK=hedera:mainnet PREFLIGHT_ACCOUNT_ID="$PREFLIGHT_MAINNET_ACCOUNT_ID" PREFLIGHT_PRIVATE_KEY="$PREFLIGHT_MAINNET_PRIVATE_KEY" pnpm usdc:associate --send'
  fi
  has HCS14_UAID || act "derives the mainnet UAID (no transaction) and stores it" \
    'u=$(pnpm -s identity:uaid | sed -n "s/^HCS14_UAID=//p"); test -n "$u"; eset "HCS14_UAID=$u"; export HCS14_UAID="$u"'
  if http_json "https://${PREFLIGHT_MAINNET_HOSTNAME:-unset}/health" >/dev/null; then
    act "" 'load_env_file "$MAINNET_ENV_FILE" && kamal deploy -d mainnet'
  else
    act "first mainnet deploy, beside testnet" 'kamal setup -d mainnet'
  fi
  act "testnet card picks up HCS14_UAID too" 'load_env_file "$ENV_FILE" && kamal deploy'
}

TITLE[21]="Test alerts, fund the mainnet float";    ISSUE[21]="PAN-552"; KIND[21]=mixed; BLOCK[21]=0
v21() {
  need PREFLIGHT_MAINNET_ACCOUNT_ID || return 1
  usdc_funded "$PREFLIGHT_MAINNET_ACCOUNT_ID" mainnet || { WHY="mainnet agent holds no USDC"; return 1; }
}
r21() {
  act "a test alert; confirm it arrives on your phone before funding" 'curl -fsS -d "go-live test" "https://ntfy.sh/$NTFY_TOPIC" >/dev/null'
  manual "confirm the off-box backup copies preflight_mainnet_data, then send the mainnet agent a small USDC float (above DAILY_FIXED_COST_USD, \$0.50)."
}

TITLE[22]="Pin settle formats, check booked rows";  ISSUE[22]="PAN-584"; KIND[22]=script; BLOCK[22]=0
v22() { WHY="no automatic check: needs the txKey fixtures pinned in test/mirrorNode.test.ts"; return 1; }
r22() {
  act "one paid local smoke per testnet facilitator" 'scripts/capture-settle-formats.sh'
  act "read-only check of the live testnet database" 'kamal app exec --reuse "node dist/scripts/check-booked-payments.js /app/data/preflight.sqlite"'
  has PREFLIGHT_MAINNET_HOSTNAME && act "same for mainnet" 'kamal app exec -d mainnet --reuse "node dist/scripts/check-booked-payments.js /app/data/preflight.sqlite"'
  return 0
}

TITLE[23]="Get outside teams paying";               ISSUE[23]="PAN-558 PAN-567 PAN-548"; KIND[23]=manual; BLOCK[23]=0
v23() { need PREFLIGHT_HOSTNAME || return 1; ledger | jq -e '[.rows[] | select(.kind=="revenue_external") | .counterparty] | unique | length >= 3' >/dev/null 2>&1 || { WHY="fewer than 3 outside payers in /v1/ledger"; return 1; }; }
r23() { manual "post in the Hedera and ETHGlobal Discords and on X (docs/go-live.md step 23); help integrating teams; record each team's OK before naming it in BOOKS_PUBLIC_PAYERS in $ENV_FILE (account=name pairs), then \`scripts/go-live.sh --apply deploy\` so /books shows the name."; }

TITLE[24]="Fill README and submission values";      ISSUE[24]="PAN-578"; KIND[24]=script; BLOCK[24]=0
v24() {
  ! sed -n '/^## Live/,/^## /p' README.md | grep -q '^|.*Pending' || { WHY="README Live table still has Pending rows"; return 1; }
  ! grep -q '⟨PENDING' docs/submission.md || { WHY="docs/submission.md still has ⟨PENDING⟩ values"; return 1; }
}
r24() {
  echo "  Fact sheet (public values only) for README ## Live and docs/submission.md:"
  local v; for v in PREFLIGHT_ACCOUNT_ID PREFLIGHT_MAINNET_ACCOUNT_ID PREFLIGHT_HOSTNAME PREFLIGHT_MAINNET_HOSTNAME HCS_TOPIC_ID ERC8004_AGENT_ID HCS14_UAID GUARD_ACCOUNT_ADDRESS GUARD_CONTRACT_ADDRESS ENS_NAME; do
    printf '    %-30s %s\n' "$v" "${!v:-(not set)}"
  done
  if has PREFLIGHT_HOSTNAME && ledger >/dev/null; then
    ledger | jq -r '"    ledger totals: " + (del(.rows) | {network, totals: (.totals // null)} | tostring)' 2>/dev/null || true
  fi
  echo "  Then replace each Pending / ⟨PENDING⟩ by hand (or hand PAN-578 to a lane)."
}

TITLE[25]="Record the demo video";                  ISSUE[25]="PAN-560"; KIND[25]=manual; BLOCK[25]=0
v25() { WHY="manual: no check"; return 1; }
r25() { manual "screen-record 3:00-3:45 at 720p or more, your own voice, no music (under 2:00 or over 4:00 is auto-rejected); script in docs/go-live.md step 25."; }

TITLE[26]="Submit on the ETHGlobal dashboard";      ISSUE[26]="PAN-590 PAN-545"; KIND[26]=manual; BLOCK[26]=0
v26() { WHY="manual: confirm on the dashboard"; return 1; }
r26() { manual "ethglobal.com dashboard: paste docs/submission.md, prizes Hedera + ENS + ParticleCS/Bloxchain, video, screenshots, repo and site links, judging track; click Submit after every edit; deadline Sun Dec 6 12:00 ET (aim 09:00). Then post on X tagging ETHGlobal."; }

LAST=26

# --- Driver -------------------------------------------------------------------------------
selected() { local n=$1; if [ -n "$ONLY" ]; then [ "$n" = "$ONLY" ]; else [ "$n" -ge "$FROM" ]; fi; }

if [ "$MODE" = status ]; then
  [ -z "$ENV_NOTE" ] || echo "note: $ENV_NOTE"
  printf '%-3s %-2s %-40s %-24s %s\n' "#" "" "Step" "Issue" "Detail"
  for n in $(seq 1 $LAST); do
    selected "$n" || continue
    WHY=""
    if "v$n" 2>/dev/null; then mark="✅"; WHY=""; else mark="⏳"; fi
    printf '%-3s %-2s %-40s %-24s %s\n' "$n" "$mark" "${TITLE[$n]}" "${ISSUE[$n]}" "$WHY"
  done
  exit 0
fi

[ "$MODE" = apply ] && echo "APPLY: steps run for real." || echo "DRY RUN: nothing changes. Add --apply to run."
[ -z "$ENV_NOTE" ] || echo "note: $ENV_NOTE"
for n in $(seq 1 $LAST); do
  selected "$n" || continue
  echo
  echo "== Step $n: ${TITLE[$n]} [${ISSUE[$n]}, ${KIND[$n]}]"
  WHY=""
  if [ "$FORCE" = 0 ] && "v$n" 2>/dev/null; then echo "  ✅ already done, skipping"; continue; fi
  [ -z "$WHY" ] || echo "  ⏳ $WHY"
  "r$n"
  if [ "$MODE" = apply ]; then
    WHY=""
    if "v$n" 2>/dev/null; then
      echo "  ✅ step $n verified"
    elif [ "${BLOCK[$n]}" = 1 ]; then
      echo "  ⏳ step $n not verified yet${WHY:+: $WHY}. Later steps depend on it; finish it, then rerun with --from $n."
      exit 1
    else
      echo "  ⏳ step $n not verified yet${WHY:+: $WHY}; continuing (nothing later depends on it)."
    fi
  fi
done
