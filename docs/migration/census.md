# D0 census runbook (#3029)

The D0 census reads one mongodump archive and reports its namespaces, shapes,
edge cases, ids, dates, money rules, indexes and writer map, then emits one
live data contract per namespace ([zero-loss plan §3](./zero-loss-plan.md#3-stage-d0-census-and-data-contracts-counts-and-shapes-only--2--3-ew)).
Its outputs hold only namespaces, normalised paths, BSON type names, counts
and HMAC ids under a per-run key that is never written anywhere
([§14.1](./zero-loss-plan.md#141-output-contract)).

**Status.** The engine is proven on synthetic data only: the fixture
(`scripts/migration/test/fixtures/synthetic-archive-writer.mjs`) and, for the
mongod checks, the synthetic seed archive restored into mongod 8.0.28. It has
never read a real archive. It must not run on one until the G1 (#3031), G2 (#2785)
and [decision 1](./zero-loss-plan.md#decision-1) (#3036) ledger entries exist
([§2.1](./zero-loss-plan.md#21-gates), [§2.2](./zero-loss-plan.md#22-migration-ledger)).

## Code inventory after #3332 (2026-10-07)

<a id="code-inventory-after-3332-2026-10-07"></a>

The D0 census (#3029) and the G6 collection lock must cover every code-known
collection. PR #3332 (merged as `248c39d`) added the collection and pending
state. PR #3368 (merged as `f83d455`) advanced the `fx_rate_snapshots` code
contract to v2:

| Item | Kind | What it is | Postgres mapping |
| --- | --- | --- | --- |
| `fx_rate_snapshots` | collection | Last-good FX rates (BOT daily, exchangerate-api fallback), persisted so they survive restarts. Contract v2: optional `period` is the BOT published calendar day actually used; `source` stays required. Documents from exchangerate-api, and rows written before this field, have no `period`. | `money_core.fx_rate_snapshots` via `domains.json` module `fx` (W7) |
| `ingest_fx_pending` | pending state on `conversions` | SEA orders stored Pending in original currency until a USD rate is available | `money_core.conversions.ingest_fx_pending` (same table as `conversions`) |

`docs/migration/g6-plan.lock.json` lists `fx_rate_snapshots`. The code
contracts are `packages/db/contracts/code/fx_rate_snapshots.json`
(`contract_version` 2) and the `ingest_fx_pending` path on
`packages/db/contracts/code/conversions.json`.
The approved program's 108-collection count is the 2026-09-27 snapshot; D0
reconciles the live number. This inventory is so a later census does not
treat them as unknown.

## What it reports

| Scan                       | Module                                     | Output                             |
| -------------------------- | ------------------------------------------ | ---------------------------------- |
| 1 Namespaces               | `lib/namespaces.mjs`                       | `namespaces` section               |
| 2 Keys                     | `lib/key-census.mjs`                       | `keys` section                     |
| 3 BSON edges               | `lib/edge-census.mjs`                      | `edges` section                    |
| 4 Ids, 5 Dates             | `lib/id-date-census.mjs`                   | `ids` and `dates` sections         |
| 6 Uniqueness, 7 References | `lib/uniqueness.mjs`, `lib/references.mjs` | their own sections                 |
| 8 Money                    | `lib/money-rules.mjs`                      | `money` section                    |
| 8 Indexes                  | `lib/index-reconcile.mjs`                  | `indexes` section                  |
| 10 Writer map              | `lib/writer-map.mjs`                       | `writer_map` section               |
| 9 Sizes, mongod checks     | `lib/mongod-checks.mjs`                    | `mongod` section                   |
| Contracts                  | `lib/contracts.mjs`                        | `contracts/<db>.<collection>.json` |

Path segments are value-free by construction. In a collection with a code
contract (`packages/db/contracts/code`), a name is printed only when the
contract declares it at that parent path; every other name becomes
`<key:undeclared>`, children of a declared Mixed path are `<map>`, and more
than `MAP_THRESHOLD` distinct undeclared names at one level fold into `<map>`.
Collections without a contract fall back to value-like normalisation
(`<key:digits>`, `<key:opaque>` and the like). The edge census also counts
collisions across documents under each final parent path:
`level_case_collisions`, `level_suffix_collisions`,
`level_truncation_collisions` and `level_names_unchecked`.

`fx_rate_snapshots` (#3009): optional `period` is the Bank of Thailand
published calendar day actually used. `source` stays required and names the
provider. Documents from exchangerate-api, and rows written before this
field, have no `period`.

Scan 9 (sizes) and the mongod-side checks need the restored mongod: see
[the mongod checks](#the-mongod-checks-scan-9-and-the-restored-copy).

### Money rules (scan 8)

The field list is the committed inventory,
`apps/api/scripts/money-field-inventory.ts`. The rules are those of
`npm run audit:money-precision`, ported from decoded values onto raw BSON,
with one change: the audit's tolerance test is replaced by plan I3's
exactness test from `@gogocash/money`. A value is `not_exact_at_scale` when
its shortest round-trip decimal has more fraction digits than its asset
scale, so `0.1 + 0.2` THB is counted, in the `<= 1e-7` residue bucket.

Per inventory field and namespace the census counts rows (one per document,
or one per array element for a `$[]` field), the BSON type split, `missing`,
`null`, `other`, `nan`, `infinity`, `negative_zero`, `negative`, `zero`,
`numeric_string`, `non_canonical_numeric_string`, `not_exact_at_scale`,
residue buckets (`le_1e_7`, `le_1e_6`, `gt_1e_6`; doubles only),
`beyond_safe_integer`, `exceeds_numeric_78` (on-chain base units only), the
value scale of each finite value, and per-currency rows for by-field scales.
A missing or unrecognised currency, and every finite Decimal128, is counted
in `scale_unchecked` instead of being judged against a guessed scale. The
module header in `lib/money-rules.mjs` defines every counter.

### Indexes (scan 8)

The index half of scan 8 reads each namespace's live indexes from the
archive's namespace metadata and joins them with the indexes its code
contract declares (matched by collection name, in any database). The `_id_`
index is left out on both sides. Each index gets one status:

- `match`: a live index with the code index's name and definition;
- `definition-mismatch`: the code index's name, another definition. The row
  lists the names of the differing options (`key`, `unique`, `sparse`,
  `partialFilterExpression`, `expireAfterSeconds`, `collation`, `weights`,
  `default_language`, `language_override`), never their values;
- `name-mismatch`: the code index's definition under another name, reported
  by the code name;
- `code-only` and `live-only`: no counterpart.

A definition compares the key (field order and direction), unique, sparse,
the partial filter (numbers by value, key order ignored, a `$type` operand by
its sorted type names), the TTL, the collation (on the fields code sets, the
rest against ICU's root defaults, which are the `en` ones; the simple locale
is no collation) and the text options. A locale whose own defaults differ,
such as `th` (alternate `shifted`), and a semantic equal spelled differently,
such as a redundant `$exists: true` beside `$type`, report a
`definition-mismatch` even when Mongo would treat both sides the same. That
fails safe: the code index keeps `source: "code"`.

Rows stay value-free. Code index names are code. A live-only row prints its
normalised name and key paths, its option names, a TTL that is a count, and
its partial filter only when every term is a `$type` or `$exists` test. A
live-only index that a contract cannot hold that way is `withheld`, with the
reason: `name` or `field` (normalised to a token), `key` (a key kind a
contract cannot hold value-free: `text`, whose weights and language options
have no contract field, or `2d` and `geoHaystack`), `partial_filter` (a
literal or another operator), `collation` (its locale is a literal) or `ttl`
(not a count). Each namespace also lists `enforced`: the paths with a
single-field live unique or TTL index that has no partial filter, since a
partial one guards only the documents its filter selects. A namespace with
no prelude entry, or with an entry that lists no index at all (not even
`_id_`, which the archive reader cannot tell from absent index metadata), is
reported as `metadata: missing`. The section counts statuses and withheld
indexes. Mismatches are reported, not blocking: scan 6 re-checks every live
and code unique over the documents.

A withheld index is in no contract, so it is not in the D1 DDL either, and
`deferred-constraints.md` does not list it. Before D1 is reviewed, check every
withheld `live-only` row whose `options` include `unique` or `ttl`: Mongo
enforces it, and the DDL alone will not show it. In the synthetic fixture,
`withdraws` `tx_hash_1` (a case-insensitive partial unique) is such a row,
and its code counterpart `uniq_withdraw_tx_hash_ci` is `code-only`.

### Writer map (scan 10)

The writer map lists, per collection, the files that the committed code
contracts (`packages/db/contracts/code`) say **reach** it: the schema file
whose `createForClass` defines its model, and every file that opens it raw,
including constant-named sites such as `RATE_LIMIT_HITS_COLLECTION`. It is
"reachable from", not "writes": a code ref proves that a file names the
collection, not that it writes to it, and an injected model reaches the
collection from files no ref lists. The section carries
`basis: reachable-from-code-refs` to say so.

Boot seeders, R2-deleting jobs, side-effect jobs and scheduler sites come
from the [freeze manifest](./freeze-manifest.json) (#3157), which keys each
writer `file#Class.method`: a `data-write` lifecycle hook is a boot seeder,
and `r2_delete_jobs`, `side_effect_jobs` and `scheduler_sites` are taken as
listed. `manifest_rows` lists each row once with its roles, its side effects
(merged across the lists it appears in) and the collections its file
reaches, in two lists (`manifest_join: code-ref-or-schema-import`):

- `collections_by_code_ref`: the file is one of the collection's code-ref
  files;
- `collections_by_schema_import`: the file value-imports the collection's
  schema file (`import { User } from './schemas/user.schema'`, not
  `import type`), which is how an injected model reaches it. One import hop,
  relative or `src/` specifiers only.

Each collection lists the rows that reach it under `boot_seeders`,
`r2_delete_jobs`, `side_effect_jobs` and `scheduler_sites`. The join is per
file, not per method: a row reaches every collection its file reaches, and a
cron that delegates to a service in another file reaches none. Such a row
keeps both lists empty and is counted in `manifest_rows_unjoined`; review
those by hand before G6 or the §9.3 freeze relies on the map.

Collections that `packages/db/ddl/domains.json` splits across Postgres
schemas (`users` and `offers`) get one `field_groups` row per group: the
table's own schema, resolved as the D1 draft resolves it, with the remaining
top-level fields, and each split group with its listed fields. A reaching
file is listed under a group (`files_naming_a_field`) when its source names
one of the group's fields as a whole identifier (`field_split:
file-names-a-field`), so the list is a superset of the files that use the
field. A file that names none of the collection's fields may touch any
group: it is listed under `files_naming_no_field` on every row of the
collection instead.

The manifest and every source the join reads must exist; a missing one, or a
manifest key the report could not print, stops the census. The apps/api
freeze-manifest sweep keeps the manifest and the code in step.

It also reconciles the archive: each namespace outside the system databases
is `code-known`, `view` or `unknown`, and each code collection is `observed`
or `code-only`. The [W0 canary](#the-w0-canary-scan) namespace is `canary`
and stays out of the reconciliation.

### Live contracts

`lib/contracts.mjs` builds one contract per namespace outside the system
databases (views excepted) from the value-free census result and the code
contracts, and validates each with `validateContract` from `@gogocash/db`:

- `namespace.db` and `namespace.collection` come from the archive, and
  `source` is `preview` or `live`;
- observed paths carry `observed_types` and presence counts from the key
  census; declared paths the census never saw stay, with `source: "code"`,
  `observed_types: {}` and `presence: null`;
- code refs, options, declared types, money scales and constraints come from
  the code contract;
- indexes come from the `indexes` section, sorted by name. A code index the
  archive holds (`match`, or `name-mismatch` under code's name) carries the
  run's `source`; a `code-only` or `definition-mismatch` one keeps
  `source: "code"` and its code definition, so a live option that differs
  from code never enters a contract. Each live-only index that was not
  withheld is rebuilt from its row, with the run's `source` and
  `autoIndex_effective: false`. From a `--source live` run, `generate-ddl`
  therefore creates a live-confirmed unique instead of deferring it as
  `[unique-not-live]`;
- every disposition is `unknown`: D0 decides them.

`mongo_enforced` is filled only where the census knows it. Without a
validator, Mongo enforces none of `required`, `enum`, `min`, `max` and
`match`, so they are `no`. With a validator they are `unknown`, which the
schema refuses for a live contract, so a live run fails closed until someone
evaluates the validator. A `unique` or `ttl` constraint is `yes` when its
path has a single-field live unique or TTL index without a partial filter
(`enforced`) and `no` otherwise, so a partial live unique gives `no`. For a
namespace whose index metadata is missing it is `unknown`, so a live run
fails closed there too.

## Run it on the synthetic fixture

```sh
node scripts/migration/census.mjs --fixture --source preview --out /tmp/census-fixture
npm run test:migration-scripts
```

`--source` is required and is `preview` or `live`: it is the `source` of
every emitted contract, so the operator states which data the run read.

`--out` must be outside the repository and all of its worktrees, and its
parent must exist. It must be new, or an empty directory that is not a
symbolic link. The census creates it (or opens it without following a link)
with mode 700 before it reads anything, then checks its real path again.
Before every write it checks that the directory is still the same one (same
device and inode, same real path, still outside the repository) and stops
with `OUT_CHANGED` or `OUT_INSIDE_REPOSITORY` if not. It writes, each with
mode 600 and never over an existing file:

- `census.json` and `census.md`, the value-free report. `census.json`'s
  `archive` object is the archive identity: `key_shape`
  (`mongo/<label>-<YYYY-MM-DDTHHMMSSZ>.archive.gz` and the stamp's calendar
  parts, never the label), `content_sha256` when the caller passed
  `--content-sha256`, `server_version` from the prelude, and `oplog.first`
  and `oplog.last` as `{seconds, increment}` when the oplog section has
  entries. An empty oplog records no timestamp.
- `contracts/<db>.<collection>.json`, one live contract per namespace, each
  checked with `validateContract` before anything is written.

`--check-args` checks the arguments, the archive rule below and `--out` the
same way, but creates and writes nothing and reads only the ledger entries;
the workflow uses it before it fetches an archive.

Exit 0 means written with no blockers, 3 written with blockers (the fixture
trips two on purpose), 1 a failure (the archive, the census or a contract
check), 2 a usage error, an archive the archive rule refuses, a missing or
malformed `--canary-file` or `--mongod-checks` file or a refused `--out`. The
blockers are the counters in `census.json`'s `blockers` object:
`malformed_documents`, `unexpected_nonempty_databases`,
`namespaces_without_metadata`, `unknown_namespace_types`,
`unique_checks_not_evaluated`, `unique_checks_with_parallel_arrays` and
`type_index_checks_not_evaluated`, and with `--mongod-checks` also
`validate_invalid_documents`, `count_mismatch`, `restored_index_mismatch` and
`indexed_count_mismatch` ([the mongod checks](#the-mongod-checks-scan-9-and-the-restored-copy)).

## The mongod checks (scan 9 and the restored copy)

The census reads the archive's raw documents. Plan §3 also uses the restored
mongod, for counts, hinted index counts, `validate` and `dbHash` only, and
scan 9 reads its sizes there. The committed mongosh script
`scripts/migration/mongod-checks/checks.mongosh.js` runs on the restored copy,
and `census.mjs --mongod-checks <file>` compares its one-line output with what
the census read from the same archive.

```sh
node scripts/migration/census.mjs --mongod-plan --expect-db gogocash > plan.json
CENSUS_MONGOD_PLAN="$(cat plan.json)" docker exec --env CENSUS_MONGOD_PLAN <container> \
  mongosh --quiet --file /census/mongod-checks/checks.mongosh.js > mongod-checks.json
node scripts/migration/census.mjs <archive arguments> --mongod-checks mongod-checks.json
```

- **The plan.** `--mongod-plan` prints the expected databases and every
  unique index the committed code contracts declare (185 today, about 27 KB).
  It is code-derived and holds no data. The script reads it from
  `CENSUS_MONGOD_PLAN`.
- **The script.** `docker exec` only, so the container stays off the network.
  It runs an `fsync` first, so `validate` does not skip a table the restore
  still holds open. Then, for every collection outside `admin`, `config` and
  `local` (names starting with `system.` are left out), it runs
  `validate({ full: true, checkBSONConformance: true })` (the valid flag and
  counts only, never a message), `dbHash`, an exact aggregate count,
  `collStats` (count, size, storageSize, totalIndexSize, avgObjSize),
  `listIndexes`, and a count hinted to each live unique index. It also runs
  `dbStats` per database. Last, for each code unique of the plan whose
  collection exists, it builds a temporary **non-unique** twin with the code
  definition, counts through it and drops it. A non-unique build cannot stop on
  a duplicate, and so no build error can quote a value. These temporary indexes
  are the only write, and they go to the throwaway copy after `listIndexes` has
  run. When a twin's build fails, the script counts through an index
  `listIndexes` returned with the same membership instead, if there is one:
  the same key in order, sparseness, partial filter and collation, under any
  name, unique or not. mongod refuses the twin (code 85,
  `IndexOptionsConflict`) exactly when such an index exists. That is the usual
  Mongoose case, where code turned an `index: true` into `unique: true` and
  the live index stayed non-unique. A failed command is recorded by its server
  error code only.
- **The line is sensitive.** It holds index specs (a partial filter can hold a
  literal) and the `dbHash` md5s, so it is handled like the archive: written
  next to it, never printed, and shredded with it. The census reads it before
  it creates `--out` (not under `--check-args`, which runs before the restore)
  and parses it strictly. Every key must be known, every count a non-negative
  safe integer and every name a plain namespace, and each code unique must sit
  at its position in this checkout's plan. Anything else exits 2 with a fixed
  code and a location built from known keys, never a value.

The `mongod` section is value-free like every other: namespaces, labels,
counts, normalised index names, the names of the index options that differ,
and HMAC ids. Per namespace it reports:

- `validate`: `valid`, `invalid` or `failed`, with the invalid and
  non-compliant document, corrupt record, error and index-entry counts.
  Warnings are counted, not judged. The `fsync` before them is judged: when
  it fails, validate may have skipped a table in use with only a warning, so
  the section reports `fsync: "failed"` and blocks;
- `db_hash`: the collection's md5 as an HMAC under the run key, so it compares
  only within one run;
- `documents`: the archive's count against the restored exact count;
- `sizes` (scan 9), plus `databases` with each database's `dbStats` sizes;
- `indexes`: the archive metadata's specs against `listIndexes`, by name. A
  spec matches when every option the archive states is equal on the restore.
  Numbers compare by value, objects in any key order, and the key in order.
  The restore may add the values mongod fills in itself (`v` 2, the text and
  2dsphere defaults, the collation fields a locale leaves to its defaults), a
  simple-locale collation matches none, and a text key compares in mongod's
  `_fts`/`_ftsx` form;
- `hinted`: every unique check scan 6 evaluated, joined with its hinted count.
  A live or live-and-code check is counted through its live index, and a
  live-and-code check also through its code twin (both counts must agree). A
  code-only check is counted through its twin, or through the index with the
  same membership when the twin's build failed.

**The I6 cross-check** (the founder decision on #3022). For every unique check
scan 6 evaluated, the hinted count on the restore must equal scan 6's
`indexed_documents` (`lib/uniqueness.mjs`). The D3 verify check I6 relies on
that evaluator, so a mismatch invalidates I6's PASS, and it blocks here.
There are two non-blocking statuses. `not_buildable` is a code unique whose
build failed and whose partial filter uses an operator mongod refuses for
every partial index, such as
`mycashbackclaimotps.uniq_live_mycashback_claim_contact` with its `$ne`
filter. The library decides this from the code definition alone: anything
other than equality, `$eq`, `$exists: true`, `$gt`, `$gte`, `$lt`, `$lte`,
`$type`, `$in`, `$and` and `$or`. mongod can hold no such index, and the D1
emitter defers a code-only unique, so I6 never compares it either. Every
other failed build is `not_counted` and blocks: an `IndexOptionsConflict`
with no index found to count through, the 64-index cap, an interrupt, or a
key the script cannot spell in order. `no_census_check` is a hinted count
for no evaluated check.

The section adds four blockers, each a count:

- `validate_invalid_documents`: invalid, non-compliant and corrupt documents,
  at least 1 for each collection whose `validate` failed or was not valid,
  and 1 when the `fsync` failed;
- `count_mismatch`: namespaces whose presence, type or document count differs
  between the archive and the restore, or whose count failed;
- `restored_index_mismatch`: indexes missing on the restore, extra on it or
  defined differently, plus each `listIndexes` that failed;
- `indexed_count_mismatch`: evaluated unique checks whose hinted count differs,
  is missing or failed (a code twin that failed to build included, unless it
  is `not_buildable`), or whose name is ambiguous after normalisation.

### Test tiers

- **Unit**, in `npm run test:migration-scripts`:
  `scripts/migration/test/mongod-checks.test.mjs` runs the script file
  unchanged against a model of a restored fixture. It covers the parser and
  its refusals, the value-free outputs (no md5, literal or canary) and each
  negative control, with a blocker case for every path: validate (not valid,
  index entries, a failed `fsync`), presence and type, a code twin that
  disagrees on a live-and-code unique, ambiguous names, and a failed twin
  build with and without an index of the same membership.
- **Real mongod.** `scripts/migration/test/rs0/census-mongod.rs0.test.mjs`
  restores the synthetic seed archive (`lib/synthetic-seed.mjs`
  `buildSeedArchive`), runs the script and the census CLI with a planted W0
  canary, and requires a hinted count equal to `indexed_documents` for every
  unique. Its negative controls each raise their own blocker:
  - an index dropped after the restore gives `restored_index_mismatch`;
  - a document inserted into a partial unique's filter gives
    `indexed_count_mismatch`, with `count_mismatch` for the extra document;
  - a document moved out of that filter, with the count unchanged, gives
    `indexed_count_mismatch` alone;
  - a count drift gives `count_mismatch`;
  - a variant seed whose live index for that partial code unique stayed
    non-unique: mongod refuses the twin, the count goes through the live
    index and matches, and a document moved out of the filter gives
    `indexed_count_mismatch` alone.

  Every run's outputs pass the canary scan.

  ```sh
  CENSUS_MONGOD_BIN=<path to mongod 8.0.28> CENSUS_REQUIRE_MONGO=1 npm run test:census-rs0
  ```

  Without a backend the suite skips, and with `CENSUS_REQUIRE_MONGO=1` that
  fails the run. A local binary is restored through the driver, or through a
  real `mongorestore` when `CENSUS_MONGORESTORE_BIN` names one, and runs the
  script through a synchronous driver bridge.
  `.depot/workflows/census-mongod-rs0.yml` runs the same suite on PRs against
  the pinned `mongo:8.0.28` image, with the image's own `mongorestore` and
  `mongosh`.

## The W0 canary scan

Unit tests prove each reporter value-free with fixture canaries. The W0 scan
([approved program §13 W0](./approved-program.md#s13-w0),
[plan §14.1](./zero-loss-plan.md#141-output-contract)) proves it for one real
run: a per-run random token rides through the census inside synthetic
documents, then every sink the run wrote is searched for it.

```sh
node scripts/migration/canary-scan.mjs plant --dir /tmp/census-canary
node scripts/migration/census.mjs --fixture --source preview --out /tmp/census-fixture \
  --canary-file /tmp/census-canary/canary.bson > /tmp/census-sinks/census-output.log 2>&1
node scripts/migration/canary-scan.mjs scan --dir /tmp/census-canary \
  /tmp/census-fixture /tmp/census-sinks
```

(`mkdir -m 700 /tmp/census-sinks` first; the fixture run exits 3, its two
deliberate blockers.)

- **Plant.** `plant` writes a fresh token (16 random bytes as 32 hex,
  `<dir>/token`) and the synthetic BSON documents that carry it
  (`<dir>/canary.bson`), each mode 600 in a new or empty mode-700 directory,
  and prints the document count only. The documents hold the token as a
  string `_id`, string values (one between characters that JSON escapes),
  array items, names and values in a map-like (Mixed) subdocument, an
  undeclared top-level name and a binary payload. The token is never printed,
  passed in an argument or put in the environment.
- **Feed.** `census.mjs --canary-file <canary.bson>` reads and checks the file
  before it creates `--out` (in `--check-args` too) and appends its documents
  to the archive stream in the synthetic namespace `sync_canary.census_w0`, so
  every scan walks them like archive documents. They are counted in the
  totals and in the key and edge sections, listed under the `namespaces`
  section's `canary` list (their database has the status `canary`) and in the
  writer map as `canary`, but kept out of every blocker, out of the writer
  map's reconciliation and out of the contracts. An archive that already holds
  that namespace stops the run (exit 1, `CANARY_NAMESPACE_IN_ARCHIVE`). The
  namespace names no code-contracted collection, so the canary's names are
  rendered with the uncontracted rules (`<key:opaque>`); the contracted
  rules (`<key:undeclared>`, `<map>`) keep their fixture-canary unit tests.
- **Scan.** `scan` first checks that `canary.bson` still holds the token (a
  canary without it would make every scan pass), then reads every sink, a
  file or a directory taken recursively. It searches for the token raw and
  upper-cased, as hex of its bytes in either case, as base64 and base64url at
  each of the three byte alignments, and JSON-escaped (`\uXXXX`, either case;
  plain JSON and canonical EJSON leave a hex token as it is, and EJSON's
  binary form is the base64 one). A sink that is missing, a symbolic link or
  not a regular file fails closed. A hit prints only the sink file's path,
  with any name that holds the token replaced, never the form, the offset or
  the bytes around it.

| Exit | `plant`           | `scan`                                                                       |
| ---- | ----------------- | ---------------------------------------------------------------------------- |
| 0    | planted           | no sink holds the token                                                      |
| 1    | n/a               | a sink holds the token; one line per sink file                               |
| 2    | a refused `--dir` | a usage error, a missing or linked sink, or an unusable token or canary file |

`scripts/migration/lib/canary-scan.mjs` is dependency-free (node built-ins
and the data-model BSON walker), so another pipeline reuses it as is: the D2
round-trip job (#3025) and the D3 rehearsal workflow (#3022) can feed the
same `canary.bson` to their reader and scan their own sinks with `scan`.

In the workflow the census prints into `CENSUS_SINK_DIR/census-output.log`
instead of the job log, the step summary is staged in `CENSUS_SINK_DIR`, and
the scan runs after every write and before the upload. A hit fails the job,
and then the upload does not run, the staged summary is withheld (the job
page shows only the scan outcome) and the captured census output is never
printed. Outputs written with no canary document counted fail the scan too.

## The archive rule

Plan [§3.1](./zero-loss-plan.md#31-stage-d05-sensitive-field-disposition-gate-1--gate-2-before-full-snapshot-d2-d3-and-d4)
allows only an archive newer than the last apply: an archive taken before a
purge or backfill still holds what it removed. `--archive` therefore needs
`--archive-key`, the archive's final R2 key,
`mongo/<label>-<YYYY-MM-DDTHHMMSSZ>.archive.gz`. Before it checks `--out` or
reads a byte, the census compares that key's stamp with the ledger in its
own checkout (`docs/migration/ledger/entries`), through the shared guard
`scripts/migration/lib/archive-age.mjs` that the loader will also use:

- The archive's time is the key stamp, which `scripts/backup/mongo-r2-backup.sh`
  takes before mongodump starts and keeps across a retry, so it never
  postdates the data. R2 `LastModified` is the end of the upload and the
  prelude carries no time, so neither is used. A `.incoming/` key is refused.
- Every entry whose `step_id` starts with `purge-` or `backfill-` is an apply,
  whatever its environment, its `result` (a FAIL may have changed part of the
  data) and whether it is signed yet. A `step_id` that is not lowercase
  kebab-case (`Purge-...`) cannot be classified and fails closed; the ledger
  check refuses it too. So does an entry with a second `step_id` or
  `applied_at` line, since only the first is read: the ledger check refuses
  any repeated field.
- An apply's time is its `applied_at` front-matter field: strict ISO 8601 UTC,
  `YYYY-MM-DDTHH:MM:SSZ` with up to three fraction digits, no earlier than the
  moment the apply **finished**. Round up, never down. `approved_at` comes
  before the apply, so it cannot stand in. An apply that arms TTL deletion
  (`backfill-gototrack-detection-retention`) finishes only when the server
  has deleted the rows it expired, so `ops-run` takes that time only once no
  row past its deadline remains.
- The archive passes only when its stamp is strictly later than the latest
  `applied_at`. An archive stamped in the same second as the apply is refused.

| Code                                | Meaning                                                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `ARCHIVE_KEY_INVALID`               | The key is not an exact final backup key with a real UTC time                                           |
| `ARCHIVE_NOT_NEWER_THAN_LAST_APPLY` | Take a fresh archive after the last apply                                                               |
| `LEDGER_APPLY_TIME_MISSING`         | An apply entry has no valid `applied_at`, so no archive can be shown newer                              |
| `LEDGER_ENTRY_UNREADABLE`           | An entry has no front matter or no lowercase kebab-case `step_id`, or repeats `step_id` or `applied_at` |
| `LEDGER_UNREADABLE`                 | The entries directory is missing, or it or an entry cannot be read                                      |

Each prints `census: <code> ...` and exits 2 with nothing created or read.
The message may name a step id, an entry's file name and UTC times; it never
prints the key, a path or anything else an entry holds. There is no flag for
the ledger's location, so a run cannot be pointed at an empty one, and
`entries/.gitkeep` keeps the directory in every checkout, so a missing one
fails closed.

## Run it on an archive (after the gates)

Only the founder or Automation dispatches
`.depot/workflows/migration-census.yml`, from `main`, with:

- `archive_key`: the exact R2 key of a post-purge archive, stamped after the
  `applied_at` of every purge and backfill in the ledger
  ([the archive rule](#the-archive-rule));
- `main_sha`: the main commit to run from, whose ledger must equal main's
  (normally the tip of main);
- `ledger_ack`: exactly `G1 G2 decision-1 ledgered`.

### Ledger entries the workflow requires

The typed `ledger_ack` is the second factor. The first is the ledger itself:
at `main_sha`, `node scripts/check-migration-ledger.mjs` must pass (every
entry signed with the founder's registered key, see
[ledger/README.md](./ledger/README.md)), and there must be a signed entry with
`result: PASS` for each of these step ids:

| Gate                                    | `step_id`                      |
| --------------------------------------- | ------------------------------ |
| G1, processor and transfer update       | `g1-processor-transfer-update` |
| G2, #2785 actions 1 to 5 and protection | `g2-branch-protection`         |
| Decision 1, D0 timing                   | `decision-1-d0-timing`         |

A missing, unsigned or non-PASS entry stops the job before anything is
installed or fetched. The ids are pinned in the workflow's `LEDGER_STEP_IDS`
and in `scripts/ci-workflows.test.mjs`; record each gate under exactly that
id.

### Order

The workflow is dispatch-only and follows the
[§2.3 controls](./zero-loss-plan.md#23-where-things-run-control-surfaces), in
this order:

1. It checks the inputs, with no secret in reach.
2. It checks out `main_sha` and proves that commit is on main and that its
   `docs/migration/ledger` equals main's: an older ledger lacks the latest
   purge or backfill, so the archive rule would pass a pre-purge archive.
   `setup-node` runs with `package-manager-cache: false`, so no npm cache is
   restored or saved.
3. It runs the `check:hidden-code:branches` and `check:provenance` tripwires
   with node alone.
4. It requires the signed G1, G2 and decision-1 ledger entries above, with
   node alone.
5. It switches to the repository's `packageManager` npm (12.0.1), installed
   from the runner's temporary directory outside the checkout and checked
   with `npm --version`, because which packages `--omit=dev` keeps is npm's
   own decision. It then installs the census workspaces
   (`@gogocash/data-model` and `@gogocash/db`) with
   `npm ci --ignore-scripts --omit=dev`, before any archive is on disk, and
   runs `node scripts/migration/install-closure.mjs` with the same
   `--workspace` names. That check derives the expected closure from `package-lock.json`,
   using the root `.npmrc` setting `legacy-peer-deps=true` and npm's `os`,
   `cpu` and `libc` rules, and compares it with
   `node_modules/.package-lock.json` by path and version. It fails on any
   extra, missing or version-drifted package, on any denied package
   (`@electric-sql/pglite`, `typescript`, `vitest`, `vite`, `jest`, `ts-node`
   and `tsx`), matched by folder name and by the real package name that the
   lockfiles record for an npm alias, and on any installed package that
   declares install scripts.

   The closure is wider than what the census needs at runtime, which is
   `bson`, `ajv` and the four packages `ajv` needs. The rest are packages
   that the workspaces' devDependencies reach and that other workspaces use
   at runtime, so the lockfile does not mark them dev and `--omit=dev` keeps
   them: `postcss`, `lightningcss` with its platform binary, `tinyglobby`,
   `magic-string` and similar build tooling, and the `mongodb` driver with
   its dependencies (a data-model devDependency for its rs0 tier, #3046). The
   closure is 33 packages on darwin-arm64 and 34 on linux-x64. On linux-x64 npm installs both
   `lightningcss-linux-x64-gnu` and `lightningcss-linux-x64-musl`, because
   the lockfile records no `libc` for either.

6. It plants the [W0 canary](#the-w0-canary-scan) in `CENSUS_CANARY_DIR`,
   then runs the pinned `census.mjs --check-args` with exactly the arguments
   of the census run (`--source` comes from `CENSUS_SOURCE`, `live`,
   `--archive-key` from the `archive_key` input through `env`,
   `--content-sha256` of a 64-hex shape sample, because the verified digest
   does not exist until the fetch, `--mongod-checks` names the file step 10
   writes, which `--check-args` does not read, and `--canary-file` is the
   planted `canary.bson`), so an
   invocation the census would refuse, including an archive the archive rule
   refuses, never fetches production bytes.
7. It fetches the archive and its checksum. This is the only step that sees
   `MONGO_BACKUP_R2_*`. The census run passes that verified sha256 as
   `--content-sha256`, which `census.json` records.
8. It reads the archive prelude's `server_version` and picks the mongod image
   from a digest map. Only 8.0.28 is mapped; any other version fails closed.
9. It starts mongod with `--setParameter ttlMonitorEnabled=false` and the
   committed `scripts/migration/mongod-checks` directory mounted read-only,
   runs `docker network disconnect bridge`, asserts the TTL monitor is off
   with `getParameter`, and restores the archive **without** `--oplogReplay`.
   The census counts the archive's documents. From the oplog section it keeps
   only the first and last timestamps. It does not decode oplog payloads, so
   the copy must hold exactly those documents for the mongod checks to compare
   like with like. Replaying would move every collection written during the
   dump away from the archive's counts: in
   [probe 6](./phase0-evidence.md#probe-6-what-it-asserts-and-why) the
   scanned restore matches the dumped count and the replayed one does not.
   `mongo-restore-drill.yml` keeps proving the replay. The restore log is
   never printed, because it can quote document values.
10. It runs [the mongod checks](#the-mongod-checks-scan-9-and-the-restored-copy)
    on the restored copy with `docker exec` only, the network still cut off
    and no secret in reach. `census.mjs --mongod-plan` prints the plan, the
    mounted `checks.mongosh.js` runs in the container's own `mongosh`, and its
    one line is written to `CENSUS_WORK_DIR` (never printed, shredded with
    the archive). A failed `mongosh`, or anything other than exactly one
    result line, fails the step by its exit code only.
11. It runs the census with `--source live`, `--mongod-checks` and the canary,
    its output captured in `CENSUS_SINK_DIR`, and stages a counts-only step
    summary there. Besides the census totals, the summary carries the mongod
    section's compared namespaces, hinted unique counts and its four blockers.
12. It runs the W0 canary scan over the outputs and `CENSUS_SINK_DIR`. Only a
    clean scan uploads the outputs (the report and the contracts) as a run
    artifact kept for 7 days, publishes the summary with the scan outcome and
    prints the captured census output. A census with blockers fails the job,
    and the error names the mongod blockers with their counts.
13. It always runs `docker rm -f -v`, shreds the archive and the mongod checks'
    line, and removes the canary and sink directories.

## The D0 exit evaluator

`scripts/migration/d0-exit.mjs` checks the
[plan §3 exit](./zero-loss-plan.md#3-stage-d0-census-and-data-contracts-counts-and-shapes-only--2--3-ew)
over one census output directory, so the exit is no longer judged by hand:

```sh
node scripts/migration/d0-exit.mjs --census /tmp/census-fixture --out /tmp/d0-exit
```

It reads `census.json` and `contracts/*.json` (each checked with
`validateContract`) and nothing else, and reports each criterion as `met` or
`not_met` with a count and a fixed reason:

| Criterion                              | Met when                                                                                                                          |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `census-blockers`                      | the census's own seven blockers are 0                                                                                             |
| `namespaces-have-contracts`            | every namespace the writer map reconciles has a contract; those no code names are also listed, and their dispositions decide them |
| `dispositions-decided`                 | no contract and no contract path is `unknown`, and each contract lists every path the key census observed in its namespace        |
| `edges-disposed`                       | every nonzero edge counter has a table disposition that is neither `block` nor `unknown`                                          |
| `duplicates-ticketed`                  | no duplicate key and no cross-user mycashback collision is left, and every unique check was evaluated                             |
| `orphans-ticketed`                     | no orphan or unresolvable reference of a listed user-key-map source is left                                                       |
| `reconciled-count-recorded`            | the writer-map reconciliation counts are in the census                                                                            |
| `user-key-map-recorded`                | the user-key map has at least one source                                                                                          |
| `usermycashbacks-disposition-recorded` | the `usermycashbacks` contract exists and its collection disposition is decided ([decision 3](./zero-loss-plan.md#decision-3))    |

The exit is `met` only when all nine are; it then exits 0, and otherwise 3,
with the report and drafts written either way. Exit 1 is a malformed census,
an invalid contract or a failed value-free check, and exit 2 a usage error,
a census directory without `census.json` or `contracts/`, a census file the
process cannot read (reported by error code only) or a refused `--out`.
Everything is evaluated before `--out` is created, so a failure writes
nothing. `--out` follows the census's rules: outside the repository and its
worktrees, new or empty, not a symbolic link, mode 700, files mode 600
written exclusively, re-checked before each write.

**Decided contracts.** `census.mjs` writes every collection and path
disposition as `unknown`, so on an unedited census output
`dispositions-decided` and `usermycashbacks-disposition-recorded` are never
met and the evaluator never exits 0. That is the intended fail-closed
default. To evaluate decided dispositions, replace each preview contract in
the census output's `contracts/` with its decided version before running
`d0-exit.mjs`: same file name (`<db>.<collection>.json`), still valid under
`validateContract`, and still outside the repository like the rest of the
output (see below). A `--contracts <dir>` option that reads the decided set
from elsewhere is a possible follow-up; it does not exist yet. A decided
contract carried over from an earlier census says nothing about a field that
first appears in the newer archive, so every path the key census observed in
a namespace must also be listed in its contract: each one that is not counts
as undecided, under `unknown_dispositions[].unlisted_paths`. Decide it from
the new run's preview contract, which lists every observed path.

**Unevaluated unique checks.** A unique the census could not evaluate
(`unsupported_key`, `unsupported_filter` or `metadata_after_documents`)
carries no tickets or counts. It is not a malformed census: it trips the
census blocker `unique_checks_not_evaluated`, keeps `duplicates-ticketed`
`not_met` with the reason `checks-not-evaluated` (its duplicates are
unknown), is counted under `tickets.unique_checks_not_evaluated`, and gets no
draft.

**The edge-disposition table.** `scripts/migration/lib/edge-dispositions.mjs`
maps each of the 39 counter kinds of the edge census to `fidelity`,
`type-tag`, `block` or `unknown`, with the codec columns it lands in
(`<f>`, `<f>__t`, `<f>_neg_zero`, `<f>__subtype`, `_extra_ejson`,
`_extra_bson`) and the code it is derived from. Dotted, `$`-prefixed,
duplicate and invalid UTF-8 names and invalid UTF-8 or NUL strings go to
`_extra_bson`; a Double −0 goes to `<f>_neg_zero` beside a numeric or text
column, pending [decision 12](./zero-loss-plan.md#decision-12); a date outside
the timestamptz range goes to `_extra_bson`, or `<f>__t` plus its text on a
tagged path; a type split is `type-tag`. `key_reserved_collision` and the
three `level_*` collisions block until a rename is designed, the two
`tx_hash` counters block until the case-insensitive unique is decided (plan
§4), and a document over 16 MiB blocks. `level_names_unchecked` and
`documents_over_8mb` are `unknown` until someone decides them in the table.
The tests run one document per non-blocking kind through the edge census and
`toPg` and check that it trips the counter, lands in a listed column and comes
back byte for byte. The report lists every nonzero counter that blocks, has
no table entry (a kind the edge census never reports is printed as
`<unlisted-counter>`, never echoed) or is `unknown`, and, separately, every
counter whose column waits on a decision; those do not block the exit.

**Ticket drafts.** `tickets/duplicate-NNN.md` (one per unique check with
duplicates), `money-risk-NNN.md` (the cross-user mycashback collisions of a
namespace) and `orphan-NNN.md` (one per listed user-key-map source with
orphans or unresolvable references) follow the
[house issue style](../../.claude/skills/gogocash-issue-style/SKILL.md):
title, labels, What, Why it matters, Where to look, Pre-existing, Related.
They hold namespaces, paths, counts, census labels and the run's HMAC ids
only; every interpolated value is checked like the report's, and the rest is
fixed prose. The census's ticket caps carry over: a group it left out is
counted in the draft and keeps the criterion `not_met` with
`groups-left-out`. The evaluator never files a draft and cannot see filed
issues, so a duplicate or an orphan keeps its criterion `not_met`
(`drafts-to-file`) until it is fixed in Mongo through `ops-run` and a new
census no longer finds it. Acting on the ids needs the run's HMAC key, an
open decision below.

## Outputs stay out of git

As for the other read-only scripts in [README.md](./README.md), the outputs
stay out of the repository until a ledgered founder decision allows
committing value-free contracts with counts under `packages/db/contracts`.
Plan §3 expects that commit; this runbook does not authorise it.

## Open decisions

- **Blocker before the first purge or backfill: who writes `applied_at`.**
  The `ops-run` draft entry now records when an apply ran, but the ledger
  template (`TEMPLATE.md` and the field table in
  [ledger/README.md](./ledger/README.md)) does not, and
  `check-migration-ledger.mjs` does not require it, while the archive rule
  fails closed on an apply entry without it. A purge entry written from the
  template alone therefore fails its own ledger PR
  (`scripts/migration/test/archive-age.test.mjs` reads the real ledger) and
  stops every census with `LEDGER_APPLY_TIME_MISSING` until the field is
  added and the entry is signed again. Before `purge-identity-documents` or
  any `backfill-` step runs, in this order:
  1. **Done in `ops-run`** (#3027 S5): the PASS draft prints `applied_at`,
     taken after verify passes and rounded up to the whole second in UTC,
     and a run that changed the target and then failed (exit 5, or exit 1
     after a write) prints it on stderr for its FAIL entry. For
     `backfill-gototrack-detection-retention` the time is taken only once
     the TTL monitor has deleted the rows the stamp expired (read at
     majority). If rows remain at the 15-minute bound, `ops-run` withholds
     it: the FAIL entry goes without `applied_at`, so the archive rule keeps
     refusing, until a later run of the step prints one, which is then
     recorded in that entry too. A hand-written entry follows the same rule;
  2. open: a ledger PR the founder merges adds it to `TEMPLATE.md` and the
     README field table;
  3. open: `check-migration-ledger.mjs` requires a strict UTC `applied_at` on
     `purge-` and `backfill-` entries, so the checker and the archive rule
     agree.

  The checker cannot go first: `ops-run` checks its draft with
  `validateEntry` and refuses an apply whose draft the checker would reject,
  so requiring the field before the draft carries it would block every
  purge. This is follow-up work outside #3027 S4 and S6, and it is listed
  with the `ops-run` open decisions in
  [apps/ops-run/README.md](../../apps/ops-run/README.md).

- Custody of the per-run HMAC key, or a recompute path, so that `ops-run`
  can act on duplicate and orphan tickets.
- The ledgered decision to commit live contracts with presence counts.
- How a duplicate or an orphan that is **modeled** rather than fixed in
  Mongo (plan §3 allows either) is recorded, so that `d0-exit.mjs` can count
  it as ticketed. Until then only a census that no longer finds it meets
  `duplicates-ticketed` and `orphans-ticketed`, which fails closed.
- Whether the four blocking edge dispositions (`key_reserved_collision`, the
  `level_*` collisions) can move to a fidelity column: the D2 codec already
  keeps an undeclared colliding name in `_extra_ejson`, so the block waits
  only on the rename design.
