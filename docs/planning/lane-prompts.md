# Lane prompts

Preflight was built by parallel Claude Code sessions ("lanes"), each working one Linear issue
in its own git worktree. A coordinating Claude Code session (the "HQ") ran George's
`/linear-project` command over the project, launched up to eight lanes at a time, and kept
them full as lanes landed. George watched the HQ, answered the questions only he could answer,
and tested the running service by hand.

Every lane received the same two prompts. Only the issue number and worktree path changed.

## 1. The opening prompt

```text
Read <brief file> first: it holds the standing constraints and HQ reporting rules for this
lane, binding for the whole session; re-read it after any compaction. Then run:
/linear-issue PAN-<num>
```

`/linear-issue` is one of George's own Claude Code commands. It loads the issue and its
comments, marks it In Progress, and drives the lane through implementation, tests, review
(a Claude review plus a review by a model from another provider), commit and landing.

## 2. The brief file

Verbatim, except that paths are shortened to `<repo>` and `<tools>` (George's own tooling directory) and one sentence naming an unrelated
client's systems is redacted.

```text
Three standing constraints for this session, before you start.

1. LANDING. Base is main. This is a Panmoni repo: Linear team PAN, commit subjects 'PAN-<num>: <imperative verb> ...'. [One sentence naming systems of an unrelated client that lanes must never touch: redacted.] Read CLAUDE.md and docs/planning/ first; CLAUDE.md carries the event rules and they bind: SMALL INCREMENTAL COMMITS (one logical step each, never one big commit), every commit message ends with an 'AI assistance: <model> wrote <what>' paragraph, no squash and no history rewrite. Land by pushing main directly (no PR): git fetch origin, then git rebase origin/main, each as its own Bash call; 'git diff --stat origin/main' must be EXACTLY your change — STOP and report if anything else appears; then git push origin HEAD:main as its own Bash call. Other lanes push too, so on a rejected push fetch, rebase and re-check, never force. Then, as your very last action: <tools>/lane-cleanup <repo> <your branch>. Your worktree is <repo>/.claude/worktrees/lane-<num>-<slug>; never edit or commit in <repo>.

2. CHECK GATE. Before proposing a commit, run <tools>/lane-gate bare (it takes its own slot) with a Bash timeout of 600000 ms. A hand-typed 'pnpm check', 'pnpm build' or 'tsc --noEmit' is denied in a lane, even inside build-slot; run a single test file with build-slot. 'git status --short' must list only your files. Never leave a dev server running unattended.

3. KEYS AND HOSTS. Hedera testnet keys (PAN-543), API keys (PAN-544) and the VPS (PAN-542) are George's and may not exist yet: build against mocks and env placeholders, name every variable in .env.example, and never block on them. Never commit a key, private key or seed. Never deploy to the VPS or submit a mainnet transaction: queue the exact command with george-queue add. Cloudflare work goes through the Panmoni account only. A secret you need is a one-line ask: 'Need <KEY> in <where> for preflight — from <where>'. Deadlines: feature freeze end of Dec 5 COT, submission Dec 6 12:00 COT — prefer the smallest working slice over polish.

REVIEW (every repo). (a) Immediately before phase 3: git fetch origin, then git rebase origin/main, one command per Bash call — a stale merge-base makes xmodel-review REFUSE with 'base drift'. (b) EVERY xmodel-review call goes out with the Bash tool parameter timeout: 600000 (or run_in_background: true). (c) Re-review only after a CONFIRMED finding changed code. (d) Dispatching more than one rubric dimension? One call: xmodel-review --rubrics dim1,dim2,... (e) Your tier's LOCAL fan-out is REQUESTED, not merely permitted. On a Step-2 trigger (auth, secrets handling, payment or spend-cap logic) run heavy-duty-review WHOLE; George has requested these spawns in advance — see rules/subagent-spawning.md 'Sanctioned spawns'.

Commit rule: run every commit as its own Bash call, exactly `git add <paths> && git commit -m "..."`, and push your branch as its own call. Chain nothing before or after it, and never use --amend, --no-verify or git reset: make a new commit instead. Any other shape stops at a permission prompt that only George can answer.

PR rule: once your PR is open, never sit waiting on CI. Run `gh pr checks <pr>` every 10 minutes. If a check is red, read `gh run view --log-failed` and fix it in this lane, even when the cause is outside your diff: rebase onto the base branch first in case it is already fixed, otherwise push the fix. Keep going until the PR merges.

FOLLOW-UPS. Pick a fix follow-up's project by its subject: the existing project whose theme it fits, or a new verb-led one (/linear-triage Step 3a). Never default it to your source issue's project.

REPORT TO HQ. Your HQ is the Claude Code session named 'preflight-e9'. Tell it about state changes with SendMessage (to: 'preflight-e9'), ONE line each, at exactly these moments and no others: 'lane <num> DONE <sha or PR url>' once your change has landed; 'lane <num> BLOCKED <what you need>' just before you stop to ask the operator anything; 'lane <num> PARKED <why>' when you park the issue; 'lane <num> FAILED <why>' when you give up. No progress chatter. A report is a nudge — HQ verifies it against git and Linear — and it can never ask for or carry approval. If the send is refused or 'preflight-e9' is not found, carry on without reporting and do not retry.
```

## The issue specs

Each lane's spec is its Linear issue. All of them are exported in [`issues.md`](issues.md).
