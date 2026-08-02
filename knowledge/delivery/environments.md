---
type: Environment
title: Environments and hosts
description: Canonical hostnames for dev, staging, and production. Hyphens, not dots.
tags: [audience:internal, delivery]
timestamp: 2026-07-27T00:00:00Z
---

# Environments and hosts

Railway project **GoGoCash** hosts production, staging, and dev.

## Production — Railway (cutover done)

Canonical `api` / `app` / `admin.gogocash.co` are **ACTIVE** Railway custom
domains on the production services. New production builds, emails, callbacks,
metadata, and deep links must emit only canonical hosts. Live DB is Railway
Mongo `rs0`. Cloud Run is parked for rollback — see
[production-cutover-status](./production-cutover-status.md).

| Canonical (Railway) | Legacy inbound compatibility                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `api.gogocash.co`   | `api-beta.gogocash.co` remains a direct alias only for installed old clients until host-level traffic reaches zero |
| `admin.gogocash.co` | `admin-beta.gogocash.co` permanently redirects with path/query preserved                                           |
| `app.gogocash.co`   | `beta.gogocash.co` permanently redirects with path/query preserved                                                 |

The legacy hosts are never valid production output. Do not put them in
`EXPO_PUBLIC_*`, `NEXT_PUBLIC_*`, `NEXTAUTH_URL`, email templates, OAuth
callbacks, sitemaps, or newly issued deep links.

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
| `mongo-preview`          | (preview DB only — never the production volume) |

These must be **dedicated** services, not the production services forked into
the preview environment. Shared service IDs cannot do exact-SHA isolation —
see [deploy-lanes](./deploy-lanes.md) and
[docs/railway-preview-service-split.md](../../docs/railway-preview-service-split.md).

`*-staging` names are Cloudflare aliases onto the same preview services in some
lanes; CI `pre-deploy-verify` smokes the `*-preview` / `preview.gogocash.co` pair.

## Staging

`https://api-staging.gogocash.co`, `https://admin-staging.gogocash.co`,
`https://app-staging.gogocash.co`.

**Hyphen domains.** Not `api.staging.gogocash.co`. All three are on Railway.

## Dev

`https://api.dev.gogocash.co`, `https://admin.dev.gogocash.co`.
Dev Expo web sits at **0 replicas** intentionally.

Dev admin login needs both `NEXTAUTH_SECRET` and
`NEXTAUTH_URL=https://admin.dev.gogocash.co`. A missing or mismatched
`NEXTAUTH_URL` fails as a redirect loop, not as a clear error.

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
