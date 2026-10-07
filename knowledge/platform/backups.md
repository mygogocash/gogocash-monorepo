---
type: Policy
title: Backup coverage
description: What each backup layer actually protects against, and the offsite R2 status.
tags: [audience:internal, platform, money-path]
timestamp: 2026-07-28T00:00:00Z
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

## Postgres (planned, no service yet)

**Status: planned.** Nothing produces a Postgres backup today. No pg-backup
service, bucket, token or secret exists, and no production Postgres database
holds data yet. Issue [#3023](https://github.com/mygogocash/gogocash-monorepo/issues/3023)
covers it, under Amendment A1 (PlanetScale Postgres 18). The backup is a plain,
vendor-neutral `pg_dump -Fc`.

What exists in the repository (synthetic and repo-only):

- `scripts/pg-backup/`: the producer and verifier scripts, the value-free
  manifest and their fake-tool tests. The runbook is
  [scripts/pg-backup/README.md](../../scripts/pg-backup/README.md).
- `scripts/pg-backup/Dockerfile`: the placement-neutral producer image
  (non-root, aws-cli 2.22.35, configured only by environment). Only the round
  trip builds it in CI, and it is never pushed.
- `scripts/pg-backup/railway.json`: draft Railway cron (`0 18 * * *` UTC,
  `restartPolicyType: NEVER`). No secrets, no live service. Do not create the
  Railway service or wire credentials until [#2785](https://github.com/mygogocash/gogocash-monorepo/issues/2785)
  is closed and keys are rotated.
- `pg-backup-roundtrip.yml`: a synthetic dump and restore round trip on two
  digest-pinned `postgres:18` containers, run on PRs that touch the scripts.
- `pg-restore-drill.yml`: a read-only restore drill. It runs on manual dispatch
  only, from `main`, and has no schedule until the first restore-drill PASS is
  ledgered. Do not give Depot secrets until #2785 is closed and keys are rotated.

The planned shape follows the Mongo lane:

- The producer never runs on Depot, which never holds a production database
  credential (zero-loss plan §2.3). The draft service definition is a private
  Railway cron (`scripts/pg-backup/railway.json`). It is not in
  `scripts/railway-config-drift.mjs` because no live service exists.
- Each dump goes to a primary bucket in the production Cloudflare account and
  to an offsite bucket in a separate account.
- Retention follows zero-loss plan §11.1. Both accounts keep `pg_dump` copies
  on a 30-day lifecycle. The offsite bucket lock is at most 30 days, with a
  lifecycle delete at 31 days.
- A weekly drill restores the newest dump into a container with no network and
  compares it with the producer's manifest. Two dead-man heartbeats watch the
  lane: one for the producer and one for the drill.

The founder enablement steps (G1, G2, G3, G7, buckets, tokens, the service and
the schedule) are listed in the runbook. Until they are done, this layer
provides **no** protection.

## Which database is actually protected

**Canonical production Mongo is Railway `rs0`** — see
[production-cutover-status](../delivery/production-cutover-status.md). Railway
native backups protect the live money path.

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
