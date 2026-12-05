# The treasury guard: Preflight on Bloxchain

Preflight is an agent that holds money, so its own key is the riskiest thing it owns. The
treasury guard (R27, PAN-572) means **the agent can't drain its own treasury**:

- **Vendor allowlist.** The agent can only pay listed vendors.
- **Daily cap.** It can pay at most a set amount per UTC day.
- **Owner or recovery, behind a timelock.** The owner's offline key withdraws and changes
  the allowlist or the cap. Its withdrawals and limit changes wait out the treasury's timelock
  (one day by default). The recovery key can take over ownership, but only after that same
  timelock.

All three are enforced on-chain. The app-level hourly spend cap in the ledger (R25) sits in
front of them and stays.

## How it works

| Piece | What it is | Who controls it |
| --- | --- | --- |
| Treasury | A Bloxchain `BasicAccount`, cloned from Bloxchain's official factory | Owner (cold key), recovery key |
| `AgentSpendGuard` | Our contract (`contracts/AgentSpendGuard.sol`): vendor allowlist and per-day cap | Only the treasury account |
| Agent key | Hot key on the VPS. Holds one runtime role, `AGENT` | Preflight |
| Broadcaster | Submits signed meta-transactions and pays their gas. Defaults to the agent key | Preflight |

- **Agent payments.** The agent signs a Bloxchain meta-transaction for
  `AgentSpendGuard.pay(vendor)` and broadcasts it to the treasury's `requestAndApproveExecution`.
  The treasury checks that the signer's role may call `pay` on the guard, then forwards the
  value. The guard refuses an unlisted vendor (`VendorNotListed`) or a payment past the day's
  cap (`DailyCapExceeded`). Bloxchain records the refusal as `FAILED`, and no money moves.
- **Everything else the agent tries is refused by the treasury itself**, before anything runs:
  - a plain transfer out;
  - `pay` aimed at any contract other than the guard;
  - `setDailyCap` or `setVendor`.
- **The owner's routine paths are timelocked.** A withdrawal or limit change goes through
  `executeWithTimeLock` and can only be approved once the period has passed.
- **The timelock binds the agent, not the owner.** The owner's key can also sign a Bloxchain
  config batch, which takes effect at once. So the owner key stays offline, in a separate
  `.env.guard`. The service refuses to start if `GUARD_OWNER_PRIVATE_KEY` is in its env.
- **Recovery can take over, after the timelock.** Bloxchain's `transferOwnershipRequest` lets
  the recovery key become owner once the timelock passes. Keep it cold and apart from the owner
  key; `pnpm guard deploy` refuses to run if any two of owner, agent and recovery match.
- **The broadcaster can delay, never forge.** It submits what the agent and owner sign. If the
  agent key is stolen and also broadcasts, the thief can hold back owner requests but can
  still pay only listed vendors inside the cap. `GUARD_BROADCASTER_PRIVATE_KEY` splits the two.
- **The books show it.** `GET /v1/ledger` has a `treasuryGuard` block, read live from the chain
  and cached for a minute. It holds the claim, the cap, today's spend, the remaining
  allowance, the timelock, the treasury balance and explorer links.

## Why Sepolia and not Hedera

We tried Hedera testnet (chain 296) first, as Preflight's money lives there. Measured on
Dec 3, 2026, with `@bloxchain/contracts` 2.0.0:

- **The libraries fit.** `eth_estimateGas` on the testnet relay (`https://testnet.hashio.io/api`)
  puts an `EngineBlox` deploy at 5,948,520 gas, and an `AgentSpendGuard` deploy at 522,594.
- **The account does not.** Creating one (`cloneBlox`, which runs `initialize`) used 16.15M gas
  on anvil. The relay refuses any gas limit over 15M, answering
  `gas field must be less than or equal to 15000000`.
- **No official deployment.** Bloxchain's `official-deployed-addresses.json` lists none on Hedera.

So the treasury runs on Sepolia, where Bloxchain's official factory is already deployed.

### Gas on Sepolia

Sepolia's gas repricing (Glamsterdam) makes storage writes several times dearer, so the
anvil numbers don't carry over. Measured on Dec 5, 2026 by simulating the whole
`pnpm guard deploy` flow against Sepolia (`eth_simulateV1`, nothing sent):

| Step | Gas used on Sepolia | Limit we send |
|---|---|---|
| Clone the account | 76.74M (matches other teams' clones on-chain) | 100M |
| Deploy the guard | 3.24M | 8M |
| Guard config batch | 12.46M | 30M |
| Role config batch | 15.00M | 30M |
| `agentPay`, paid / refused | 1.82M / 1.52M | 4M |

The first live run failed here: it sent the clone at the 16.7M cap, `initialize` ran out of
gas, and the factory reverted `OperationFailed` (`0x0364eed2`) in simulation, before any
transaction. `src/guard/bloxchain.ts` now takes the clone limit from Bloxchain's
per-network declaration and switches every other limit to a Sepolia profile.

Some public RPC backends still run Sepolia's clone with old gas prices or cap `eth_call`
gas; they answer `OperationFailed` too. `pnpm guard deploy` says so, and nothing is spent:
retry, or set `GUARD_RPC_URL` to another Sepolia RPC.

## Run it

- **`pnpm guard local`** runs the whole story on a local anvil chain, with no keys:
  1. Deploys Bloxchain and the guard.
  2. Pays a listed vendor.
  3. Shows an unlisted address and an over-cap payment refused on-chain.
- **`pnpm guard deploy`** does the same on Sepolia through the official factory. It prints the
  treasury and guard addresses, then a transaction link for each payment and refusal. It reads
  `.env.guard` only, with the deploy variables named in `env.example`.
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

1. **`cloneBlox` needs about 16.2M gas, and 76.7M on Sepolia since its repricing.** That
   rules out Hedera, with its 15M cap per transaction, and any chain with a similar limit. A
   lighter `initialize`, for example lazy definition loading, would open those chains. On
   Sepolia, an out-of-gas `initialize` surfaces only as the factory's bare `OperationFailed`;
   bubbling the inner revert, or naming out-of-gas, would point at the cause at once.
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
   guard batch (six actions) used about 2.8M gas and our role batch (eight actions) about
   3.4M on anvil, and 12.5M and 15.0M on Sepolia. A per-action estimate, or per-network
   overlays like the factory's, would help.
6. **Grants were easy to get wrong.** Separating sign and execute grants per role, and
   needing a grant on `requestAndApproveExecution` itself, took reading the sanity scripts. A
   worked "agent wallet with one allowed call" example in the docs would save every agent
   team that time.
7. **`AccountBlox` naming.** The talk and older material say `AccountBlox`, but the shipped
   contract is `BasicAccount`, and the changelog renamed the old example to `TestAccount`.
