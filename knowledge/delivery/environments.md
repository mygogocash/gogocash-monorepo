---
type: Environment
title: Environments and hosts
description: Canonical hostnames for dev, staging, and production. Hyphens, not dots.
tags: [audience:internal, delivery]
timestamp: 2026-09-27T00:00:00Z
---

# Environments and hosts

Railway project **GoGoCash** hosts production, staging, and dev.

## ⚠️ Mongo database names are not `gogocash` everywhere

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

## Production — Railway (cutover done)

Canonical `api` / `app` / `admin.gogocash.co` are **ACTIVE** Railway custom
domains on the production services. New production builds, emails, callbacks,
metadata, and deep links must emit only canonical hosts. Live DB is Railway
Mongo `rs0`. Cloud Run is parked for rollback — see
[production-cutover-status](./production-cutover-status.md).

Legacy `*-beta` aliases (`beta.gogocash.co`, `api-beta.gogocash.co`, `admin-beta.gogocash.co`) are fully retired. All production builds, EAS profiles, and services use exclusively the canonical hostnames below.

## Canonical hostnames

| Service               | Host                        |
| --------------------- | --------------------------- |
| API                   | `https://api.gogocash.co`   |
| Admin                 | `https://admin.gogocash.co` |
| Mini App / Expo entry | `https://app.gogocash.co`   |

Apex `https://gogocash.co` and `www` also serve Railway `@gogocash/mobile`.

## Preview (Railway `preview` env)

Primary hosts pair with `webExportEnvGuard` — do **not** point preview fronts at
`api-staging` while `FRONTEND_URL` is `preview.gogocash.co` (hosted web export fails).

| Railway service          | Host                                            |
| ------------------------ | ----------------------------------------------- |
| `gogocash-api-preview`   | `https://api-preview.gogocash.co`               |
| `gogocash-admin-preview` | `https://admin-preview.gogocash.co`             |
| `gogocash-app-preview`   | `https://preview.gogocash.co`                   |
| Admin MCP Worker         | `https://mcp-admin-preview.gogocash.co/mcp`     |
| `mongo-preview`          | (preview DB only — never the production volume) |

These must be **dedicated** services, not the production services forked into
the preview environment. Shared service IDs cannot do exact-SHA isolation —
see [deploy-lanes](./deploy-lanes.md) and
[docs/railway-preview-service-split.md](../../docs/railway-preview-service-split.md).

`*-staging` names are Cloudflare aliases onto the same preview services in some
lanes; CI `pre-deploy-verify` smokes the `*-preview` / `preview.gogocash.co` pair.

## Staging

`https://admin-staging.gogocash.co` and `https://app-staging.gogocash.co` are
live aliases onto the preview services. **Hyphen domains**, not
`api.staging.gogocash.co`.

**`api-staging.gogocash.co` is dead.** Its CNAME still points at Railway, but no
service claims the domain, so every request gets Railway's `Application not
found` 404 (seen from 2026-09-07; re-verified 2026-09-27). The staging fronts
already call the preview API: `app-staging.gogocash.co/env-manifest.json` names
`https://api-preview.gogocash.co`. So do the staging smoke
(`.depot/workflows/staging-smoke.yml`), `scripts/staging-money-contract-qa.sh`,
`scripts/staging-policy-qa.sh`, and `scripts/setup-local-staging.mjs`.

The three write-path QA scripts — `staging-coupon-qa.sh`,
`staging-policy-lifecycle-qa.sh`, and `policy-category-integrity-qa.sh` — use
the environment name the API attests on `/offer/deployment-proof`, which is
`preview`. They accept only `QA_ENV`/`ENVIRONMENT=preview`, pin `API_URL` to
`https://api-preview.gogocash.co` (and the category script's `ADMIN_URL` to
`https://admin-staging.gogocash.co`), and refuse `dev`/`staging` as retired
before any network, database or file work. The policy failure-injection guard
arms only when `RAILWAY_ENVIRONMENT_NAME` is `preview`. Runbooks:
[staging coupon QA](../../docs/staging-coupon-qa.md) and
[policy category integrity](../../docs/policy-category-integrity-rollout.md),
which lists the two open blockers (30-day purge on the same SHA; Cloudflare
Access in front of the Admin UI phase).

### Digital Asset Links per artifact (#2994)

`/.well-known/assetlinks.json` is chosen per image, not per host: nginx is
host-blind, so every host an image answers for gets the same file.
`apps/app/scripts/finalize-web-routes.mjs` copies it from `apps/app/well-known/`
at the end of `export:web`, using `EXPO_PUBLIC_APP_ENV` plus the
`EXPO_PUBLIC_FRONTEND_URL` host. Both must name the same environment through
`webExportEnvGuard` `ENVIRONMENT_PAIRS`, or the export fails.

| Artifact (build inputs)                                              | Hosts served                                        | File                         |
| -------------------------------------------------------------------- | --------------------------------------------------- | ---------------------------- |
| Railway `@gogocash/mobile` (`production`, `https://gogocash.co`)     | `gogocash.co`, `www.gogocash.co`, `app.gogocash.co` | `assetlinks.production.json` |
| Depot `app-web-production` (`production`, `https://app.gogocash.co`) | not live until the R0 cutover                       | `assetlinks.production.json` |
| Depot `app-web-preview` (`staging`, `https://preview.gogocash.co`)   | `preview.gogocash.co`, `app-staging.gogocash.co`    | `assetlinks.staging.json`    |

The production file trusts only the Play App Signing key. The staging file adds
the Play upload key (the EAS-managed keystore), so an upload-signed APK such as
dappstore-devnet verifies `app-staging.gogocash.co` and never the production
hosts. `app-staging` has no build of its own: it shares the preview artifact.

Two guards back the export-time choice. Both web Dockerfiles run
`test -s dist/.well-known/assetlinks.json` after `export:web`, so an image
without the file never bakes. `production-smoke.yml` runs
`scripts/check-production-assetlinks.mjs` on every cron and every push to
`production`: each production host must answer a direct 200 whose fingerprints
all appear in `assetlinks.production.json`. The check is a subset test, so a
change that only adds a production fingerprint stays green until promoted.

## Dev

There is no dev lane. Railway hosts exactly two deployments, preview and
production; `dev` was a naming fiction layered on top of them, and its hosts
have been retired:

| Retired dev host        | Reality                                                         |
| ----------------------- | --------------------------------------------------------------- |
| `api.dev.gogocash.co`   | Use `api-staging.gogocash.co` (the Staging row above)           |
| `admin.dev.gogocash.co` | Dangling CNAME to `*.up.railway.app` — resolves, serves nothing |
| `app.dev.gogocash.co`   | Dangling CNAME to `*.up.railway.app` — resolves, serves nothing |

The two dangling CNAMEs still exist in DNS and are a subdomain-takeover
surface until they are deleted. Do not point `NEXTAUTH_URL` or any client
config at them; use the `*-staging` hosts.

`apps/admin-native/src/config/adminAppConfig.ts` carries the same warning at
the code level, including why re-adding the lane re-adds a production
collision.

## Local ports

| App                      | Port  |
| ------------------------ | ----- |
| `apps/api` (NestJS)      | 8080  |
| `apps/admin` (Next.js)   | 3000  |
| `apps/app` (Expo web)    | 8081  |
| Mongo (`gogocash-mongo`) | 27017 |

The E2E harness runs a **separate** container, `gogocash-mongo-e2e` — see
[e2e-harness](../testing/e2e-harness.md). Do not point local dev at it.

## Replica rules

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
