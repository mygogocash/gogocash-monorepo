# G0-a: prove `usermycashbacks` is frozen

`usermycashbacks` is the largest collection (about 1.41M documents) and nothing
in this repository writes to it. [G0-a](./zero-loss-plan.md#21-gates) proves
that nothing outside the repository writes to it either, by comparing a
value-free fingerprint of the collection across several weekly archives. If
the fingerprints differ, the G0 action runs and D4 is blocked.

The fingerprint step lives in `.depot/workflows/mongo-restore-drill.yml` (#3038)
and is pinned by `scripts/ci-workflows.test.mjs`. It runs under the standing
exception [D-0](./zero-loss-plan.md#d-0), so the PR merges only after the
founder records D-0 with the #3036 wording.

## What one run emits

After the restore and the collection-floor checks, the drill prints one JSON
line for `gogocash.usermycashbacks` and nothing else:

| Field           | Meaning                                                                      |
| --------------- | ---------------------------------------------------------------------------- |
| `v`             | Output version, always `1`.                                                  |
| `ns`            | The fixed literal `gogocash.usermycashbacks`. No other namespace is emitted. |
| `count`         | `countDocuments({})`.                                                        |
| `max_id_time`   | The creation time of the largest ObjectId `_id`, or `null`.                  |
| `max_createdAt` | The largest `createdAt` stored as a BSON date, or `null`.                    |
| `max_updatedAt` | The largest `updatedAt` stored as a BSON date, or `null`.                    |
| `dbHash`        | The per-collection MD5 from the `dbHash` command (never the database hash).  |

- **Shape guard.** The line must match one exact regular expression: these
  keys in this order, an integer count, ISO-8601 UTC timestamps or `null`, and
  32 lowercase hex characters. Anything else, including an extra field, a
  string where a number belongs or an embedded document, fails the run with
  `G0-a output failed the value-free shape check` and prints nothing else.
  mongosh stdout and stderr go to files under `/tmp/g0a` that are never printed
  and are deleted in the same step.
- **TTL monitor off.** The throwaway server starts with
  `--setParameter ttlMonitorEnabled=false`, and the query refuses to run unless
  `getParameter` confirms it, so no TTL index can delete restored documents
  before they are read.
- **Where it goes.** The step summary line `G0-a fingerprint`, and the artifact
  `g0a-fingerprint-<run id>` (90-day retention). The artifact adds only
  `archive_key`, `archive_sha256` and `run_id`, which the drill already prints.
- **Restore dead-man.** A run with an exact `archive_key` no longer pings
  `RESTORE_DRILL_DEADMAN_URL`: an old archive proves nothing about the newest
  one. The weekly schedule, or a dispatch without a key, still pings it.
- **Dispatch-only.** The step runs only when the drill is dispatched with
  `g0a_fingerprint=true`. The weekly schedule never runs it, so G4's scheduled
  restore PASS cannot depend on it, and production archives are fingerprinted
  only on a founder dispatch under D-0. For a continuous frozen check until the
  flip, dispatch it weekly for the newest archive.

Every restore-drill run (schedule and dispatch) also writes the archive
reader's value-free `<key>.meta.json` evidence after download: prelude
`server_version` and oplog `first_ts` / `last_ts` only. The full CLI line never
reaches the log; the artifact is `archive-meta-<run id>` (90-day retention).
That evidence is independent of `g0a_fingerprint`.

## Before the first dispatch (founder)

1. Record D-0 in the [ledger](./ledger/README.md) with the #3036 wording, which
   lists the max `_id` time and max `createdAt`/`updatedAt`, and acknowledge the
   drill changes above. Then merge.
2. Confirm from the last `mongo-backup` run log that `BACKUP_RETENTION_DAYS` is
   unset ("keeping all archives"). Do not set it (#3028) until the G0-a result
   is in the ledger.
3. Choose at least four weekly archives spaced at least 7 days apart, plus the
   newest. Each needs a `<key>.sha256` sidecar and an oplog section, so only
   archives produced after the 2026-07-28 producer change qualify, and some
   nights in August have no archive at all. Read the key names from the
   Cloudflare dashboard; never download an archive locally.
4. Keep the drill image at `mongo:8.3.7` for the whole campaign. The comparison
   assumes one server version; if the image changes, re-run every archive.

## Dispatch

Run one archive at a time and wait for each run to finish. The workflow queues
instead of cancelling, but serial runs keep the run ids in order. Avoid Monday
05:00–06:00 UTC so the scheduled G4 run is not delayed.

```bash
depot ci dispatch --org <depot org> \
  --repo mygogocash/gogocash-monorepo \
  --workflow mongo-restore-drill.yml --ref main \
  --input archive_key=mongo/railway-<UTC stamp>.archive.gz \
  --input g0a_fingerprint=true \
  -o json
```

For the newest archive, dispatch with only `--input g0a_fingerprint=true` (no
`archive_key`); the scheduled run does not fingerprint. Each run must be green,
with a `G0-a fingerprint` summary line and a `g0a-fingerprint-<run id>`
artifact. Read only the summary and the fingerprint JSON.

The first dispatch is also the step's first run under real `mongosh` and the
`mongo:8.3.7` entrypoint; in-repo tests exercise it only through a node:vm fake
of the query and a fake `docker`. If it fails, nothing is printed but a fixed
error line, and the scheduled drill is unaffected.

## Compare and record

| archive_key | archive_sha256 | run_id | count | max_id_time | max_createdAt | max_updatedAt | dbHash |
| ----------- | -------------- | ------ | ----- | ----------- | ------------- | ------------- | ------ |
|             |                |        |       |             |               |               |        |

- **Frozen** when `count`, `max_id_time`, `max_createdAt`, `max_updatedAt` and
  `dbHash` are identical in every row. The first three columns differ by
  design.
- Record the table and the verdict as a signed ledger entry, with
  `step_id: g0a-usermycashbacks-frozen`, `environment: production` and the run
  ids in `run_id`.
- **If any value differs**, run the G0 action in plan §2.1: the notice §17
  incident assessment within 72 h, containment, D4 blocked, and the
  disposition of the rows recorded with counsel under #2229.
- **If a run fails the shape guard**, it produced nothing. Fix the cause in a
  reviewed PR; never widen the shape without a D-0 change.

## Archive-side CLI (fixtures, no mongod)

`packages/data-model/bin/g0a-fingerprint.ts` fingerprints `gogocash.usermycashbacks`
from a mongodump archive without restoring it. It walks raw BSON only and
prints the same `{v, ns, count, max_id_time, max_createdAt, max_updatedAt, dbHash}`
shape as the drill. `dbHash` here is the MD5 of that namespace's document bytes
in `_id`-value order, so dump order cannot change it. It is **not** mongod
`dbHash`. Do not put an archive-side line and a drill artifact in the same
comparison table.

```bash
npm run archive:g0a -w @gogocash/data-model -- <archive.gz>
npm run archive:g0a -w @gogocash/data-model -- compare <a.json> <b.json> [...]
```

Compare prints `{"v":1,"verdict":"frozen","compared":N}` (exit 0) or
`{"v":1,"verdict":"differs","fields":[...]}` (exit 1). Extra keys such as
`archive_key` are ignored. Tests use synthetic archives only; a production
archive is a founder dispatch of the restore drill.

## Synthetic proof

- `npm test -w @gogocash/data-model -- test/archive/g0a-fingerprint.spec.ts`
  builds synthetic archives that plant emails, phones, tokens and string ids,
  and asserts none of them reach stdout. Dump order does not change the
  fingerprint; a nested field change changes only `dbHash`. Compare mode
  reports `frozen` or the field names that differ.
- `node --test scripts/ci-workflows.test.mjs` runs the drill query verbatim in
  `node:vm` against fake mongosh data (documents with emails, phones, tokens,
  string ids and string dates, none of which may reach the output), runs the
  shell guard against good and hostile synthetic mongosh output, and runs the
  dead-man step with a fake `curl`.
- `dbHash` stability: on a local mongod 8.0.28 with synthetic documents, two
  servers loaded in different insertion orders, one with an extra index and one
  with an extra collection, gave identical fingerprints; a restart did not
  change them; a nested `$set` that left `updatedAt` alone changed only
  `dbHash`. Still open: the same proof on `mongo:8.3.7` through
  `mongodump --oplog` and `mongorestore --oplogReplay`, on synthetic data
  only (for example the `docker-compose.e2e.yml` replica set), never on an R2
  archive.
