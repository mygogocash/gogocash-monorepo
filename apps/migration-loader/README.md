# @gogocash/migration-loader

The D3 migration-loader (#3022, plan §6): it reads one mongodump archive,
applies the disposition register, transforms every document with the D2
transform and bulk-loads an empty Postgres target with COPY in primary-key
order, then builds the post-load constraints and reports what it did. A
`verify` command checks a finished load and a `runbook` command renders the
D3 runbook from measured timings.

Nothing here has run against a real archive or a real database. The proof is
the synthetic #3029 archive on PGlite 0.3.16 (`test/load.e2e.test.ts`).
Rehearsals on production archives wait for the gates listed in #3022.

## Commands

```sh
node bin/migration-loader.ts load --archive <path|-> --expect-db <db> \
  --target pglite|psql --out <dir> [--archive-key <R2 key>] \
  [--pglite-dir <dir>] [--psql <binary>] [--register <file>] \
  [--register-status signed|any] [--hmac-key-file <file>] \
  [--scope all|present] [--defer-uniques] [--check-args]
```

`archive-meta` prints one `archive-meta/v1` line (no `--out`, no target; the
image skips mongod for this command):

```sh
node bin/migration-loader.ts archive-meta --archive <path|-> [--check-args]
```

`apply-uniques` builds unique post-load steps that `load --defer-uniques`
skipped as `deferred-empty-oplog`, after `sync-bridge status --wait-past`:

```sh
node bin/migration-loader.ts apply-uniques --archive <path|-> --expect-db <db> \
  --target pglite|psql --load-report <load-report.json> --out <dir> \
  [--archive-key <R2 key>] [--psql <binary>] [--register-status signed|any] \
  [--check-args]
```

| Flag | Meaning |
| --- | --- |
| `--archive` | The archive, gzipped or not; `-` reads stdin. Required. |
| `--archive-key` | The archive's final R2 key. Required for `--target psql`. Its UTC stamp must be later than the last ledgered purge or backfill (`scripts/migration/lib/archive-age.mjs`). |
| `--expect-db` | The application database. Only its collections get their code contracts; `admin`, `config` and `local` are refused. Required. |
| `--target` | `pglite` (in process, for tests and timing) or `psql` (production: `psql \copy` plus pg 8.22.0, connection from the libpq `PG*` environment only). Required. |
| `--register` | The register export; default `docs/migration/disposition-register.json`. |
| `--register-status` | `signed` (default) refuses any row still `proposed`; `any` is for synthetic runs. |
| `--hmac-key-file` | The key for `hmac` rows: mode 0600, at least 64 hex characters. |
| `--out` | A new or empty directory outside the repository and its worktrees; created mode 0700. Required. |
| `--scope` | `all` (default) plans every contract; `present` plans only the archive's namespaces. |
| `--defer-uniques` | Load only. Skip unique post-load steps as `deferred-empty-oplog` under the empty-oplog fallback (runbook Q4). Indexes, triggers and write rules still build. Verify and `apply-uniques` refuse this flag. |
| `--check-args` | Checks the arguments, the archive rule, `--out` and the inputs, then stops: no archive byte is read, nothing connects, nothing is created. |

Exit codes: 0 PASS, 1 FAIL (the run or a check failed; `load-report.json`
says why), 2 refused before any work (usage, inputs, the archive rule,
`--out`, connection environment, or a target that already holds a planned
table: `target-not-empty`).

## What `load` does

1. Plans the target from the archive prelude with the same emitter as the
   D1 draft DDL (`src/target.ts`): schemas, each contract's tables with the
   primary key inline, the codec columns D1 does not have yet (`_extra_bson`,
   `<c>_neg_zero`, `<c>__subtype`), `identity.mycashback_link_owner`,
   `sync.money_conversion_anomalies`, and a `raw__<db>` table for every
   namespace no contract covers.
2. Reads every document. `admin`, `config` and `local` are counted and
   skipped; views and `exclude-ephemeral` collections are counted as
   excluded. Every other document goes through `validateDocument`,
   `applyDisposition` and `toPg`, and its rows are encoded as COPY text
   against the target's catalog and spooled to a private 0700 directory.
   The first failure stops the run; a row is never skipped. A document whose
   key D1's key CHECK refuses fails the run with `key-check` before any COPY.
3. COPYs every table in primary-key order (UTF-8 byte order, as
   `COLLATE "C"`). T0 is the latest oplog `ts` in the archive
   (`t0_source` `last-oplog-ts`). With an empty archive oplog, T0 is the
   `--archive-key` stamp minus 10 minutes, as `{ t, i: 0 }`
   (`archive-key-minus-10m`, plan §6.1). Every parent row gets
   `_src_ts = (t << 32) | i` of T0. Only a pglite run without
   `--archive-key` has no T0 (`empty-oplog`, `_src_ts` NULL); `--target
   psql` requires the key. `_migrated_at` stays NULL.
4. Runs the post-load steps in order: indexes, the code-declared uniques of
   the deferral list built as live (I6), presence triggers, write rules.
   Every step runs and is reported; any FAIL fails the run. Every other
   deferral-list recipe is counted in `deferred_to_flip` and left to the flip.
   The verify's I6 then checks that every built step passed and that each
   built sparse or partial unique holds as many rows, under its own
   predicate, as the census evaluator indexes among the archive documents.

### Deviations from the plan text

- The primary key is created inline with each table, before the load, as
  the D1 draft declares it. COPY then refuses a duplicate key as it arrives
  (`copy-failed`, SQLSTATE 23505) instead of at a post-load build.
- Each table is spooled under its own primary key: the parent under its
  `_id` key, a child under `(parent_id, ordinal)`, the link owner under
  `mycashback_id` and the anomalies register under `(collection, _id,
  path)`. So every table's physical order is its key order.
- A NOT NULL column whose cell is missing fails with `missing-cell` even
  when the column has a default, because COPY cannot apply a default to one
  row.
- I6's Mongo-side count is not the hinted mongod count on the ephemeral copy
  that the plan names. It comes from the census evaluator
  (`uniqueMembership` in `scripts/migration/lib/uniqueness.mjs`, the same
  decision the #3029 census makes) over the disposed archive bytes of the
  documents the load wrote, because the target holds disposed rows. The
  verify report says so with `oracle: "archive-evaluator"`. The mongod
  cross-check belongs to the census mongod slice (#3029). Only built uniques
  with a `WHERE` are compared; a unique the emitter still defers is SKIPPED
  in the load report and is not an I6 failure.
- The plan's "orphans = the D0 census" is checked without mongod and
  without the census's `census.json`. The verify runs the census's scan 7
  (`referencesScan` in `scripts/migration/lib/references.mjs`) through the
  census engine twice: over the disposed archive documents the load wrote,
  and over the documents rebuilt from the target with `toMongo`. Per
  (namespace, path, relation) the two must agree on references, resolvable,
  matched, orphans, orphan targets and unresolvable references. The verify
  report says so with `oracle: "census-evaluator"`, following the I6
  decision. A `census.json` is not compared: its scan 7 runs before the
  disposition over every namespace, so its totals can differ from the loaded
  documents' for a correct load.
- The anomaly reconciliation compares the register with the census's money
  rules (`moneyRulesScan` in `scripts/migration/lib/money-rules.mjs`), run
  through the census engine over the disposed archive documents the load
  wrote. It does not compare the plan's `not_exact_at_scale`, which also
  counts numeric strings. It compares the residue buckets, which count
  doubles only, plus NaN and the infinities, per (collection, path,
  residue_class). The check is exact where the census and `toPg` read every
  currency at one scale. Where they read some rows at two scales, each class
  may differ by at most those rows' count, `currency_unjudged`. Paths kept
  only in ejson are reported as `untyped`. The founder decisions on #3022 of
  2026-10-04 set these rules, and plan erratum 11 records them. The verify
  report says `oracle: "census-evaluator"`. This verify does not read
  `census.json`. The census-side comparison of an already-loaded register
  with that file is `scripts/migration/lib/i3-census-cross-check.mjs` (#3029).

## Image and Railway

`Dockerfile` builds the loader image on the digest-pinned `mongo:8.0.28`
base, with Node from the `NODE_SLIM_DIGEST` image and the PGDG psql 18
client. The bake target is in no group and has no registry tag, so no
cache-warm or deploy run builds it. Two workflows do:
`.depot/workflows/migration-loader-image.yml` builds it on its runner for a
PR, never pushed, and proves it with a synthetic load into a networkless
postgres 18; `migration-image-publish.yml` runs
`depot bake migration-loader` and publishes it by digest only on a founder
dispatch. No agent publishes or deploys it.

Rehearsal 3 runs it in a private `migration-loader` Railway service that the
founder creates. The service's source is this image by digest, not this
repository, so no repository auto-deploy and no watch path applies.
`railway.json` sets only `restartPolicyType` `NEVER` (a failed load stays
failed and never retries on its own) and `numReplicas` 1. The service has no
domain or TCP proxy, and mongod inside it binds 127.0.0.1.

UNVERIFIED: whether Railway reads `railway.json` (config as code) for a
service whose source is an image. Set the same two values on the service
when it is created.

The image copies `docs/migration/ledger` at build time, and the archive rule
reads that copy. Rehearsal 3 therefore needs an image built from a main SHA
whose ledger equals main's at run time (`docs/migration/d3-runbook.md`).

## Output

`<out>/load-report.json` (mode 0600) and one summary line. Every output is
value-free: codes, namespaces, schema, table and column names, declared
paths, archive offsets, SQLSTATEs and HMAC ids under a per-run key that is
never written. Never a document value, a key or a server message.

## Tests

```sh
npm test -w @gogocash/migration-loader
npm run typecheck -w @gogocash/migration-loader
```

The tests use PGlite 0.3.16 and the synthetic archive only; nothing touches
the network or a real database.
