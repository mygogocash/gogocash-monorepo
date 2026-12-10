---
type: Runbook
title: CI workflows
description: Native Depot CI gates, DevSecOps, GHCR image publish, and retired lanes.
tags: [audience:internal, delivery, testing]
timestamp: 2026-11-15T00:00:00Z
---

# CI workflows

## Current — native Depot CI (2026-07-28)

The private monorepo schedules **native Depot CI** only (`.depot/workflows/*`,
project `8jr212srbj`). Active `.github/workflows/*.yml` files are retired under
`.github/workflows/_retired/`. See [docs/depot.md](../../docs/depot.md).

None of the heavy _product_ jobs that got CI deleted returned inside `ci.yml`
(no Mongo e2e, no `next build` / `expo export` / EAS / macOS). Docker image
builds and DevSecOps live in separate lanes so the PR gate stays lean. The
recorded real-MongoDB specs run outside that gate, in
`mongo-recorded-nightly.yml` (nightly and by hand).

| Workflow | When | What |
| --- | --- | --- |
| `ci.yml` | PR → `main`, push → `main` | Path-filtered fast gate on sized Depot runners (`-8` for the app and admin tests). Mirrors `.githooks/pre-push`. Single `ci-gate` status check. The push run attaches evidence to the exact merge SHA used by promotion. When that commit's tree and first parent equal those of the merge commit the pull request's last passing CI run tested, and that run started at most 24 hours before, the push reuses that result: every job but `Detect changed areas` and the cache writer skips, and `CI gate` passes, naming the reused run (#7020 cut 2). Every ci.yml job installs from a clean tree, on a pull request as on a push, so the two runs are the same check. Two jobs are **advisory** and not needs of `ci-gate`: `risk-tier` (suggested labels) and `mutation` (#6454: StrykerJS on the lines a pull request adds to `apps/api/src/{audit,withdraw,point}`, score table in the job summary, reports as an artifact; see [mutation](../testing/mutation.md#in-ci-the-advisory-report)). |
| `devsecops.yml` | PR → `main`, push → deploy branches, weekly | Gitleaks `HEAD` baseline, Semgrep `1.171.0`, exact-policy Trivy vulnerability + misconfiguration scan, and a blocking release-readiness aggregate. On a `preview`/`production` push each scanner reuses a completed, passing run of the same check on the same SHA (the main push) instead of rescanning; hidden-code and provenance always run. On a `main` push, Semgrep alone may reuse the merged pull request's result, only when GitHub's records show the same tree (#7020 cut 4; the five rules are in the workflow's comment); any doubt scans, and Gitleaks, Trivy, hidden code and provenance always run. |
| `docker-cache.yml` | Dockerfile / bake / lockfile on PR + `main` | A pull request validates the image inputs only. A push to `main` scans the commit for hidden code, then `depot/bake-action` bakes the `cache-warm` group → Depot Registry. No pull request bakes: `images.yml` builds in the same Depot project, and any build there can write its cache (#7011 item 3). That guard covers this file's build steps only: the bake authenticates with the `DEPOT_TOKEN` Depot CI injects into every job, not with OIDC, and pull-request jobs hold that token too (#7026 review L1 and O1). |
| `images.yml` | push → `preview` / `production` | Require preview = main or production = preview, then bake immutable candidates → private PostHog web source-map upload → exact-digest Trivy scan → map-free `ghcr.io/mygogocash/*` lane tags. GHCR login uses Depot secret `GHCR_TOKEN` only (PAT with `write:packages`) — `GITHUB_TOKEN` cannot auth to Packages on Depot CI. Production publishes only env-specific frontends; neutral API/backup promotion is held until signed preview provenance exists. **Not advisory:** a fresh Trivy DB each run can go red while DevSecOps is still green on a day-cache hit — see [security-baseline](../practice/security-baseline.md#images-can-go-red-while-devsecops-stays-green). |
| `cloudflare-workers.yml` | push → `preview` / `production` (path-filtered) + manual | Builds and deploys the Cloudflare Workers edge surfaces (`gogocash-admin-preview`/`gogocash-admin` via OpenNext and `gogocash-customer-web-preview`/`gogocash-customer-web` via Expo web export + Worker proxy) with ephemeral `$RUNNER_TEMP` wrangler configs and post-deploy live verification (`worker-deploy-gate.mjs --verify-live`, Access-gated admin `/api/health`, `/signin`, and `/env-manifest.json`). Never runs on PRs. |
| `cloudflare-api-container.yml` | manual (`main` / `preview`) | Builds `apps/api/Dockerfile` (`linux/amd64`, `--no-cache`) on Depot, pushes to `registry.cloudflare.com` using a 15-minute managed-registry JWT, deploys `gogocash-api-preview` (`packages/api-container`) with an ephemeral `$RUNNER_TEMP` config, and verifies live `/__container/status`, runtime-attested `/offer/deployment-proof`, `/health`, `/health/ready`, and `/legal-documents/readiness` at `https://api-cf-preview.gogocash.co`. Never runs on PRs; production remains locked until Phase 4 approval. |
| `postgres-migrate.yml` | push → `preview` / `production` (migration paths) + manual (`main`) | Guarded Neon PostgreSQL 19 migration workflow (`apps/api/src/data-access/postgres/migrations/**`). Preview pushes auto-apply pending migrations; production pushes run a dry-run drift gate that fails closed on pending migrations without mutating production DDL; manual `apply` is `main`-only and requires `confirm_target=<host>/<database>`. |
| `postgres-specs.yml` | nightly 01:00 Asia/Bangkok (`0 18 * * *` UTC, `full`) + manual | Sharded `apps/api` PostgreSQL 19 specs (`npm run test:pg -w gogocash-api`) on `depot-ubuntu-24.04-8`, installing fingerprint-verified PGDG `postgresql-19` on the runner when absent. Not on PRs and not part of `CI gate`. |
| `postgres-backup.yml` | daily 00:00 Asia/Bangkok (`0 17 * * *` UTC) + manual | Offsite encrypted Neon PostgreSQL 19 backup producer on Depot CI (replaces Railway `postgres-backup`). Installs PGDG `postgresql-client-19` and SHA-256-verified `aws-cli 2.22.35`, then runs `scripts/backup/postgres-r2-backup.sh --dump` with dedicated write-scoped R2 credentials. Never triggered on PRs. |
| `postgres-restore-drill.yml` | weekly Monday 05:30 UTC + manual (latest or exact `archive_key`) | Downloads the latest encrypted Neon dump (within 36 hours) or an exact operator-specified `archive_key` (up to 1 year old) from private R2 (read-only R2 + decryption key only; zero live Neon DB access), restores into throwaway loopback PostgreSQL 19 via `scripts/backup/postgres-restore-drill.mjs --drill-offline`, verifies core table row floors, and shreds downloaded PII. |
| `pre-deploy-verify.yml` | push → `preview` / `production` | Waits for exact-SHA Railway deployments across API/admin/app and production `mongo-backup`, probes `/health`, then gates on `/legal-documents/readiness` before running `scripts/railway-acceptance.sh`. ⚠️ **A freshly provisioned preview database has no legal documents.** `/health` is deliberately DB-free, so it stays 200 while the readiness probe 503s through all 20 retries (~5 min) and the gate fails with no code fault — nothing in CI seeds them. Remediate from a Railway shell on `gogocash-api` (`railway ssh` or the dashboard shell; a local `railway run` cannot resolve the private Mongo host) in `apps/api`, with `LEGAL_SEED_TARGET` set to the exact database name in `MONGO_URI` and `LEGAL_SEED_ENVIRONMENT` set to the lane: `npm run seed:legal-documents` for the dry run, then `npm run seed:legal-documents:apply -- --confirm-target="$LEGAL_SEED_TARGET" --confirm-environment="$LEGAL_SEED_ENVIRONMENT"`. The script fails closed without those env vars, and apply refuses without the exact matching confirm values. |
| `mongo-restore-drill.yml` | weekly + exact-key manual | Verify Railway archive digest, restore with oplog replay, and assert collection/schema floors in throwaway Mongo. |
| `mongo-recorded-nightly.yml` | nightly 02:00 Asia/Bangkok (`0 19 * * *` UTC) + manual | `npm run test:mongo -w gogocash-api` with no path arguments, on `depot-ubuntu-24.04-4`. The runner starts its own loopback replica set and reads no secret. A failure writes the suite names to the job summary. Not a pull request or push trigger, and not a need of `CI gate`. |
| `posthog-control-plane.yml` | manual | PostHog plan/apply/re-plan without placing personal keys in Railway. Apply is main-only and gated on `confirm_plan_digest`; Depot CI cannot enforce a reviewer approval, so the `environment:` keys only scope secrets (#2718). |
| `railway-config-drift.yml` | schedule + manual (main) | Read-only Railway config/availability drift. Each service's latest deployment (`meta.serviceManifest`) is compared with the file it deploys from: production with `apps/*/railway.json`, preview with `apps/*/railway.preview.json`, which may sleep only where that file sets `sleepApplication: true`. `gogocash-app-preview` is image-sourced, so its configured and deployed image must be the digest of `ghcr.io/mygogocash/gogocash-app-web:preview`, read by the drift job with its own `packages: read`; an unread digest reports `image:expected:missing`, never in sync. |
| `native-android.yml` | manual | Android `eas build --local` on `depot-ubuntu-24.04-8` (#1131 Phase 3). Uploads the APK/AAB as an artifact — `--local` writes to the sandbox, so without that step the binary dies with the runner. |
| `.github/workflows/native-ios-macos.yml` | manual | **The iOS lane.** `eas build --local` on `depot-macos-26`. The ONLY active file in `.github/workflows` — Depot CI has no macOS sandboxes, so macOS is only available on Depot's GitHub Actions runner product. Burns no private-repo Actions minutes. See [depot](../../docs/depot.md). |
| `native-ios.yml` | manual | **Fallback only.** EAS **cloud** iOS build on `depot-ubuntu-24.04-4` — submits to Expo's fleet rather than compiling locally. Kept as the escape hatch when the macOS lane is broken, but it spends Expo cloud quota (15 builds/month, 45-min timeout on Free). A run here means the primary lane needs fixing. |
| `production-smoke.yml` | twice daily + push → `production` + manual | Live prod uptime + cross-env API-host guard via `scripts/railway-acceptance.sh`. Replaces the retired Actions cron on Depot runners. |
| `staging-smoke.yml` | twice daily + manual | Health + foreign-host guard of the preview environment, which is staging, through its own custom domains (`preview`, `admin-preview`, `api-preview`; since 25 Nov 2026). Optional Involve postback (`INVOLVE_POSTBACK_TEST_TOKEN`). |
| `e2e-preview.yml` | daily + manual (no per-push run since the 2026-11-11 Depot cost cut) | **Advisory, never a gate** (approved 2026-10-22). Customer-app Playwright against `https://preview.gogocash.co`: waits for the `env-manifest.json` release marker when the push rebuilds the app image, refuses a build whose manifest is not the preview build, and runs only the reviewed preview-safe specs. Customer JWT specs skip unless `E2E_PREVIEW_CUSTOMER_USER_ID` + `E2E_PREVIEW_CUSTOMER_TOKEN` are set. See [testing](../testing/index.md). |
| `perf-budgets.yml` | push → `preview` + PR that changes `package-lock.json` or the budgets + manual | Performance budgets (#3359): builds the customer web and the admin with production's flags, measures first-visit JavaScript (`scripts/perf-budgets.mjs`) and fails a number over its budget in `perf-budgets.json`. A preview push builds only the app it changed. Not a release gate. |
| `.depot/actions/setup-node-monorepo` | — | Composite: Node 26.5.1 + node_modules/turbo caching. |

⚠️ **Stacked PRs and Depot cost.** `pull_request` stays scoped to base
`main` on purpose. A PR whose base is another feature branch gets **no** Depot
CI today. Widening those triggers to all bases would give stacked layers CI at
extra Depot cost — that is a **founder decision**, not an agent default. See
[stacked-prs](./stacked-prs.md). Keep `automerge.yml` main-only either way.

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

Third-party actions are pinned to immutable commit SHAs. Gitleaks and Trivy
archives are verified against their official release SHA-256 values
before extraction, while npm-distributed CI CLIs respect the seven-day
release-age policy.

Exact SHAs pushed directly to `main`, `preview`, or `production` are scanned
too. Because Railway still watches deploy branches, that post-push result is
detection rather than a pre-deploy barrier. The safe release path remains a
green PR into `main`, followed by deliberate promotion of the already-scanned
SHA.

⚠️ **Backup ownership and secret hygiene (money-path PII).** Railway's
`mongo-backup` service is the sole scheduled producer (`0 17 * * *` UTC). The
Depot does not produce dumps. The recurring verifier names four
`MONGO_BACKUP_R2_*` values, meant to be read-only, but they are not
workflow-scoped: probe 5 (Draft #7072, 26 Nov 2026) found all four,
`RESTORE_DRILL_DEADMAN_URL` and a Depot secret named `MONGO_BACKUP_URI`
present in a pull request run of a new workflow file (presence only, no value
read), although only retired workflows name `MONGO_BACKUP_URI`. Railway's
backup service holds `MONGO_BACKUP_URI` and the write-capable backup R2 token.
Limiting each Depot secret to the branches its jobs run on is Fronk's step.
Never reuse app `R2_*`.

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
