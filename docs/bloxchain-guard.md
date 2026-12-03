# The treasury guard: Preflight on Bloxchain

Preflight is an agent that holds money, so its own key is the riskiest thing it owns. The
treasury guard (R27, PAN-572) means **the agent can't drain its own treasury**:

- **Vendor allowlist.** The agent can only pay listed vendors.
- **Daily cap.** It can pay at most a set amount per UTC day.
- **Timelock.** Every withdrawal, allowlist change and cap change waits out the owner's
  timelock (one day by default).

All three are enforced on-chain. The app-level hourly spend cap in the ledger (R25) sits in
front of them and stays.

## How it works

| Piece | What it is | Who controls it |
| --- | --- | --- |
| Treasury | A Bloxchain `BasicAccount`, cloned from Bloxchain's official factory | Owner (cold key), recovery key |
| `AgentSpendGuard` | Our contract (`contracts/AgentSpendGuard.sol`): vendor allowlist and per-day cap | Only the treasury account |
| Agent key | Hot key on the VPS. Holds one runtime role, `AGENT`, and the broadcaster role | Preflight |

- **Agent payments.** The agent signs a Bloxchain meta-transaction for
  `AgentSpendGuard.pay(vendor)` and broadcasts it to the treasury's `requestAndApproveExecution`.
  The treasury checks that the signer's role may call `pay` on the guard, then forwards the
  value. The guard refuses an unlisted vendor (`VendorNotListed`) or a payment past the day's
  cap (`DailyCapExceeded`). Bloxchain records the refusal as `FAILED`, and no money moves.
- **Everything else the agent tries is refused by the treasury itself**, before anything runs:
  - a plain transfer out;
  - `pay` aimed at any contract other than the guard;
  - `setDailyCap` or `setVendor`.
- **The owner's only paths are timelocked.** A withdrawal or limit change goes through
  `executeWithTimeLock` and can only be approved once the period has passed.
- **The books show it.** `GET /v1/ledger` has a `treasuryGuard` block, read live from the chain
  and cached for a minute. It holds the claim, the cap, today's spend, the remaining
  allowance, the timelock, the treasury balance and explorer links.

## Why Sepolia and not Hedera

We tried Hedera testnet (chain 296) first, as Preflight's money lives there. Bloxchain's
libraries deploy there: the relay simulates `EngineBlox` at about 5.95M gas. But creating an
account (`cloneBlox`, which runs `initialize`) takes about 16.2M gas. Hedera caps a transaction
at 15M: its relay answers `gas field must be less than or equal to 15000000`. Bloxchain also
lists no official deployment on Hedera. So the treasury runs on Sepolia, where Bloxchain's
official factory is already deployed. `AgentSpendGuard` itself is a small Cancun contract that
deploys on Hedera as-is (about 520k gas).

## Run it

- **`pnpm guard local`** runs the whole story on a local anvil chain, with no keys:
  1. Deploys Bloxchain and the guard.
  2. Pays a listed vendor.
  3. Shows an unlisted address and an over-cap payment refused on-chain.
- **`pnpm guard deploy`** does the same on Sepolia through the official factory. It prints a
  transaction link for each payment and refusal, then the four `GUARD_*` lines for the
  service's env. It needs the deploy variables in `env.example`.
- **`pnpm exec vitest run test/bloxGuard.test.ts`** is the anvil test. It covers both
  refusals, a direct transfer, a cap change by the agent, a direct call to the guard, and a
  withdrawal blocked until the timelock passes.

## What it doesn't cover yet

- **Native coin only.** USDC payments over x402 use EIP-3009 signatures from the payer, and
  `BasicAccount` has no ERC-1271 `isValidSignature`. So today the guard governs the
  treasury's native coin, not Preflight's USDC spending on Hedera.
- **Different chain from the books.** The treasury sits on Sepolia, while Preflight's revenue
  and costs settle on Hedera. The `/v1/ledger` block shows the guard as its own section,
  never mixed into the Hedera totals.

## For the ParticleCS submission form

**How we used Bloxchain.** Preflight's treasury is a Bloxchain `BasicAccount` cloned from the
official factory:

- **Agent role.** A `RuntimeRBAC` role (`AGENT`) whose only grant is signing
  request-and-approve for one function on one whitelisted target, our `AgentSpendGuard.pay`.
- **Allowlist.** `GuardController` registers the guard's functions and whitelists the guard as
  their only target.
- **Timelock.** The owner's withdrawals and limit changes go through `executeWithTimeLock`.
- **Meta-transactions.** The agent signs EIP-712 meta-transactions and broadcasts them
  itself.

The guard adds what Bloxchain doesn't have natively: a payee allowlist and a per-day cap.

**Feedback for the Bloxchain team:**

1. **`cloneBlox` needs about 16.2M gas.** That rules out Hedera, with its 15M cap per
   transaction, and any chain with a similar limit. A lighter `initialize`, for example lazy
   definition loading, would open those chains.
2. **No native per-period spend limit or payee allowlist.** Native transfers are not gated,
   and `ATTACHED_PAYMENT_RECIPIENT_SELECTOR` is disabled in `BasicAccount`. Spend limits are
   the first thing an agent treasury needs, so a built-in rate-limit guard would cover most
   agent use cases.
3. **The hook slots are never called.** `setHook` and `getHooks` exist, but nothing in
   `BasicAccount` calls a hook, so they can't enforce a limit.
4. **A failed inner call does not revert the outer transaction.** It is recorded as `FAILED`.
   This is sensible, but easy to miss: `assertInnerSuccess` passes on a receipt with no
   Bloxchain record at all, which is how an out-of-gas config batch first looked like a
   success. Throwing on an empty receipt would catch that.
5. **The SDK's default gas envelope (2M) is too small for multi-action config batches.** Our
   guard batch needed about 2.8M and our role batch about 3.4M. A per-action estimate would
   help.
6. **Grants were easy to get wrong.** Separating sign and execute grants per role, and
   needing a grant on `requestAndApproveExecution` itself, took reading the sanity scripts. A
   worked "agent wallet with one allowed call" example in the docs would save every agent
   team that time.
7. **`AccountBlox` naming.** The talk and older material say `AccountBlox`, but the shipped
   contract is `BasicAccount`, and the changelog renamed the old example to `TestAccount`.
