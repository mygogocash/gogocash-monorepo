# Mongodump archive reader (#3046)

`@gogocash/data-model/archive` reads one `mongodump --archive` stream, with or
without `--gzip` and `--oplog`, and yields the prelude, each namespace's raw
documents, the oplog section's entries and each namespace's EOF, in stream
order. It is the T0 source of [plan §6.1](./zero-loss-plan.md#61-snapshot-point-and-t0):
the first and last oplog timestamps of the seeding archive become the stream
start and T0 (invariant I4, [plan §0](./zero-loss-plan.md#0-zero-data-loss-invariants)).
Its consumers are the value-free `archive:meta` CLI
(`packages/data-model/bin/archive-meta.ts`, `archive-meta/v1`), the archive-side
G0-a fingerprint CLI (`packages/data-model/bin/g0a-fingerprint.ts`, #3038), the
sync bridge's `init --archive-meta`, and the dump-window index of
[apps/migration-compare](../../apps/migration-compare/README.md).

The reader never decodes a user document or an oplog entry's payload. Only the
tool-written header documents are parsed, and only names, counts, sizes,
versions and timestamps leave it. Every error carries a code and a byte
offset, at most a namespace name, and never a value.

## The container format, as the reader relies on it

The layout follows mongo-tools' `common/archive` package
(`packages/data-model/src/archive/format.ts`):

| Part       | Bytes                                                                                                                                                                                                                        |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| magic      | int32 little-endian `0x8199e26d`.                                                                                                                                                                                            |
| prelude    | The tool header document (`version`, `server_version`, `tool_version`, `concurrent_collections`), then one metadata document per namespace (`db`, `collection`, `type`, `metadata`), then a terminator.                      |
| body       | Blocks until the end of the stream. A block is a namespace header document (`db`, `collection`, `EOF: false`), that namespace's documents, then a terminator. Blocks of different namespaces interleave.                     |
| EOF        | A namespace header with `EOF: true` and a `CRC`, followed directly by a terminator. It closes its namespace; any later block for it is `data-after-eof`. The reader reports whether a CRC is present and does not verify it. |
| terminator | int32 `-1` (`0xffffffff`) where a document length would be.                                                                                                                                                                  |

Around that layout:

- **Compression.** With `--gzip` the whole stream is one gzip stream. The
  reader detects the gzip magic (`1f 8b`) on the first bytes and gunzips
  everything (`src/archive/source.ts`).
- **Views** carry prelude metadata and no body, so they need no EOF. Every
  other prelude namespace must reach its EOF before the stream ends, or the
  reader fails with `missing-eof`.
- **The oplog section.** With `--oplog`, mongodump writes the oplog entries it
  read during the dump as the body namespace db `""` / collection `"oplog"`
  (`OPLOG_DB` and `OPLOG_COLLECTION`). No database is named `""`, so a db `""`
  namespace under any other collection name (`oplog.rs`, for example) is
  refused with `bad-header`. Read as user documents, it would leave the oplog
  section empty and fall silently into the §6.1 empty-oplog fallback.
- **Frame bound.** No frame may exceed `MAX_FRAME`, 16 MiB plus 16 KiB: the
  server's internal BSON limit, which an oplog entry may reach and a user
  document may not.
- **Fail loudly.** A wrong magic, a truncated frame, block or prelude, a bad
  length, an oversized frame, a missing terminator, a header that is not a
  valid tool document, a terminator with no header, data after an EOF, a
  missing EOF, oplog timestamps that do not strictly increase, an entry
  without `ts` and a corrupt gzip stream each reject with an `ArchiveError`
  code. The reader never skips a frame and never returns a partial summary.

### Oplog entries

Each entry of the oplog section yields its `ts` and two markers
(`src/archive/oplog.ts`), read by element name and type without decoding a
document value:

- `applyOps`: the entry is a command (`op: "c"`) whose `o` holds an
  `applyOps` element. A transaction's entries, a retryable batched write's
  entries and a plain applyOps command all count.
- `partialTxn`: the entry is an applyOps command whose `o` also holds a
  `partialTxn` element, one chunk of a transaction that spans several oplog
  entries. This is mongod's `OplogEntry::isPartialTransaction` rule. The
  committing entry has no `partialTxn`, so a committed transaction of _n_
  entries counts _n_ applyOps entries and _n_ − 1 partialTxn entries. A
  top-level `partialTxn`, or a field of that name inside a user document or a
  nested op, is never a marker.

The summary (`summarizeArchive`) counts both markers per archive
(`apply_ops_entries` and `partial_txn_entries` in `archive-meta/v1`) and
records the first and last `ts`. An oplog section with no entries gives
`entries: 0` and null timestamps, never a fabricated one.

## Format assumptions and their status

| Assumption                                                                  | What depends on it                                                                                                                                                           | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--gzip` compresses the whole stream, not each block                        | `archiveSource` gunzips once from the first byte.                                                                                                                            | Verified on mongod 8.0.28 with database tools 100.17.0 from the pinned image, by Depot run `trx035r7f7` (job `bprr1f907g`) of `.depot/workflows/archive-reader-rs0.yml` on PR #3210, 2026-10-04: `gzip_whole_stream: true`, with `reader_error: null`. Re-confirmed by job `tbrgsr20ng` and re-checked on every rs0 run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| The `--oplog` entries are the namespace db `""` / collection `"oplog"`      | Which block is the oplog section, and so T0. Any other db `""` name is refused.                                                                                              | Verified on mongod 8.0.28 with database tools 100.17.0 from the pinned image, by Depot run `trx035r7f7` (job `bprr1f907g`) of `.depot/workflows/archive-reader-rs0.yml` on PR #3210, 2026-10-04: `oplog_namespace: {status: seen, db: "", collection: "oplog"}`, with `reader_error: null`. Re-confirmed by job `tbrgsr20ng` and re-checked on every rs0 run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| An empty collection still gets an EOF header                                | `missing-eof` for any non-view prelude namespace without one.                                                                                                                | Verified on mongod 8.0.28 with database tools 100.17.0 from the pinned image, by Depot run `trx035r7f7` (job `bprr1f907g`) of `.depot/workflows/archive-reader-rs0.yml` on PR #3210, 2026-10-04: `empty_collection_eof: seen`, with `reader_error: null`. Re-confirmed by job `tbrgsr20ng` and re-checked on every rs0 run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| A multi-entry transaction's chunks carry `partialTxn: true` inside `o` only | The `partialTxn` marker and `partial_txn_entries`.                                                                                                                           | Verified on 8.0.28 by the migration-compare probe ([apps/migration-compare/README.md](../../apps/migration-compare/README.md)) and asserted on a real oplog by `apps/sync-bridge/test/rs0/grouping.rs0.test.ts`. `test/rs0` case (a) confirmed it on a real mongod 8.0.28 on 2026-10-04 (see the run log: `partial_txn_in_o: true`, `top_level_partial_txn: false`) and re-checks it on every rs0 run. A retryable batched write carries `multiOpType: 1` and no `partialTxn` (capture probe 3, [phase0-evidence.md](./phase0-evidence.md)). The real-dump cases of Depot run `trx035r7f7` (job `bprr1f907g`) on PR #3210 matched it: the multi-entry transaction of case (e) was 2 entries with 1 `partialTxn`, the over-16 MB transaction of case (f) was 3 entries with 2 `partialTxn`, and both committed inside the dump window (`commit_in_window: true`). |
| `MAX_FRAME` holds every entry of a real transaction over 16 MB              | `frame-too-large` would reject a real archive if a chunk were larger.                                                                                                        | Verified on mongod 8.0.28 by Depot run `trx035r7f7` (job `bprr1f907g`) of `.depot/workflows/archive-reader-rs0.yml` on PR #3210, 2026-10-04, and re-confirmed by job `tbrgsr20ng`: case (f) produced 3 entries and the largest was 16,712,017 bytes (`max_entry_bytes: 16712017`), within `MAX_FRAME` (16,793,600). The synthetic tier accepts a 16 MiB + 8 KiB entry and rejects anything over the bound.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| An idle `--oplog` dump holds at least one oplog entry                       | Whether the §6.1 empty-oplog fallback can happen at all. mongodump reads the oplog from `ts` ≥ the newest entry at the dump's start, so that entry should be in the section. | Observed, not asserted: `idle_oplog_entries: 1` in Depot run `trx035r7f7` (job `bprr1f907g`) on PR #3210 and in job `tbrgsr20ng`, 2026-10-04, with `no_oplog_flag_entries: 0`. The rs0 tier records the count and does not fail on 0, so the §6.1 empty-oplog fallback stays. A dump taken without `--oplog` has no oplog namespace at all and gives `entries: 0` with null timestamps, which the synthetic tier pins.                                                                                                                                                                                                                                                                                                                                                                                                                                           |

When an `archive-reader-rs0.yml` run settles a row, record its run id and the
observed value here and change the matching UNVERIFIED comment in
`src/archive/format.ts` or `src/archive/read-archive.ts`.

The observations for the oplog namespace and the empty collection's EOF come
from a scan of the archive's header documents in test code
(`test/fixtures/archive-headers.ts`), not from what the reader yielded. The
reader stops at the first header it refuses, and the oplog section comes
last, so a refused or cut-short read would otherwise look like "no oplog
namespace" or "no EOF". Each is `seen` (with the namespace name for the
oplog), `absent` (the whole stream was scanned) or `unscanned` (the bytes
were not one whole archive, for example when the gzip assumption failed).
Only `seen` or `absent` settles a row. `reader_error` beside them holds the
reader's error code for the same dump, or null when it read the dump whole.

## The test tiers

**Unit tier (synthetic).** `npm run test -w @gogocash/data-model` runs every
spec outside `test/rs0` against archives written byte by byte by
`test/fixtures/archive-writer.ts`: the reader, the oplog markers on the 8.0.28
layouts, integrity, bounded memory on a 200 MB stream, and the value-free CLI.
`ci.yml` runs it with the workspace's typecheck.

**rs0 tier (real mongod and mongodump).** `npm run test:rs0 -w @gogocash/data-model`
takes real `mongodump --archive` dumps of a disposable single-node replica set
loaded with synthetic data, and checks the reader against the server's own
counts. The harness (`packages/data-model/test/rs0/harness.ts`) picks its
target in this order:

| Variable                              | Target                 | Meaning                                                                                                                                                                                     |
| ------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATA_MODEL_TEST_MONGOD`              | 1. local binary        | Path to a mongod 8.0.28 binary. The harness starts it as replica set `rs0` on loopback, on a free port with a temporary dbpath, initiates it through the driver, and removes both on close. |
| `DATA_MODEL_TEST_MONGO_URI`           | 2. running replica set | A loopback replica set with one host (the CI path).                                                                                                                                         |
| `DATA_MODEL_TEST_MONGO_INITIATE`      | 2. running replica set | `1`: initiate the set at that URI first when it reports NotYetInitialized.                                                                                                                  |
| `DATA_MODEL_TEST_MONGODUMP_CONTAINER` | 2. running replica set | The container to run mongodump in with `docker exec`.                                                                                                                                       |
| `DATA_MODEL_TEST_MONGODUMP`           | 1 or 2                 | Path to a host mongodump binary (database tools 100.x). With no mongodump (this binary, or the container on target 2), the dump cases skip.                                                 |
| `DATA_MODEL_REQUIRE_RS0`              | all                    | `1`: every skip fails the run, including a dump case without mongodump, so the tier cannot pass by skipping.                                                                                |
| `DATA_MODEL_RS0_REPORT`               | all                    | A file path. The tier writes its observations there as `archive-rs0-observations/v1`: versions, counts, flags, statuses, error codes and namespace names only, never a value.               |

With none of the target variables set and a Docker daemon that answers, the
tier falls back to the compose project `gogocash-archive-rs0`
(`packages/data-model/test/rs0/docker-compose.yml`): the same digest-pinned
mongo 8.0.28 on tmpfs, published on a random loopback port, with mongodump
from the same image, removed with its volumes on close. With no target at all
the cases skip, which is SKIPPED and never PASS.

The dev Mac has mongod 8.0.28 binaries but no mongodump and no mongosh
(checked 2026-10-03 and again 2026-10-04), so only case (a) runs there, on
the local-mongod path; the real-dump cases (b) to (f) cannot. They run in
`.depot/workflows/archive-reader-rs0.yml`, on manual dispatch and on pull
requests that touch the workspace: the `docker-compose.e2e.yml` mongo 8.0.28
digest, mongodump from the same image, `DATA_MODEL_REQUIRE_RS0=1`, and the
observations in the step summary. The first run there passed on 2026-10-04
(see the run log). `ci.yml` stays lean and never runs this tier.

## Run log

| Date       | Where                                                                                                                                                                                                                             | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-10-03 | dev Mac, `npm run test:rs0`, compose path                                                                                                                                                                                         | SKIPPED: the Docker daemon was down, so 1 file and 3 tests were skipped with exit 0. Not a PASS; the tier now has the CI path.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 2026-10-04 | dev Mac, `DATA_MODEL_TEST_MONGOD=<mongod 8.0.28 binary> npm run test:rs0 -w @gogocash/data-model`, local-mongod path: a throwaway mongod on loopback at a free port with a temporary dbpath, both gone after the run              | Case (a) failed first against the merged `src/archive/oplog.ts`, which looked for a top-level `partialTxn` (`expected [ false, false ] to deeply equal [ true, false ]`), then passed on server 8.0.28. Cases (b) to (f) were SKIPPED (no mongodump), so the run gave 1 passed and 5 skipped with exit 0: case (a) is a PASS, the run is not. With `DATA_MODEL_REQUIRE_RS0=1` the 5 dump cases fail and the run exits 1, as intended. Observations: `target: local-mongod`, `server_version: 8.0.28`, `real_layout: {partial_txn_in_o: true, top_level_partial_txn: false}`. The three UNVERIFIED rows stay pending.                                                                                                                                                                                                                                                                                                                                                     |
| 2026-10-04 | Depot run `trx035r7f7` (job `bprr1f907g`) of `.depot/workflows/archive-reader-rs0.yml` on PR #3210 (head `4c811dd76`), target `uri`: the pinned mongo 8.0.28 image with mongodump from the same image, `DATA_MODEL_REQUIRE_RS0=1` | PASS: 6 passed, 0 skipped, so cases (a) to (f) all ran on a real mongod and mongodump. Observations: `target: uri`, `server_version: 8.0.28`, `tool_version: 100.17.0`, `real_layout: {partial_txn_in_o: true, top_level_partial_txn: false}`, `gzip_whole_stream: true`, `oplog_namespace: {status: seen, db: "", collection: "oplog"}`, `empty_collection_eof: seen`, `reader_error: null`, `idle_oplog_entries: 1`, `no_oplog_flag_entries: 0`, `writes_during_dump: {writes: 64, in_window: 64}`, `multi_entry_txn: {entries: 2, partial_txn_entries: 1, commit_in_window: true}`, `large_txn: {entries: 3, partial_txn_entries: 2, max_entry_bytes: 16712017, commit_in_window: true}`. This settles the gzip, oplog-namespace, empty-collection EOF and `MAX_FRAME` rows above. The job log's "no observations file" line is the echoed source of the summary step's else branch, not its output; the step summary (`depot ci summary bprr1f907g`) holds the JSON. |
| 2026-10-04 | Depot job `tbrgsr20ng` (run `zzwsdxlgrw`) of `.depot/workflows/archive-reader-rs0.yml` on PR #3182 (head `922a868ea`), same target and environment                                                                                | PASS: 6 passed, 0 skipped, with observations identical to run `trx035r7f7`. The run as a whole shows failed because of other workflows, so the job id is the evidence.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

## Not in scope

- Verifying the per-namespace CRC: the reader reports `crcPresent` only, until
  the algorithm is confirmed against database tools 100.17.0.
- Reading production archives. That is the restore drill's value-free prelude
  output (#3038, decision D-0) and the census (#3029), each behind its own
  gates. Every archive here is synthetic.
