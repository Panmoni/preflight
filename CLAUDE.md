# Preflight — standing rules for every session

Preflight is the ETHGlobal Agentic Markets hackathon build: a self-funding x402 risk-check agent
on Hedera. Plan and requirements: `docs/planning/Preflight — Plan & Requirements.md`.
Linear: Panmoni workspace, team `PAN`, project "Ship Preflight for ETHGlobal Agentic Markets".

## Event rules (bind every commit)

- **Deadlines.** Feature freeze end of Fri Dec 5 (COT). Submission closes Sun Dec 6 12:00 COT.
- **Small incremental commits.** One logical step per commit. Never one large commit at the end;
  the judges read the git history.
- **Every commit message notes the AI assistance**, as a final paragraph, for example:
  `AI assistance: Claude Opus 5.5 wrote the x402 middleware and its tests.`
  PAN-570 builds `AI_USAGE.md` from these lines, so name the model and what it wrote.
- **No squash.** Merge PRs with `--merge`; never rewrite history.

## Secrets and infrastructure

- Hedera testnet keys (PAN-543) and the VPS (PAN-542) are George's and may not exist yet. Build
  against mocks and env placeholders (`.env.example` names every variable). Never block on them.
- Never commit a key, private key or seed. Read config from env only.

## Research already done

- PAN-547 (x402 data sellers) and PAN-566 (partner prizes: ENS + ParticleCS) carry research
  comments in Linear. Read them before touching x402 buying, ENS or treasury-guard code.
