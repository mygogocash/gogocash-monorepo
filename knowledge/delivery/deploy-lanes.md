---
type: Policy
title: Deploy lanes
description: What actually deploys what. There is no CI.
tags: [audience:internal, delivery]
timestamp: 2026-07-26T00:00:00Z
---

# Deploy lanes

## ⚠️ There is no CI

GitHub Actions was **retired for cost on 2026-07-25**. Every workflow was
deleted; only `dependabot.yml` remains. See
[GITHUB-ACTIONS-RETIREMENT.md](../../docs/GITHUB-ACTIONS-RETIREMENT.md).

The **only** automated checks are versioned git hooks:

| Hook | Runs |
| --- | --- |
| `.githooks/pre-commit` | gitleaks secret scan (blocking) |
| `.githooks/pre-push` | path-filtered typecheck / lint / tests / knip |

Both are bypassable with `--no-verify`. Branch protection was never enforcing —
the repo is private on the GitHub Free plan.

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
