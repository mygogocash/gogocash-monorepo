---
type: Runbook
title: CI workflows
description: Native Depot CI gates, DevSecOps, GHCR image publish, and retired lanes.
tags: [audience:internal, delivery, testing]
timestamp: 2026-07-28T00:00:00Z
---

# CI workflows

## Current — native Depot CI (2026-07-28)

The private monorepo schedules **native Depot CI** only (`.depot/workflows/*`,
project `8jr212srbj`). Active `.github/workflows/*.yml` files are retired under
`.github/workflows/_retired/`. See [docs/depot.md](../../docs/depot.md).

None of the heavy _product_ jobs that got CI deleted returned inside `ci.yml`
(no Mongo e2e, no `next build` / `expo export` / EAS / macOS). Docker image
builds and DevSecOps live in separate lanes so the PR gate stays lean.

| Workflow | When | What |
| --- | --- | --- |
| `ci.yml` | PR → `main`, push → `main` | Path-filtered fast gate on sized Depot runners (`-8` for api/app/admin/repo-wide). Mirrors `.githooks/pre-push`. Single `ci-gate` status check. The push run attaches evidence to the exact merge SHA used by promotion. |
| `devsecops.yml` | PR → `main`, push → deploy branches, weekly | Gitleaks `HEAD` baseline, Semgrep `1.171.0`, exact-policy Trivy vulnerability + misconfiguration scan, and a blocking release-readiness aggregate. The `preview` / `production` pushes are kept for the #2785 provenance tripwire, while promotion evidence is read by SHA from the `main` run (#3192). |
| `docker-cache.yml` | path-filtered PR + push → `main` | `depot/bake-action` `cache-warm` group → Depot Registry. PRs run on the Dockerfiles, the admin TypeScript 7 build contract (`apps/admin/next.config.ts`, `apps/admin/package.json`, `apps/admin/tsconfig.json`), `docker-bake.hcl`, root `package.json`, `package-lock.json`, `.npmrc`, every `packages/*/package.json` (a lifecycle script there runs in the admin image's `npm ci`) and the image-compiled packages (`analytics-schema`, `brand-shell`, `contracts`, `i18n`, `tsconfig`). Pushes to `main` also run on every `packages/**` change (#3192). |
| `images.yml` | push → `preview` / `production` | Require preview = main or production = preview, then bake immutable candidates → private PostHog web source-map upload → exact-digest Trivy scan → map-free `ghcr.io/mygogocash/*` lane tags. GHCR login uses Depot secret `GHCR_TOKEN` only (PAT with `write:packages`) — `GITHUB_TOKEN` cannot auth to Packages on Depot CI. Production publishes only env-specific frontends; neutral API/backup promotion is held until signed preview provenance exists. |
| `pre-deploy-verify.yml` | push → `preview` / `production` | Waits for exact-SHA Railway deployments across API/admin/app and production `mongo-backup`, probes `/health`, then gates on `/legal-documents/readiness` before running `scripts/railway-acceptance.sh`. ⚠️ **A freshly provisioned preview database has no legal documents.** `/health` is deliberately DB-free, so it stays 200 while the readiness probe 503s through all 20 retries (~5 min) and the gate fails with no code fault — nothing in CI seeds them. Remediate from a Railway shell on `gogocash-api` (`railway ssh` or the dashboard shell; a local `railway run` cannot resolve the private Mongo host) in `apps/api`, with `LEGAL_SEED_TARGET` set to the exact database name in `MONGO_URI` and `LEGAL_SEED_ENVIRONMENT` set to the lane: `npm run seed:legal-documents` for the dry run, then `npm run seed:legal-documents:apply -- --confirm-target="$LEGAL_SEED_TARGET" --confirm-environment="$LEGAL_SEED_ENVIRONMENT"`. The script fails closed without those env vars, and apply refuses without the exact matching confirm values. |
| `mongo-restore-drill.yml` | weekly + exact-key manual | Verify Railway archive digest, restore with oplog replay (TTL monitor off), assert collection/schema floors in throwaway Mongo, and, only on a dispatch with `g0a_fingerprint=true`, emit the shape-guarded, value-free G0-a `usermycashbacks` fingerprint (summary line + `g0a-fingerprint-<run id>` artifact; [runbook](../../docs/migration/g0a-fingerprint.md)). Only newest-archive runs ping the restore dead-man. |
| `pg-backup-roundtrip.yml` | PR touching `scripts/pg-backup/**` or the workflow + manual | Synthetic Postgres backup proof (#3023): two ephemeral digest-pinned `postgres:18` containers, a synthetic seed with concurrent writes during `pg_dump -Fc`, the producer against fake R2, then `pg-restore-verify.sh` and a manifest compare. Secret-free, no `npm ci`, no artifact. Kept out of `ci.yml` by the lean rule. |
| `pg18-proof.yml` | every PR + manual | Real `postgres:18.6` proof on every PR (A1.11): roles.sql apply, roles:diff, plan CREATE EXTENSION set, pg@8.22.0 smoke. Secret-free, loopback only. Kept out of `ci.yml` by the lean rule. Path-filtered heavy PG18 suites stay in sync-bridge / loader / compare / backup jobs. |
| `pr-body.yml` | PR → `main` (opened, edited, synchronize, reopened) | Lint PR bodies for closing keywords (including negated "does not close #N") and do-not-merge prose; fails on the `do-not-merge` label. Secret-free; reads the event payload only. Use `Refs #N` and draft / `do-not-merge` label. |
| `pg-restore-drill.yml` | manual (main only); no schedule until the first restore-drill PASS is ledgered (#3023 S7) | Restore one Postgres dump (exact key, or the newest at most 36 h old) into a throwaway `postgres:18` container with `--network none`, after a sha256 check, and compare it with the producer's value-free manifest. Read-only `PG_BACKUP_R2_*`; the dead-man pings only on the newest-dump path. |
| `posthog-control-plane.yml` | manual | PostHog plan/apply/re-plan without placing personal keys in Railway. Apply is main-only and gated on `confirm_plan_digest`; Depot CI cannot enforce a reviewer approval, so the `environment:` keys only scope secrets (#2718). |
| `railway-config-drift.yml` | schedule + manual (main) | Read-only Railway config/availability drift. |
| `native-android.yml` | manual | Android `eas build --local` on `depot-ubuntu-24.04-8` (#1131 Phase 3). Uploads the APK/AAB as an artifact — `--local` writes to the sandbox, so without that step the binary dies with the runner. |
| `.github/workflows/native-ios-macos.yml` | manual | **The iOS lane.** `eas build --local` on `depot-macos-26`. The ONLY active file in `.github/workflows` — Depot CI has no macOS sandboxes, so macOS is only available on Depot's GitHub Actions runner product. Burns no private-repo Actions minutes. See [depot](../../docs/depot.md). |
| `native-ios.yml` | manual | **Fallback only.** EAS **cloud** iOS build on `depot-ubuntu-24.04-4` — submits to Expo's fleet rather than compiling locally. Kept as the escape hatch when the macOS lane is broken, but it spends Expo cloud quota (15 builds/month, 45-min timeout on Free). A run here means the primary lane needs fixing. |
| `production-smoke.yml` | twice daily + push → `production` + manual | Live prod uptime + cross-env API-host guard via `scripts/railway-acceptance.sh` + Digital Asset Links fingerprint check on `gogocash.co`, `www`, `app` via `scripts/check-production-assetlinks.mjs` (#2994). Replaces the retired Actions cron on Depot runners. |
| `staging-smoke.yml` | twice daily + manual | Staging custom-domain health + foreign-host guard. Optional Involve postback (`INVOLVE_POSTBACK_TEST_TOKEN`). |
| `preview-playwright.yml` | nightly + manual | Existing Playwright suites (8 app, 5 admin, 9 cross-system) against preview hosts only. Fail-closed until #2785 is closed and keys are rotated; no Depot secrets in this PR. |
| `.depot/actions/setup-node-monorepo` | — | Composite: Node 26.5.1 + node_modules/turbo caching. |

Advisory merge gate on GitHub Free (no branch protection). `.githooks/` remain
load-bearing. Promotion fails closed unless the exact source SHA has successful
`CI gate` and `Release readiness · DevSecOps` checks plus a current independent
GitHub approval covering the final PR head. Contract:
`scripts/ci-workflows.test.mjs`; evidence schema: `docs/release-readiness.md`.

The root `packageManager` and every install surface pin npm `12.0.1`.
`devEngines` temporarily accepts `>=11.17.0 <13` because `actions/setup-node` invokes
the npm bundled with Node 26 before the composite can upgrade it. The composite
then installs and verifies exactly `12.0.1` before `npm ci`; do not tighten
`devEngines` to the exact pin unless setup-node no longer runs npm during
bootstrap. Aggregate gates enumerate each `needs.<job>.result` explicitly:
native Depot does not reliably expand `needs.*.result`, and an empty expansion
can otherwise make a failed workflow look green.

Third-party actions are pinned to immutable commit SHAs. Gitleaks, Trivy, and
sccache archives are verified against their official release SHA-256 values
before extraction, while npm-distributed CI CLIs respect the seven-day
release-age policy.

Exact SHAs pushed directly to `main`, `preview`, or `production` are scanned
too. Because Railway still watches deploy branches, that post-push result is
detection rather than a pre-deploy barrier. The safe release path remains a
green PR into `main`, followed by deliberate promotion of the already-scanned
SHA.

⚠️ **Backup ownership and secret hygiene (money-path PII).** Railway's
`mongo-backup` service is the sole scheduled producer (`0 17 * * *` UTC). The
Depot does not produce dumps. The recurring verifier gets only four
workflow-scoped, read-only `MONGO_BACKUP_R2_*` values. Railway alone holds
`MONGO_BACKUP_URI` and the write-capable backup R2 token. Never reuse app
`R2_*`. Postgres (#3023) follows the same split: the producer is a draft
private Railway cron (`scripts/pg-backup/railway.json`), and Depot
never receives `PG_BACKUP_DATABASE_*`
or the offsite `PG_BACKUP_OFFSITE_R2_*` keys (zero-loss plan §2.3). Depot runs
only the synthetic `pg-backup-roundtrip.yml` and the read-only
`pg-restore-drill.yml` (four `PG_BACKUP_R2_*` values plus
`PG_RESTORE_DRILL_DEADMAN_URL`, none of them wired until #2785 is closed and
keys are rotated). Runbook:
[scripts/pg-backup/README.md](../../scripts/pg-backup/README.md).

⚠️ **Railway image pull.** `images.yml` publishes GHCR tags; Railway still
builds from Dockerfiles until each service Source is flipped — see
[depot-railway-image-cutover.md](../../docs/depot-railway-image-cutover.md).
The PostHog web symbol set matches the served bundle only after Railway pulls
that exact injected app-web image; see
[posthog-web-sourcemaps.md](../../docs/posthog-web-sourcemaps.md).

## Retired lanes (deleted 2026-07-25, recoverable at `e80ee652`)

⚠️ See [GITHUB-ACTIONS-RETIREMENT.md](../../docs/GITHUB-ACTIONS-RETIREMENT.md).

| Workflow                                      | Role                                                                                              |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `ci.yml` (Actions)                            | CI gate only — **never** a staging deploy                                                         |
| `codeql.yml`                                  | Static analysis — replaced by Semgrep in `devsecops.yml`; traps in [codeql](../testing/codeql.md) |
| `app-ota-staging.yml`                         | Standalone OTA publisher — **intentionally removed**                                              |
| `release-staging.yml`, `deploy-*-staging.yml` | Legacy GCP Cloud Run rollback                                                                     |

## The native-compatibility filter

Any OTA replacement CI must reproduce the JS-only vs native-sensitive split —
see [ota-vs-native](./ota-vs-native.md).

## Branch protection

Release gates should target the **`production`** branch. Note this never
actually enforced: the repo is private on the GitHub Free plan, where the
branch-protection API answers _"Upgrade to GitHub Pro"_.
