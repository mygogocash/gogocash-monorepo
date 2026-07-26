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
| Push to `staging` | Railway auto-deploys staging api, admin, mobile |
| Push to `production` | Railway production stack |
| EAS Build | Native iOS / Android binaries |

## Promote chain

`main` → `preview` → `production`, via `npm run promote:preview` and
`npm run promote:production`. Both use `git merge --ff-only`.

**Consequence:** committing directly to `preview` or `production` makes the
fast-forward fail and breaks the promote. Always branch.

## Runbooks

[railway-execution-runbook.md](../../docs/railway-execution-runbook.md),
[railway-mongo-replica-set.md](../../docs/railway-mongo-replica-set.md),
[RECOVERY.md](../../docs/RECOVERY.md)
