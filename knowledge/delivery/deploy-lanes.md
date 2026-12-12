---
type: Policy
title: Deploy lanes
description: What actually deploys what, and the Depot CI gate that guards it. Automerge refuses founder-locked paths.
tags: [audience:internal, delivery]
timestamp: 2026-12-12T00:00:00Z
---

# Deploy lanes

## CI: native Depot CI (private repo)

GitHub Actions was **retired for cost on 2026-07-25**, reintroduced lean on
Depot runners, then cut over to **native Depot CI** so the private repo does not
burn Actions minutes. Canonical workflows live in `.depot/workflows/`. See
[ci-workflows](./ci-workflows.md) and [docs/depot.md](../../docs/depot.md).

| Workflow                      | When                             | What                                                                                                                       |
| ----------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `ci.yml`                      | PR → `main`, push → `main`       | Path-filtered fast gate mirroring `pre-push`. One `ci-gate` status check; the post-merge run binds it to the release SHA.  |
| `devsecops.yml`               | PR + deploy-branch push + weekly | Pinned Gitleaks/Semgrep/Trivy scanners; aggregate result binds to the scanned SHA.                                         |
| `images.yml`                  | push → `preview` / `production`  | Build immutable candidates → scan exact digests → publish GHCR lane tags.                                                  |
| `pre-deploy-verify.yml`       | push → `preview` / `production`  | Cloudflare API health, readiness (Neon) and legal-document checks, then read-only acceptance smoke.                        |
| `mongo-restore-drill.yml`     | weekly + exact-key manual        | Verify Railway archive digest and restore proof; Depot never produces dumps.                                               |
| `mongo-recorded-nightly.yml`  | nightly 02:00 Asia/Bangkok + manual | Every real-MongoDB recorded spec on a loopback replica set. Not a pull request or push, and not part of the PR gate.    |
| `posthog-control-plane.yml`   | manual                           | Analytics plan/apply/re-plan, main-only, gated on a plan digest not a reviewer (#2718); personal keys never enter Railway. |
| `railway-config-drift.yml`    | schedule + manual (main)         | Read-only Railway config/availability drift.                                                                               |
| `branch-hidden-code-scan.yml` | hourly + manual (main)           | Sweep every branch/tag tip for hidden code; a hit opens an alert issue.                                                    |
| `native-android.yml`          | manual                           | `eas build --local` Android on Depot 8-CPU (#1131). EAS still owns credentials + remote versioning.                        |

**Advisory only** on GitHub Free (no branch protection). Hooks remain
load-bearing:

| Hook                   | Runs                                                                          |
| ---------------------- | ----------------------------------------------------------------------------- |
| `.githooks/pre-commit` | gitleaks staged scan; legal-placeholder scan                                  |
| `.githooks/pre-push`   | path-filtered typecheck / lint / tests / knip + `.depot/**` workflow contract |

Both are bypassable with `--no-verify`.

## Source containment and release path

Production and preview run on Cloudflare Workers and Containers
([production-cutover-status](./production-cutover-status.md)). No pull request
can start a deploy workflow, so the Cloudflare credentials stay out of reach of
PR branches.

- **Workers.** `cloudflare-workers.yml` deploys the admin and customer-web
  Workers on a path-filtered push to `preview` or `production`, or by manual
  dispatch. Each lane has its own Worker (`gogocash-admin-preview` and
  `gogocash-admin`, `gogocash-customer-web-preview` and
  `gogocash-customer-web`), and the deploy verifies the live Worker before it
  finishes.
- **API and worker containers.** `cloudflare-api-container.yml` runs by manual
  dispatch only, from `main`, `preview` or `production`. Each lane is its own
  Container (`gogocash-api-preview`, `gogocash-api`, `gogocash-worker`). The
  scheduler brakes stay pinned on every API deploy, and the deploy ends by
  reading `/__container/status` until it reports the commit that was built.
- **After a push to a lane.** `pre-deploy-verify.yml` probes that lane's hosts.

The Railway lanes that used to sit here (source triggers on the `production`
branch, dedicated preview services, the exact-digest pin) ended when the Railway
API, worker and preview services were deleted;
[production-cutover-status](./production-cutover-status.md) lists what remains
on Railway. Their history is in
[railway-preview-service-split](../../docs/railway-preview-service-split.md).

**The release path is one label and one button.** Labeling a PR `automerge`
(.depot/workflows/automerge.yml) squash-merges it once every check is
terminal and a passing `CI gate` exists on the head SHA. A pull request no
longer starts that workflow (26 Nov 2026, #7077): `main`'s copy sweeps the
labelled PRs every 30 minutes, so the merge comes up to about half an hour
after the gate passes. Before that merge,
the job runs `scripts/risk-tier.mjs --founder-locked` from a checkout of
`main`. It refuses when any changed path matches a `founderLocked: true` glob
in `scripts/risk-tier.config.json`, or when the path is `.depot/**`,
`scripts/risk-tier.*`, `scripts/ci/main-push-reuse.mjs` (the lookup that
decides whether a push to main re-runs CI or reuses the pull request's
result) or a repo file that lookup imports, since the reuse decision runs
that code too. A test in `scripts/risk-tier.test.mjs` computes those imports
from the source and fails when one is not locked. No CI job runs it yet, so
it is run by hand when the lookup or a file it imports changes.
A changed-file list that cannot be computed, or more
than 100 changed files, is treated as locked. The job logs and comments
`founder-locked path; founder merges` and leaves the PR open for the founder.
Tests and docs are not exempt. The `CI gate` check is still required.

An hourly run then auto-promotes preview (.depot/workflows/promote.yml) to the
newest main commit whose strict release-readiness passes. It was batched in the
2026-11-11 Depot cost cut, so preview can lag main by up to about an hour. Production stays human-triggered: the
`Promote` workflow's dispatch takes the exact preview SHA you reviewed,
re-verifies readiness plus a green `Pre-deploy verify` on that commit, and
fast-forwards production. Nothing in the chain can force-push, and both
promote jobs refuse a lane that has its own commits. All three authenticate
with `GH_AUTOMATION_PAT` and fail closed without it.

**Images are published, not pinned.** `images.yml` bakes, scans and publishes
the GHCR lane tags on a push to `preview` or `production`, and deploys nothing.
Nothing in it writes Railway: its `repin-preview` job went when the preview
service was deleted. One command reports the whole chain:
`npm run promote:status`.

## What deploys

| Trigger                    | Effect                                                                                                                                                                                                                                                                                                                           |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Push to `preview`          | Depot `cloudflare-workers.yml` deploys the preview admin and customer-web Workers (path-filtered), `postgres-migrate.yml` applies pending Neon migrations (migration paths), `images.yml` publishes the GHCR lane tags, and `pre-deploy-verify.yml` checks the lane. The preview API container moves only on a manual `cloudflare-api-container.yml` dispatch with lane `preview`. |
| Push to `production`       | Depot `cloudflare-workers.yml` deploys the production admin and customer-web Workers (path-filtered), `postgres-migrate.yml` runs a dry-run drift gate only (migration paths), `images.yml` publishes the GHCR lane tags, and `pre-deploy-verify.yml` checks the canonical hosts. The production API and worker containers move only on a manual `cloudflare-api-container.yml` dispatch with lane `production` or `worker`. |
| EAS Build (cloud)          | Default native iOS / Android binaries. Phase 1 knobs: `EAS_USE_CACHE`, `EAS_GRADLE_CACHE`, store ABI trim, `resourceClass: large` on beta/production ([#1131](https://github.com/mygogocash/gogocash-monorepo/issues/1131)).                                                                                                     |
| Depot `native-android.yml` | Optional Android compute via `eas build --local` on `depot-ubuntu-24.04-8`. Credentials stay on EAS. Gate 3 must beat cloud EAS before this becomes default.                                                                                                                                                                     |

⚠️ **`cloudflare-api-container.yml` is the only API deploy lane for real users.** Cloud Run
is parked rollback. See [production-cutover-status](./production-cutover-status.md).

**Verify a production API deploy** with response headers on
`https://api.gogocash.co`. `GET /offer/deployment-proof` returns 503 on
production by design.

⚠️ **There is no `staging` branch.** Staging hostnames are served from the
`preview` git branch.

## Promote chain

`main` → `preview` → `production`, via `npm run promote:preview` and
`npm run promote:production`. Both use `git merge --ff-only`. Scripts never
push — they print the `git push` for a deliberate founder action.

New commits normally require successful `CI gate` and
`Release readiness · DevSecOps` plus a current **admin** GitHub approval
(admin/maintain Approve on the PR final head, or admin-author attestation).
Admin/maintain PR authors may also **waive** red/missing CI or DevSecOps
(logged as `WAIVED … (admin-author)`). Non-admin authors still fail closed.
Local review ledgers and unavailable GitHub evidence fail closed. See
[release-readiness](../../docs/release-readiness.md).

If `promote:check` reports NOT PROMOTABLE, reconcile through `main` — never
force-overwrite a money-path branch.

Every build, deploy, acceptance result, and incident must use the correlation
contract in [release-evidence](./release-evidence.md). A Slack message or a
health endpoint alone is not a release receipt.

## Runbooks

[railway-execution-runbook.md](../../docs/railway-execution-runbook.md),
[railway-preview-service-split.md](../../docs/railway-preview-service-split.md),
[depot-railway-image-cutover.md](../../docs/depot-railway-image-cutover.md),
[RECOVERY.md](../../docs/RECOVERY.md)

## Squash merges and promote ancestry

Squash-merging a lane-reconcile PR collapses multi-parent merges into a single
parent. Content lands on `main`, but `preview` / `production` tip SHAs are no
longer ancestors, so `git merge --ff-only` promote stays blocked.

When a reconcile PR must restore orphan commits from those lanes, merge with a
**true merge commit** (or push true merges onto `main` after a squash), never
rely on squash alone for ancestry.
