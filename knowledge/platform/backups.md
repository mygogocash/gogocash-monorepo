---
type: Policy
title: Backup coverage
description: What each backup layer actually protects against, and the one gap that remains.
tags: [audience:internal, platform, money-path]
timestamp: 2026-07-26T00:00:00Z
---

# Backup coverage

Three distinct failure modes, three different answers. They are often confused.

| Failure | Covered by | Status |
| --- | --- | --- |
| Volume loss | Railway volume snapshots | ✅ |
| Bad write / accidental drop | Railway native backups — daily + weekly | ✅ verified 2026-07-26 |
| **Losing the Railway project or region** | Offsite copy in a different provider | ❌ **gap** |

## Railway native backups — live

The `MongoDB` service in the Railway `production` environment runs **Daily** and
**Weekly** schedules, plus manual snapshots. Roughly 1.3 GB per archive.
Railway UI → MongoDB service → **Backups**.

## The remaining gap is same-provider risk

Railway backups live **inside Railway**. They restore a bad write; they do not
survive losing the account, project, or region — which is precisely what the
retired `mongo-r2-backup.yml` existed to cover.

`docs/GITHUB-ACTIONS-RETIREMENT.md` describes this as *"no replacement in
place"*. That is true **of the offsite layer only** — it was written without
accounting for Railway's native backups, which do cover the more common failures.

## Which database is actually protected

⚠️ Railway's `production` Mongo is the **beta** database — see
[production-cutover-status](../delivery/production-cutover-status.md). Real user
balances live in **Atlas** behind Cloud Run.

So Railway's backups protect beta. **Before treating production as covered,
confirm Atlas's own backup schedule** — Atlas snapshots are a separate
configuration in a separate dashboard, and nothing in this repo records their
state.

## If the offsite layer is restored

A ported, ready-to-deploy Railway cron service lives in
[`scripts/backup/`](../../scripts/backup/README.md). It needs a **new private R2
bucket** — the existing `R2_*` variables belong to the **public** media bucket,
and reusing them would publish a full database dump.
