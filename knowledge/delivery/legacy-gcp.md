---
type: Environment
title: Legacy GCP and Firebase
description: Retained for rollback only. Do not decommission without an explicit signal.
tags: [audience:internal, delivery]
timestamp: 2026-07-27T00:00:00Z
---

# Legacy GCP and Firebase

Google Cloud Run is **parked rollback**, not live production. Canonical hosts
and the money path run on Railway — see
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
- **Do not re-enable Cloud Run schedulers** while Railway owns cron /
  quest-v2 / withdrawals.
- **Do not plan a GCP Cloud SQL / Postgres migration.** The live database is
  Railway Mongo `rs0`; Atlas is the rollback copy.
- Legacy `release-staging.yml` / `deploy-*-staging.yml` targeted Cloud Run
  rollback, not day-to-day Railway. They were deleted with the rest of Actions.

## Staging DNS trap

Staging customer web is Railway `@gogocash/mobile` at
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
