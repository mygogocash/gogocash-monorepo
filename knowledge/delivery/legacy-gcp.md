---
type: Environment
title: Legacy GCP and Firebase
description: Retained for rollback only. Do not decommission without an explicit signal.
tags: [audience:internal, delivery]
timestamp: 2026-07-26T00:00:00Z
---

# Legacy GCP and Firebase

⚠️ **"Legacy" may be wrong.** `AGENTS.md` treats GCP Cloud Run and Firebase App
Hosting as rollback-only leftovers. [RECOVERY.md](../../docs/RECOVERY.md) calls
the Google Cloud stack **current real production**, with the Railway cutover
still pending. See
[production-cutover-status](./production-cutover-status.md).

Everything below holds under either reading.

## Standing rules

- **Do not decommission** GCP, Firebase, Atlas, or the `beta` hosts until the
  founder explicitly signals teardown.
- **Do not plan a GCP Cloud SQL / Postgres migration.** The only database cutover
  is Atlas → Railway Mongo `rs0`.
- Legacy `release-staging.yml` / `deploy-*-staging.yml` targeted Cloud Run
  rollback, not day-to-day Railway. They were deleted with the rest of Actions.

## Staging DNS trap

Staging customer web is Railway `@gogocash/mobile` at
`https://app-staging.gogocash.co`. If the Cloudflare `app-staging-proxy` Worker
or DNS still points at GCP / Firebase App Hosting, Firebase returns
**"Backend Not Found"** and will keep doing so until the Worker or record is
removed. Zero replicas also breaks hosted staging web.

## Atlas

Staging Atlas `gogocash-staging` is **M0, 512 MB max**. A full production backup
will not fit. Use a partial `mongorestore` or local Docker.

## Related

[environments](./environments.md)
