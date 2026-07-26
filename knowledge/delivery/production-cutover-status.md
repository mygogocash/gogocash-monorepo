---
type: Environment
title: Production cutover status
description: Real production is Google Cloud plus Atlas. Railway production is beta, pending a DNS flip.
tags: [audience:internal, delivery, money-path]
timestamp: 2026-07-26T00:00:00Z
---

# Production cutover status

**Real production is Google Cloud Run backed by MongoDB Atlas.**
**Railway's `production` environment is beta.** The cutover has not happened.

## Evidence

| Source | Says |
| --- | --- |
| [RECOVERY.md](../../docs/RECOVERY.md) | Table: Google Cloud = *"current real prod"*; Railway `production` env *"= beta"* |
| `docs/railway-env-matrix.md` (`b01a8461`, 2026-07-25) | *"The Railway admin does **NOT** replace `admin.gogocash.co`. It is beta only."* Column header: **Production (beta)** |
| [railway-mongo-replica-set.md](../../docs/railway-mongo-replica-set.md) | *"Production / beta API does not use this Railway Mongo service. `api-beta` points at MongoDB Atlas."* |
| Commit `d699a8ac` (2026-07-22) | *"real users are on a separate Google Cloud stack backed by Atlas."* |

## ⚠️ AGENTS.md was wrong

The hand-written `AGENTS.md` claimed Railway served the canonical
`api` / `admin` / `app.gogocash.co` hosts. Three independent runbooks contradict
it, including one committed the day before its last edit. It has been corrected.

## Host split

| | Google Cloud — real prod | Railway `production` — beta |
| --- | --- | --- |
| Customer web | `app.gogocash.co` | `beta.gogocash.co` |
| API | `api.gogocash.co` | `api-beta.gogocash.co` |
| Admin | `admin.gogocash.co` | `admin-beta.gogocash.co` |
| Database | MongoDB **Atlas** (`gogocash`) | Railway Mongo (`mongodb.railway.internal`) |

## The cutover lever is DNS

Pointing the `*.gogocash.co` Cloudflare records at Railway — or back at Cloud
Run — is **instant at the edge**. That means this concept can go stale without
any repo change. Re-confirm against Cloudflare before acting on it in an
incident.

Cloud Run stays scaled to zero, **not deleted**, for ≥7 days after any cutover.
Atlas is retained as the rollback copy for the same window, and its password
must be rotated after cutover.

## Related

[kill-switches](./kill-switches.md) — never run schedulers on both stacks at once.
[legacy-gcp](./legacy-gcp.md), [environments](./environments.md)
