---
type: Runbook
title: CI workflows
description: The reintroduced lean CI + offsite backups, and what the retired lanes did.
tags: [audience:internal, delivery, testing]
timestamp: 2026-07-27T00:00:00Z
---

# CI workflows

## Current — reintroduced lean, 2026-07-26 (PR #946)

After the 2026-07-25 retirement, CI came back in a **cost-lean, advisory** form.
None of the heavy per-PR jobs that got CI deleted returned (no Docker image build,
no Mongo e2e, no `next build`, no `expo export`, no EAS, no macOS).

| Workflow | When | What |
| --- | --- | --- |
| `ci.yml` | PR → `main` | Path-filtered fast gate mirroring `.githooks/pre-push` (per-workspace typecheck / lint:ci / unit coverage; repo-wide knip / dependency-hygiene / check:links / gitleaks). Single `ci-gate` status check. |
| `pre-deploy-verify.yml` | push → `preview` / `production` | Waits for the Railway deploy, then runs the read-only `scripts/railway-acceptance.sh` smoke. |
| `mongo-r2-backup.yml` | daily | Offsite `mongodump` → Cloudflare R2 — the disaster-recovery layer the retirement removed. |
| `mongo-restore-drill.yml` | weekly | Restores the latest archive into a throwaway Mongo to prove backups are restorable. |
| `.github/actions/setup-node-monorepo` | — | Composite: Node 26 + node_modules/turbo caching. |

Advisory only — branch protection needs GitHub Pro or a public repo, so `ci.yml`
cannot block a merge; the `.githooks/` gates remain load-bearing. A dependency-free
contract test (`scripts/ci-workflows.test.mjs`, wired into `pre-push`) keeps
`ci.yml` lean and its secrets referenced by name. Full detail:
`.github/workflows/README.md`.

⚠️ **Backup secret hygiene (money-path PII).** The Mongo backup + restore-drill
require **dedicated** `MONGO_BACKUP_R2_*` secrets pointed at a **private** bucket,
and `MONGO_BACKUP_URI` must target the **canonical production DB (Railway Mongo
`rs0`)**, not a staging/dev URI and not the parked Atlas rollback copy unless you
are intentionally drilling rollback. Never reuse the app's `R2_BUCKET` /
`R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` — those name the **public**
catalog/media bucket, so an archive written there would leak user PII.

⚠️ **As of 2026-07-26 these Actions are billing-blocked** (GitHub spending-limit /
payment) and do not run until Actions billing is restored.

## Retired lanes (deleted 2026-07-25, recoverable at `e80ee652`)

⚠️ See [GITHUB-ACTIONS-RETIREMENT.md](../../docs/GITHUB-ACTIONS-RETIREMENT.md).
Recorded because restore is an expected future action, not a hypothetical. Some of
these are the ancestors of the reintroduced lanes above.

### What each lane actually did

| Workflow | Role |
| --- | --- |
| `ci.yml` | CI gate only — **never** a staging deploy |
| `build-staging.yml` | CI gate only |
| `codeql.yml` | Static analysis — see [codeql](../testing/codeql.md) |
| `ci-staging.yml` | Ran on pushes to `staging`; published **only** runtime payload changes that did not trip the native-compatibility filter |
| `deploy-app-native-eas.yml` | Reusable lane; verified the exact app CI gate and the remote `preview` environment |
| `app-ota-staging.yml` | Standalone OTA publisher — **intentionally removed**, do not reinstate |
| `release-staging.yml`, `deploy-*-staging.yml` | Legacy GCP Cloud Run rollback, not day-to-day Railway |

Railway auto-deploy on push to `staging` was the actual deploy mechanism, never
Actions. See [deploy-lanes](./deploy-lanes.md).

## The native-compatibility filter

`ci-staging.yml` classified each change: JS-only payloads published over the
air, while native-sensitive changes produced a **build-required handoff**
instead of a broken OTA. Any replacement CI must reproduce that split — see
[ota-vs-native](./ota-vs-native.md).

## Secrets supply

The GitHub **`staging` environment** supplied `EXPO_PUBLIC_FIREBASE_*`. There
was **no separate `dev` GitHub environment** — dev builds reused staging's
values.

## Branch protection

Release gates should target the **`production`** branch. Note this never
actually enforced: the repo is private on the GitHub Free plan, where the
branch-protection API answers *"Upgrade to GitHub Pro"*.
