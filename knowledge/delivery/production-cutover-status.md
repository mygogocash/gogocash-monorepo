---
type: Environment
title: Production cutover status
description: Live production runs web/admin on Cloudflare Workers, database on Neon PostgreSQL 19, and API/worker on Railway (pending Cloudflare Containers).
tags: [audience:internal, delivery, money-path]
timestamp: 2026-12-10T00:00:00Z
---

# Production cutover status

**Live production (Dec 2026):**
- **Web & Admin:** **Cloudflare Workers** (`gogocash-customer-web` on `app.gogocash.co` / `gogocash.co` / `www`, and Access-gated OpenNext `gogocash-admin` on `admin.gogocash.co`), deployed by `.depot/workflows/cloudflare-workers.yml`. Railway frontend services (`@gogocash/mobile`, `gogocash-admin`) stay warm for rollback during the soak window.
- **Database:** **Neon PostgreSQL 19** (AWS Singapore, `DATA_STORE=postgres`). Railway Mongo `rs0` is kept warm for rollback; Atlas stays parked as cold rollback copy.
- **API & Worker:** **Railway** (`gogocash-api` on `api.gogocash.co` and `gogocash-worker` owning background schedules), pending Phase 3/4 Cloudflare Containers cutover. Cloud Run remains parked at scale-to-zero for rollback.

## Verified 2026-12-10

| Surface      | Live production runtime                                    | Warm / parked rollback                                        |
| ------------ | ---------------------------------------------------------- | ------------------------------------------------------------- |
| Customer web | Cloudflare Worker `gogocash-customer-web` (`app.gogocash.co`, `gogocash.co`, `www`) | Railway `@gogocash/mobile` (soak); Cloud Run parked |
| Admin        | Cloudflare Worker `gogocash-admin` (`admin.gogocash.co`, Cloudflare Access) | Railway `gogocash-admin` (soak); Cloud Run parked   |
| API          | Railway `gogocash-api` (`api.gogocash.co`)                 | Cloud Run parked (`gogocash`)                                 |
| Worker       | Railway `gogocash-worker` (cron/quest/withdrawals owner)   | Never run schedulers on two stacks simultaneously             |
| Database     | Neon PostgreSQL 19 (AWS Singapore, `production` branch)    | Railway `MongoDB` `rs0` (warm rollback); Atlas (cold rollback)|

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

1. Confirm Cloud Run stays at scale-to-zero (min 0 / max 1) and is not deleted for ≥7 days.
2. Keep Atlas as the rollback copy; rotate its password after the rollback window if it was exposed.
3. Do not re-enable Cloud Run schedulers while Railway owns the money path.

DNS remains the emergency lever: pointing `*.gogocash.co` Cloudflare records back at Cloud Run is instant at the edge. Re-confirm against Cloudflare before acting on host claims in an incident.

## Canonical output contract

Production links use `app.gogocash.co`, `api.gogocash.co`, and
`admin.gogocash.co`. `gogocash.co` and `www` may serve the customer bundle, but
provider auth normalizes to `app.gogocash.co`. Keep the API compatibility alias
until host-level telemetry shows no supported installed version using it; never
replace that evidence gate with a calendar-only deletion.

## Related

[kill-switches](./kill-switches.md) — never run schedulers on both stacks at once.
[legacy-gcp](./legacy-gcp.md), [environments](./environments.md)
