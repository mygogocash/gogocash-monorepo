---
type: Environment
title: Legacy GCP and Firebase
description: Retained for rollback only. Do not decommission without an explicit signal.
tags: [audience:internal, delivery]
timestamp: 2026-12-12T00:00:00Z
---

# Legacy GCP and Firebase

Google Cloud Run is **parked rollback**, not live production. Canonical hosts
and the money path run on Cloudflare Workers and Containers with Neon
PostgreSQL 19 since December 2026 (Railway before that, from July 2026) — see
[production-cutover-status](./production-cutover-status.md).

## Parked Cloud Run (verified 2026-07-27)

Project `cogent-coyote-472808-m1`, services `gogocash` / `admin` /
`gogocash-web` / `web-new`:

- Scaled to `minScale` 0, `maxScale` 1 (`maxScale` 0 rejected by the API).
- API env on the parked revision: `CRON_ENABLED=false`,
  `QUEST_TASK_V2_ENABLED=false`, `WITHDRAWALS_ENABLED=false`.
- Keep this stack scaled-to-zero (not deleted) for ≥7 days after cutover.

## Standing rules

- **Do not decommission** GCP, Firebase, Atlas, or the `*-beta` aliases until
  the founder explicitly signals teardown.
- **Do not re-enable Cloud Run schedulers** while the Cloudflare Container
  `gogocash-worker` owns cron / quest-v2 / withdrawals.
- **Do not plan a GCP Cloud SQL migration.** The live database is Neon
  PostgreSQL 19 (decided 14 Nov 2026 on #2137, production cutover 9 Dec 2026).
  See [neon](../platform/neon.md). Railway Mongo is a short-lived read-only
  copy as of cutover (it lacks Neon writes since), and Atlas is the older rollback copy, due for deletion under #3037.
- Legacy `release-staging.yml` / `deploy-*-staging.yml` targeted Cloud Run
  rollback, not the day-to-day lane of the time. They were deleted with the rest of Actions.

## Artifact Registry retention — still dry-run

Two cleanup policies remain in dry-run. The last reviewed inventory contained
504 candidate artifacts, but rollback from the retained set has not been
proven. Issue #1652 does **not** authorize arming either policy; the earlier
operator decision was to defer it.

Before activation, all of the following are required:

1. interactive `gcloud` reauthentication by the project owner;
2. a fresh candidate inventory with protected rollback revisions identified;
3. a restore or redeploy proof from an artifact that the proposed policy keeps;
4. explicit approval naming the repository and retention window.

Keep the policies in dry-run if any item is missing.

**`--dry-run` does not print the candidate list.** It writes
`BatchDeleteVersions` with `validateOnly: true` into Cloud Audit Logs about a
day later. That is why item 2 has never been produced: the step everyone
reached for does not exist. Compute the projection offline instead —
`scripts/gcp/artifact-registry-cleanup-policy.mjs`, procedure in
[gcp-cicd](../../docs/gcp-cicd.md).

The policy file itself was verified schema-valid against Google's contract on
2026-08-15 (`tagState` lowercase, `olderThan`, `tagPrefixes` legal only when
`tagState` is `tagged`), and CI now holds it that way. The remaining blocker is
access, not format: the operator account cannot list Artifact Registry
repositories on `gogocash-staging`, so a project owner must grant at least
`roles/artifactregistry.viewer` before item 2 is even attemptable.

Note what the keep rules do **not** cover. Cloud Run revisions pin a resolved
digest and the exact-SHA gate deploys a `$COMMIT_SHA` tag; neither carries
`staging-candidate` or `latest`. A serving image is protected only by the
ten-version floor, so enough builds in one week can push it past position ten
while it is still serving. Always cross-check the projection against the live
serving digests, never against the pointer tags alone.

## Parked production credentials — rotation backlog

The parked production project was observed with 11 credentials stored as plain
Cloud Run environment variables. Rotation of 10 remains outstanding;
`PRIVATE_KEY_WITHDRAW` was explicitly deprioritized because no smart-contract
flow currently uses it. Never paste the values into source, tickets, logs, or
this knowledge base.

For each credential, completion means the replacement is stored in the intended
secret manager, the parked service references the replacement, a cold-start and
rollback-lane acceptance check passes, and the old value is revoked. Creating a
secret or editing a dashboard alone is not rotation proof.

## Staging DNS trap

`app-staging.gogocash.co` was retired on 25 Nov 2026, on Fronk's word: staging
is the preview environment, and its customer web is `https://preview.gogocash.co`
(see [Environments and hosts](./environments.md)). The trap below is kept for
the record.

Staging customer web was Railway `@gogocash/mobile` at
`https://app-staging.gogocash.co`. If the Cloudflare `app-staging-proxy` Worker
or DNS still points at GCP / Firebase App Hosting, Firebase returns
**"Backend Not Found"** and will keep doing so until the Worker or record is
removed. Zero replicas also breaks hosted staging web.

## Atlas

Atlas is the **rollback copy** of production data. Staging Atlas
`gogocash-staging` is **M0, 512 MB max** — a full production backup will not
fit. Use a partial `mongorestore` or local Docker.

## Related

[environments](./environments.md), [kill-switches](./kill-switches.md)
