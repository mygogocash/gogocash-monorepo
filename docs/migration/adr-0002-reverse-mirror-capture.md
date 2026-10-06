# ADR-0002: Reverse-mirror capture by column diff, not session user

- **Status:** Proposed. It becomes Accepted when the Founder signs it, which
  is recorded through the ledger, the same way as ADR-0001. Signing comes
  after merge and does not block the V1 code: nothing is wired into the
  bridge's start-up yet.
- **Issue:** #3016 slice V1 (capture foundation), part of the Mongo to Neon
  zero-data-loss epic #3009.
- **Plan:** [§8.1 reverse mirror specification](./zero-loss-plan.md#81-reverse-mirror-specification-both-routes-built-in-the-foundation),
  which says to record this change in an ADR, and the loop-suppression row of
  [§17](./zero-loss-plan.md#17-how-this-reconciles-with-the-approved-program).
- **Supersedes:** the loop-suppression rule of the
  [approved sync bridge](./approved-program.md#s4-sync-bridge):
  "Loop suppression keys on `session_user='bridge_rw'`, never on a GUC".
- **Code:** [`src/reverse/schema.ts`](../../apps/sync-bridge/src/reverse/schema.ts)
  and [`src/reverse/enqueue-trigger.ts`](../../apps/sync-bridge/src/reverse/enqueue-trigger.ts)
  in `apps/sync-bridge` (V1), and the consumer (V2):
  [`src/reverse/consumer.ts`](../../apps/sync-bridge/src/reverse/consumer.ts),
  [`project.ts`](../../apps/sync-bridge/src/reverse/project.ts),
  [`codec.ts`](../../apps/sync-bridge/src/reverse/codec.ts) and
  [`mongo-writer.ts`](../../apps/sync-bridge/src/reverse/mongo-writer.ts),
  and the rejection halt (V3):
  [`classify.ts`](../../apps/sync-bridge/src/reverse/classify.ts),
  [`state.ts`](../../apps/sync-bridge/src/reverse/state.ts) and
  [`runner.ts`](../../apps/sync-bridge/src/reverse/runner.ts),
  and the write ledger (V4):
  [`echo/ledger.ts`](../../apps/sync-bridge/src/reverse/echo/ledger.ts),
  [`echo/paths-hash.ts`](../../apps/sync-bridge/src/reverse/echo/paths-hash.ts)
  and the consumer's intents.

## Context

After a flip, Postgres owns some field groups, and the reverse mirror copies
their changes back to Mongo so that rollback stays lossless (I5b, I8). Its
capture half answers one question for every Postgres write: does Mongo need
to hear about this?

The approved program answers it by identity. An AFTER trigger feeds
`mirror_outbox`, and a write made by the forward bridge's role (`bridge_rw`)
is skipped, so the bridge's own writes do not loop back to Mongo. That rule
has three problems in the plan as reviewed:

- **It works per write, not per group.** Field-group flips
  ([W4, W5](./approved-program.md#waves)) split one row between owners, and
  the forward bridge keeps writing the row's Mongo-owned groups after the
  flip. Skipping by session user is right only if the bridge never touches a
  PG-owned column. Column grants are meant to guarantee that (§8.1). If a
  grant is wrong, the session-user rule hides exactly the overwrite the
  reverse mirror exists to surface.
- **It puts a role name in trigger code.** Every other role that ever
  applies forward data (a re-seed tool, a loader, break-glass) would need
  adding to the rule, and a missing name is an unnoticed echo or an
  unnoticed loss.
- **It cannot tell a change from a rewrite.** Any write by another role is
  enqueued even when it stores the same bytes (an ORM save, a metadata-only
  update such as `_src_ts`), and every such entry becomes a Mongo write.

Plan v3 §8.1 replaces it with ownership, column grants and a column-diff
enqueue "whatever the `session_user`". This ADR records that decision and the
choices V1 made while building it.

## Decision

A per-table AFTER INSERT OR UPDATE OR DELETE row trigger enqueues
`(ns, doc_id, field_group, xid)` into `sync.mirror_outbox` when, and only
when, a Postgres-owned field group really changed. Nothing in the trigger
looks at who made the write.

**Why this stops loops.** The echo of a reverse write comes back through the
forward path with the bytes Postgres already holds. A byte-identical write is
not a change, so nothing is enqueued and the loop ends. A forward write that
does change a PG-owned group is captured like any other write, never
absorbed.

### Ownership

`sync.ownership(ns, field_group, owner, since_token, since_lsn)`, primary key
`(ns, field_group)`, `owner IN ('mongo', 'pg')`. A missing row means Mongo
owns the group. A flip writes the row in its Gate-2 step.

The triggers are always installed, and each one reads ownership when it
fires. A flip is therefore one ownership UPDATE with no DDL, which matches
§8.1 flip step 4: "check the triggers are enabled (always, before a flip)".

### Outbox

`sync.mirror_outbox(seq, ns, doc_id, field_group, xid, enqueued_at)`:

- **Value-free.** It holds names, the document key and the writer's
  transaction id (`xid8`, from `pg_current_xact_id()`), never a field value.
  The consumer (V2) reads current values from Postgres in one REPEATABLE READ
  snapshot.
- **One row per (transaction, document, group).** A unique key on
  `(xid, ns, doc_id, field_group)` with ON CONFLICT DO NOTHING means a
  transaction that changes a group twice enqueues it once.
- **No watermark.** `seq` is an identity and has gaps (a conflicting insert
  still draws a value). The consumer deletes the rows it has mirrored and
  never advances a watermark over `seq` (§8.1).

### What enqueues

| Write                                  | Enqueued                                                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| INSERT                                 | Each PG-owned group that holds a value: a non-NULL column, or one of its fields listed in `_null_present`    |
| UPDATE                                 | Each PG-owned group whose columns changed byte for byte, or whose fields' `_null_present` membership changed |
| UPDATE of the document key             | Every PG-owned group, under the old key and the new one                                                      |
| DELETE                                 | Every PG-owned group of the row, whether or not it held a value                                              |
| Child-table INSERT, UPDATE or DELETE   | The parent's group that owns the child table, for the old parent and the new one, when the row changed       |
| `_null_present` change no group claims | Every PG-owned group                                                                                         |
| Column added after the install         | Every PG-owned group, when an UPDATE changes the column or an INSERT gives it a value                        |

**Byte-exact diff.** A group's columns are compared by their stored image
(the record image operator `*<>`, on OLD with the group's columns taken from
NEW). `=` and `IS DISTINCT FROM` would call numeric `1.0` and `1.00`, float8
`0` and `-0`, and jsonb `{"a":1}` and `{"a":1.0}` equal, and each of those is
a different Mongo value. (`json` columns have no `=` at all.)

**Presence.** An explicit null and a missing field are both NULL in their
column (§4.2), so each group also compares the set of its fields listed in
`_null_present`. A presence name no group claims cannot be attributed, so it
enqueues every PG-owned group rather than none.

**Metadata.** `_src_ts`, `_image_source`, `_migrated_at`, `_row_hash` (the
bridge's bookkeeping) and `_ttl_expires_at` (derived from a date field) are
never part of a diff. The emitter's `_extra_ejson` and `_extra` carry source
data, so a spec assigns them to a group like any other column.

**Columns added after the install.** The generator fixes each group's columns
when it writes the SQL, and it runs no dynamic SQL, so a column added later
(DDL without re-running the install) is in no group. It is still inside
capture:

- On the parent table, the function builds the row with every install-time
  column taken from `NEW` and every other column taken from `OLD` (from NULL
  on INSERT), and compares it with `NEW` by image. A difference can only come
  from a column the install did not see. Such a change cannot be attributed
  to a group, so it enqueues every PG-owned group: an extra reverse write,
  never a lost one.
- A child-table row belongs whole to one group, so its diff covers every
  column except the metadata columns it had at install time. A new column is
  part of the diff without any change to the function.
- A dropped or renamed column that the function names makes an INSERT or
  UPDATE fail with `undefined_column` (42703) while the namespace has a
  PG-owned group. The write is refused rather than captured short.

Re-running the install re-checks the spec, and refuses it until the new
column is assigned to a group.

### Specs fail closed

The generator takes one spec per namespace (parent table, groups with their
columns and presence names, child tables with their group) and checks it
against the table's live columns, read from `pg_attribute`, before it writes
any SQL. It refuses:

- an unknown column, a column in two groups, a metadata column or
  `_null_present` listed in a group;
- a parent column that belongs to no group (any DDL on a mirrored table must
  re-run the install, which re-checks; until then a column added later is
  captured as every PG-owned group, see above);
- an empty group, a duplicate or badly shaped group name, a malformed
  namespace, an id column outside every group;
- a presence name in two groups, an empty one, one holding a quote, a
  backslash or a control character (names become SQL literals, so they are
  refused rather than escaped), or presence names on a table without
  `_null_present`;
- a child table that is missing, repeated, the parent itself, without its
  parent column, or tied to a group the parent does not define.

Errors carry the rule and identifiers only.

### Security

- **SECURITY DEFINER, pinned path.** The enqueue functions and the TRUNCATE
  guard run as their owner with `search_path = pg_catalog, pg_temp`, so
  writers need no privilege on `sync.*` (§4.2) and cannot redirect a name
  through their own search path. EXECUTE is revoked from PUBLIC; firing a
  trigger does not need it.
- **No dynamic SQL.** Every identifier and literal is fixed when the SQL is
  generated. Row values are only compared, never interpolated. Each table's
  function lives in `sync`, named from its schema and table plus a hash of
  the exact pair, so two tables can never share one.
- **ENABLE ALWAYS.** `session_replication_role = replica` does not skip the
  triggers.
- **TRUNCATE is refused** (SQLSTATE 42501) while the namespace has a PG-owned
  group, because TRUNCATE fires no row trigger. A Mongo-owned table (a
  forward re-seed, §7.3) can still be truncated.

## Consumer (V2)

One consumer copies the outbox's PG-owned groups back to Mongo
([§8.1 consumer](./zero-loss-plan.md#81-reverse-mirror-specification-both-routes-built-in-the-foundation)).
It is not wired into `main.ts` yet; `createReverseConsumer` returns
`consumeBatch` and `drain`.

### One batch, one transaction

1. `BEGIN`, `SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`, and
   `SET LOCAL` of `idle_in_transaction_session_timeout` and
   `statement_timeout` (60 s by default, longer than the writer's
   `timeoutMS`).
2. `LOCK TABLE sync.mirror_consumer IN EXCLUSIVE MODE NOWAIT`. A second
   consumer gets 55P03 and rejects with `consumer-busy`.
3. `SELECT state FROM sync.mirror_consumer` (V3): a HALTED row rejects with
   `consumer-halted` before the outbox is read, and a missing row with
   `consumer-state-missing`. Then `SELECT` the outbox
   `ORDER BY xid, seq LIMIT limit`, where the limit is `batchSize` on the
   first attempt and grows on a retry (see Growth under
   [Unique values that move](#unique-values-that-move)), the PG-owned groups
   from `sync.ownership`, and each document through its codec.
4. Per document, `SELECT 1` and then one Mongo write, acknowledged with
   `{ w: 'majority', j: true }`. The `SELECT 1` refuses to write once the
   server has ended the session (and so released the lock), and it keeps the
   longest idle gap to one write. A write that a unique index refuses
   (E11000) is retried after the others; see
   [Unique values that move](#unique-values-that-move).
5. `DELETE FROM sync.mirror_outbox WHERE seq = ANY(...)` for exactly the rows
   read, then `COMMIT`. A different deleted count rejects with
   `outbox-changed`.

**The lock comes before the snapshot.** `LOCK`, like `SET`, takes no
snapshot, so the REPEATABLE READ snapshot starts at the first `SELECT`, after
the lock is held. Taking the lock with `SELECT pg_try_advisory_xact_lock()`
would start the snapshot first, and a consumer that ran right after another
could write a snapshot older than the state the other one had just written.
`sync.mirror_consumer` is a one-row table, and since V3 it also holds the
state (see [Rejections and the HALTED state](#rejections-and-the-halted-state-v3)).

**Delete by seq, no watermark.** A lower xid can commit after a higher one,
and seq has gaps, so the consumer deletes the rows it read and nothing else.
A row enqueued after the snapshot, even during the batch's Mongo writes, is
untouched and is read by a later batch.

**At least once.** The delete happens only after every write of the batch is
acknowledged, in the same transaction. A crash between a Mongo write and
`COMMIT` leaves the rows, and the next batch writes the same or a newer
state. Every write is idempotent: an upsert to the snapshot's image, or a
delete, where a `deletedCount` of 0 counts as success (`deletedAbsent`).

### Projection

The codec rebuilds the document from Postgres in the batch's snapshot (the
D2 `toMongo` for contracted tables, through `toMongoCodec`). Several rows for
one document become one write, and documents are written in the order of
their first `(xid, seq)` row, except that a write refused with E11000 goes
behind the others (see [Unique values that move](#unique-values-that-move)).

| Snapshot holds                           | Mongo write                                                                                       |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------- |
| No row                                   | `deleteOne({ _id })`                                                                              |
| Every group the spec defines is PG-owned | `replaceOne({ _id }, document, { upsert: true })`                                                 |
| Some groups PG-owned                     | `updateOne({ _id }, { $set, $unset }, { upsert: true })` over the written groups' top-level paths |

A path the document holds goes to `$set`, an explicit null included (a
field listed in `_null_present`). A path it lacks goes to `$unset`, so a NULL
column whose field is not in `_null_present` removes the field rather than
writing null. Empty operators are left out and `_id` is never set. Values
keep their BSON types (`Int32`, `Double` including -0, `Long`, `Decimal128`,
dates, ObjectIds).

### Fails closed, before any write

Every document in the batch is planned before the first write. Any of these
rejects the batch with nothing written and every row kept:

- `group-not-pg-owned`: a row whose group is not PG-owned in the snapshot.
  The row stays as evidence, which is what rollback step 3 relies on (see
  [Reconciliation with the plan](#reconciliation-with-the-plan)).
- `ns-unconfigured` or `group-unknown`: a namespace or group the consumer has
  no configuration for.
- `extras-group-partial`: a group that holds `_extra_ejson`, `_extra` or
  `_extra_bson` under partial ownership. Its undeclared keys are not in its
  paths, so the consumer could not `$unset` a removed one without reading
  Mongo. It stays refused until the per-field-group metadata of #3026 exists.
- `document-not-projectable`: bytes that do not survive
  `BSON.deserialize` (every value kept as its wrapper) and `BSON.serialize`
  byte for byte. This refuses duplicate or invalid-UTF-8 names, integer-like
  keys that a JS object moves first, and dates outside the JS range.
- `key-invalid` or `key-ambiguous`: a `doc_id` that names no `_id`, or not
  exactly the document's own.

### Errors and writes

Every failure is a `ReverseError` with a code, a namespace and a value-free
detail (a numeric Mongo code, a SQLSTATE, a group name or an error class
name). A Mongo error keeps only its numeric code: an E11000 message quotes
the duplicate value. The writer uses the raw driver, never Mongoose, with
`timeoutMS` and an acknowledged check. The consumer itself never retries a
batch and never writes the state: it rejects, keeps every row, and leaves
the halt, the page and the transient retry to the runner (see
[Rejections and the HALTED state](#rejections-and-the-halted-state-v3)).
Inside a batch, the only retries are the E11000 rounds and the growth below.
Nothing skips a row.

### Unique values that move

Every document's image comes from the batch's one snapshot, so a document
can hold, in its image, a unique value that another document of the batch
still holds in Mongo and releases in its own image. The holder must be
written first. The first-row order does not ensure that: when the document
that takes the value has the earlier first row (its first row from an
unrelated change, say), its image is written while the old holder still has
the value, whether the release and the take were one transaction or several.

So a write refused with code 11000 waits. Each round writes the pending
documents in first-row order, after a `SELECT 1` each; the documents a
unique index refused form the next round, in the same order. A round that
writes no document rejects the batch with its first refusal, a value-free
`mongo-write-failed` with detail 11000, before the outbox `DELETE`, so every
row stays. Every round but the last writes at least one document, so a batch
of n documents runs at most n rounds. A refused write changes nothing in
Mongo, every write is the idempotent snapshot image, and only E11000 is
retried; any other failure rejects at once.

**Growth (V3).** A batch reads at most its limit of rows, so the holder's
first row can lie past the limit. When the last round of a full batch
(`rows = limit`) is all E11000 and the limit is below `maxBatchSize`, the
batch rolls back and runs again in a fresh transaction (a new lock, state
check and snapshot) with `min(limit * 2, maxBatchSize)` rows. The earlier
attempt's acknowledged writes were idempotent snapshot images, so the next
attempt rewrites them with the same or a newer state. `maxBatchSize`
defaults to 1,000 (or `batchSize` when that is larger) and lies between
`batchSize` and 10,000, so one `consumeBatch` runs at most
⌈log2(`maxBatchSize` / `batchSize`)⌉ + 1 transactions (`batchSize` 3 with
`maxBatchSize` 4 reads 3 rows, then 4, never 6). A batch that is not full,
or one already at the cap, rejects with the E11000 as before.

### Consumer role grants

The consumer's Postgres role (the `bridge_reverse` role of #3015) needs, and
gets, only the following, except on `sync.mirror_writes`, where it gets more
than it needs:

- SELECT on the mirrored tables and their child tables;
- SELECT on `sync.ownership`;
- SELECT and DELETE on `sync.mirror_outbox`;
- UPDATE on `sync.mirror_consumer`, which `LOCK TABLE ... IN EXCLUSIVE MODE`
  requires, and SELECT on it (V3), which the state check and the halt
  mark's compare-and-set (`WHERE state = 'RUNNING' RETURNING id`) require;
- INSERT (`ns`, `doc_id`, `field_group`, `paths_hash`) on
  `sync.mirror_writes` (V4), for its intents. The grant generator
  (`src/flip/grants.ts`, #3245) grants INSERT on the whole table instead,
  so the role can set that table's other columns too (Grants, in
  [The ledger (V4a)](#the-ledger-v4a));
- USAGE on the schemas involved.

It cannot write any app table. Clearing a halt is an operator's step, not
the consumer's.

### Limits

- **A mixed-type or envelope-carried `_id`** cannot be rebuilt from the
  `doc_id` text after a DELETE, because the row that held its type is gone.
  Such a namespace's codec refuses the key (`key-ambiguous`). V7 and #3026
  must resolve it before such a namespace is flipped.
- **Unique values that move.** Handled: a unique value that one document
  of the batch releases and another takes, and any chain of such moves, in
  one transaction or across several and in any row order, as long as the
  moves form no cycle and every document involved has a row within
  `maxBatchSize` rows of the batch's start (see
  [Unique values that move](#unique-values-that-move)). Still refused,
  value-free with every row kept (`mongo-write-failed`, 11000), and the
  runner halts and pages on each:
  - a swap or a rotation (a cycle), in one transaction or several: every
    write in it needs another to land first, and V2 writes no intermediate
    image;
  - a value whose holder's first row lies past `maxBatchSize` rows. Below
    that, a full batch grows (see Growth under
    [Unique values that move](#unique-values-that-move)) until it holds the
    holder, so a move whose taker has the earlier first row lands at
    `batchSize` 1 too. A backlog longer than the cap between the two first
    rows halts; a later batch reads the same rows, so it stays halted until
    the halt is cleared with a larger cap or the cause fixed;
  - a genuine duplicate: a value that a document the outbox does not name
    still holds in Mongo (a Mongo-owned write, a document outside the
    mirror), or a duplicate in the snapshot itself, such as two explicit
    nulls under a sparse unique index that Postgres does not enforce.
- **A gone row deletes the whole document**, whatever the ownership split,
  because the Postgres row held every group (see the DELETE row of the
  signing table). An UPDATE of the key column is a delete of the old
  document and an upsert of the PG-owned paths under the new key, so app
  roles must not update the key column (column grants, V6).
- **A paused consumer process.** The lock is held by the session, not the
  process. A process that stops between its `SELECT 1` and the write it was
  about to send, for longer than the idle timeout, could send that write
  after another consumer has written a newer snapshot. The window is one
  write. Closed by V4: the late write's echo matches no ledger row and is a
  stray write (see [Intent first, then the session check](#intent-first-then-the-session-check)).

## Rejections and the HALTED state (V3)

[§8.1](./zero-loss-plan.md#81-reverse-mirror-specification-both-routes-built-in-the-foundation)
says any Mongo rejection (E11000, DocumentValidationFailure,
BSONObjectTooLarge, Unauthorized) halts and pages. V3 builds that halt: an
error classifier, a HALTED state on `sync.mirror_consumer` and a runner. It
is not wired into `main.ts` yet; `createReverseRunner` returns `step` and
`run`.

### Classifier

`classifyReverseError` is pure and total over `ReverseErrorCode` (a new
code fails the typecheck until it has a case). It returns a disposition and
the halt kind the row records, and fails closed: an unknown Mongo number,
class name, SQLSTATE or transport code halts.

**Decided (founder, 2026-10-04, #3016).** A transient failure is one where
Mongo never evaluated the write: a network error, a stepdown, a timeout, a
write-concern timeout, a lost Postgres connection, a serialization failure.
It is retried for up to 60 s, then the runner halts and sends one page. A
rejection halts at once. Nothing is skipped without a ledger entry, and V3
ships no skip at all.

| Error                                                                                                                                                                                                                                                                                                                                                                                                                             | Disposition      | Kind       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ---------- |
| `consumer-busy`                                                                                                                                                                                                                                                                                                                                                                                                                   | busy             | -          |
| `consumer-halted`                                                                                                                                                                                                                                                                                                                                                                                                                 | halted-elsewhere | -          |
| `mongo-write-failed` with a transient code: HostUnreachable, HostNotFound, NetworkTimeout, ShutdownInProgress, PrimarySteppedDown, ExceededTimeLimit, SocketException, NotWritablePrimary, InterruptedAtShutdown, InterruptedDueToReplStateChange, NotPrimaryNoSecondaryOk, NotPrimaryOrSecondary, WriteConcernTimeout (64), MaxTimeMSExpired                                                                                     | retry            | transient  |
| `mongo-write-failed` with a transient class: `MongoNetworkError`, `MongoNetworkTimeoutError`, `MongoServerSelectionError`, `MongoOperationTimeoutError`; by inheritance, any error without a server code that extends `MongoNetworkError` (`MongoPoolClearedError`, `PoolClearedOnNetworkError`) or carries the `RetryableWriteError`, `ResetPool` or `PoolRequestedRetry` label, which the writer reports as `MongoNetworkError` | retry            | transient  |
| `sql-failed` with no SQLSTATE and no transport code (a lost connection), class 08, or 40001, 40P01, 55P03, 57014, 57P01, 57P02, 57P03, 53300, 25P03, or a connection-class transport code (ECONNREFUSED, ECONNRESET, ECONNABORTED, ETIMEDOUT, EPIPE, EHOSTUNREACH, EHOSTDOWN, ENETUNREACH, ENETDOWN, ENETRESET, EAI_AGAIN, ENOTFOUND); a codec read whose connection was lost arrives as `sql-failed` with its namespace          | retry            | transient  |
| `codec-failed` with one of those SQLSTATEs                                                                                                                                                                                                                                                                                                                                                                                        | retry            | transient  |
| Every other `mongo-write-failed`: 11000, 121, 10334, 17420, 13, `unacknowledged`, no detail, any unknown number or class                                                                                                                                                                                                                                                                                                          | halt             | rejection  |
| `ns-unconfigured`, `group-unknown`, `group-not-pg-owned`, `extras-group-partial`, `document-not-projectable`, `key-invalid`, `key-ambiguous`, `codec-failed` (any other detail), `outbox-changed`, `consumer-state-missing`                                                                                                                                                                                                       | halt             | refusal    |
| `consumer-failed`, and `sql-failed` with any other SQLSTATE (42501, 42P01, 42703, ...) or transport code: a certificate that fails verification (DEPTH_ZERO_SELF_SIGNED_CERT, CERT_HAS_EXPIRED, ERR_TLS_CERT_ALTNAME_INVALID, ...) or ERR_SSL_WRONG_VERSION_NUMBER, which no wait fixes                                                                                                                                           | halt             | unexpected |

A server code wins over a label, so an unknown number still fails closed.
The transport codes are the value-free `SqlError.transport` of #3229; no
SQLSTATE class starts with E, so one is never read as the other.

ENOTFOUND on the Postgres side is transient. Once a name has resolved,
ENOTFOUND is a resolver outage, and the writer lock of #3229 waits it out
on a re-take for that reason. The runner does not track whether the name
ever resolved, so a typo in the Postgres URL also retries, then halts as
`sql-failed` with detail ENOTFOUND, kind `transient`, when the 60 s budget
runs out (the mark usually fails too, since the database is unreachable;
the page still goes out). A certificate that fails verification still
halts at once as unexpected: waiting does not change the certificate or the
trust store. ENOTFOUND is transient only as a `sql-failed` transport code;
as a codec or Mongo detail it fails closed like any unknown string.

The transient code numbers are the pinned driver's `MONGODB_ERROR_CODES`
entries. That table is internal to the driver and not exported from its
package root, so the classifier pins the numbers by name and
`test/reverse-classify.test.ts` reads the driver's own table to prove each
one still matches.

### State

`sync.mirror_consumer` gains these columns, each added with
`ALTER TABLE ... ADD COLUMN IF NOT EXISTS` (the schema applies twice
without change). `applyReverseSchema` reads `pg_attribute` and
`pg_constraint` first and runs that `ALTER TABLE` (an ACCESS EXCLUSIVE
lock, which would wait behind a long batch and queue every halt mark
behind it) only when a column or a constraint is missing, and the row's
`INSERT` only when the row is missing, all under a 5-second
`SET LOCAL lock_timeout`. A start on an installed schema takes no lock that
conflicts with a batch; a start that does need the `ALTER` behind a long
batch fails with 55P03 and is retried. A column's CHECK is not changed on a
table that already has the column (V3 has not been installed anywhere, so
none carries an older shape).

| Column           | Type and check                                                         |
| ---------------- | ---------------------------------------------------------------------- |
| `state`          | `text NOT NULL DEFAULT 'RUNNING'`, `RUNNING` or `HALTED`               |
| `halt_code`      | `text`, a ReverseError code (`^[a-z][a-z0-9-]{0,63}$`)                 |
| `halt_kind`      | `text`, `rejection`, `refusal`, `transient` or `unexpected`            |
| `halt_ns`        | `text`, a namespace (`db.collection`)                                  |
| `halt_detail`    | `text`, a number, SQLSTATE, group or class name (the pager code shape) |
| `halted_at`      | `timestamptz`                                                          |
| `cleared_at`     | `timestamptz`                                                          |
| `cleared_reason` | `text`, the cleared halt's reason: `<code>` or `<code>.<detail>`       |
| `cleared_ns`     | `text`, the cleared halt's namespace                                   |
| `cleared_kind`   | `text`, the cleared halt's kind                                        |
| `cleared_by`     | `text`, an operator name (`^[a-z0-9._-]{1,64}$`)                       |
| `updated_at`     | `timestamptz NOT NULL DEFAULT now()`                                   |

Every text column has a CHECK of its shape, so a document value or a driver
message cannot be stored even by a direct UPDATE (23514). In particular an
E11000's `keyValue` and a 121's `errInfo` carry values, and neither reaches
the row: the writer keeps only the numeric code.

Two table CHECKs tie the columns together (23514 otherwise):
`mirror_consumer_halt_matches_state` (HALTED has `halt_code`, `halt_kind`
and `halted_at`; RUNNING has no `halt_*` column and no `halted_at`), and
`mirror_consumer_clear_complete` (a clear's `cleared_at`, `cleared_reason`,
`cleared_kind` and `cleared_by` are all set or all NULL). A HALTED row with
no code, which no clear could match, cannot exist. The last halt is not
kept in the `halt_*` columns once cleared: the clear moves its reason,
namespace and kind into the `cleared_*` columns, which keep the last clear
until the next one.

- `markReverseHalted` runs one transaction: a 5-second
  `SET LOCAL lock_timeout`, then a compare-and-set,
  `UPDATE ... WHERE id = 1 AND state = 'RUNNING' RETURNING id`. It never
  overwrites a halt, so the first cause is kept, and it says whether it
  marked. A namespace or detail outside its shape is stored as NULL rather
  than refused, so a halt is never lost to the shape of its evidence.
- `clearReverseHalt({ reason, ns, operator })` is a compare-and-set from
  HALTED on the whole cause back to RUNNING, as the forward store's
  `clearHalt` compares its reason: `reason` is the halt's code, or its code,
  a dot and its detail when the row holds one (`mongo-write-failed.11000`,
  `sql-failed.ECONNRESET`, `consumer-state-missing`), and `ns` its namespace
  or null. It matches `state = 'HALTED'`, `halt_code`, `halt_detail` and
  `halt_ns`, and not `halt_kind` or `halted_at`, and records `cleared_at`,
  `cleared_reason`, `cleared_ns`, `cleared_kind` and `cleared_by`. A
  RUNNING row, the family alone (`mongo-write-failed` against an 11000),
  another detail, or another namespace (a later halt after an earlier
  clear) throws `halt-changed`; a badly shaped reason,
  namespace or operator is refused before any statement. It waits at most
  5 s for the batch lock, as a mark does.

### Runner

`createReverseRunner` takes the consumer, the halt port (`sql`, for
`markReverseHalted`, or a double), and the ops ports of `src/ops/types.ts`
(alerts, heartbeat, report), plus `sleep`, `now`, `random`, `retry` and
`idleMs`. Each `step()` runs one batch:

- **Success** resets the transient budget. An empty batch sleeps `idleMs`:
  1 s by default, an integer from 50 ms to 1 h. Anything else is refused at
  construction with `ReverseSpecError` `idle-ms`, because a busy batch
  fails at once on `LOCK TABLE ... NOWAIT` and a shorter sleep would spin
  on the lock.
- **busy** sleeps `idleMs`, with no page. The budget clock pauses while
  busy: each busy step's time (its call and its sleep) moves the streak's
  start forward, so busy time never counts, and the streak is not reset, so
  two consumers that take turns failing in one outage still page. It
  reports once when standing by starts and once when it ends, at most once
  a minute; the next standing-by line counts the busy periods it did not
  report.
- **retry** backs off with full jitter: the n-th delay is
  `random() * min(10 s, 500 ms * 2^n)`, and at least `inFlightMs` (1 s by
  default) after a failure that may leave its write in flight on the server
  (`MongoOperationTimeoutError`, `MongoNetworkTimeoutError`,
  `MongoNetworkError`: a client-side timeout, or a connection dropped after
  the write was sent). A failure 60 s or more of non-busy time after the
  first failure of an unbroken streak halts instead, with kind `transient`
  (decided by the founder, 2026-10-04).
- **halt** stops the heartbeat, marks HALTED, then sends exactly one page.
  A failed mark is reported value-free and the page still goes out; a
  failed send is caught and reported. The runner then stops.
- **halted-elsewhere** stops the heartbeat and the runner with no mark and
  no page: whoever marked the row paged. A crash between a mark and its page
  is covered by the dead-man, as for the forward bridge
  ([§7.5](./zero-loss-plan.md#75-alert-routes-and-dead-man)).

The page is `{ kind: 'halt', code: 'reverse.<code>.<detail>', ns }`, for
example `reverse.mongo-write-failed.11000`, or `reverse.<code>` when there is
no detail or the code with it would not fit the pager's code shape
(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`). Report lines carry codes, kinds,
namespaces, counts and delays only.

### No skip

V3 ships no skip
([§15](./zero-loss-plan.md#15-what-i-will-not-do-without-your-explicit-go)):
there is no skip, dead letter or outbox delete on a halt path, and the
founder's decision of 2026-10-04 allows a skip only with a ledger entry,
which nothing here writes. This is a deliberate change from the "HALTED,
paging, retry and skip" wording of the #3016 slice list. A halted batch
keeps every row, and the next batch refuses before it reads the outbox. The
cause is fixed forward (a Mongo-side fix, a spec or codec fix, a larger
`maxBatchSize`), then the halt is cleared with its reason and namespace, and
the kept rows are mirrored in order
([§8.1](./zero-loss-plan.md#81-reverse-mirror-specification-both-routes-built-in-the-foundation)).
Fix forward, then clear, is the only way to remove a kept row.

**Production clear (decided, founder, 2026-10-04, #3016).** Clearing a
production halt resumes writes to production Mongo, so it is gated like the
forward bridge's clear-halt
([runbook §12](./d4-production-runbook.md#12-halt-and-re-seed)). That
command lands in the wiring slice, not V3. V3 provides only the
compare-and-set, and it covers less than the digest will:

- `clearReverseHalt` compares `state = 'HALTED'`, `halt_code`,
  `halt_detail` and `halt_ns` (the `reason` and `ns` it is given), and
  nothing else. It does not compare `halt_kind` or `halted_at`, so the same
  cause halted again after another clear (the same code, detail and
  namespace, with a later `halted_at`) still matches.
- The wiring slice's `plan_digest` covers the printed cause: the reason
  (`halt_code` and `halt_detail`), the namespace, and also `halt_kind` and
  `halted_at`, so a re-halt between the printed plan and the clear changes
  the digest. Since the compare-and-set does not see those two columns, the
  wiring slice must check them against the row in the clear's own
  transaction (or add them to the compare-and-set), so that the clear
  applies only to the halt the founder approved.

The wiring slice must also carry over these parts of the forward
clear-halt (`clearHalt` in `src/main.ts`):

1. **A cause-persists pre-check** before anything is cleared. The forward
   command runs the read-only pre-open check and then a rolled-back probe
   (the first group the stream closes, applied in a transaction that is
   always rolled back), and refuses with `cause-persists`, leaving the
   store HALTED. The reverse check, that the kept batch's first write would
   now be taken, is the wiring slice's to design.
2. **`--confirm-plan-digest` on production.** Without it the command prints
   the plan and its `plan_digest` and stops (`confirmation-required`); a
   confirmed digest that is not the live plan's is refused
   (`plan-digest-mismatch`). Preview clears without it and checks it when
   given.
3. **A `halt-cleared` page** after the clear (an existing alert kind), with
   `halt-changed` from the compare-and-set reported as a refusal that
   clears nothing.
4. **A ledger draft** printed for the founder to fill in and sign, checked
   against the ledger's rules before anything is touched, so that a draft
   the ledger would refuse stops the clear rather than following it.

### Limits (V3)

- **A mark behind another consumer's batch.** The mark's UPDATE waits for
  the EXCLUSIVE lock, at most 5 s (`lock_timeout`). If another consumer's
  batch holds it longer, the mark fails with 55P03: the runner reports it,
  still pages and stops, and the row stays RUNNING until the other consumer
  meets the same cause.
- **Two runners halting at once** each page once. The second mark finds the
  row HALTED and keeps the first cause.
- **The consumer role can write the state row.** The batch lock needs
  table-level UPDATE, so the role that marks could also clear with raw
  SQL. The code never does, and the CHECKs keep values out. Moving the lock
  to its own table, so that the state changes only through SECURITY
  DEFINER functions, is an option for the role work of #3015.
- **A Mongo client that never connected.** After a failed first
  auto-connect the driver closes the client, and every later write fails
  with `MongoTopologyClosedError`, which halts as a rejection (unknown
  classes fail closed). The wiring slice should connect the client at
  start-up, as the forward bridge does.
- **A retry overtaken by the write it replaces.** After a client-side
  timeout or a dropped connection the failed write may still be running on
  the server. The retry runs in a fresh snapshot, so if the old write lands
  after it, Mongo holds the older image while the outbox rows are gone. The
  in-flight floor (`inFlightMs`, 1 s by default; the wiring slice may raise
  it toward the writer's `timeoutMS`, whose `maxTimeMS` bounds the server
  side) narrows that window and cannot close it. Since V4 the old write's
  intent is older than the retry's, so when the two images differ the
  retry's echo marks it and the old write's late echo matches no row: V5's
  stray-write detector reports it. When they are equal the old write
  changes nothing.
- **A transient outage longer than 60 s is a durable halt.** When Mongo is
  the failing side, the mark succeeds and the row stays HALTED after Mongo
  recovers, so a production clear needs the founder's approved digest even
  though nothing was rejected. When Postgres is the failing side the mark
  usually fails too, and a restart resumes. This is the cost of the
  founder's 60 s decision; the wiring slice may propose a lighter clear path
  for `halt_kind = 'transient'`, which the founder would confirm then.
- **The pg tier is the merge gate for the lock cases.** The 5-second mark
  behind a held batch lock (55P03), the start that re-applies the schema
  while a batch holds the lock, and the state check that sees a mark
  committed just before the lock need two connections, so they run only on
  postgres:18 (`test:pg` in the conformance workflow), never on PGlite.

## Write intents and echoes (V4)

[§8.1 "Echoes"](./zero-loss-plan.md#81-reverse-mirror-specification-both-routes-built-in-the-foundation)
keeps one `sync.mirror_writes` row per reverse write. A forward event whose
PG-owned paths hash like an unechoed row of its key is that write's echo; an
event that matches no row is a stray write (§8.2); a row still unechoed after
60 s pages as a lost reverse write. V4a (#3243) built the ledger and the
keyed hash in `src/reverse/echo/`; V4b makes the consumer record a
write-ahead intent for every write. V5a (#3259) built the stray-write
detector's report mode in `src/reverse/stray/`, which matches an event
against the ledger and records and pages strays and lost writes. Nothing is
wired into `main.ts` yet: calling the detector for each forward event
(inside the applier's group transaction, through the `OwnedEventSink` of
#3239) and running the lost scan belong to the wiring slice (V5b).

### The ledger (V4a)

- **Rows.** The plan's columns (`ns`, `doc_id`, `field_group`, `write_seq`,
  `paths_hash`, `written_at`), plus `echoed_at` and `lost_at`. `write_seq`
  orders a key's rows; the windows read `written_at`, which the database
  sets by default and the consumer never names (but see Grants, below).
- **The keyed paths hash.** HMAC-SHA-256 over the group's top-level paths,
  sorted, each entry being the path and its BSON type byte and value bytes,
  or absent, or deleted. An explicit null and `$unset` differ, as do Int32 1
  and Double 1, 0 and -0, and two field orders inside a subdocument. The MAC
  also covers the namespace, the document key and the group. One function
  hashes both sides: the consumer's `MongoOp` and the forward event's raw
  post-image or delete, so the two cannot drift apart. It is keyed because a
  plain hash of a low-entropy value (an email, a boolean) is reversed by
  trying values. The key is injected, at least 32 bytes; its custody is
  founder item 3016-FD-KEYS, and nothing in the repository generates or
  stores one.
- **The match.** Among the key's unechoed rows written in the last 10
  minutes, the oldest with an equal hash is the match; it and every older
  unechoed row of the key are marked echoed, and no newer row is. Events for
  one document arrive in Mongo's order, so in a race (V1, then V2 before V1's
  echo) each echo marks its own write, a value that flaps back (A, B, A)
  marks each write, and only a stray stays unmatched. A whole-document
  replace records a row for every group, and with no pre-image the forward
  side matches every group of the event.
- **The lost scan.** `sync.mirror_writes_take_lost(limit)` returns the rows
  unechoed for 60 s or more and not yet reported, marking `lost_at` in the
  same statement, so each is reported at most once. A report names its
  document by `docRef`, an HMAC-SHA-256 of the namespace and the `doc_id`
  under an injected key (`createDocRefHasher`, #3260), never by the `doc_id`.
  The caller runs it in a transaction and commits only after the pager has
  accepted the page; a failed page rolls back and the rows are reported
  again. A late echo inside 10 minutes still matches a reported row.
- **The purge.** Echoed rows, and rows older than 1 h once the lost scan has
  reported them. This is narrower than §11.2's "after 1 h": an unreported
  row stays until a scan reports it, so a scan that did not run for an hour
  cannot let a lost write be purged before anyone hears of it. Retention
  therefore depends on the scan running; the wiring slice adds a dead-man
  condition on it.
- **Value-free by shape.** Each text column has a CHECK on its shape, so free
  text is refused even on a direct INSERT (23514). The `doc_id` shape is
  `^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$`: an ObjectId's hex, a number or a
  plain ASCII key. A plain ASCII `_id` that is itself a value (a username, a
  phone number) is stored as the outbox already stores it. A namespace whose
  string `_id` holds a space, an `@`, non-ASCII or a leading sign cannot be
  hashed: its first batch rejects before any write and the consumer halts,
  so the shape must be widened on purpose before such a namespace is
  flipped.
- **Grants** (#3015 creates the roles; `src/flip/grants.ts`, #3245,
  generates the grants). `bridge_reverse` needs INSERT on (`ns`, `doc_id`,
  `field_group`, `paths_hash`) only, the columns `recordIntent` names. The
  generator grants INSERT on the whole table, and its suite pins that, so the
  role can also set `written_at`, `echoed_at` and `lost_at`, and `write_seq`
  with `OVERRIDING SYSTEM VALUE`; it still cannot read, change or remove a
  row. A row it inserts with `written_at` a minute in the past is reported
  lost at once, and 10 minutes in the past can never be matched; one with
  `echoed_at` or `lost_at` set is never reported; one with a low `write_seq`
  sorts before the key's other rows. A credential that can do this can also write Mongo directly,
  so what it exposes is the lost-write evidence, not the data. Narrowing the
  generator to the four columns is open in `src/flip/grants.ts`, outside
  V4b. `bridge_rw`: SELECT,
  `UPDATE (echoed_at)` and EXECUTE on the lost scan and the purge, both
  SECURITY DEFINER with fixed windows and a pinned `search_path`. That bounds
  the functions, not the credential: `UPDATE (echoed_at)` can mark any row
  echoed and so purgeable, so the lost-write evidence is only as trustworthy
  as `bridge_rw`. A third definer function for the match, with that grant
  dropped, would close it; it changes the grant matrix, so it waits on #3015
  or the founder.

### The consumer's intents (V4b)

`createReverseConsumer` takes `intents`: a client of its own and the
injected paths hasher.

1. **Planned with the write.** While the batch plans, each write gets its
   rows: an update covers its outbox groups, a replace every group, and a
   delete every PG-owned group, which is what the forward side sees a delete
   event remove. Each row holds the hash of what the write puts in its
   group. A write that cannot be hashed rejects the batch before any write
   (`consumer-failed`, detail `EchoError`).
2. **Committed before the write, outside the batch.** Per write: one INSERT
   of its rows on the intents session, then `SELECT 1` on the batch's, then
   the write. The batch's transaction commits only after every write, so an
   intent inside it would be invisible to the forward matcher while its
   write's echo arrives (a stray), and lost when a crash after the write
   rolls the batch back. The intents session is another pool, or the
   batch's pool with a second connection free; never the batch's connection.
3. **No write without its intent.** A failed INSERT rejects the batch before
   the write is sent: `sql-failed` with the SQLSTATE or transport code and
   the namespace, which the runner classifies as in V3 (a lost connection
   retries, a refusal halts).
4. **A re-sent write records only what its echo needs.** Within one
   `consumeBatch`, a write re-sent in an E11000 round or by a grown batch
   keeps the rows its echo can still match and records the rest. Too few
   rows make the echo a stray; too many leave a row that no echo marks, and
   the lost scan reports it. A write that changes nothing in Mongo writes no
   oplog entry and has no echo.
   - An update's echo names only the groups whose paths it changed. A group
     whose hash equals the one its key last recorded keeps that row: if the
     last write landed, the group is unchanged and has no echo; if it was
     refused, the echo matches the row.
   - A replace's echo names every group, and a delete's every PG-owned
     group, so the rule is per write. Re-sent byte for byte as its
     document's last write, it keeps every row: if that write landed, this
     one changes nothing; if it was refused, its rows are still unechoed.
     Changed in any way, even in an undeclared key that no group hashes, it
     keeps only a row of equal hash that no landed write has carried, since
     a landed write's echo has already marked that row.
   - Either way the rule follows the key's last row, not any earlier one:
     when a grown batch's image goes back to an older one, a new row is
     recorded, since the older row may already be echoed and the write would
     otherwise look stray.
5. **A failed write keeps its intent.** A write refused by Mongo, a kill
   between the intent and the write, or a session lost before it leaves a
   row that nothing echoes, and the lost scan reports it after 60 s. When
   the write's failure halted the consumer, the halt explains the report;
   otherwise it is a lost-write page.

#### Intent first, then the session check

The order closes the paused-process limit of V2
([Limits](#limits)). A process that pauses after its `SELECT 1`, past the
idle timeout, and then sends its write after another consumer has written a
newer image, recorded its row before that consumer did. The newer image's
echo marks that older row with its own, so the late write's echo matches no
unechoed row: a stray write, which V5 records and pages. A pause before the
check makes the check fail, and nothing is sent. When both images are equal,
the late write changes nothing. Checking first and recording after would let
a paused process record a row newer than the other consumer's, and its stale
write would then match as an echo.

### Limits (V4)

- **A row no event marks.** A row is marked by its own echo or by a newer
  row's; one event marks the oldest of a key's equal rows; and a write that
  changes nothing in Mongo sends none. Each of these leaves one row that the
  lost scan reports after 60 s:
  - an image that a later `consumeBatch` records again (a runner retry, a
    restart after a crash): if the first write landed, the re-send changes
    nothing; if it never did, the retry's echo marks the older row and
    leaves its own;
  - such a re-send that landed and changed nothing, then a changed replace
    of the same document in a grown batch: the consumer cannot tell that
    the first had no echo, so it records the replace's unchanged groups
    again, and the replace's echo marks the older rows and leaves these;
  - a replayed delete of an absent document;
  - a refused write followed in a grown batch only by a write that changes
    nothing (the image went back between attempts).

  Before paging, the wiring slice compares each reported row with Mongo's
  current hash of the group (`./echo/ledger.ts`). That settles the first
  three, whose hash is Mongo's current one; the last pages, as a lost write
  that a later write superseded.

- **The intents session must be free.** On a one-connection pool, or on
  PGlite, the INSERT waits on the batch itself; the pg pool gives up after
  its connect timeout (`sql-failed`, which retries and then halts). The
  wiring slice gives the consumer a pool of at least two connections, or a
  second pool.
- **One more round trip per write.** The INSERT adds to the batch's idle gap,
  which stays one write long. It has no statement timeout of its own; a long
  wait (the ledger locked by a schema install) runs out the batch's idle
  timeout, and the session check then refuses the write, which the runner
  retries.
- **Optional in V4.** Without `intents` nothing is recorded, as in V2 and V3,
  so every echo would be stray once the detector is wired (V5b). The wiring
  slice must pass it,
  and may make it required.

## Limits and open edges

- **Table owners and superusers** can still disable or drop a trigger. The
  design assumes app roles own no mirrored table (§4.2 grants). The flip and
  rollback planners (V6) must check `tgenabled = 'A'` on every mirrored
  table before a flip.
- **The forward applier still writes whole rows.** A rewrite of a parent
  column with identical bytes enqueues nothing. But the binder replaces a
  document's child rows by delete and insert, so until forward apply skips
  PG-owned groups (§8.1 flip step 3), a forward re-apply of a PG-owned
  group's child rows enqueues the parent. That is an extra reverse write,
  never a lost one.
- **A flip racing a write.** A trigger reads ownership with its statement's
  snapshot. The §8.1 flip order (forward apply stopped, deploy after the
  flip) means no Postgres-native write to the group runs before the flip
  commits.
- **Ownership rows for groups no spec defines** are ignored by the triggers.
  The planners (V6) must check that every ownership row names a spec group.
- **DDL between installs.** A column added after the install over-captures
  every PG-owned group until the install is re-run, and a dropped or renamed
  column fails INSERTs and UPDATEs. The flip planner (V6) should compare each mirrored
  table's live columns with the spec before a flip, so neither state lasts.

## Reconciliation with the plan

- **[§8 rollback](./zero-loss-plan.md#8-route-a-per-domain-flip-the-approved-strangler-default)
  step 3** says to disable the group's enqueue triggers. With the run-time
  gate the triggers stay enabled, and capture stops when step 5 flips the
  ownership rows back. Between steps 3 and 5 Postgres is fenced (step 1),
  so an outbox row that appears in that window is a write after the fence.
  It is kept as evidence instead of being dropped by a disabled trigger.
- **The approved "never on a GUC" rule still holds.** No setting, GUC or
  session variable can suppress capture.

## Decisions to settle at signing

Rows marked DECIDED were settled by the founder on 2026-10-04 (#3016) and
are no longer open at signing.

| Question                                                    | Shipped default                                                                                                                                                                                                          | Alternative                        | Why the default                                                                                                                                            |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| INSERT                                                      | PG-owned groups that hold a value                                                                                                                                                                                        | Every PG-owned group               | A group with no value has nothing to mirror into a new document, and an enqueue that changes nothing in Mongo would wait for an echo that never comes (V4) |
| DELETE                                                      | Every PG-owned group                                                                                                                                                                                                     | Only groups that held a value      | The consumer turns a gone row into `deleteOne`; enqueueing less could miss an erasure (I5b)                                                                |
| Unclaimed `_null_present` name                              | Every PG-owned group                                                                                                                                                                                                     | Ignore it, or reject the write     | An extra reverse write is safe; ignoring loses a change, and rejecting fails app writes                                                                    |
| Rollback step 3                                             | Triggers stay enabled; capture stops at the ownership flip (step 5)                                                                                                                                                      | DISABLE the triggers at step 3     | A write in the fenced window stays visible instead of escaping capture                                                                                     |
| TRUNCATE                                                    | Refused while the namespace has a PG-owned group                                                                                                                                                                         | Allowed                            | It would empty a PG-owned table without capture                                                                                                            |
| Column added after the install                              | Every PG-owned group, when the column changes or gets a value                                                                                                                                                            | Refuse the write until re-run      | An extra reverse write is safe; refusing fails app writes for DDL that may be harmless                                                                     |
| Metadata columns                                            | `_src_ts`, `_image_source`, `_migrated_at`, `_row_hash`, `_ttl_expires_at`                                                                                                                                               | Only `_src_ts` and `_row_hash`     | The other three are also bridge bookkeeping or derived, and a diff on them would enqueue writes that change nothing in Mongo                               |
| Function owner                                              | The installing role                                                                                                                                                                                                      | A dedicated NOLOGIN owner role     | Production needs a role holding only INSERT on the outbox and SELECT on ownership; it lands with the bridge roles (#3015, G2)                              |
| PG-native INSERT (V2)                                       | `updateOne` with `upsert: true` over the owned paths                                                                                                                                                                     | Wait for a forward insert          | A document created in Postgres after the flip must reach Mongo, or rollback loses it                                                                       |
| Partial extras group (V2)                                   | Refused (`extras-group-partial`); the rows stay                                                                                                                                                                          | Read Mongo for keys to unset       | A partial write cannot remove a dropped undeclared key without reading Mongo; #3026's metadata removes the need                                            |
| Batch delivery (V2)                                         | One transaction; delete after majority-acked writes; at least once                                                                                                                                                       | Exactly once via a ledger          | Every write is idempotent, so a replay after a crash converges; V4's `sync.mirror_writes` matches echoes                                                   |
| Transient budget (V3): DECIDED (founder, 2026-10-04, #3016) | Retry with full jitter, 500 ms to 10 s (at least 1 s after a write that may be in flight); halt and page once after 60 s of non-busy failure. Transient means Mongo never evaluated the write; a rejection halts at once | Retry forever, or halt at once     | A blip or a failover must not page; a lasting outage must, well inside the 5-minute reverse-lag alert                                                      |
| Busy (V3)                                                   | Standby: sleep, no page, no budget                                                                                                                                                                                       | Halt or page                       | A second consumer holding the lock is the designed single-consumer state, not a failure                                                                    |
| Growth cap (V3)                                             | `maxBatchSize` 1,000 (or `batchSize`), at most 10,000                                                                                                                                                                    | No growth; or unbounded            | Lands a move whose holder is in a short backlog without operator action; the cap bounds one batch's transaction and memory                                 |
| HALTED at start (V3)                                        | Stop without a page (halted-elsewhere)                                                                                                                                                                                   | Page again at every start          | The runner that marked it paged; a restart loop must not repage, and the dead-man covers a crash between the mark and the page                             |
| Page format (V3)                                            | Kind `halt`, code `reverse.<code>[.<detail>]`                                                                                                                                                                            | A new `reverse-halt` kind          | The pager's kinds stay unchanged (no ops edit); the prefix tells a reverse halt from a forward one                                                         |
| Production clear (V3): DECIDED (founder, 2026-10-04, #3016) | A founder-approved `plan_digest` and a ledger draft, as the forward clear-halt (runbook §12); the command lands in the wiring slice, and V3's clear is a compare-and-set on the exact cause it covers                    | Operator clears alone              | Clearing resumes writes to production Mongo, a Gate-2 action (§15)                                                                                         |
| Skip (V3): DECIDED (founder, 2026-10-04, #3016)             | None in V3: fix forward, then clear; a skip would need a ledger entry                                                                                                                                                    | Skip or dead-letter a rejected row | Every kept row is a change Mongo has not taken; dropping one loses it on rollback (§15)                                                                    |
| Ledger columns (V4a)                                        | The plan's six, plus `echoed_at` and `lost_at`                                                                                                                                                                           | The plan's columns only            | A lost write is reported once, and that survives a restart, while `bridge_rw` holds only `UPDATE (echoed_at)`                                              |
| Echo match (V4a)                                            | The oldest unechoed row of the key from the last 10 minutes with an equal hash; it and every older unechoed row are marked                                                                                               | The newest equal-hash row          | In a race or a flap each echo marks its own write, and only a stray stays unmatched                                                                        |
| Ledger purge (V4a)                                          | Echoed rows, and rows older than 1 h once the lost scan has reported them                                                                                                                                                | Every row after 1 h (§11.2)        | A lost write is never purged before anyone hears of it; retention then depends on the scan running (a dead-man in the wiring slice)                        |
| Ledger `doc_id` shape (V4a)                                 | `^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$`, else 23514; the hasher refuses the same                                                                                                                                           | Any text                           | Free text cannot reach the ledger; a namespace whose string `_id` falls outside halts at its first batch, so widen it before such a flip                   |
| Ledger grants (V4a)                                         | `bridge_reverse`: INSERT on the whole table (#3245), though it needs only the four columns; `bridge_rw`: SELECT, `UPDATE (echoed_at)` and EXECUTE on the two SECURITY DEFINER functions                                  | `DELETE` and `UPDATE (lost_at)`    | Windows fixed; a four-column INSERT is open in `src/flip/grants.ts`; a definer match without `UPDATE (echoed_at)` waits on #3015 or the founder            |
| Paths-hash key (V4a): OPEN, founder item 3016-FD-KEYS       | Injected, at least 32 bytes; nothing in the repository generates or stores one, and tests use synthetic keys                                                                                                             | A key in the service config        | Whoever holds the key can test guessed values against a hash, so its custody is the founder's call                                                         |
| Intent session (V4b)                                        | One INSERT per write on a session of its own, committed before the write is sent                                                                                                                                         | In the batch's transaction         | The batch commits after every write: a fast echo would find no row (a stray), and a rollback after a landed write would lose it                            |
| Intent scope (V4b)                                          | Per write, just before it: an update's outbox groups, a replace's every group, a delete's every PG-owned group                                                                                                           | One INSERT per batch, up front     | A row exists only for a write about to be sent, and covers what the forward side matches for its event                                                     |
| Re-sent image (V4b)                                         | Within one `consumeBatch`: an update keeps an equal-hash row; a replace or delete keeps every row when re-sent byte for byte, else only equal-hash rows no landed write has carried                                      | A row per attempt; per-group reuse | An update's echo names only the groups it changed, a replace's or delete's every group: a missing row is a stray, an extra one a false lost page           |
| Intent before the session check (V4b)                       | Intent, then `SELECT 1`, then the write                                                                                                                                                                                  | Check, then intent                 | A write sent late after a pause has an older row that a newer image's echo marks, so its own echo is a stray (V5), not a match                             |

## Consequences

- **Cost per write.** Every write to a mirrored table pays one primary-key
  lookup in `sync.ownership`, PG-owned or not. A table with no PG-owned group
  returns right after it. While a group is PG-owned, a parent-table INSERT or
  UPDATE also pays one field assignment per column for the
  added-column check. Forward-apply bursts (the 1.4M `updateMany` case in
  [§14.2](./zero-loss-plan.md#142-conformance-and-chaos)) pay it per row, so
  the S5 soak and D4-P should measure it.
- **Install locks.** CREATE TRIGGER and ENABLE ALWAYS take a SHARE ROW
  EXCLUSIVE lock on each table for the length of the install transaction.
  Install before a flip, outside peak writes.
- **The outbox holds document keys** until the consumer deletes them. Erasure
  ordering is V7.
- **Cost per reverse write (V4).** One more INSERT, on a second
  connection, and one HMAC per group the write covers. `sync.mirror_writes`
  holds a row per covered group until its echo is purged, so its size
  follows the reverse write rate times the echo delay, plus reported rows
  for an hour.
- **Not in V1 to V4.** Nothing here is wired into `main.ts` or the bridge's
  start-up; the wiring slice does that, with the clear-halt command, the
  heartbeat gating, the outbox-age dead-man condition and the reverse-lag
  alert, the consumer's `intents`, calling the
  [stray-write detector](./zero-loss-plan.md#82-stray-write-detector)
  (V5a, #3259) for each forward event through the applier's
  `OwnedEventSink`, and the lost-write scan with its recheck, its page and
  its own dead-man condition (V5b). The flip and rollback planners (V6) and
  erasure (V7) follow. Real specs and
  the SQL-to-rows reader for split tables need the per-field-group metadata
  of #3026.

## Verification

`test/support/reverse-enqueue-suite.ts` runs on PGlite
(`test/reverse-enqueue.test.ts`, in `npm test`) and on a real postgres:18
(`test/pg/reverse-enqueue.pg.test.ts`, in the conformance workflow's
`test:pg`). It proves:

- an INSERT enqueues each PG-owned group that holds a value, explicit nulls
  included, with the writer's `pg_current_xact_id()`;
- an UPDATE run as the bridge role that changes a PG-owned column enqueues it;
- the real forward applier, run as the bridge role, enqueues nothing when it
  re-writes an identical PG-owned value with a Mongo-owned change (the echo),
  and enqueues when it changes a PG-owned value;
- Mongo-owned changes, no-op updates and metadata-only updates enqueue
  nothing;
- ownership is read at run time: a plain ownership UPDATE flips capture on
  and off, and the trigger and function definitions do not change;
- `_null_present` changes enqueue the right group, and an unclaimed name
  enqueues every PG-owned group;
- numeric `1.0` to `1.00`, float8 `0` to `-0` and jsonb `1` to `1.0` each
  enqueue;
- two groups give two rows, and two updates in one transaction give one;
- DELETE enqueues every PG-owned group, and child rows enqueue their parent,
  for both parents when a row moves;
- a role with no `sync.*` privilege is captured, yet gets 42501 reading or
  writing the outbox and ownership; the functions are SECURITY DEFINER with
  the pinned path; the trigger leaves the row unchanged;
- replica mode still captures, and TRUNCATE is refused while a group is
  PG-owned;
- the outbox and ownership columns are exactly the ones above, and the schema
  and triggers install twice without duplicating capture;
- a whole-table group of 150 columns captures (Postgres passes at most 100
  arguments to a function, and the D1 draft has tables of up to 176 columns);
- a column added after the install, with the functions already run in the
  session, is captured: an UPDATE of only that column enqueues every PG-owned
  group, an UPDATE of a new child column enqueues the child's group, and an
  INSERT with a value only there enqueues every PG-owned group. Same-byte and
  metadata-only writes still enqueue nothing, the re-install refuses the spec
  (`column-unassigned`), and a dropped metadata column fails the write
  (42703).

The generator's fail-closed checks have their own tests in
`test/reverse-enqueue.test.ts`. The same suite, run against a stub of the
approved rule (session-user suppression, `IS DISTINCT FROM`, no ownership
gate), failed 17 of the 21 tests it had then, before the generator was written.

The consumer (V2) has its own shared suite,
`test/support/reverse-consumer-suite.ts`, run against an in-memory Mongo
double on PGlite (`test/reverse-consumer.test.ts`) and on postgres:18
(`test/pg/reverse-consumer.pg.test.ts`, which adds a second connection), and
`test/rs0/reverse-writer.rs0.test.ts` runs the production writer against a
real mongod 8.0.28 replica set. They prove:

- a PG-owned UPDATE is one `updateOne` of the group's paths, Mongo-owned
  fields stay, and the outbox ends empty; a PG-native INSERT upserts;
- a NULL not listed in `_null_present` is `$unset`, an explicit null is
  `$set` null; under a sparse unique index two cleared emails both `$unset`,
  while two explicit nulls get E11000, rejected value-free with the rows kept;
- `deleteOne` for a gone row, and a replayed delete succeeds;
- with every group PG-owned, `replaceOne` stores exactly the codec's bytes,
  and a partial write stores each owned field's exact bytes;
- a failing target, or a crash after a write or before COMMIT, keeps every
  row, and the rerun converges to the same state;
- no watermark: a row with a lower seq and xid that appears later is still
  consumed, and out-of-order commits both land;
- order and coalescing: a link moving from A to B writes A first, three
  transactions are one write, two groups are one `updateOne`;
- unique moves: an email that A releases and B takes, in separate
  transactions with B's first row before A's, lands on mongod (B, A, then B
  again); a chain of two moves against the write order takes three rounds; a
  value held by a document the outbox does not name is retried once after
  the batch's other writes and then refused value-free with the rows kept; a
  swap, or a holder outside the batch at `maxBatchSize` 1, is still refused,
  while at `batchSize` 1 under the default cap the batch grows to hold the
  holder and lands the move (V3); a write error other than E11000 is never
  retried;
- every fail-closed refusal writes nothing and keeps its rows;
- a second consumer is refused (`consumer-busy`), the lock takes no snapshot,
  a row enqueued during a batch survives its delete, and a session ended for
  idling writes nothing more;
- a role with only the documented grants (SELECT on `sync.mirror_consumer`
  included since V3) consumes, cannot write app tables, and cannot lock
  without UPDATE on `sync.mirror_consumer`;
- every write carries `{ w: 'majority', j: true }` on the wire.

Run against a stub of the approved program's consumer (READ COMMITTED, no
lock, an in-memory watermark, the delete before the write, no ownership
check, `$set` null for every NULL, no upsert, replace or delete, no roundtrip
check), the PGlite tier failed 24 of the 31 tests it had then (4
server-only cases skip there) and the rs0 tier failed all 6, before the
consumer was written. The E11000 retry was added the same way: before it,
the cross-transaction move failed with E11000 on mongod, the
permanent-duplicate case never wrote the batch's other document, and the
PGlite tier failed the three retry cases.

The rejection halt (V3) has a pure classifier test
(`test/reverse-classify.test.ts`), a runner test against fakes
(`test/reverse-runner.test.ts`), a shared suite,
`test/support/reverse-halt-suite.ts`, run on PGlite
(`test/reverse-halt.test.ts`) and on postgres:18
(`test/pg/reverse-halt.pg.test.ts`, which adds a second connection), and
`test/rs0/reverse-halt.rs0.test.ts` against mongod 8.0.28. They prove:

- every `ReverseErrorCode`, every transient driver code (cross-checked
  against the pinned driver's table) and class, the SQLSTATE table and the
  transport codes classify as above, with unknown inputs halting; the
  writer reports the driver's own `MongoPoolClearedError` and
  `PoolClearedOnNetworkError`, a label-only error, and an unlabeled
  `MongoNetworkError` subclass whose name the classifier does not know, as
  `MongoNetworkError`, keeps a server code over a label, and keeps a
  `MongoTopologyClosedError` (a rejection);
- the server's own E11000 (a document only Mongo holds owns the
  sparse-unique email), 121 (a `$jsonSchema` validator), 17420 (an
  upserted image over 16 MiB), 10334 (an update that grows a stored
  document past 16 MiB) and 13 (an auth-enabled rs0 — SYNC_BRIDGE_TEST_MONGOD
  with --auth, or SYNC_BRIDGE_TEST_AUTH_MONGO_URI — and a role scoped to
  another collection) each halt as a rejection: the row reads HALTED with
  the code, kind, namespace and detail, every outbox row is kept, there is
  exactly one page, and no value planted in the driver error reaches the
  row, the page or a report line;
- refusals halt as refusals with zero writes, and a missing state row
  rejects `consumer-state-missing` before the outbox while the runner still
  pages;
- while HALTED, the next batch rejects `consumer-halted` without a
  statement on the outbox, a newly enqueued row stays, and nothing pages
  again; on postgres:18 a second consumer that was busy while the first
  halted is refused the same way;
- a transient failure that clears drains with no halt; one that persists
  backs off within its bounds and halts as transient once the budget runs
  out (on mongod, a connected client whose server becomes unreachable);
  after the fix and a clear the kept rows drain and Mongo converges;
- a codec read that loses its connection (no SQLSTATE, with or without a
  transport code) and an outbox read refused with ECONNREFUSED or failing
  ENOTFOUND once retry and then land; an outbox read that keeps failing
  ENOTFOUND retries, then halts as `sql-failed` transient with one page
  once the 60 s budget runs out; a certificate that fails verification
  halts at once as `sql-failed` unexpected, with the transport code as the
  detail;
- clear-halt is a compare-and-set on the whole cause: it refuses the family
  alone, another detail, another namespace, a RUNNING row, a stale clear
  after a later halt on another namespace, and a badly shaped operator,
  reason or namespace, and records the cleared reason, namespace and kind;
  a second mark keeps the first cause; a value-like column, a HALTED row
  without its code, kind or time, a RUNNING row with a halt column, and a
  partial clear record each fail a CHECK (23514);
- growth: `batchSize` 1 with `maxBatchSize` 4 lands a move whose holder's
  row comes second, `maxBatchSize` 1 halts, a holder beyond the cap halts,
  a batch that is not full never grows, and `batchSize` 3 with
  `maxBatchSize` 4 grows to 4 rows, not 6;
- the schema applies twice without change and a fresh row is RUNNING; a
  start on an installed schema sets `lock_timeout` first and runs no
  `ALTER`, `INSERT`, `UPDATE` or `DELETE`, and a dropped column comes back
  with the table constraint that named it;
- on postgres:18 only: a mark behind another connection's batch lock fails
  55P03 after about 5 s and marks nothing; a start re-applies the schema
  while that lock is held without waiting; and a mark committed after a
  batch began and before its `LOCK TABLE` stops that batch with
  `consumer-halted` and no write;
- the documented grants plus SELECT on `sync.mirror_consumer` consume, check
  and mark; without SELECT the batch fails with `sql-failed` 42501, the mark
  fails, and the runner reports it and still pages;
- the runner stops the heartbeat, then marks, then pages; busy never marks
  or pages, and pauses the budget without resetting it (a transient failure
  after 100 s busy is a retry, and failures spread across busy periods
  still halt after the same ten retries); busy lines come at most once a
  minute with a count of the periods not reported; the delay after a
  failure that may leave its write in flight is at least `inFlightMs`, and
  no floor applies to a write never sent; a mark or a send that throws is
  reported and the runner still stops; the page code falls back to
  `reverse.<code>` past 64 characters; an `idleMs` under 50 ms, over 1 h or
  not an integer is refused with `ReverseSpecError` `idle-ms`.

Run against stubs (a classifier that halts every error as unexpected, state
functions that mark nothing, a runner that rethrows, and a consumer with no
state check and no growth), the unit and PGlite tiers failed 34 of the 37
tests they had then (one server-only case skips there) and the rs0 tier
failed 6 of its 16, before V3 was written.

The review fixes of 2026-10-04 were written test first. Before each fix the
new tests failed for the intended reason: a codec read's lost connection
halted as a refusal, a transport code halted or was dropped, the clear
accepted the family alone, the CHECKs accepted a HALTED row without a code,
a start re-ran the `ALTER`, busy time ran out the budget, busy lines
flooded (61 lines for 61 steps), the in-flight delay was 0 ms, and the
pool-cleared classes halted as rejections. A mutant without the growth cap
(`limit * 2`) reads 5 rows where the new case expects 4, and a mutant that
resets the streak on busy never halts; both now fail. The postgres:18 cases
run in the conformance workflow, not locally.

The follow-up of 2026-10-04 was written test first too. Before it, an
outbox read failing ENOTFOUND once halted at once as unexpected instead of
retrying, and an `idleMs` of 0 was accepted. A mutant without the writer's
`instanceof MongoNetworkError` branch passed every test before the
unlabeled-subclass case was added; it now fails that case.

The write ledger (V4a) has its own shared suite,
`test/support/reverse-echo-suite.ts`, run on PGlite
(`test/reverse-echo.test.ts`, with the hasher's unit cases) and on
postgres:18 (`test/pg/reverse-echo.pg.test.ts`), and
`test/rs0/reverse-echo.rs0.test.ts` on mongod 8.0.28. They prove the hash's
exactness (null against `$unset`, Int32 against Double, 0 against -0, field
order inside a subdocument), the matching cases above, the lost scan's
once-only report and its rollback, the purge, the shape CHECKs, value-free
errors and reports, the grants, and, on mongod, that a write's hash equals
its change event's for an upsert, an update, a replace and a delete, and that
a write that changes nothing sends no event. Against naive stubs the unit
and PGlite tiers failed 13 of 13 and the rs0 test 1 of 1 (#3243).

The consumer's intents (V4b) are cases of the consumer suite, on PGlite and
on postgres:18, where the intents session and the reading session are
connections of their own to the test database (on PGlite, a second PGlite
holds the ledger), and of `test/rs0/reverse-intents.rs0.test.ts` on mongod
8.0.28, whose change events are matched as the forward side will match them.
They prove:

- one intent per write, a row per group it covers (an update's outbox
  groups, a delete's every PG-owned group even when its rows name fewer, a
  replace's every group), each with the hash of the write, committed and
  visible to another session before the write is sent, and matched by the
  write's echo;
- per write, the intent, then the session check, then the write;
- E11000 rounds: three documents and six attempts record three rows, all
  echoed; on mongod, the two seeds and a move whose taker is refused first
  record four rows for four events, and every event matches;
- growth: a write that landed before the batch grew is re-sent under its
  row, and nothing is recorded twice (limit 2 to 4 on PGlite, 1 to 2 on
  mongod); every intent is echoed;
- growth with an image that changed between the attempts (seven cases,
  limit 2 to 4): a changed update gets a row for its group, whether its last
  write landed or was refused; a changed replace whose last write landed
  gets a row for every group, even when only an undeclared key changed; one
  whose last write was refused gets a row for its changed group, and none
  when only an undeclared key changed; and ownership that flips from
  partial to whole between the attempts. Each case pins the exact rows,
  finds no stray and leaves no row unechoed. On mongod, one grown batch
  re-sends an identical replace (no oplog entry, no new row), a landed
  replace changed only in an undeclared key (a replace event and three new
  rows) and a refused replace changed in one group (one new row), and every
  event matches;
- a refused batch keeps one row per refused write; on mongod the refused
  writes send no event, and the lost scan reports each after 60 s;
- a kill between the intent and the write sends nothing and leaves no event;
  the lost scan reports the row once, after 60 s and not before;
- a crash after the write rolls the batch back but not the intent, so the
  landed write's echo matches it; the rerun's re-sent image changes nothing
  and leaves one row whose hash is Mongo's current one;
- a key outside the ledger's shape rejects the batch before any write, and a
  failed INSERT (42501, or a lost connection) rejects it before its write,
  value-free, with every row kept.

Before the consumer recorded intents, the PGlite tier failed 9 of the 9 new
cases and the rs0 tier 3 of 3 (every real change event was a stray). Five
mutants now fail: no reuse (3 PGlite and 2 rs0 cases), reuse reset at each
growth attempt (1 and 1), the session check before the intent (2), a delete
covering only its outbox groups (1) and a replace covering only its outbox
groups (1). The postgres:18 cases run in the conformance workflow, not
locally.

The changed-image cases came from review and were written first. Before
the write-level rule for replaces, 3 of the 7 PGlite cases failed with
strays (`C/profile` and `C/links`; all three of C's groups; `C/profile`
after the flip) and the rs0 case with all three of C's groups. Against the
final consumer these mutants fail: reuse whatever the hash (3 PGlite cases
and 1 rs0), a changed replace recording every group (3 and 1), the landed
flag ignored (3 and 1), no byte-identical re-send rule (2 and 1), no reuse
(10 and 3), reuse reset at each growth attempt (8 and 2), the session check
before the intent (1), a delete covering only its outbox groups (1) and a
replace covering only its outbox groups (6 and 1).
