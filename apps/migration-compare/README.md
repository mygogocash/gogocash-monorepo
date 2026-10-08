# migration-compare

The exact nightly compare of the Mongo to PlanetScale Postgres migration
(#3017): every document of the nightly Mongo archive, compared under the
equivalence relation v1 with what Postgres held at the archive's T0. It is the
Amendment A1 redesign of [zero-loss plan §7.4](../../docs/migration/zero-loss-plan.md#74-exact-nightly-compare):
PlanetScale Postgres 18 has no branch at an LSN, so the compare reads Postgres
at a **point in time** instead ([approved program A1.3](../../docs/migration/approved-program.md),
rows 'LSN restore' and 'Compare key', and the 'Nightly compare redesign'
paragraph of A1.4).

**Status:** repository-only. No service, credential or real data exists. The
PlanetScale provider is an interface whose every capability is UNVERIFIED (see
[UNVERIFIED](#unverified)), and the CLI refuses it. Only synthetic data is
used, in tests. What is not built yet is listed under [Not built](#not-built).

## How a night works

1. Take T0 from the archive's oplog section (`archiveMeta`, plan §6.1).
2. **Choose the compare point** (`src/point/history.ts`, `src/point/select.ts`).
   Three primary-key-ordered reads of `sync.checkpoint_history` (the #3020
   bridge writes one row per applied group, in order) give the last group at
   or before T0 and the next one. The target is the moment the next group's
   transaction started, so every group up to T0 is committed and none after
   it.
3. **Open the point** (`src/point/provider.ts`): restore or import the point,
   then refuse unless the restored `max(seq)` of `sync.checkpoint_history` is
   the expected seq. A wrong restore point aborts the night instead of
   producing false diffs.
4. **Compare** every archive document of the bridge's database
   (`--database`) with its raw.docs row and, in a namespace with a code
   contract, with its typed D1 rows through `toMongo` (see
   [Typed check](#typed-check)), under `equivalentV1`, emitting value-free
   diffs (`src/compare/run-compare.ts`), then **close** the point: the branch
   is deleted (PlanetScale) or the snapshot transaction is rolled back
   (local).
5. **Judge** the diff set against the signed canary manifest
   (`src/canary/`), record the outcome (and, with `--evidence-out`, the D4
   exit evidence), and only then, for COUNTING or FAIL, ping the dead-man
   heartbeat (`src/night.ts`, `src/deadman.ts`).

### Compare-point rules

`selectComparePoint(history, t0, nowUs, policy)` is pure and uses bigint
microseconds only. The first matching rule wins:

| #   | Condition                                                               | Result                                       |
| --- | ----------------------------------------------------------------------- | -------------------------------------------- |
| 1   | No T0                                                                   | refuse `NO_T0`                               |
| 2   | `seq` not strictly increasing, or a `group_max_cluster_time` decreasing | refuse `HISTORY_NOT_MONOTONIC`               |
| 3   | No row at or before T0                                                  | refuse `BEFORE_HISTORY`                      |
| 4   | No row after it                                                         | wait `BRIDGE_BEHIND` (no retry hint)         |
| 5   | Otherwise the window is `[atOrBefore.committed_at, next.committed_at)`  | target = window end (the next group's start) |
| 6   | Target at or before the window start                                    | refuse `WINDOW_EMPTY`                        |
| 7   | Target older than 2 days (the default PITR window)                      | refuse `OUT_OF_RETENTION`                    |
| 8   | Target younger than 5 minutes (the last 5 minutes cannot be restored)   | wait `TOO_RECENT`, retry delay rounded up    |

`group_max_cluster_time` is `(t << 32) | i` (`oplogTsKey`), and `committed_at`
is the bridge transaction's start time, read as exact microseconds with
`(extract(epoch FROM committed_at) * 1000000)::bigint`. The bridge applies
one group per transaction on one session, so group k commits before group
k+1 starts: `commit_k <= start_k+1 < commit_k+1`. A restore to `start_k+1`
therefore holds group k and not group k+1, as long as the restore includes a
transaction committed at or before the target and excludes one committed
after it (S4 confirms PlanetScale's semantics). A target any earlier could
fall before `commit_k` when groups run back to back. The restored-seq guard
still refuses any restore that lands on the wrong side.

**Accepted deviation from the #3017 brief.** The brief fixed a
`beforeMarginUs` policy field (default `1_000n`) and a target of
`beforeUs - beforeMarginUs`. The code has no margin: `targetUs` equals
`beforeUs`, the next group's `committed_at`, for the reason above (a 1 ms
margin can land before `commit_k` and refuse a good night as
`SEQ_MISMATCH`). The change fails closed either way, because the seq guard
refuses a restore on the wrong side. Spike S4 must confirm whether a
PlanetScale point-in-time restore to time T includes a transaction that
committed exactly at T; if it does not, the target needs a margin after
`commit_k`, not before `start_k+1`.

### The dump window

The archive is `mongodump --oplog`, so documents are fuzzy within the dump
window; the archive's own oplog is laid over them (`src/compare/window.ts`).
An oplog dump covers the whole instance, while the bridge mirrors one
database, so only the `--database` database is compared
(`src/compare/database.ts`): every other user database's documents are
counted in `other_database_documents` and its window writes and commands are
ignored. A `raw.docs` row of another database is still `extra-in-target`,
because the bridge never writes one.

- inserts, whole-document replacements and deletes are exact. A
  replacement is taken as mongod stores it, with its `_id` moved to the
  front (probed on a throwaway 8.0.28 mongod: a pipeline update that
  reorders `_id` logs it where the pipeline put it, then stores it first);
  one whose `o` lacks the entry's key is unresolved;
- a retryable batched write (an insertMany with retryable writes on) is
  logged as applyOps entries with `lsid`, `txnNumber`, a `prevOpTime` chain
  and `multiOpType: 1`, and no `partialTxn` (probed on a throwaway 8.0.28
  mongod: 500 documents of 16 KiB took 32 entries, each after the first
  chained to the one before it). Each entry is a committed write on its own,
  so it applies at once with no chain check, wherever the batch began;
- a multi-entry transaction (probed on a throwaway 8.0.28 mongod: applyOps
  entries with `partialTxn`, then one committing applyOps, chained by
  `lsid`, `txnNumber` and `prevOpTime`) is staged and applied exactly at its
  commit. A chain the window does not hold from its first entry is a broken
  transaction and makes the run incomplete;
- a `$v:2` delta update is replayed exactly
  (`packages/data-model/src/oplog/v2-delta.ts`: mongod 8.0.28's oplog
  applier with its existence checks, then `_id` first) onto the document the
  window already holds for the key, in log order, a transaction's deltas at
  its commit: after an in-window insert, replacement or replayed delta, the
  document is present and compared exactly. The rs0 tier
  (`npm run test:rs0 -w @gogocash/data-model`) replays 500+ entries of
  generated updates from a throwaway 8.0.28 mongod byte for byte;
- a delta whose key the window holds no document for (its first in-window
  write), or holds only as unresolved or absent, has no exact base: the base
  would be the dumped document, which mongodump read at an unknown point of
  the window, so the delta may already be in it. The applier also fails
  closed: an unknown or misordered section, a binary (BSONColumn) section, a
  delete, update or sub-diff of a field the pre-image lacks, a sub-diff over
  another type or past an array's end, a diff at a repeated name, a result
  past 16 MiB, or a result that loses the entry's key is refused;
- such a delta, a refused one, a prepared transaction, or chunks with no
  commit by T0 leave the document **unresolved**: it is never counted as
  checked or equal, it is reported as one diff of kind `unresolved`, and the
  night is VOID. A row that matches the dump proves nothing for such a
  document, because a bridge that missed the update would leave exactly that
  row;
- a drop, rename, convertToCapped, emptycapped or dropDatabase leaves its
  namespace unresolved and the run incomplete. A rename counts for both its
  source and its target, whatever database logged it. A broken transaction
  counts whatever database its visible ops touch, because its unseen chunks
  may have touched the compared one.

The report's `window` block counts deltas value-free: `deltas` (in-window
update entries that are deltas), `deltas_applied`, `deltas_without_pre_image`
and `deltas_refused`; the rest of `deltas` belong to transactions the window
could not commit or were dropped past `maxRetainedBytes`. Whether nightly archives carry enough deltas without a
window-held pre-image to stall the 14-night exit is still open: the first
nights' `deltas_without_pre_image` answers it. Resolving those would take the
dumped document as the base, which needs a decision and a proof that
replaying every in-window delta from any state the dump could have read
converges (as `mongorestore --oplogReplay` assumes).

### Typed check

A namespace with a code contract (not `exclude-ephemeral`) is compared twice:
raw, against raw.docs, and typed, against `toMongo(model, rows)` of the D1
rows the bridge's binder wrote (`src/compare/typed-reader.ts`). The report
then says `typed: checked`, and a typed diff carries target `typed`.

- **Where.** The tables are in the schema the contract's domain resolves to
  (`packages/db/ddl/domains.json`, `resolveDomain`), as the bridge's
  transform registry and the D3 loader resolve it. Every contract is placed
  before any connection; a contract or domain the repository cannot place
  exits 70 (`crash: TypedReadError domain-unmapped`) without connecting.
- **What.** Per batch of keys, one statement per table: the parent rows by
  the id column, matching each key's id cells as `toPg` computes them for the
  key document (a type-tagged key on `id__t` too), then each child table's
  rows by `parent_id` in `ordinal` order. Each cell is read through an
  expression no driver or session setting changes (text as UTF-8 hex, so a
  leading U+FEFF survives; float8 through `float8send`, so -0 survives;
  timestamptz as exact epoch microseconds; bytea as hex), and a NULL codec
  cell (`_extra_bson`, `<column>_neg_zero`, `<column>__subtype`) is left out,
  as `toPg` leaves it out. A key with no parent row is a typed
  `missing-in-target`.
- **Fail closed.** A table the session cannot see, a column the model's cells
  need, a codec column the codec can write, a type the reader does not read,
  stored text its type cannot give back, a key two rows hold, and a model
  whose child rows would join a type-tagged key crash the night (exit 70,
  `crash: TypedReadError <code>`): nothing is recorded and the dead-man is not
  pinged. A role sees only the columns it may SELECT, so `verify_ro` needs
  SELECT on every D1 table and column, the codec columns included (the
  #3026 grants).
- **Draft.** It reads the D1 draft DDL (`packages/db` `emitContract`, codec
  columns included since #3250); re-pin it when #3026 finalizes D1.

### Canary manifest and verdict

The manifest (`src/canary/manifest.ts`, format `gogocash-compare-canary/v1`)
lists the diffs the night's planted canaries must produce, as JSON signed
with a detached Ed25519 signature (base64 of the 64-byte signature over the
exact bytes). The signature is checked before the bytes are parsed. Keys are
exact: `format`, `night` (`YYYY-MM-DD`, the archive key's stamp date),
`archive_key`, `created_at` (strict ISO UTC, strictly before the run
started) and 1 to 1000 `entries` of `{ns, id, target, path, kind}`: `ns` is
`<database>.sync_canary` for the `--database` the night compares; `id` is
`objectId:<24 hex>` or `string:<hex of the UTF-8 bytes>`; `target` is `raw`
(`sync_canary` has no code contract, so it is compared raw-only and never
typed); `kind` is one the compare can produce there, so not
`unresolved`, `numeric-value` (no normalized path is ever set) or
`transform-error` (typed only); `path` is `''` exactly for
`missing-in-target`, `extra-in-target` and `malformed`; no tuple repeats. An
entry the compare could never produce is refused when the manifest loads,
instead of voiding every night as a missed canary.

The verdict (`src/canary/verdict.ts`) compares the exact-window diffs with
the manifest as a set of `(target, ns, HMAC id, path, kind)` tuples, first
match wins:

| #   | Condition                                                                                                             | Verdict                                                      |
| --- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| 1   | The run is incomplete                                                                                                 | VOID `incomplete`                                            |
| 2   | An exact diff the manifest does not plan, diffs truncated, or a raw.docs row v1-equal to the truth but not byte-exact | FAIL `unplanned-diff`, `diffs-truncated`, `raw-bytes-differ` |
| 3   | No valid manifest                                                                                                     | VOID `manifest-invalid`                                      |
| 4   | A planned canary not among the exact diffs                                                                            | VOID `missed-canary`                                         |
| 5   | Any document the window left unresolved                                                                               | VOID `window-unresolved`                                     |
| 6   | Otherwise: the diff set equals the manifest                                                                           | COUNTING                                                     |

`raw-bytes-differ` enforces plan invariant I2: `applyDisposition(archive
BSON) = raw.docs` byte for byte. Relation v1 treats every NaN as equal
whatever its payload bits, so under the default options a NaN whose payload
changed is the only row v1 calls equal while its bytes differ; only a writer
that re-encodes documents produces one, and the raw zone must never do so.

### Canary plan, sign and verify

Three commands make and check a manifest without connecting to anything
(`src/canary/plan.ts`, `src/canary/sign.ts`):

- `canary plan` derives `--count` canaries (default 3) for a `--night`, the
  `--database` and a `--seed` (32 to 128 lowercase hex digits, for example
  `openssl rand -hex 32`; not a secret). Canary k has mode k mod 3 and the
  ObjectId of the first 12 bytes of HMAC-SHA256(seed, format, database,
  night, k): the same inputs always give the same plan, so a revert can
  re-derive the ids, and another night or seed gives other ids. Each
  document holds only the synthetic fields `_id`, `night`, `n` (k) and `v`
  (0), as canonical Extended JSON. `--out` gets the plan
  (`gogocash-compare-canary-plan/v1`), with no time in it.

  | Mode              | What the planter does in `<db>.sync_canary`                              | The planned entry           |
  | ----------------- | ------------------------------------------------------------------------ | --------------------------- |
  | `withheld-insert` | inserts `document`, and the bridge withholds the insert                  | `missing-in-target` at `''` |
  | `withheld-update` | inserts `document` (applied), then runs `update` with its event withheld | `value` at `v`              |
  | `withheld-delete` | inserts `document` (applied), then deletes it with the delete withheld   | `extra-in-target` at `''`   |

  Plant before the night's archive starts: a write inside the dump window is
  replayed from the archive's oplog, and an update whose document the window
  does not hold leaves it unresolved (the night is VOID). With
  `--archive-key` (whose stamp date must be `--night`) and `--manifest-out`,
  it also writes the manifest, `created_at` now, after loading it with every
  loader check but the signature, so an entry the loader would refuse is
  never written. Run it again with the same inputs once the archive key is
  known: the documents and entries are the same.

- `canary sign` signs the exact bytes of `--manifest` with the Ed25519
  private key (PKCS#8 PEM) in the file `COMPARE_CANARY_SIGNING_KEY_FILE`
  names, and writes the detached signature (base64 and a newline) to
  `--signature-out`. The key file must be a regular file of mode 0600; it is
  opened without following a link, read only after the manifest passes every
  loader check but the signature, and never printed, nor is its path.
- `canary verify` is the night's own manifest check, run dry: the signature
  under `COMPARE_CANARY_PUBLIC_KEY_FILE`, then every rule above, with now as
  the run start, for `--archive-key` and `--database`.
- `canary revert` re-derives the same ids as `canary plan` (same `--night`,
  `--database`, `--seed` and `--count`) and writes them as
  `gogocash-compare-canary-revert/v1`. It never connects. Who deletes the
  documents is founder item 3017-F-canary.

```bash
node apps/migration-compare/bin/migration-compare.ts canary plan --night 2026-10-05 \
  --database gogocash --seed <hex> --out plan.json
# After the archive exists, before the compare starts:
node apps/migration-compare/bin/migration-compare.ts canary plan --night 2026-10-05 \
  --database gogocash --seed <hex> --out plan.json \
  --archive-key mongo/<env>-2026-10-05T<HHMMSS>Z.archive.gz --manifest-out manifest.json
COMPARE_CANARY_SIGNING_KEY_FILE=<key file> \
  node apps/migration-compare/bin/migration-compare.ts canary sign \
  --manifest manifest.json --signature-out manifest.sig
COMPARE_CANARY_PUBLIC_KEY_FILE=canary.pub.pem \
  node apps/migration-compare/bin/migration-compare.ts canary verify \
  --manifest manifest.json --signature manifest.sig \
  --archive-key mongo/<env>-2026-10-05T<HHMMSS>Z.archive.gz --database gogocash
node apps/migration-compare/bin/migration-compare.ts canary revert --night 2026-10-05 \
  --database gogocash --seed <hex> --out revert.json
```

Each exits 0 when done, 1 when `verify` finds the manifest invalid (its
code is printed, as the night prints it), 2 for a usage or configuration
error (nothing is written) and 70 for a crash. Who holds the signing key,
signs nightly and plants the canaries is founder item 3017-F-canary.

Planting (opt-in, outside the compare image — no mongodb driver there):

```bash
COMPARE_CANARY_MONGO_URI='mongodb://…' \
  node scripts/migration/canary-plant.mjs --plan plan.json [--out receipt.json]
COMPARE_CANARY_MONGO_URI='…' \
  node scripts/migration/canary-plant.mjs --plan plan.json --dry-run
```

`--dry-run` prints a value-free receipt (`gogocash-compare-canary-plant/v1`:
`ns`, `night`, mode `counts`, `applied: 0`) and never connects. A live plant
applies the plan's insert/update/delete sequence to `<database>.sync_canary`
and prints the same receipt with `applied`. Exit 0 planted (or dry-run), 2
usage, 4 refused (missing URI / bad plan / no mongodb driver), 1 plant
failure. The URI name is fixed; who holds the secret is 3017-F-canary.

### Disposition register

A bridge that applies the disposition register writes
`applyDisposition(post-image)` into raw.docs, so the compare must dispose its
truth the same way or every registered field is an unplanned diff and I2
cannot hold. `--register <file>` (the register export, in the shape of
`docs/migration/disposition-register.json`) turns it on
(`src/disposition.ts`): every archive document, dumped or from the window,
becomes `applyDisposition(raw, register, { collection, hmacKey })`, where
`collection` is the namespace after its first dot, exactly as the bridge's
`transform-registry` calls it. The report then says `disposition: applied`
and the outcome records `disposition_register_sha256`, the sha256 of the
register file's bytes (null without `--register`).

It is opt-in, with no default path, like the bridge CLI today. Both sides
must use the same register file and the same key; configured differently,
every document the register changes is a diff, so the night is FAIL (or
crashes) instead of passing. Checked before any connection, each refusal
exits 2 naming a flag or variable and a code:

- `--register-status signed` (the default) refuses a register with any row
  still `proposed` (`register-not-signed`); `any` is for synthetic runs.
- A register with an `hmac` row needs `COMPARE_HMAC_KEY_FILE`
  (`hmac-key-required`): a regular file, opened without following a link,
  of mode 0600 (`hmac-key-mode`), holding at least 64 hex characters
  (`hmac-key-invalid`). The key, its text and its path are never printed.
- `--register-status` or `COMPARE_HMAC_KEY_FILE` without `--register` is
  refused, so a half-configured register never compares undisposed truth.

A document the register cannot dispose (a `purge-before-migrate` field
present, or a field a sensitive pattern tags with no row) crashes the night
(exit 70, `crash: DispositionError <code>` or
`crash: UnregisteredFieldError unregistered-field`): the bridge halts on the
same document, so nothing is recorded and the dead-man is not pinged.

### Dead-man and fallback

The outcome is recorded first; the dead-man (`COMPARE_DEADMAN_URL`, https
only, one GET, 10 s timeout, no redirect) is pinged only after a recorded
COUNTING or FAIL. A crash, a wait, a refusal or a VOID night never pings, so
the heartbeat's own timeout pages. `COMPARE_FALLBACK_RECHECK=1` (with a
`COMPARE_FALLBACK_LEDGER_ENTRY` ledger entry name) asks for the plan §7.4
production recheck, a Gate-2 read that is not built: the CLI refuses it.

### Providers

| Provider                  | What `open` does                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `localSnapshotProvider`   | Imports a snapshot exported by another session (`pg_export_snapshot`, then `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY` and `SET TRANSACTION SNAPSHOT`). The stand-in for a restore in tests and local runs; it ignores `targetUs`, and the seq guard catches a wrong snapshot. The id is validated before any connection, because the statement takes no bind parameter.                                                                        |
| `planetScalePitrProvider` | Over a `PitrBranchApi` seam: restore a branch named `compare-<expectedSeq>-<targetUs>` to `targetUs`, wait until it is ready, set a fresh 32-byte random password for `verify_ro` (a restore resets role passwords), and connect. Any failure after the branch exists deletes it; `close()` always attempts the delete, and a failed delete is `BRANCH_DELETE_FAILED` naming the branch. The password is a `SecretText` that renders as `[redacted]`. |

## Tests

Two tiers, both synthetic:

| Tier    | Command                                          | Runs                                                                                                                                                                                                                                                                                                                                                           | Where                                                                                                       |
| ------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
  | unit    | `npm run test -w @gogocash/migration-compare`    | `test/*.test.ts` on PGlite 0.3.16 (PostgreSQL 17.5 in WebAssembly) and recording fakes: selection, providers, compare, the typed reader over D1 rows the bridge's own applier wrote, canary plan, revert and signing, manifest, verdict, night, CLI, the nightly runner over a fake store and clock (and its aws-cli store over a fake `aws`), the S4/S5 spike harness | `ci.yml` (`migration-compare · typecheck + tests`) and pre-push                                             |
| real PG | `npm run test:pg -w @gogocash/migration-compare` | `test/pg/*.pg.test.ts` on a real `postgres:18`: the two-session snapshot import PGlite cannot run (it has one session), read-only refusal, the seq guard, the spike reader against a snapshot exported between two markers                                                                                                                                     | [`migration-compare-conformance.yml`](../../.depot/workflows/migration-compare-conformance.yml) and by hand |

The real-PG tier skips without `COMPARE_TEST_PG_URL` and fails when
`COMPARE_REQUIRE_PG=1`, so the conformance workflow cannot pass by skipping.
Each suite creates and drops its own `compare_<random>` database. To run it by
hand with the workflow's pinned image:

```bash
docker run -d --name compare-pg -e POSTGRES_HOST_AUTH_METHOD=trust -e LANG=C.UTF-8 \
  -p 127.0.0.1:55432:5432 \
  postgres:18@sha256:6737476511d43c91c7cee9aa027b5d30458b7ed0f3af663ff8715c14ce4355b6
COMPARE_TEST_PG_URL=postgres://postgres@127.0.0.1:55432/postgres COMPARE_REQUIRE_PG=1 \
  npm run test:pg -w @gogocash/migration-compare
docker rm -f -v compare-pg
```

`test/support/sync-schema.sql` is a test-only copy of the #3020 DDL for
`sync.checkpoint_history` and `raw.docs`; mirror any change the bridge makes.

## Configuration

Every value is read from the environment by name and never printed, logged or
passed on a command line. A missing variable is reported by name only.

| Variable                          | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `COMPARE_PG_URL`                  | Required. The Postgres connection string the compare reads (sessions are read-only by default). It must set `sslmode=verify-full` exactly once, written as is, and its only query parameters may be `sslmode`, `sslrootcert`, `sslcert`, `sslkey` and `sslnegotiation`, each written unencoded and none twice. `sslrootcert`, `sslcert` and `sslkey` must be absolute file paths: `sslrootcert=system` works only with libpq (psql), and without `sslrootcert` the driver uses Node's default trust store. A space, a control character or a malformed percent escape anywhere in the URL is refused, so percent-encode a password that holds one. `NODE_TLS_REJECT_UNAUTHORIZED=0` is refused because it turns off certificate checks. Any refusal exits 2 before any connection, value not echoed (`src/sql/pg-url.ts`). |
| `COMPARE_CANARY_PUBLIC_KEY_FILE`  | Required. An Ed25519 public key (SPKI PEM) that verifies the canary manifest's signature.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `COMPARE_CANARY_SIGNING_KEY_FILE` | `canary sign` only: the Ed25519 private key (PKCS#8 PEM) that signs a manifest. A regular file of mode 0600, opened without following a link. It never enters the repository or CI, the night never reads it, and neither it nor its path is printed. Its custody is founder item 3017-F-canary.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `COMPARE_HMAC_KEY_FILE`           | With `--register` or `COMPARE_REGISTER_FILE` that has an `hmac` row, required: the file holding the register's HMAC key, the same key the bridge uses. A regular file of mode 0600, opened without following a link, holding at least 64 hex characters (surrounding whitespace ignored). Where the file lives is the key-custody decision (C4). Set without `--register` / `COMPARE_REGISTER_FILE`, it is refused. Never printed, nor is its path. |
| `COMPARE_DEADMAN_URL`             | Optional, https only. Pinged only after a recorded COUNTING or FAIL; unset logs `deadman not configured`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `COMPARE_FALLBACK_RECHECK`        | `1` asks for the plan §7.4 production recheck; unset, empty or `0` is off. Enabled is refused (not built).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `COMPARE_FALLBACK_LEDGER_ENTRY`   | The `YYYY-MM-DD-kebab-case` ledger entry the fallback flag requires.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `COMPARE_RUN_ID`                  | With `--evidence-out`, required: the evidence's `run_id`, 1 to 128 of `A-Z a-z 0-9 . _ -` (for example the deployment id). Ignored without `--evidence-out`. Never printed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `COMPARE_TEST_PG_URL`             | Tests only: the disposable postgres:18 of the real-PG tier. Read only by `test/pg/harness.ts`, which passes it straight to `connectPg`; the CLI never reads it, so the plaintext local tier needs no escape from the verify-full guard.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `COMPARE_REQUIRE_PG`              | Tests only: `1` makes a missing `COMPARE_TEST_PG_URL` a failure.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

## CLI

Read the connection string with a hidden prompt (or load it from the managed
secret store), never as an inline assignment, so it stays out of shell
history and process listings:

```bash
read -rs COMPARE_PG_URL && export COMPARE_PG_URL
export COMPARE_CANARY_PUBLIC_KEY_FILE=canary.pub.pem
export COMPARE_RUN_ID=<run id>   # only with --evidence-out
node apps/migration-compare/bin/migration-compare.ts night \
  --archive <file.gz> --archive-key mongo/<env>-<YYYY-MM-DD>T<HHMMSS>Z.archive.gz \
  --sha256-file <file> --manifest <manifest.json> --signature <manifest.sig> \
  --out <outcome.json> --provider local --snapshot <pg_export_snapshot id> \
  --database <the bridge's database> \
  [--register <disposition-register.json> [--register-status signed|any]] \
  [--evidence-out <night.json> --environment preview|production]
unset COMPARE_PG_URL
```

`--provider planetscale` needs `COMPARE_PLANETSCALE_ORG`, `COMPARE_PLANETSCALE_DATABASE`,
`COMPARE_PLANETSCALE_TOKEN_ID` and `COMPARE_PLANETSCALE_TOKEN` (or
`COMPARE_PLANETSCALE_TOKEN_FILE`); missing any of those is exit 2
(`COMPARE_PLANETSCALE_*: config-missing`). Any `--*url*` flag or URL-shaped
argument is refused without echo (exit 2).
`--register` and `--register-status` apply the disposition register (see
[Disposition register](#disposition-register); with a register that has an
`hmac` row, also export `COMPARE_HMAC_KEY_FILE`). The outcome
(`migration-compare-night/v1`: the verdict and its counts, the report, the
expected seq, the target time and `disposition_register_sha256`) is written
to `--out` through a synced temporary file and printed on stdout.

`--evidence-out` with `--environment preview|production` also writes the
night's D4 exit evidence (`src/evidence.ts`) for
`scripts/migration/d4-exit-status.mjs --evidence`: one `d4-compare-night/v1`
file holding exactly the tracker's ten fields. COUNTING is written as
`EXACT`, FAIL as `DIFF` and VOID as `INCOMPLETE`; `canaries_planted`,
`canaries_found` and `unplanned_diffs` come from the verdict,
`documents_compared` from the report's `checked`, `canary_manifest_sha256`
from the manifest bytes the night verified, and `run_id` from
`COMPARE_RUN_ID`. It never holds the archive key, a database name or a
document id. It is written through a synced temporary file after the outcome,
and only for a recorded verdict: a WAIT or REFUSED night writes none, so the
tracker cannot count that night. Refused with exit 2 before any connection:
either flag without the other, another environment, a name that does not end
in `.json` (the tracker reads no other), the `--out` path, a missing or
invalid `COMPARE_RUN_ID`, or an unreadable `--manifest`. A failed evidence
write crashes the night after its outcome is recorded, so the dead-man is not
pinged. Give each night one file name, such as
`compare-night-<environment>-<night>.json`: a rerun then replaces the night's
file, while two files for one night end the streak (`duplicate-night`).

Exit codes:

| Code | Meaning                                                                                                                                                                                                                                                                                          |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0    | COUNTING: the diff set equals the canary manifest exactly; the night counts toward the exit.                                                                                                                                                                                                     |
| 1    | FAIL: a diff that no canary explains, a truncated diff list, or a raw.docs row that is v1-equal to the truth but not byte-exact.                                                                                                                                                                 |
| 2    | Usage or configuration error, including a `COMPARE_PG_URL` the verify-full guard refuses (see `COMPARE_PG_URL` above), `NODE_TLS_REJECT_UNAUTHORIZED=0`, or a disposition register or HMAC key file the compare cannot use, refused before any connection.                                       |
| 3    | VOID: an incomplete run, no valid manifest, a missed canary or an unresolved document; the night proves nothing.                                                                                                                                                                                 |
| 4    | REFUSED: no valid compare point (`NO_T0`, `HISTORY_NOT_MONOTONIC`, `BEFORE_HISTORY`, `WINDOW_EMPTY`, `OUT_OF_RETENTION`), a seq-guard refusal (`SEQ_MISMATCH`, `HISTORY_EMPTY`), `archive-sha-mismatch` or `fallback-not-built`.                                          |
| 70   | Crash: an unexpected error, including a document the disposition register cannot dispose and a D1 table or column the typed check cannot read; only its name and code are printed. Nothing is recorded (except the outcome, when only the evidence write failed) and the dead-man is not pinged. |
| 75   | WAIT: `BRIDGE_BEHIND` or `TOO_RECENT`; retry later.                                                                                                                                                                                                                                              |

## Nightly runner

`bin/migration-compare-nightly.ts` (`src/service/`) is what the compare
service runs once a night. The CLI needs local files; the runner produces
them and runs the same night in process:

1. It refuses any argument (exit 2, not echoed) and any unusable variable
   below (exit 2, the variable named, the value never), and
   an incomplete `COMPARE_PLANETSCALE_*` set when `COMPARE_PROVIDER=planetscale`
   (exit 2), before anything is fetched. main's variables are checked here too, with main's
   own rules and exit codes, so a misconfigured service never downloads the
   archive just to refuse it: `COMPARE_PG_URL` (`sslmode=verify-full`),
   `COMPARE_CANARY_PUBLIC_KEY_FILE` (set, readable, an Ed25519 public key),
   the `COMPARE_SNAPSHOT` id format, `COMPARE_FALLBACK_*` (enabled: exit 4,
   `fallback-not-built`), and the disposition register (`COMPARE_REGISTER_FILE`
   absolute, optional `COMPARE_REGISTER_STATUS` signed|any, and
   `COMPARE_HMAC_KEY_FILE` only with a register: the same `loadDisposition`
   checks main uses).
2. It lists `mongo/<COMPARE_ARCHIVE_LABEL>-<night>T` in the private backup
   bucket, read-only, and picks the newest exact
   `mongo/<label>-<night>T<HHMMSS>Z.archive.gz`. Sidecars, `.meta.json`,
   `.incoming/` partials, other labels and other nights never match. None:
   exit 4 (`no-archive`). The night is the UTC date of the run's start, or
   `COMPARE_NIGHT`.
3. It fetches the archive, its `.sha256` sidecar, and the night's manifest
   and signature, `<COMPARE_MANIFEST_PREFIX><night>.manifest.json` and
   `.manifest.sig`, into a private (0700) work directory under the system
   temp directory.
4. It runs `night` in process with `--provider local` and `--snapshot`
   from `COMPARE_SNAPSHOT`, and always with `--evidence-out` and
   `--environment` from `COMPARE_ENVIRONMENT`, so every verdict has its D4
   exit evidence. A sidecar that does not match the archive is
   `archive-sha-mismatch` (exit 4) before any connection.
5. On WAIT (exit 75) it sleeps for the outcome's `retryAfterMs` (60 s when
   there is none, as for `BRIDGE_BEHIND`; at most 15 minutes; at least 1 s)
   and runs the night again on the same files, until the next sleep would end
   past the deadline (`COMPARE_WAIT_DEADLINE_SECONDS` after the start). Then
   it exits 75 with `reason: "wait-deadline"` and does not ping, so the
   dead-man pages.
6. It writes the evidence file (with `COMPARE_EVIDENCE_DIR`), then the
   record, and only then, when the night asked for a ping (a COUNTING or
   FAIL verdict), pings `COMPARE_DEADMAN_URL`. main never sees that URL: it
   asks through a seam (`main(..., { ping })`) that only notes the request,
   so the ping follows the runner's record. A failed evidence write is a
   crash (exit 70, `reason: "evidence-write-failed"`), never pinged.
7. It removes the work directory, archive included, on every path it
   controls: success, FAIL, a refusal, a crash. A container that is killed
   outright loses its writable layer with it. The files are unlinked, not
   overwritten; no erasure is claimed on SSD or copy-on-write storage.

The record is one `migration-compare-nightly/v1` JSON line on stdout:
`environment`, `night`, `archive_key` (null without an archive), `attempts`,
`exit`, `reason` (`no-archive`, `wait-deadline`, `evidence-write-failed`, an
`r2-*` code, or null), main's `outcome` (null when main recorded none) and
the `evidence` (null without a verdict). The exit code is the night's (see
[CLI](#cli)), 75 after the deadline, and 70 when the store or the evidence
write fails, or when the runner itself crashes (for example, a temp directory
it cannot create); a runner crash writes no record and is never pinged.

Variables (besides main's `COMPARE_PG_URL`, `COMPARE_CANARY_PUBLIC_KEY_FILE`
and `COMPARE_FALLBACK_*`, which the runner checks first and passes through to
the night unchanged):

| Variable                        | Purpose                                                                                                                                                                                                                  |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `COMPARE_PROVIDER`              | Required. `local` (exported snapshot) or `planetscale` (K16 PITR branch API; needs `COMPARE_PLANETSCALE_*`).                                                                                                               |
| `COMPARE_SNAPSHOT`              | Required with `local`: the exported snapshot id. Refused with `planetscale`.                                                                                                                                               |
| `COMPARE_PLANETSCALE_ORG`       | Required with `planetscale`: PlanetScale organization slug.                                                                                                                                                              |
| `COMPARE_PLANETSCALE_DATABASE`  | Required with `planetscale`: database slug (preview or production).                                                                                                                                                      |
| `COMPARE_PLANETSCALE_TOKEN_ID`  | Required with `planetscale`: service token id.                                                                                                                                                                           |
| `COMPARE_PLANETSCALE_TOKEN`     | Required with `planetscale` unless `COMPARE_PLANETSCALE_TOKEN_FILE` is set: the service token. Never printed. Decision 11 / G3 scoping is provisional.                                                                  |
| `COMPARE_PLANETSCALE_TOKEN_FILE`| Alternative to `COMPARE_PLANETSCALE_TOKEN`: absolute path of a mode-0600 file holding the token.                                                                                                                          |
| `COMPARE_PLANETSCALE_PARENT_BRANCH` | Optional with `planetscale`; default `main`.                                                                                                                                                                          |
| `COMPARE_PLANETSCALE_CLUSTER_SIZE`  | Optional with `planetscale`: restore-branch SKU; omit to inherit the parent.                                                                                                                                          |
| `COMPARE_CANARY_MONGO_URI`      | Canary planting only (`scripts/migration/canary-plant.mjs`). Founder item 3017-F-canary decides custody; never in the compare image.                                                                                      |
| `COMPARE_DATABASE`              | Required: the database the bridge mirrors (`--database`).                                                                                                                                                                |
| `COMPARE_ENVIRONMENT`           | Required: `preview` or `production` (`--environment` of the evidence).                                                                                                                                                   |
| `COMPARE_ARCHIVE_LABEL`         | Required: the backup's `BACKUP_LABEL`, the `<env>` of `mongo/<env>-<stamp>.archive.gz`.                                                                                                                                  |
| `COMPARE_MANIFEST_PREFIX`       | Required: the key prefix of the night's signed manifest, lowercase segments each ending in `/`, for example `compare/canary/`.                                                                                           |
| `COMPARE_R2_ACCOUNT_ID`         | Required: the Cloudflare account id of the backup bucket's endpoint.                                                                                                                                                     |
| `COMPARE_R2_BUCKET`             | Required: the private backup bucket (never the public media `R2_*` names).                                                                                                                                               |
| `COMPARE_R2_ACCESS_KEY_ID`      | Required: a read-only R2 key for that bucket. It and the secret reach `aws` only through the child's environment (with the endpoint), never a command line; no `COMPARE_` variable reaches `aws`.                        |
| `COMPARE_R2_SECRET_ACCESS_KEY`  | Required: that key's secret.                                                                                                                                                                                             |
| `COMPARE_NIGHT`                 | Optional `YYYY-MM-DD`: compare another night than the start's UTC date (a rerun).                                                                                                                                        |
| `COMPARE_WAIT_DEADLINE_SECONDS` | Optional, 0 to 72000, default 7200: how long after the start a WAIT may still be retried. 0 never retries. The cap (20 hours) keeps a night out of the next day's cron tick.                                             |
| `COMPARE_EVIDENCE_DIR`          | Optional absolute directory: also write the evidence there as `compare-night-<environment>-<night>.json`, the name the tracker expects, through a synced temporary file. Without it, the evidence is only in the record. |
| `COMPARE_DEADMAN_URL`           | Optional, https only. Read by the runner, not by main; unset logs `deadman not configured`.                                                                                                                              |
| `COMPARE_RUN_ID`                | Optional: the evidence's `run_id`. Unset, the runner uses `nightly-<environment>-<night>-<start epoch ms>`.                                                                                                              |
| `COMPARE_REGISTER_FILE`         | Optional absolute path: the disposition register export, passed as `--register`. Unset: the runner applies none, and `COMPARE_HMAC_KEY_FILE` is refused. C4 decides where the HMAC key file lives.                      |
| `COMPARE_REGISTER_STATUS`       | Optional with `COMPARE_REGISTER_FILE`: `signed` (default) or `any`. Set without a register file, refused.                                                                                                                |

The store is the pinned aws-cli 2.22.35 (`s3api list-objects-v2` and
`get-object` only, with R2's checksum settings from
`scripts/backup/mongo-r2-backup.sh`); a failure is `R2Error` with its code
and exit status, never aws's output. `COMPARE_PROVIDER=planetscale` uses the
K16 PITR client (`src/point/planetscale-api.ts`); founder deploy still needs
a scoped service token (decision 11 / G3) and spikes S4/S5.

## Service image

`Dockerfile` (#3017 K8) packages the nightly runner for the private compare
service, and `railway.json` is its Railway config. Neither is published or
deployed from the repository.

- **What runs:** `node bin/migration-compare-nightly.ts`, the exec-form
  `ENTRYPOINT`, with no `CMD` (the runner refuses any argument), as uid 10001
  with no home. The CLI ships beside it for one-off `night` and
  `canary verify` runs (`--entrypoint node`). The canary signing key never
  enters the image.
- **Contents:** the pg-only install closure of `@gogocash/migration-compare`
  and `@gogocash/db` (pg, plus the bson and ajv that data-model and db load;
  no mongodb driver, compiler, test runner or PGlite), proven in the build by
  `scripts/migration/install-closure.mjs`; aws-cli 2.22.35 from the official
  zip, checked against the digests `scripts/pg-backup/Dockerfile` pins; and
  only the repository files the runner and the CLI import or read.
  `test/image.test.ts` pins all of it and walks both entries' imports, so a
  missing `COPY` fails in the unit tier.
- **Railway:** one replica, `restartPolicyType` `NEVER` (a failed or refused
  night stays failed and the dead-man pages) and `cronSchedule`
  `30 18 * * *`: 18:30 UTC, 90 minutes after the 17:00 UTC backup and on the
  same UTC date, which the runner takes as the night. The schedule is
  **UNVERIFIED**: it assumes that by then the backup is uploaded, the bridge
  has applied past T0 and the night's manifest is signed and uploaded, and
  that Railway runs the image's `ENTRYPOINT` on each tick with no start
  command. A late backup makes the night WAIT (retried until
  `COMPARE_WAIT_DEADLINE_SECONDS`) or refuse with `no-archive`.
- **Evidence directory:** the runner runs as uid 10001 and nothing under
  `/app` is writable, so `COMPARE_EVIDENCE_DIR` must name a directory uid
  10001 can write. Otherwise every night ends with exit 70
  `evidence-write-failed`, unpinged, and the dead-man pages. A Railway volume
  may be mounted root-owned (UNVERIFIED, as is whether `RAILWAY_RUN_UID` or a
  change of ownership is the fix), so its ownership is a founder deploy step.
  Leaving the variable unset keeps the evidence in the stdout record only.
- **Proof:** [`migration-compare-image.yml`](../../.depot/workflows/migration-compare-image.yml)
  builds the image on the runner (never pushed) and smokes it with no
  network: no environment exits 2, an argument exits 2 unechoed,
  `COMPARE_PROVIDER=planetscale` and the CLI's `--provider planetscale`
  without `COMPARE_PLANETSCALE_*` exit 2 (`config-missing`), a full
  configuration without the canary public key exits 2 before the store, and
  with a synthetic key a store it cannot reach is recorded as exit 70 with
  nothing echoed.
  It then writes the synthetic night of `test/support/night-fixture.ts` with
  the image's own closure and runs it through the image's CLI against a
  networkless `postgres:18`, over `sslmode=verify-full` and an exported
  snapshot: exit 0, COUNTING, with EXACT evidence. Trivy reports HIGH and
  CRITICAL findings.
- **Publish and deploy:** only a founder dispatch of
  [`migration-image-publish.yml`](../../.depot/workflows/migration-image-publish.yml)
  with target `migration-compare` publishes it (pushed by digest, Trivy on
  that digest, then tagged). The Railway service, its variables (see
  [Nightly runner](#nightly-runner)) and the dead-man are founder deploy
  steps (G7, G2). Set `COMPARE_PROVIDER=planetscale` (K16) with a scoped
  service token once decision 11 / G3 is settled.

## Value-free output (plan §14.1)

Output, errors and reports carry only namespaces, value-free paths, BSON
types, counts, seq numbers, branch names and `hmac:<64 hex>` ids computed with
a per-run key held in memory. Never a document value, an `_id`, a password or
a connection string:

- `SqlError` messages are `sql-error` or `sql-error <SQLSTATE>`; the driver's
  message and DETAIL (which can quote row values) are dropped, not kept as a
  cause. A connection string the driver cannot parse is a `SqlError` too.
- Diff paths print only declared names in a contracted namespace and only
  top-level names in a raw-only one; every other name is `<key:undeclared>`,
  because a handle or referral code stored as a field name reads like schema.
- `ManifestError` and `FallbackError` messages are their code alone.
- `ComparePointError` messages are the code plus seq numbers or a branch name.
  An error a PITR API client throws is replaced by the name of the failed
  step, because it could echo its request.
- A snapshot id that fails validation is never echoed.

## UNVERIFIED

PlanetScale restore behaviour that still needs a founder measurement on a
throwaway database (the [spike harness](#spike-harness-s4-and-s5)):

- restore time and the finest restore granularity, including whether a
  restore can land between two bridge groups, and whether a restore to time
  T includes a transaction that committed exactly at T (spike S4; see the
  accepted deviation under [Compare-point rules](#compare-point-rules));
- branch creation time (spike S5);
- the compare token's scoping (the G3 checklist); decision 11 is provisional;
- that the restored branch opens read-only for the role the compare creates.

The live `PitrBranchApi` client is `src/point/planetscale-api.ts` (K16). It
talks to the documented PlanetScale REST API; the restored-seq guard still
fails closed if a restore lands on the wrong side of a bridge group.

## Spike harness: S4 and S5

`spike/pitr/spike-pitr.ts` (#3017 K15) measures what the PlanetScale provider
waits on: whether a point-in-time restore lands between two bridge groups and
includes a commit at exactly its target (S4), and how long a new or restored
branch takes to accept a session (S5). The founder runs it against a
throwaway PlanetScale database, never production. It never calls a
PlanetScale API (the founder creates and restores branches in the console),
and its tests need no credential.

Each mode reads the connection string from a hidden prompt, or from the first
line of a pipe from a secret manager, never from argv, and refuses it (exit 2,
before any connection) unless it passes the `COMPARE_PG_URL` verify-full
rules. A URL-shaped argument is refused without echo. Output is one
value-free JSON line on stdout: seq numbers, LSNs, server times and counts.
Exit codes: 0 done (whatever the reader's verdict), 1 a connection, statement
or markers-file failure or the timer's timeout, 2 usage or configuration.

| Mode                                                   | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Output                                                                                                             |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `writer [--count <n>] [--gap-ms <ms>]`                 | On a scratch database: creates `spike_pitr.markers` (refusing one that holds rows, so use a fresh database per run) and commits `--count` marker transactions (default 20), `--gap-ms` apart (default 0: back to back). Like a `sync.checkpoint_history` row, each marker records its seq, `lsn_before` and `committed_at`, the transaction's start; it also records `commit_clock`, the `clock_timestamp()` of its last statement before COMMIT, and the writer reads the clock again once COMMIT returns (`acked`). | `spike-pitr-markers/v1`: each marker's seq, LSN and times, in microseconds and as ISO times                        |
| `reader --markers <file> --target <ISO 8601 UTC time>` | On the restored branch, read-only: reads the highest marker and judges it against the time the branch was restored to (`YYYY-MM-DDTHH:MM:SS[.ffffff]Z`).                                                                                                                                                                                                                                                                                                                                                              | `spike-pitr-reader/v1`: the verdict and the fields below                                                           |
| `timer [--interval-ms <ms>] [--timeout-ms <ms>]`       | Polls connect, every second by default for up to an hour, until a session runs `SELECT 1`.                                                                                                                                                                                                                                                                                                                                                                                                                            | `spike-pitr-timer/v1`: `ready`, `elapsed_ms` from the first attempt, `attempts`, `last_error` (a SQLSTATE at most) |

The reader's expected seq comes from the compare's own `selectComparePoint`:
each marker is a history row whose cluster time is its commit clock, and the
target is T0, so the expected seq is the last marker whose commit clock is at
or before the target. A commit lies somewhere in `[commit_clock, acked]`:

| Verdict     | Meaning                                                                                               |
| ----------- | ----------------------------------------------------------------------------------------------------- |
| `MATCH`     | The target is outside every commit's interval, and the restore holds exactly the expected seq         |
| `UNCERTAIN` | The target falls inside the expected marker's interval, and the restore holds it or the marker before |
| `MISMATCH`  | Anything else: the restore holds a commit after the target, or misses one at or before it             |

It also reports `included_at_target` (whether the restore holds the marker
whose commit clock is nearest the target), `gap_to_nearest_commit_us` (the
target minus that commit clock, negative before it),
`nearest_commit_window_us` (that marker's `acked` minus its commit clock) and
`compare_target`, the next marker's start: the point the compare itself
restores to for the expected group. A restored row the markers file does not
describe fails with `markers-file-mismatch`.

The procedure, with at least 5 minutes between the writer and the first
restore (the console cannot target the last 5 minutes):

```bash
# The scratch database's verify-full connection string at each prompt.
node apps/migration-compare/spike/pitr/spike-pitr.ts writer --count 200 > markers.json
# S4: restore a branch in the console to a time from markers.json, and start
# the timer as the restore starts (the restored branch's connection string).
node apps/migration-compare/spike/pitr/spike-pitr.ts timer
node apps/migration-compare/spike/pitr/spike-pitr.ts reader --markers markers.json --target <the restore time>
```

Restore to a marker's `start` (the compare's target for the marker before
it), to its `commit_clock` (a commit at exactly the target) and to a few
milliseconds either side, with `--gap-ms 0` and with a wider gap. If the
console takes a coarser time, give the reader the time it restored to: the gap
fields then measure the granularity. For S5, create an empty branch and a
branch from a backup in the console and run `timer` against each. The JSON
lines hold no value and can be kept as the spike's evidence.

## Not built

- The Railway service itself, its variables and the dead-man heartbeat
  (founder deploy steps; wait on G7 and G2). The image is built (see
  [Service image](#service-image)) and publishes only on a founder dispatch.
- The canary public key as a file in the service (3017-F-canary decides
  where it lives). A disposition register is opt-in (`COMPARE_REGISTER_FILE`);
  C4 is where the HMAC key file lives.
- Who holds the canary signing key and signs nightly without a founder step,
  and who plants and deletes the canaries in Mongo. `canary plan`, `sign`,
  `verify` and `revert` make, check and re-derive the ids; the bridge's
  withheld-event hook (`SYNC_BRIDGE_CANARY_PLAN_FILE`, apps/sync-bridge)
  holds back one `sync_canary` event per planted mode.
  `scripts/migration/canary-plant.mjs` plants from a plan when
  `COMPARE_CANARY_MONGO_URI` is set (value-free receipts; never in the
  compare image). Custody of that URI and the signing key is founder item
  3017-F-canary — this workspace documents the env var name and does not
  decide who holds it.
- The production fallback recheck (a Gate-2 production read); the flag is
  parsed and refused.
- Founder deploy of the compare service with `COMPARE_PROVIDER=planetscale`
  and a scoped service token (decision 11 / G3 still provisional on scoping).
  The K16 PITR client is in-repo (`src/point/planetscale-api.ts`); spikes S4
  and S5 remain the measurement of restore granularity and branch ready
  time; the restored-seq guard fails closed on a wrong restore point.
- Replaying an in-window `$v:2` update whose base is the dumped document
  (it still VOIDs the night; see [The dump window](#the-dump-window)).
- The `verify_ro` SELECT grants on the D1 tables (#3026); without them, a
  night with a contracted namespace crashes (`TypedReadError table-missing`
  or `fidelity-column-missing`). A typed check after a flip, once Postgres
  owns field groups (plan section 8.1), is not designed.
- Deploy-time disposition: the C4 key custody (where the HMAC key file
  lives). The bridge reads the same register from `SYNC_BRIDGE_REGISTER_FILE`
  (#3020, B-1). The CLI applies a register with `--register`; the nightly
  runner applies the same file when `COMPARE_REGISTER_FILE` is set. All rows
  of the committed register are `proposed` today, so the default `signed`
  mode refuses it.
