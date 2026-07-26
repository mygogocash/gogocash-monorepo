---
type: Policy
title: Mongo operations
description: The kernel 6.19+ glibc trap, and why rseq=0 makes it worse.
tags: [audience:internal, platform, money-path]
timestamp: 2026-07-26T00:00:00Z
---

# Mongo operations

## The kernel 6.19+ trap

Railway Mongo (`mongo-staging` and friends) on kernel **6.19+** requires:

- image **`mongo:8.0.4`**
- a start command exporting `GLIBC_TUNABLES=glibc.pthread.rseq=1`

**Use `rseq=1`. Do not use `rseq=0`** — it overrides the service variable and
triggers SERVER-121912. Setting it to zero looks like the safer, more
conservative value and is the opposite.

Dev Mongo can crash and need a manual restart. That is known, not a symptom of
your change.

## Production

Production API uses Railway Mongo **`rs0`**. Atlas `gogocash` was synced into
Railway before the canonical DNS cutover; Atlas stays warm — see
[legacy-gcp](../delivery/legacy-gcp.md).

## Replica count

Keep API sleep **off** and **1 replica** — the money cron runs in-process. Full
reasoning in [scale-baseline](../practice/scale-baseline.md).

## Runbook

[railway-mongo-replica-set.md](../../docs/railway-mongo-replica-set.md)
