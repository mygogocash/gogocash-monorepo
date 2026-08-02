---
type: Policy
title: Mongo operations
description: The kernel 6.19+ glibc trap, and why rseq=0 makes it worse.
tags: [audience:internal, platform, money-path]
timestamp: 2026-07-28T00:00:00Z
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

## Production — Railway Mongo `rs0` (verified 2026-07-28)

The production Railway service is named `MongoDB` and hosts internal `rs0`,
PRIMARY. The 2026-07-28 immutable offsite archive restored with users 760,
conversions 47,696, usermycashbacks 1,410,613, points 16,891, offers 262, and
withdraws 96. Atlas is the rollback copy only.

**Read [production-cutover-status](../delivery/production-cutover-status.md)
before touching any production database.**

## Replica count

Keep API sleep **off** and **1 replica** — the money cron runs in-process. Full
reasoning in [scale-baseline](../practice/scale-baseline.md).

## Runbook

[railway-mongo-replica-set.md](../../docs/railway-mongo-replica-set.md)
