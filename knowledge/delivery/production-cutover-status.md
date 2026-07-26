---
type: Environment
title: Production cutover status — UNRESOLVED
description: The repo contradicts itself about whether real users are on Railway or Google Cloud.
tags: [audience:internal, delivery, money-path]
timestamp: 2026-07-26T00:00:00Z
---

# Production cutover status — UNRESOLVED

⚠️ **Do not act on either answer below without confirming with the founder.**

Two authoritative sources in this repo disagree about which stack serves real
users. This concept exists to make the disagreement visible rather than let a
reader pick whichever one they found first.

## The two positions

| Source | Last touched | Says |
| --- | --- | --- |
| `AGENTS.md` | 2026-07-26 | Railway serves canonical `api` / `admin` / `app.gogocash.co`. Atlas is warm standby. |
| [RECOVERY.md](../../docs/RECOVERY.md) | 2026-07-20 | The **Google Cloud stack backed by Atlas** is *"current real prod"*. Railway's `production` environment **= beta**. |
| [railway-mongo-replica-set.md](../../docs/railway-mongo-replica-set.md) | 2026-07-20 | *"Production / beta API does not use this Railway Mongo service. `api-beta` points at MongoDB Atlas."* Does not authorize converting the unused Railway production Mongo volume. |

Commit `d699a8ac` (2026-07-22) corroborates the second position: *"real users
are on a separate Google Cloud stack backed by Atlas... beta was seeded from
Atlas and needs periodic refreshes until cutover."*

`AGENTS.md` is the **newest** source, which is weak evidence for it — but it is
also the least rigorous, being an append-only note file, and the two runbooks it
contradicts are the ones it elsewhere cites as authoritative.

## Why this matters more than a doc nit

This determines **which database holds real user balances**. Getting it wrong
means restoring the wrong backup, migrating the wrong cluster, or decommissioning
something live. Every operation downstream of it is R0.

It also changes what the dead offsite backup actually endangers — see the
standing gap in [deploy-lanes](./deploy-lanes.md).

## Data provenance

`AGENTS.md` records that Atlas `gogocash` was **synced into Railway** before the
canonical DNS change, and that the cutover Atlas → Railway Mongo `rs0` happens
*"only when executing the gogocash.co promote plan"*. No document by that name
exists in `docs/` — the plan appears to live outside the repo, which is part of
why this is unresolved.

## To resolve

Check the live `MONGO_URI` on the service actually answering
`https://api.gogocash.co`, and where that hostname's DNS points. Then correct
whichever source is wrong, and delete this concept.

## Affected concepts

[environments](./environments.md), [legacy-gcp](./legacy-gcp.md),
[mongo-ops](../platform/mongo-ops.md) — all three inherit the ambiguity and link
back here.
