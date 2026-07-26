---
type: Policy
title: Deploy lanes
description: What actually deploys what, and the lean CI gate that guards it.
tags: [audience:internal, delivery]
timestamp: 2026-07-26T00:00:00Z
---

# Deploy lanes

## CI: lean and advisory (reintroduced 2026-07-26)

GitHub Actions was **retired for cost on 2026-07-25**, then reintroduced in a
cost-lean form on **2026-07-26** (PR #946). See
[GITHUB-ACTIONS-RETIREMENT.md](../../docs/GITHUB-ACTIONS-RETIREMENT.md) for the
retirement record and [ci-workflows](./ci-workflows.md) for what is back. None of
the heavy per-PR jobs that got CI deleted returned.

| Workflow | When | What |
| --- | --- | --- |
| `ci.yml` | PR → `main` | Path-filtered fast gate mirroring `pre-push`. One `ci-gate` status check. No Docker/Mongo/build/EAS. |
| `pre-deploy-verify.yml` | push → `preview` / `production` | Waits for the Railway deploy, then runs the read-only acceptance smoke. |
| `mongo-r2-backup.yml` | daily | Offsite `mongodump` → Cloudflare R2. |
| `mongo-restore-drill.yml` | weekly | Proves the backups restore. |

**Advisory only** — branch protection needs GitHub Pro or a public repo, so
`ci.yml` shows red but cannot block a merge. The versioned git hooks remain
load-bearing:

| Hook | Runs |
| --- | --- |
| `.githooks/pre-commit` | gitleaks secret scan (blocking) |
| `.githooks/pre-push` | path-filtered typecheck / lint / tests / knip (+ a `.github/**` workflow-contract guard) |

Both are bypassable with `--no-verify`.

⚠️ **As of 2026-07-26 the Actions are billing-blocked** (a GitHub spending-limit /
payment issue): no run starts until Actions billing is restored, so until then the
hooks are still the only gate that actually executes.

## What deploys

| Trigger | Effect |
| --- | --- |
| Push to `preview` | Railway `preview` env — auto-deploys api, admin, mobile |
| Push to `production` | Railway production stack |
| EAS Build | Native iOS / Android binaries |

⚠️ **There is no `staging` branch.** `staging` names a hostname family
(`api-staging.gogocash.co` and friends) and a Railway *environment*, not a git
ref. The branch that feeds those hosts is `preview` — verified against
`git ls-remote --heads origin`, which returns exactly `main`, `preview`, and
`production`.

## Promote chain

`main` → `preview` → `production`, via `npm run promote:preview` and
`npm run promote:production`. Both use `git merge --ff-only`.

**Consequence:** committing directly to `preview` or `production` makes the
fast-forward fail and breaks the promote. Always branch.

`npm run promote:check` reports both lanes read-only — no fetch of your time,
no merge, no push. Neither promote script ever pushes: they fast-forward the
local branch and print the `git push` for you to run deliberately.

⚠️ **The `preview` → `production` lane is broken right now.** `production`
carries commits that never went through `main`, so it is not an ancestor of
`preview` and the fast-forward is refused. Run `npm run promote:check` for the
current counts. Fixing it means landing those commits back through `main` —
not overwriting `production`.

## Runbooks

[railway-execution-runbook.md](../../docs/railway-execution-runbook.md),
[railway-mongo-replica-set.md](../../docs/railway-mongo-replica-set.md),
[RECOVERY.md](../../docs/RECOVERY.md)
