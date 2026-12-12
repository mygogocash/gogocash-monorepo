---
type: Policy
title: Backup coverage
description: What each backup layer actually protects against, and the offsite R2 status.
tags: [audience:internal, platform, money-path]
timestamp: 2026-12-12T00:00:00Z
---

# Backup coverage

Three distinct failure modes, three different answers. They are often confused.

| Failure                                  | Covered by                              | Status                                                                                   |
| ---------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------- |
| Volume loss                              | Railway volume snapshots                | ✅                                                                                       |
| Bad write / accidental drop              | Railway native backups — daily + weekly | ✅ verified 2026-07-26                                                                   |
| **Losing the Railway project or region** | Offsite copy in Cloudflare R2           | ⚠️ **physical restore proven 2026-07-28; point-in-time and alerting closure still open** |

## Railway native backups — live

The `MongoDB` service in the Railway `production` environment runs **Daily** and
**Weekly** schedules, plus manual snapshots. Roughly 1.3 GB per archive.
Railway UI → MongoDB service → **Backups**.

## Offsite layer (R2)

Railway backups live **inside Railway**. They restore a bad write; they do not
survive losing the account, project, or region.

The Railway cron port lives in [`scripts/backup/`](../../scripts/backup/README.md):

- Runs `mongodump --oplog` against `rs0`, streams to private R2 under
  `mongo/.incoming/`, size-checks, then
  promotes to `mongo/railway-<stamp>.archive.gz`.
- Uses **namespaced** `MONGO_BACKUP_R2_*` variables — never the public media
  `R2_*` names on `gogocash-api`.
- Schedule: `0 17 * * *` UTC (= 00:00 Bangkok), `restartPolicyType: NEVER`.
- Railway `mongo-backup` is the **only producer**. The Depot producer was
  retired because a hosted runner cannot reach Railway private Mongo.
- Manual break-glass backup means creating a cron execution for the existing
  Railway service instance. A service redeploy only re-arms the cron and does
  not execute the job. Never expose Mongo publicly to make a CI dump work.

The immutable pre-oplog archive
`mongo/railway-2026-07-28T044029Z.archive.gz` restored locally into Mongo
`8.3.7` with Tools `100.17.0`: 194,561,472 bytes, 1,485,085 documents,
SHA-256
`c64cf53b98d1e79b84eaa73970b494de999b2a64ea33b9cc623c6b3830c7693e`,
`failed=0`, all six exact collection counts matched, and the value-free Offer
schema probe passed. This proves physical recovery only.

New Railway archives publish a matching `.sha256` sidecar from the streamed
dump. The recurring drill selects only `railway-*.archive.gz`, downloads the
sidecar with its read-only R2 credential, and fails before restore when the
digest differs. Throwaway Mongo is authenticated and bound to
`127.0.0.1`; restored production data is never exposed on the runner network.

**Gap stays open** until a newly produced oplog-backed archive restores with
`--oplogReplay`, the Railway-only 24h/2h backup dead-man has pinged, the
restore-only 7d/2h dead-man has pinged, and a controlled alert reaches a real
escalation destination. Operator steps:
[ISSUE-1088-CLOSURE.md](../../scripts/backup/ISSUE-1088-CLOSURE.md).

## Which database is actually protected

**Production runs on Neon PostgreSQL 19**, not on Railway Mongo, since the
December 2026 cut-over (finished 10 Dec 2026): see [neon](./neon.md) and
[production-cutover-status](../delivery/production-cutover-status.md). Railway
`MongoDB` is now a read-only archive copy, so the Railway backup sections above
describe the Mongo era and no longer protect the live money path. The live
database is covered by Neon's restore history and the encrypted offsite R2
dumps. [RECOVERY](../../docs/RECOVERY.md) describes how those dumps are
produced, checked and drilled into a throwaway database; it has no step yet for
restoring one into a production target, and the rewrite of that page is tracked
in #6430.

Atlas is the **rollback copy** only (Cloud Run parked). Keep Atlas snapshots
configured for the rollback window; they are not the primary production backup
lane after cutover.

Do not point this job at any Learn/CMS database service or at the public media
R2 bucket.

## Related

[production-cutover-status](../delivery/production-cutover-status.md),
[mongo-ops](./mongo-ops.md),
[GITHUB-ACTIONS-RETIREMENT.md](../../docs/GITHUB-ACTIONS-RETIREMENT.md),
[ISSUE-1088-CLOSURE.md](../../scripts/backup/ISSUE-1088-CLOSURE.md)
