---
type: Environment
title: Environments and hosts
description: Canonical hostnames for dev, staging, and production. Hyphens, not dots.
tags: [audience:internal, delivery]
timestamp: 2026-07-26T00:00:00Z
---

# Environments and hosts

Railway project **GoGoCash** hosts production, staging, and dev.

## Production (canonical, live)

| Service | Host |
| --- | --- |
| API | `https://api.gogocash.co` |
| Admin | `https://admin.gogocash.co` |
| Mini App / Expo entry | `https://app.gogocash.co` |

Apex `https://gogocash.co` and `www` also serve Railway `@gogocash/mobile`.

## Staging

`https://api-staging.gogocash.co`, `https://admin-staging.gogocash.co`,
`https://app-staging.gogocash.co`.

**Hyphen domains.** Not `api.staging.gogocash.co`. All three are on Railway.

## Dev

`https://api.dev.gogocash.co`, `https://admin.dev.gogocash.co`.
Dev Expo web sits at **0 replicas** intentionally.

## Local ports

| App | Port |
| --- | --- |
| `apps/api` (NestJS) | 8080 |
| `apps/admin` (Next.js) | 3000 |
| `apps/app` (Expo web) | 8081 |
| `apps/cms` (Payload 3) | 3002 |
| Mongo | 27017 |

## Replica rules

`@gogocash/mobile` on staging and production must keep
`sleepApplication: false` and `numReplicas: 1` in `apps/app/railway.json`.
API and admin stay at **1 replica for money-cron safety** — the cron runs
in-process, so a second replica would double-run it.

Nginx worker exit `0` is graceful shutdown, not a crash loop.

## Related

[deploy-lanes](./deploy-lanes.md), [legacy-gcp](./legacy-gcp.md)
