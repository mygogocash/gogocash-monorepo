---
type: Policy
title: Mongo operations
description: The kernel 6.19+ glibc trap, and why rseq=0 makes it worse.
tags: [audience:internal, platform, money-path]
timestamp: 2026-07-27T00:00:00Z
---

# Mongo operations

## The kernel 6.19+ trap

Railway Mongo on kernel **6.19+** requires a start command exporting
`GLIBC_TUNABLES=glibc.pthread.rseq=1`.

Pinned images differ per environment — **dev is `mongo:8.0.4`, staging is
`mongo:8.3.4`**. Check [railway-mongo-replica-set.md](../../docs/railway-mongo-replica-set.md)
before assuming a version.

**Use `rseq=1`. Do not use `rseq=0`** — it overrides the service variable and
triggers SERVER-121912. Setting it to zero looks like the safer, more
conservative value and is the opposite.

Dev Mongo can crash and need a manual restart. That is known, not a symptom of
your change.

## Production — Railway Mongo `rs0` (verified 2026-07-27)

Live API `MONGO_URI` is Railway internal `rs0` (`MongoDB-ET0m`), PRIMARY.
Real volume: users 753, conversions 47532, usermycashbacks ~1.4M, points 16891,
offers 262, withdraws 95. Atlas is the rollback copy only.

**Read [production-cutover-status](../delivery/production-cutover-status.md)
before touching any production database.**

## Replica count

Keep API sleep **off** and **1 replica** — the money cron runs in-process. Full
reasoning in [scale-baseline](../practice/scale-baseline.md).

## Runbook

[railway-mongo-replica-set.md](../../docs/railway-mongo-replica-set.md)
