# Raw-zone spike runbook (#3019)

The raw landing zone (`raw.docs`) is adopted only after a spike: replay one
production day through the bridge and adopt if apply p99 is under 1 s and the
growth fits the budget
([zero-loss plan §7.2](./zero-loss-plan.md#72-raw-landing-zone-adopt-after-a-1-week-spike-decision-10),
[decision 10](./zero-loss-plan.md#decision-10)). Under
[Amendment A1](./approved-program.md#amendment-a1-2026-10-02-database-vendor)
the budget test is disk growth beyond the included 10 GB plus backup growth
above 2× disk, measured as spike S8
([A1.4](./approved-program.md#a14-revised-p0-spikes)). The apply p99 < 1 s
criterion is unchanged.

The harness is `apps/migration-loader/spike/raw-zone/`. It writes one
value-free `raw-zone-spike/v1` report: counts, bytes, milliseconds and codes,
never a document value, a connection string or a path from its arguments.

**Status.** The harness is proven on a synthetic recorded day only (the rs0
tier below, with a PGlite target). No production day has been recorded or
replayed. Recording a production day and running the spike against a
throwaway PlanetScale target are founder steps (3019-F-spike); decision 10 is
the founder's and is recorded in #3036.

## What one run does

1. **mongod.** It starts its own loopback mongod 8.0.28 as a fresh
   single-node replica set `rs0`, with a fresh dbpath under the run's
   temporary directory (`--work-dir`), the TTL monitor off (the day's own TTL
   deletes arrive in its oplog), a 1 s periodic no-op and a 3-day pre- and
   post-image window. A mongod that cannot start fails the run at once.
2. **Seed.** `mongorestore --archive` restores the application database
   (`--nsInclude <db>.*`). Pre- and post-images are turned on for every
   collection, any contracted collection the seed lacks is created, and a
   start marker is written; its clusterTime is the stream start and T0.
3. **Target.** The target must hold none of the schemas the spike creates
   (the bridge's `sync` and `raw`, and every contract's domain schema), so a
   loaded or live database is refused (`target-not-empty`) before anything is
   written to it. The run then applies the bridge's schema, the D1 draft and
   the D1 tables of every contract, runs the bridge's own `init` with T0 as
   the archive bounds, and seeds `raw.docs` with every document as the
   source holds it at T0 (the loader's snapshot role).
4. **Bridge.** It runs the bridge's own `run`, composed as
   `bin/sync-bridge.ts` composes it (the real change stream, grouper,
   applier, checkpoint store and writer lock), with three changes: each
   group's `apply()` is timed, the pre-open check has a 0 s margin (a fresh
   replica set holds no 24 h of oplog), and the 5-minute source checks are
   off.
5. **Replay.** `mongorestore --oplogReplay` applies the recorded oplog slice
   while the bridge streams; then an end marker is written. The bridge stops
   once the end marker's group is committed, or when `--deadline-minutes`
   has passed (`end-not-reached`).
6. **Measure.** `pg_database_size`, `pg_total_relation_size('raw.docs')` and
   the WAL bytes between two `pg_current_wal_insert_lsn()` reads
   (`pg_wal_lsn_diff`), before the replay and after the bridge stopped. Then
   `raw.docs` is compared with the source document by document (the sha256
   of the exact bytes after disposition).

The run is a PASS only when the bridge applied the whole replay, is still
`STREAMING`, and `raw.docs` equals the source at the last committed group.
Whether apply p99 is under 1 s is recorded as a fact
(`apply_p99_under_1s`); it never fails a run, because the adoption call is
decision 10.

## The report (`raw-zone-spike/v1`)

| Field                                       | Meaning                                                                                                                                              |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`, `failure`                         | `PASS`, or `FAIL` with the first broken invariant or failed step as a code (for example `bridge-halted`, `oracle-mismatch`).                         |
| `input`                                     | Seed archive bytes, oplog slice bytes, oplog entries and the number of contracts in the registry's directory.                                        |
| `seed`                                      | Collections and documents seeded into `raw.docs` at T0.                                                                                              |
| `groups`                                    | Groups the replay produced: committed after T0 and before the end marker.                                                                            |
| `apply_ms`                                  | p50, p95, p99 (nearest rank, never interpolated), max and mean of those groups' apply transactions, in ms.                                           |
| `apply_p99_under_1s`                        | The decision 10 latency criterion, as a fact.                                                                                                        |
| `pg.database_size_*`, `pg.raw_docs_bytes_*` | Before, after and delta, in bytes. `database_size_delta` is the disk growth the budget test reads.                                                   |
| `pg.wal_bytes`, `pg.wal_bytes_per_group`    | WAL written during the replay, from `pg_wal_lsn_diff`.                                                                                               |
| `backup_growth`                             | Always `{ "source": "planetscale-console-s8", "bytes": null }`: backup growth is not measurable from inside a run and is read from the console (S8). |
| `bridge`                                    | `init` and `run` exit codes, the stored state and halt reason, and whether the end marker's group was committed.                                     |
| `oracle`                                    | Collections compared, documents compared, and the diffs, missing and extra counts.                                                                   |
| `elapsed_ms`                                | The replay's and the whole run's wall time.                                                                                                          |

The report's exact key set and every leaf are checked before it is written;
a refusal names the key path only.

## Running it

The image is the bake target `migration-loader-spike`
(`apps/migration-loader/spike/raw-zone/Dockerfile`): the rehearsal image's
two bases (its node stage and the mongo 8.0.28 runtime with `mongod` and
`mongorestore`), plus the loader, bridge, data-model and db workspaces'
runtime packages. It is a separate target so the rehearsal image's install
closure is unchanged. It is in no bake group and has no GHCR tag, so only an
explicit `depot bake migration-loader-spike` builds it.

```sh
RAW_ZONE_SPIKE_PG_URL='<throwaway target, sslmode=verify-full>' \
  node apps/migration-loader/spike/raw-zone/cli.ts \
    --seed <seed.archive.gz> --gzip --oplog <oplog.rs.bson> --db <application database> \
    --out <report.json> [--work-dir <large volume>] [--deadline-minutes <n>] \
    [--contracts-dir <dir>] [--mongod <binary>] [--mongorestore <binary>]
```

- `RAW_ZONE_SPIKE_PG_URL` names a database created for this run only. It
  must pass the bridge's own URL rules before anything connects:
  `sslmode=verify-full`, exactly one direct host (port 5432 on PlanetScale,
  never a pooler or Hyperdrive host), a database in the path, and TLS checks
  left on. It is never an argument, so it stays out of shell history and the
  process list. Delete the target after the run.
- `--out` must not exist: a report is never overwritten. It is written with
  mode 0600.
- `--work-dir` holds the local mongod's dbpath, so it needs room for the
  restored day.
- Exit 0 PASS, 1 FAIL (the report says why), 2 usage or a refused input
  (nothing ran).

## Recording a day (founder step 3019-F-spike)

A recorded day is a seed archive of the application database at the day's
start and a BSON file of the oplog entries after it. The seed must be
consistent at the slice's first entry: take it from a copy nothing writes to
(for example the nightly archive restored with `--oplogReplay` on a scratch
mongod), and take the slice from the entry right after that copy's last
oplog entry. The rs0 tier records its synthetic day the same way:

```sh
mongodump --uri '<scratch copy>' --db <db> --archive=seed.archive.gz --gzip
mongodump --uri '<source>' --db local --collection oplog.rs --out oplog-dump \
  --query '{"ts":{"$gt":{"$timestamp":{"t":<T>,"i":<I>}},"$lte":{"$timestamp":{"t":<T2>,"i":<I2>}}},"op":{"$ne":"n"},"$or":[{"ns":{"$regex":"^<db>\\."}},{"ns":"admin.$cmd","o.applyOps.ns":{"$regex":"^<db>\\."}}]}'
```

The slice is `oplog-dump/local/oplog.rs.bson`. UNVERIFIED for production:
the role that may read `local.oplog.rs` on the production replica set, and
whether its oplog window covers a full day plus the time the dump takes.
Both files hold production data: they stay on the machine that runs the
spike and are deleted with the target.

## Fidelity limits

- **Transactions.** `mongorestore --oplogReplay` applies a source
  transaction's operations one by one, so a transaction replays as one group
  per operation (observed on mongod 8.0.28 with database tools 100.17.0). The
  group count is then an upper bound of production's, and a multi-operation
  group's latency is not measured as one transaction.
- **Typed tables start empty.** Only `raw.docs` is seeded; a contracted
  document's typed row is written by its first event of the day. Index depth
  on the typed tables is therefore smaller than in production.
- **Typed tables carry `emitContract`'s DDL only** (tables, indexes and live
  uniques), not the loader's post-load steps: the presence triggers, the
  `[unique-not-live]` uniques built as live, the key indexes and the write
  rules. A contracted collection's apply cost is therefore a lower bound.
  Building the target with the loader's own target plan would close this.
- **Images.** A collection created during the day has no pre- or post-images
  on the replay mongod, so its updates are rebuilt from their deltas, which
  reads the source at the event's clusterTime.
- **Rate.** The slice replays as fast as `mongorestore` applies it, not at
  the day's own pace: the bridge sees bursts, so lag is not measured; apply
  latency is per group either way.
- **Where it runs.** The measured latency includes the network path from
  the spike to the target. Run it where the bridge will run (Railway, against
  the PlanetScale region) for a number that means anything.
- **Backup growth** is read from the PlanetScale console (S8), never from the
  report.

## Tests

- `npm test -w @gogocash/migration-loader` runs
  `test/spike-raw-zone.test.ts`: the percentile maths, the value-free report
  schema, the CLI's refusals and its report write, the refusals that come
  before mongod starts, and the static contract of the image and its bake
  target.
- `npm run test:rs0 -w @gogocash/migration-loader` runs
  `test/rs0/spike-raw-zone.rs0.test.ts`. It records a synthetic day on a
  disposable mongod (a seed, then the file's own writes and
  `scripts/migration/d4p-workload.mjs`, which drives insert, update, replace
  and delete on every code contract's collection), dumps the seed and the
  slice, replays them through the harness into PGlite, and checks the e2e
  crash tier's assertion against the live replay mongod: `raw.docs` bytes
  equal a raw snapshot find of every source document at the last committed
  group, the typed rows match `raw.docs`, and the excluded collection has no
  row. It needs `MIGRATION_LOADER_TEST_MONGOD`,
  `MIGRATION_LOADER_TEST_MONGODUMP` and `MIGRATION_LOADER_TEST_MONGORESTORE`;
  without them it skips, and `MIGRATION_LOADER_REQUIRE_RS0=1` turns the skip
  into a failure. No CI job runs it yet.
