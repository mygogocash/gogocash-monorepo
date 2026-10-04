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
  in `apps/sync-bridge`.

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
- **Not in V1.** Nothing here is wired into `main.ts` or the bridge's
  start-up. The consumer (V2), the rejection halt (V3), echo matching through
  `sync.mirror_writes` (V4), the
  [stray-write detector](./zero-loss-plan.md#82-stray-write-detector) (V5),
  the flip and rollback planners (V6) and erasure (V7) follow. Real specs for
  split tables need the per-field-group metadata of #3026.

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
