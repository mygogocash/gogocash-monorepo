---
type: Policy
title: Deploy lanes
description: What actually deploys what, and the lean CI gate that guards it.
tags: [audience:internal, delivery]
timestamp: 2026-07-27T00:00:00Z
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
| `.githooks/pre-commit` | gitleaks secret scan (blocking); `‹‹…››` legal-placeholder scan on staged `apps/` + `packages/` |
| `.githooks/pre-push` | path-filtered typecheck / lint / tests / knip (+ a `.github/**` workflow-contract guard) |

Both are bypassable with `--no-verify`.

⚠️ **As of 2026-07-26 the Actions are billing-blocked** (a GitHub spending-limit /
payment issue): no run starts until Actions billing is restored, so until then the
hooks are still the only gate that actually executes.

## What deploys

| Trigger | Effect |
| --- | --- |
| Push to `preview` | Railway `preview` / staging hosts — auto-deploys api, admin, mobile |
| Push to `production` | Railway **canonical production** (`api` / `app` / `admin.gogocash.co`) |
| EAS Build | Native iOS / Android binaries |

⚠️ **This promote chain is the only API deploy lane for real users.** Cloud Run
is parked rollback — there is no separate GCP Actions lane to restore for
day-to-day ships. See [production-cutover-status](./production-cutover-status.md)
and #974.

**Verify a production API deploy reached the live host** with response headers
(`x-railway-edge`, `x-railway-request-id` on `https://api.gogocash.co`).
`GET /offer/deployment-proof` is **intentionally unavailable** on production
(returns 503) — do not treat that 503 as "deploy failed."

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

If `promote:check` reports NOT PROMOTABLE, someone committed directly onto
`preview` or `production`. Reconcile by landing those commits through `main` —
never force-overwrite a money-path branch.

## Runbooks

[railway-execution-runbook.md](../../docs/railway-execution-runbook.md),
[railway-mongo-replica-set.md](../../docs/railway-mongo-replica-set.md),
[RECOVERY.md](../../docs/RECOVERY.md)
