---
type: Environment
title: Production cutover status
description: Canonical production is Railway. DNS cutover is done; cron ownership and Cloud Run scale-to-zero still need founder close-out.
tags: [audience:internal, delivery, money-path]
timestamp: 2026-07-27T00:00:00Z
---

# Production cutover status

**Canonical production is Railway**, backed by Railway Mongo `rs0`.
DNS cutover is done. Cloud Run is parked for rollback.

## Verified 2026-07-27

| Fact | Evidence |
| --- | --- |
| Canonical hosts on Railway | `api` / `app` / `admin.gogocash.co` are **ACTIVE** Railway custom domains on the production services. Responses include `x-railway-*` headers. |
| Beta aliases | `*-beta` hosts (`api-beta`, `admin-beta`, `beta`) are aliases on the **same** Railway production services. |
| Live database | API `MONGO_URI` is Railway internal `rs0` (`MongoDB-ET0m`), PRIMARY. Real volume: users 753, conversions 47532, usermycashbacks ~1.4M, points 16891, offers 262, withdraws 95. |
| Scheduler ownership | Railway production API has cron, quest-task v2, and withdrawals **enabled** (redeploy SUCCESS). |
| Cloud Run parked | Project `cogent-coyote-472808-m1` services `gogocash` / `admin` / `gogocash-web` / `web-new`: `minScale` 0, `maxScale` 1 (`maxScale` 0 rejected by API). API kill switches leave cron, quest-task v2, and withdrawals **disabled**. Traffic on that revision. |
| Atlas | Rollback copy only. |

## Host split

| | Railway — live prod | Cloud Run — parked rollback |
| --- | --- | --- |
| Customer web | `app.gogocash.co` (+ `beta.gogocash.co`) | parked (`gogocash-web` / `web-new`) |
| API | `api.gogocash.co` (+ `api-beta.gogocash.co`) | parked (`gogocash`) |
| Admin | `admin.gogocash.co` (+ `admin-beta.gogocash.co`) | parked (`admin`) |
| Database | Railway Mongo `rs0` (`MongoDB-ET0m`) | Atlas retained as rollback copy |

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

## Related

[kill-switches](./kill-switches.md) — never run schedulers on both stacks at once.
[legacy-gcp](./legacy-gcp.md), [environments](./environments.md)
