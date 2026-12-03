# Preflight label set

The address check's evidence. Each row cites its source. Every verdict names the
label-set version it used. Versions are frozen: a new listing means a new
version, never an edit.

## v1

| | |
| --- | --- |
| Version | `v1`, built from snapshot `2026-12-03` |
| SHA-256 of `sets/v1/set.csv` | `ad65c2e7fde886ea837cacac0003637c47065508a9678d7beaac1cb743dc270a` |
| Rows | 143: tier 1 = 134, tier 2 = 0, tier 3 = 0, tier 4 = 9, tier 5 = 0 |
| HCS | The service queues the hash for the HCS topic on startup (message type `preflight.label_set`) |

Counts behind the rows (full detail in `sets/v1/manifest.json`):

- **OFAC SDN**, published 2026-12-02. 19,630 records published and 19,630 parsed.
  1,082 digital currency addresses, 0 of them HBAR. 127 distinct EVM-format
  addresses (ETH, USDT, USDC, ETC, ARB, BSC) apply to a Hedera account's EVM alias.
  0 of them belong to a Hedera mainnet account today.
- **UK Sanctions List**, generated 2026-12-02. 6,475 designations. 6 EVM addresses
  were found in free text, 0 of them on Hedera mainnet.
- **Tier 2, named-issuer freezes.** Circle's USDC (`0.0.456858`): 0 freezes and 0 KYC
  revocations paid from Circle's treasury account `0.0.439909`.
- **Tier 4, must-pass.** 9 listed, 9 confirmed on the mirror node.

The Hedera set is small, as the plan expected. Tier 1 rows still matter: a
sanctioned EVM address that later appears as a Hedera alias is blocked at once.

## Tiers and verdicts

| Tier | Evidence | Label | Verdict |
| --- | --- | --- | --- |
| 1 | OFAC SDN and UK Sanctions List EVM addresses | `sanctioned` | block |
| 2 | Freeze or KYC revocation by a named issuer, still in force | `issuer-frozen` | block |
| 3 | Exploit or scam confirmed on chain (not in v1) | `illicit` | block |
| 4 | Owner-attested or protocol infrastructure | `must-pass` | allow |
| 5 | 1–2 hop exposure traced by Preflight (not in v1) | `exposure-1hop`, `exposure-2hop` | warn |

Every flag in an address answer carries its tier, label, category, source, source URL
and the set version (`labels` in the response).

## Must-pass accounts (tier 4)

All on Hedera mainnet. Each was confirmed on the mirror node (exists, not deleted) when
the snapshot was taken.

| Account | Name | Kind | Source |
| --- | --- | --- | --- |
| `0.0.98` | Network Admin Fee Account | system | [Hedera network accounts](https://docs.hedera.com/learn/core-concepts/accounts/network-accounts) |
| `0.0.800` | Staking Rewards Account | system | [Hedera network accounts](https://docs.hedera.com/learn/core-concepts/accounts/network-accounts) |
| `0.0.801` | Node Rewards Account | system | [Hedera network accounts](https://docs.hedera.com/learn/core-concepts/accounts/network-accounts) |
| `0.0.802` | Fee Collection Account | system | [Hedera network accounts](https://docs.hedera.com/learn/core-concepts/accounts/network-accounts) |
| `0.0.439909` | Circle USDC treasury (token `0.0.456858`) | stablecoin issuer | [Circle USDC addresses](https://developers.circle.com/stablecoins/usdc-contract-addresses); the treasury is named in the token's mirror-node record |
| `0.0.1062784` | SaucerSwapV1Factory | DEX | [SaucerSwap deployments](https://docs.saucerswap.finance/developerx/contract-deployments) |
| `0.0.3045981` | SaucerSwapV1RouterV3 | DEX | [SaucerSwap deployments](https://docs.saucerswap.finance/developerx/contract-deployments) |
| `0.0.3946833` | SaucerSwapV2Factory | DEX | [SaucerSwap deployments](https://docs.saucerswap.finance/developerx/contract-deployments) |
| `0.0.3949434` | SaucerSwapV2SwapRouter | DEX | [SaucerSwap deployments](https://docs.saucerswap.finance/developerx/contract-deployments) |

These are mainnet accounts, so they match only when the service runs on `hedera:mainnet`.
On testnet only the tier 1 EVM rows apply. These are also the infrastructure where hop
tracing (tier 5) stops. Preflight's own
mainnet accounts join the list in the version cut after they exist.

## Files

- `curated.json`: the hand-kept inputs, meaning the named issuers (tier 2) and the
  must-pass list (tier 4). Every entry needs a source URL.
- `snapshots/<date>/`: every input of a build, each with its fetch time and SHA-256 in
  `manifest.json`. That covers the OFAC and UK XML, a copy of `curated.json`, and every
  mirror-node answer the build read.
- `sets/<version>/set.csv`: columns `address`, `label`, `category`, `tier`, `source`,
  `source_url`, `source_date`, `onchain_verified`. EVM addresses are lower-case `0x`
  and match on any network. Hedera account IDs carry their network
  (`hedera:mainnet:0.0.98`) because the same `0.0.N` is a different account on each
  network.
- `sets/<version>/manifest.json`: the set's SHA-256, row count, snapshot and counts.
  The service refuses to start on a `set.csv` whose hash differs from it.

## Rebuild and verify

```sh
pnpm labels:build v1 2026-12-03   # offline; exit 0 means it rebuilt to the frozen SHA-256
```

## Cut a new version

```sh
pnpm labels:fetch                 # snapshot today's sources (the only networked step)
pnpm labels:build v2 <snapshot>   # build the new version offline
```

Then set `LABEL_SET_VERSION=v2` (or bump `CURRENT_LABEL_SET` in `src/labels/set.ts`) and
deploy. The new hash is queued for HCS on startup.

Through Dec 9, 2026, the `OFAC daily check` GitHub workflow
(`.github/workflows/ofac-daily.yml`) runs `pnpm labels:check` every day at 08:00 COT. It
compares the live OFAC and UK lists with the current version's snapshot, entry by entry,
and fails on any change that alters a label row: an EVM or HBAR address listed or
delisted, or a changed entry name, program or regime. A failure means: cut a new version.

## What it can't do

- **Tier 2 reads only freezes paid from the issuer's own named accounts.** It can't
  scan every freeze on the network: there were over 40,000 in the eight months to
  Dec 2026, most of them paid by a handful of accounts. A freeze paid by another Circle account would be
  missed.
- **Stay fresh by itself.** The daily check catches new listings; a person cuts the
  version.
- **Tier 3 and tier 5** are not in v1.
