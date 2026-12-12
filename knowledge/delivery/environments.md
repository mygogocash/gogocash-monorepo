---
type: Environment
title: Environments and hosts
description: Canonical hostnames for dev, staging, and production. Hyphens, not dots.
tags: [audience:internal, delivery]
timestamp: 2026-12-12T00:00:00Z
---

# Environments and hosts

Since the December 2026 cutover, production and preview run on **Cloudflare**
(Workers for web and admin, Containers for the API and worker) with **Neon
PostgreSQL 19** as the database. Railway keeps only the production `MongoDB` +
`mongo-backup` archive copy (see
[production-cutover-status](./production-cutover-status.md), verified
2026-12-10).

## ⚠️ Mongo database names are not `gogocash` everywhere

> **History (Railway Mongo era).** Preview moved to the Neon `preview` branch
> and Railway `mongo-preview` was deleted on 2026-12-10. This section still
> matters for the production Mongo archive copy and for any restore or rollback
> to Mongo.

**Preview runs on a database literally named `test`** (verified 2026-08-09 from
inside the Railway network). `MONGO_URI` on `gogocash-api-preview` carries no
database path, so both the driver and Mongoose fall back to Mongo's `test`
default.

| Database on the preview instance | Collections | Size  |
| -------------------------------- | ----------- | ----- |
| `test`                           | **108**     | 27 MB |
| `gogocash`                       | 1           | 40 KB |

**Do not "fix" this by appending `/gogocash` to `MONGO_URI`.** That does not
move data — it repoints the app at the near-empty `gogocash` database and
preview loses every user, admin, offer, and consent record until the URI is
reverted. Changing it is a dump/restore migration, not a config edit. The
current setup is self-consistent and has never caused a fault; it is only the
_name_ that is surprising.

Local dev is different and does use `/gogocash` explicitly — see
[cursor-cloud](./cursor-cloud.md). Production's database name has **not** been
verified; do not assume it matches either.

### Two consequences

1. **Any script that targets a database named `gogocash` silently misses
   preview.** Backups, restores, and copy jobs must read the name from the
   connection string rather than hardcode it.
2. **Name-based production guards are unreliable here.**
   `membership-tier-assignment-migration.ts` classifies a target as
   production-like when the database is called `gogocash` or matches
   `/prod|production/`. A database named `test` matches neither and passes the
   `--allow-production` gate without prompting. Confirm the target by
   connection string and document count, never by name alone.

### Split brain

`gogocash` on the preview instance holds exactly one collection,
`gogosense_merchants`, with one document — so something once connected with a
`/gogocash`-suffixed URI. The only code references are under
`apps/api/src/gototrack/` (agent controller plus a merchant seed script). If a
GoToTrack path reads from `gogocash` while everything else reads `test`, that
is a real inconsistency; it has not been traced.

## Production — Cloudflare Workers (web/admin) + Cloudflare Containers (API/worker) + Neon Postgres

Canonical `api` / `app` / `admin.gogocash.co` are the **ACTIVE** production
hosts. New production builds, emails, callbacks, metadata, and deep links must
emit only canonical hosts.

- **Web & Admin:** `https://app.gogocash.co`, apex `https://gogocash.co` / `www`
  (`gogocash-customer-web`), and `https://admin.gogocash.co` (`gogocash-admin`,
  OpenNext behind Cloudflare Access) run on **Cloudflare Workers** via Zone
  Worker Routes, deployed by `.depot/workflows/cloudflare-workers.yml`.
  Rollback is a Worker version rollback.
- **Database:** Live production database is **Neon PostgreSQL 19** (cutover
  done 9 Dec 2026). Railway `MongoDB` + `mongo-backup` are a read-only copy
  as of cutover; they lack every write made in Neon since. They may be deleted
  after about 2026-12-17, once the Neon PG 19 and R2 backups have soaked
  cleanly (founder's call).
- **API & Worker:** `https://api.gogocash.co` (`gogocash-api`) and
  `gogocash-worker` run on **Cloudflare Containers** in Singapore since 10 Dec
  2026, deployed by `.depot/workflows/cloudflare-api-container.yml`. Cloud Run
  is parked — see [production-cutover-status](./production-cutover-status.md).

Legacy `*-beta` aliases (`beta.gogocash.co`, `api-beta.gogocash.co`, `admin-beta.gogocash.co`) are fully retired. All production builds, EAS profiles, and services use exclusively the canonical hostnames below.

## Canonical hostnames

| Service               | Host                        | Runtime                             |
| --------------------- | --------------------------- | ----------------------------------- |
| API                   | `https://api.gogocash.co`   | Cloudflare Container (`gogocash-api`) |
| Admin                 | `https://admin.gogocash.co` | Cloudflare Worker (`gogocash-admin`)|
| Mini App / Expo entry | `https://app.gogocash.co`   | Cloudflare Worker (`gogocash-customer-web`) |

Apex `https://gogocash.co` and `www` also route to Cloudflare Worker
`gogocash-customer-web`.

## Preview (`preview` lane)

Primary hosts pair with `webExportEnvGuard` — do **not** point preview fronts at
`api-staging` while `FRONTEND_URL` is `preview.gogocash.co` (hosted web export fails).

| Surface / Service        | Host                                            | Runtime                                                   |
| ------------------------ | ----------------------------------------------- | --------------------------------------------------------- |
| `gogocash-api-preview`   | `https://api-preview.gogocash.co`               | Cloudflare Container (`gogocash-api-preview`)             |
| `gogocash-admin-preview` | `https://admin-preview.gogocash.co`             | Cloudflare Worker (`gogocash-admin-preview`, Access-gated)|
| `gogocash-customer-web-preview` | `https://preview.gogocash.co`            | Cloudflare Worker (`gogocash-customer-web-preview`)       |
| Admin MCP Worker         | `https://mcp-admin-preview.gogocash.co/mcp`     | Cloudflare Worker                                         |
| Neon preview branch      | (preview Postgres DB — never production)        | Neon PostgreSQL 19 (Railway `mongo-preview` deleted 2026-12-10) |

The Railway preview services were deleted on 2026-12-10. If Railway is ever
used again, preview services must remain **dedicated** services, not production
services forked into the preview environment. Shared service IDs cannot do
exact-SHA isolation — see [deploy-lanes](./deploy-lanes.md) and
[docs/railway-preview-service-split.md](../../docs/railway-preview-service-split.md).

CI `cloudflare-workers.yml` (preview live-verify), `pre-deploy-verify`, and the
twice-daily Staging smoke test these `*-preview` / `preview.gogocash.co`
addresses. Of the `*-staging` names, `app-staging` and `admin-staging` were
retired on 25 Nov 2026 and `api-staging` is still an alias (see Staging below).

On 10 Dec 2026 (under the founder-approved Cloudflare migration plan), the
Cloudflare Zone Worker Route `preview.gogocash.co/*` was attached to
`gogocash-customer-web-preview` so all four web/admin surfaces run on
Cloudflare Workers and emit `x-gogocash-worker-commit`. A proxied DNS CNAME
to Railway `gogocash-app-preview` was first kept for route-removal rollback,
but the cutover record (2026-12-10) says zero Railway DNS records remain and
the Railway preview services are deleted. Removing the Worker route no longer
falls back to Railway: there is no Railway rollback target. Roll back with a
Worker version rollback (`wrangler rollback`).

## Staging

There is no separate staging: staging is the preview environment, reached
through preview's own addresses. `https://app-staging.gogocash.co` and
`https://admin-staging.gogocash.co` were retired on 25 Nov 2026, on Fronk's
word. The Staging smoke (`.depot/workflows/staging-smoke.yml`) tests
`https://preview.gogocash.co`, `https://admin-preview.gogocash.co` and
`https://api-preview.gogocash.co`. The DNS records of the retired names still
exist; removing one is a separate decision. **Hyphen domains**, not
`api.staging.gogocash.co`.

**`api-staging.gogocash.co` is only an alias.** It is a custom domain on
`gogocash-api-preview` (re-attached 2026-10-16; from about 2026-09-07 until then
no service claimed it and it returned Railway's `Application not found` 404).
The preview fronts call the preview API: `preview.gogocash.co/env-manifest.json`
names `https://api-preview.gogocash.co`. So do the Staging smoke,
`scripts/staging-money-contract-qa.sh`, `scripts/staging-policy-qa.sh`, and
`scripts/setup-local-staging.mjs`. Pointing the smoke's `API_URL` at
`api-staging` fails `railway-acceptance.sh`, which expects the fronts' API host
to equal `API_URL`'s host.

Three write-path QA scripts still name `api-staging` **and** require
`/offer/deployment-proof` to report `environment` `dev` or `staging`:
`staging-coupon-qa.sh`, `staging-policy-lifecycle-qa.sh`, and
`policy-category-integrity-qa.sh`. The preview API reports `preview`, so they
cannot run until their environment identity is redesigned. Changing the URL
alone is not enough.

## Dev

There is no dev lane. There are exactly two deployments, preview and
production; `dev` was a naming fiction layered on top of them, and its hosts
have been retired:

| Retired dev host        | Reality                                                         |
| ----------------------- | --------------------------------------------------------------- |
| `api.dev.gogocash.co`   | Use `api-staging.gogocash.co` (the Staging row above)           |
| `admin.dev.gogocash.co` | Dangling CNAME to `*.up.railway.app` — resolves, serves nothing |
| `app.dev.gogocash.co`   | Dangling CNAME to `*.up.railway.app` — resolves, serves nothing |

The two dangling CNAMEs still exist in DNS and are a subdomain-takeover
surface until they are deleted. Do not point `NEXTAUTH_URL` or any client
config at them; use the preview hosts (`*-preview` and `preview.gogocash.co`,
see Preview above).

There is no `dev` lane, deliberately. It pointed `api` at
`api-beta.gogocash.co`, which `packages/contracts` lists in
`LEGACY_PRODUCTION_ORIGINS` and which fingerprints identically to
`api.gogocash.co` on `/offer/deployment-proof` — so the lane whose purpose was
"not production" resolved to production. Re-adding it re-adds that collision.
(This warning also lived in `apps/admin-native`, removed 2026-10-16.)

## Local ports

| App                      | Port  |
| ------------------------ | ----- |
| `apps/api` (NestJS)      | 8080  |
| `apps/admin` (Next.js)   | 3000  |
| `apps/app` (Expo web)    | 8081  |
| Mongo (`gogocash-mongo`), the local default while `DATA_STORE` is unset | 27017 |

The E2E harness runs a **separate** container, `gogocash-mongo-e2e` — see
[e2e-harness](../testing/e2e-harness.md). Do not point local dev at it.

## Replica rules

> **History (Railway era).** These pins applied while Railway ran the apps. On
> Cloudflare, one process owns the crons. `gogocash-api` sets
> `CRON_ENABLED=false`. `gogocash-worker` gets `CRON_ENABLED=true` only when
> its deploy passes `enable_crons=true`; a default worker deploy writes
> `CRON_ENABLED=false`. The workflow pins `SCHEDULER_LOCK_ENABLED=1` on every
> API container deploy.

`@gogocash/mobile` on staging and production must keep
`sleepApplication: false` and `numReplicas: 1` in `apps/app/railway.json`.
API and admin stay at **1 replica for money-cron safety** — the cron runs
in-process (verified: `ScheduleModule.forRoot()` in `app.module.ts`), so a
second replica would double-run it against the money path.

As of 2026-07-26 (PR #946), **`apps/api/railway.json` pins `numReplicas: 1`
in-repo** — the API pin previously lived only in the Railway dashboard. ⚠️
`apps/admin/railway.json` still has **no `numReplicas` key**, so its pin remains
dashboard-only and unenforced by the repo. (Deploy overlap itself is money-safe —
the legacy crons are idempotent — so the pin is about avoiding N× cron load, not
ledger correctness. See [scale-baseline](../practice/scale-baseline.md).)

Nginx worker exit `0` is graceful shutdown, not a crash loop.

## Related

[deploy-lanes](./deploy-lanes.md), [legacy-gcp](./legacy-gcp.md)
