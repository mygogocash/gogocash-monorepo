---
type: Environment
title: Production cutover status
description: Live production runs end-to-end on Cloudflare Workers, Cloudflare Containers (Singapore), and Neon PostgreSQL 19; all Railway app/API/worker services are deleted.
tags: [audience:internal, delivery, money-path]
timestamp: 2026-12-10T14:00:00Z
---

# Production cutover status

**Live production (Dec 2026 — cutover complete):**
- **Web & Admin:** **Cloudflare Workers** (`gogocash-customer-web` on `app.gogocash.co` / `gogocash.co` / `www`, and Google/passkey-authenticated OpenNext `gogocash-admin` on `admin.gogocash.co`), deployed by `.depot/workflows/cloudflare-workers.yml`.
- **API & Worker:** **Cloudflare Containers** (`durable_object` scheduling pinned to Singapore `sin22` via `locationHint: "apac-se"`, `standard-1` instances), deployed by `.depot/workflows/cloudflare-api-container.yml`:
  - `gogocash-api` (`gogocash-api-do`) serving `api.gogocash.co` (`keep_warm=true`, `CRON_ENABLED=false`)
  - `gogocash-worker` (`gogocash-worker-do`) owning all background schedules (`CRON_ENABLED=true`, `SCHEDULER_LOCK_ENABLED=1`, public HTTP disabled with `404 WORKER_HTTP_DISABLED`, heartbeat attested via `CLOUDFLARE_APPLICATION_ID` + `CLOUDFLARE_SERVICE_NAME`)
  - `gogocash-api-preview` (`gogocash-api-preview-do`) serving `api-preview.gogocash.co`
- **Database:** **Neon PostgreSQL 19** (AWS Singapore `ap-southeast-1`, `DATA_STORE=postgres`), with encrypted pg_dump backups to private Cloudflare R2 via `.depot/workflows/postgres-backup.yml`.
- **Railway & DNS:** Zero Railway DNS records remain (all 8 live hostnames use proxied `AAAA 100::` Worker routes). All 4 retired Railway services (`gogocash-api`, `gogocash-worker`, `gogocash-api-preview`, `mongo-preview`) were deleted on 2026-12-10. Only `MongoDB` and `mongo-backup` remain on Railway production as a 7-day read-only archive copy (eligible for deletion after ~2026-12-17).

## Verified 2026-12-10

| Surface      | Live production runtime                                                               | Rollback / archive copy                                                |
| ------------ | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Customer web | Cloudflare Worker `gogocash-customer-web` (`app.gogocash.co`, `gogocash.co`, `www`)   | Cloudflare Worker version rollback; Cloud Run parked                   |
| Admin        | Cloudflare Worker `gogocash-admin` (`admin.gogocash.co`)                              | Cloudflare Worker version rollback; Cloud Run parked                   |
| API          | Cloudflare Container `gogocash-api` / `gogocash-api-do` (`api.gogocash.co`, SG)       | Cloudflare Worker version rollback (`wrangler rollback`); Cloud Run parked |
| Worker       | Cloudflare Container `gogocash-worker` / `gogocash-worker-do` (cron/quest/withdrawals) | Never run schedulers on two stacks simultaneously                      |
| Database     | Neon PostgreSQL 19 (AWS Singapore, `production` branch) + encrypted R2 pg_dump        | Railway `MongoDB` + `mongo-backup` (7-day archive only); Atlas parked  |

## Historical Railway cutover baseline (2026-07-28)

Prior to the Dec 2026 Neon PostgreSQL 19 and Cloudflare Workers edge cutovers,
canonical production moved from GCP Cloud Run / Atlas to Railway + Mongo `rs0`:

| Fact                       | Evidence                                                                                                                                                                                                                                                                                                                                 |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Legacy beta aliases        | `beta`, `admin-beta`, and `api-beta` are retired; new production output uses canonical hosts only.                                                                                                                                                                                                                                       |
| Immutable 2026-07-28 Mongo baseline | Restored with users 760, conversions 47,696, usermycashbacks 1,410,613, points 16,891, offers 262, and withdraws 96.                                                                                                                                                                                                            |
| Source containment         | Production Railway services watch `production` (`npm run railway:lane-check`). Dedicated preview services enforce exact-SHA isolation per [#1087](https://github.com/mygogocash/gogocash-monorepo/issues/1087) — see [railway-preview-service-split](../../docs/railway-preview-service-split.md).                                         |
| Scheduler ownership        | Railway production owns cron, quest-task v2, and withdrawals. Cloud Run kill switches leave them **disabled**.                                                                                                                                                                                                                           |
| Cloud Run parked           | Project `cogent-coyote-472808-m1` services `gogocash` / `admin` / `gogocash-web` / `web-new`: `minScale` 0, `maxScale` 1 (`maxScale` 0 rejected by API).                                                                                                                                                                                 |

## Issue #974 resolution

[#974](https://github.com/mygogocash/gogocash-monorepo/issues/974) asked for a
canonical production API deploy lane after Actions/GCP deploy deletion. Option
**B (Railway cutover) already shipped** — `git push origin production` is that
lane. Options A (restore Cloud Run Actions) and C (document a freeze) are not
the path. Remaining work is doc honesty + founder rollback hygiene below, not a
new deploy mechanism.

## Remaining founder close-out

1. After ~7 days (~2026-12-17), delete the last 2 Railway archive services (`MongoDB` + `mongo-backup`) once Neon PG 19 + R2 backups have soaked cleanly.
2. Confirm Cloud Run stays at scale-to-zero (min 0 / max 1) and keep Atlas parked until you explicitly choose to decommission legacy GCP/Atlas.
3. Never re-enable Cloud Run or Railway schedulers while Cloudflare Container `gogocash-worker` owns the money path.

Cloudflare Worker version rollback (`wrangler rollback`) is instant at the edge across web, admin, API, and worker. Re-confirm against Cloudflare before acting on host claims in an incident.

## Canonical output contract

Production links use `app.gogocash.co`, `api.gogocash.co`, and
`admin.gogocash.co`. `gogocash.co` and `www` may serve the customer bundle, but
provider auth normalizes to `app.gogocash.co`. Keep the API compatibility alias
until host-level telemetry shows no supported installed version using it; never
replace that evidence gate with a calendar-only deletion.

## Related

[kill-switches](./kill-switches.md) — never run schedulers on both stacks at once.
[legacy-gcp](./legacy-gcp.md), [environments](./environments.md)
