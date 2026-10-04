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
  [`mongo-writer.ts`](../../apps/sync-bridge/src/reverse/mongo-writer.ts).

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
3. `SELECT` the outbox `ORDER BY xid, seq LIMIT batchSize`, the PG-owned
   groups from `sync.ownership`, and each document through its codec.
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
`sync.mirror_consumer` is a one-row table so that V3 can add its state
columns there.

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
`timeoutMS` and an acknowledged check. V2 has no HALTED state, page, batch
retry or skip; V3 adds them. The only retry in V2 is the E11000 one below,
inside the batch.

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

### Consumer role grants

The consumer's Postgres role (the `bridge_reverse` role of #3015) needs, and
gets, only:

- SELECT on the mirrored tables and their child tables;
- SELECT on `sync.ownership`;
- SELECT and DELETE on `sync.mirror_outbox`;
- UPDATE on `sync.mirror_consumer`, which `LOCK TABLE ... IN EXCLUSIVE MODE`
  requires;
- USAGE on the schemas involved.

It cannot write any app table.

### Limits

- **A mixed-type or envelope-carried `_id`** cannot be rebuilt from the
  `doc_id` text after a DELETE, because the row that held its type is gone.
  Such a namespace's codec refuses the key (`key-ambiguous`). V7 and #3026
  must resolve it before such a namespace is flipped.
- **Unique values that move.** Handled: a unique value that one document
  of the batch releases and another takes, and any chain of such moves, in
  one transaction or across several and in any row order, as long as the
  moves form no cycle and every document involved has a row in the batch
  (see [Unique values that move](#unique-values-that-move)). Still refused,
  value-free with every row kept (`mongo-write-failed`, 11000), and V3 halts
  and pages on each:
  - a swap or a rotation (a cycle), in one transaction or several: every
    write in it needs another to land first, and V2 writes no intermediate
    image;
  - a value whose holder has no row in the batch. The batch reads the first
    `batchSize` rows by `(xid, seq)` and a refused batch keeps them, so
    every later batch reads the same rows and is refused again until the
    holder's first row is inside the batch. At `batchSize` 1 that is any
    move whose taker has the earlier first row; at larger sizes it happens
    when the batch ends between the two documents' first rows, as in a
    backlog. A batch whose `batchSize` reaches the holder's first row writes
    it; V3 owns the fix;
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
  write; V4's write ledger is where such a write becomes visible.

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

| Question                       | Shipped default                                                            | Alternative                    | Why the default                                                                                                                                            |
| ------------------------------ | -------------------------------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| INSERT                         | PG-owned groups that hold a value                                          | Every PG-owned group           | A group with no value has nothing to mirror into a new document, and an enqueue that changes nothing in Mongo would wait for an echo that never comes (V4) |
| DELETE                         | Every PG-owned group                                                       | Only groups that held a value  | The consumer turns a gone row into `deleteOne`; enqueueing less could miss an erasure (I5b)                                                                |
| Unclaimed `_null_present` name | Every PG-owned group                                                       | Ignore it, or reject the write | An extra reverse write is safe; ignoring loses a change, and rejecting fails app writes                                                                    |
| Rollback step 3                | Triggers stay enabled; capture stops at the ownership flip (step 5)        | DISABLE the triggers at step 3 | A write in the fenced window stays visible instead of escaping capture                                                                                     |
| TRUNCATE                       | Refused while the namespace has a PG-owned group                           | Allowed                        | It would empty a PG-owned table without capture                                                                                                            |
| Column added after the install | Every PG-owned group, when the column changes or gets a value              | Refuse the write until re-run  | An extra reverse write is safe; refusing fails app writes for DDL that may be harmless                                                                     |
| Metadata columns               | `_src_ts`, `_image_source`, `_migrated_at`, `_row_hash`, `_ttl_expires_at` | Only `_src_ts` and `_row_hash` | The other three are also bridge bookkeeping or derived, and a diff on them would enqueue writes that change nothing in Mongo                               |
| Function owner                 | The installing role                                                        | A dedicated NOLOGIN owner role | Production needs a role holding only INSERT on the outbox and SELECT on ownership; it lands with the bridge roles (#3015, G2)                              |
| PG-native INSERT (V2)          | `updateOne` with `upsert: true` over the owned paths                       | Wait for a forward insert      | A document created in Postgres after the flip must reach Mongo, or rollback loses it                                                                       |
| Partial extras group (V2)      | Refused (`extras-group-partial`); the rows stay                            | Read Mongo for keys to unset   | A partial write cannot remove a dropped undeclared key without reading Mongo; #3026's metadata removes the need                                            |
| Batch delivery (V2)            | One transaction; delete after majority-acked writes; at least once         | Exactly once via a ledger      | Every write is idempotent, so a replay after a crash converges; V4's `sync.mirror_writes` matches echoes                                                   |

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
- **Not in V1 or V2.** Nothing here is wired into `main.ts` or the bridge's
  start-up; the wiring slice does that. The rejection halt (V3), echo
  matching through `sync.mirror_writes` (V4), the
  [stray-write detector](./zero-loss-plan.md#82-stray-write-detector) (V5),
  the flip and rollback planners (V6) and erasure (V7) follow. Real specs and
  the SQL-to-rows reader for split tables need the per-field-group metadata
  of #3026.

## Verification

`test/support/reverse-enqueue-suite.ts` runs on PGlite
(`test/reverse-enqueue.test.ts`, in `npm test`) and on a real postgres:17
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
double on PGlite (`test/reverse-consumer.test.ts`) and on postgres:17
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
  swap, or a holder outside the batch (`batchSize` 1), is still refused; a
  write error other than E11000 is never retried;
- every fail-closed refusal writes nothing and keeps its rows;
- a second consumer is refused (`consumer-busy`), the lock takes no snapshot,
  a row enqueued during a batch survives its delete, and a session ended for
  idling writes nothing more;
- a role with only the documented grants consumes, cannot write app tables,
  and cannot lock without UPDATE on `sync.mirror_consumer`;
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
