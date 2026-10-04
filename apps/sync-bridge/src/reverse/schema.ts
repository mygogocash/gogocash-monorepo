// The reverse mirror's capture tables (#3016 V1; plan section 8.1 and
// ADR-0002): sync.ownership, which says per (namespace, field group) whether
// Mongo or Postgres owns the group, and sync.mirror_outbox, the value-free
// queue the enqueue triggers (./enqueue-trigger.ts) fill. Plus the shared
// TRUNCATE guard those triggers attach, since a TRUNCATE fires no row trigger,
// and sync.mirror_consumer, the one-row table the consumer (./consumer.ts,
// V2) locks so that only one consumer runs a batch at a time. Since V3 that
// row also holds the reverse mirror's RUNNING or HALTED state and the halt's
// value-free cause (./state.ts).
//
// Every statement is idempotent and stands alone: Postgres prepared
// statements (node-postgres and PGlite both) take one statement per query,
// and the guard's plpgsql body holds semicolons, so nothing here is split on
// `;`. Nothing is wired into the bridge's start-up yet (a later slice does
// that).
//
// A start must not queue behind a consumer's batch, which holds
// sync.mirror_consumer in EXCLUSIVE mode for as long as its Mongo writes
// take. So the statements that would wait for that lock (the ALTER TABLE,
// whose ACCESS EXCLUSIVE lock would also queue every halt mark behind it,
// and the INSERT of the row) run only when the catalog or the table shows
// something missing, and applyReverseSchema bounds every lock wait to 5 s
// (55P03: the caller retries the start).

import type { SqlClient, SqlQueryable } from "../sql/client.ts";

/**
 * The DDL that runs every time, one statement per entry, in order; none of
 * it waits for a batch's lock. ensureReverseSchema then adds V3's columns,
 * constraints and the state row when they are missing. App roles get no
 * privilege on either table (plan §4.2): the enqueue functions are SECURITY
 * DEFINER.
 */
const REVERSE_SCHEMA_STATEMENTS: readonly string[] = [
  "CREATE SCHEMA IF NOT EXISTS sync",

  // Plan §8.1: (ns, field_group, owner, since_token, since_lsn). A missing
  // row means Mongo owns the group: nothing is PG-owned before a flip writes
  // its row (a Gate 2 step).
  `CREATE TABLE IF NOT EXISTS sync.ownership (
  ns text COLLATE "C" NOT NULL,
  field_group text COLLATE "C" NOT NULL,
  owner text NOT NULL CHECK (owner IN ('mongo', 'pg')),
  since_token bytea,
  since_lsn pg_lsn,
  PRIMARY KEY (ns, field_group)
)`,

  // Names, the document key and the writer's transaction id only, never a
  // value. One row per (transaction, document, group): a transaction that
  // changes a group twice enqueues it once. seq has gaps (ON CONFLICT DO
  // NOTHING still draws a value); the consumer deletes the rows it has
  // mirrored and never advances a watermark over seq (§8.1).
  `CREATE TABLE IF NOT EXISTS sync.mirror_outbox (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ns text COLLATE "C" NOT NULL,
  doc_id text COLLATE "C" NOT NULL,
  field_group text COLLATE "C" NOT NULL,
  xid xid8 NOT NULL,
  enqueued_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (xid, ns, doc_id, field_group)
)`,

  "REVOKE ALL ON sync.ownership, sync.mirror_outbox FROM PUBLIC",

  // BEFORE TRUNCATE, per statement, with the namespace as its argument: a
  // TRUNCATE would empty a table without a row trigger seeing it, so it is
  // refused while any group of the namespace is PG-owned. A Mongo-owned
  // table (a forward re-seed, §7.3) can still be truncated.
  `CREATE OR REPLACE FUNCTION sync.mirror_truncate_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF EXISTS (SELECT 1 FROM sync.ownership o WHERE o.ns = TG_ARGV[0] AND o.owner = 'pg') THEN
    RAISE EXCEPTION 'TRUNCATE is refused while a field group is Postgres-owned' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NULL;
END;
$fn$`,

  "REVOKE ALL ON FUNCTION sync.mirror_truncate_guard() FROM PUBLIC",

  // V2: the single-consumer lock. Each batch takes LOCK TABLE ... IN
  // EXCLUSIVE MODE NOWAIT on this row's table before its first SELECT. LOCK
  // takes no snapshot, so the batch's REPEATABLE READ snapshot starts after
  // the lock is held.
  `CREATE TABLE IF NOT EXISTS sync.mirror_consumer (
  id smallint PRIMARY KEY CHECK (id = 1)
)`,

  // The consumer role gets UPDATE here, which is what LOCK TABLE ... IN
  // EXCLUSIVE MODE needs, and SELECT, which the state check and the halt
  // mark's compare-and-set need (V3); nobody else gets anything. Clearing a
  // halt is an operator's step, not the consumer's.
  "REVOKE ALL ON sync.mirror_consumer FROM PUBLIC",
];

/** The columns V3 adds to sync.mirror_consumer, in order. */
const STATE_COLUMNS: readonly string[] = [
  "state",
  "halt_code",
  "halt_kind",
  "halt_ns",
  "halt_detail",
  "halted_at",
  "cleared_at",
  "cleared_reason",
  "cleared_ns",
  "cleared_kind",
  "cleared_by",
  "updated_at",
];

// V3: the state, read by every batch right after the lock. HALTED keeps the
// first cause until clear-halt. Every text column is a code, a namespace, a
// reason or an operator name under a CHECK of its shape, so no document
// value or driver message can be stored here, even by a direct UPDATE. ADD
// COLUMN IF NOT EXISTS skips a column, constraint included, that an earlier
// run added (a column's CHECK is not changed on a table that has it).
const ADD_STATE_COLUMNS = `ALTER TABLE sync.mirror_consumer
  ADD COLUMN IF NOT EXISTS state text NOT NULL DEFAULT 'RUNNING' CHECK (state IN ('RUNNING', 'HALTED')),
  ADD COLUMN IF NOT EXISTS halt_code text CHECK (halt_code ~ '^[a-z][a-z0-9-]{0,63}$'),
  ADD COLUMN IF NOT EXISTS halt_kind text CHECK (halt_kind IN ('rejection', 'refusal', 'transient', 'unexpected')),
  ADD COLUMN IF NOT EXISTS halt_ns text CHECK (halt_ns ~ '^[A-Za-z0-9_-]{1,63}[.][A-Za-z0-9_.-]{1,200}$'),
  ADD COLUMN IF NOT EXISTS halt_detail text CHECK (halt_detail ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
  ADD COLUMN IF NOT EXISTS halted_at timestamptz,
  ADD COLUMN IF NOT EXISTS cleared_at timestamptz,
  ADD COLUMN IF NOT EXISTS cleared_reason text
    CHECK (cleared_reason ~ '^[a-z][a-z0-9-]{0,63}([.][A-Za-z0-9][A-Za-z0-9._-]{0,63})?$'),
  ADD COLUMN IF NOT EXISTS cleared_ns text CHECK (cleared_ns ~ '^[A-Za-z0-9_-]{1,63}[.][A-Za-z0-9_.-]{1,200}$'),
  ADD COLUMN IF NOT EXISTS cleared_kind text CHECK (cleared_kind IN ('rejection', 'refusal', 'transient', 'unexpected')),
  ADD COLUMN IF NOT EXISTS cleared_by text CHECK (cleared_by ~ '^[a-z0-9._-]{1,64}$'),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now()`;

/**
 * Table constraints, by name: added when pg_constraint lacks the name.
 * - The state and the halt columns agree: HALTED has a code, a kind and a
 *   time (a HALTED row without a code could never be cleared); RUNNING has
 *   no halt column set (a clear moves the cause into the cleared_* columns).
 * - A clear's record is complete or absent: when, the reason, the kind and
 *   who (the namespace is NULL for a halt that had none).
 */
const STATE_CONSTRAINTS: readonly (readonly [name: string, statement: string])[] = [
  [
    "mirror_consumer_halt_matches_state",
    `ALTER TABLE sync.mirror_consumer ADD CONSTRAINT mirror_consumer_halt_matches_state CHECK (
  (state = 'HALTED' AND halt_code IS NOT NULL AND halt_kind IS NOT NULL AND halted_at IS NOT NULL)
  OR (state = 'RUNNING' AND halt_code IS NULL AND halt_kind IS NULL AND halt_ns IS NULL AND halt_detail IS NULL AND halted_at IS NULL)
)`,
  ],
  [
    "mirror_consumer_clear_complete",
    `ALTER TABLE sync.mirror_consumer ADD CONSTRAINT mirror_consumer_clear_complete CHECK (
  (cleared_at IS NULL AND cleared_reason IS NULL AND cleared_ns IS NULL AND cleared_kind IS NULL AND cleared_by IS NULL)
  OR (cleared_at IS NOT NULL AND cleared_reason IS NOT NULL AND cleared_kind IS NOT NULL AND cleared_by IS NOT NULL)
)`,
  ],
];

/**
 * Creates what is missing inside the caller's transaction. On an installed
 * schema it runs no ALTER TABLE and no INSERT, so it takes no lock that
 * conflicts with a consumer's batch.
 */
export async function ensureReverseSchema(tx: SqlQueryable): Promise<void> {
  for (const statement of REVERSE_SCHEMA_STATEMENTS) await tx.query(statement);
  const columns = await tx.query<{ name: string }>(
    `SELECT attname::text AS name FROM pg_catalog.pg_attribute
     WHERE attrelid = 'sync.mirror_consumer'::regclass AND attnum > 0 AND NOT attisdropped`,
  );
  const present = new Set(columns.rows.map((row) => row.name));
  if (STATE_COLUMNS.some((column) => !present.has(column))) await tx.query(ADD_STATE_COLUMNS);
  const constraints = await tx.query<{ name: string }>(
    "SELECT conname::text AS name FROM pg_catalog.pg_constraint WHERE conrelid = 'sync.mirror_consumer'::regclass",
  );
  const named = new Set(constraints.rows.map((row) => row.name));
  for (const [name, statement] of STATE_CONSTRAINTS) {
    if (!named.has(name)) await tx.query(statement);
  }
  const row = await tx.query("SELECT 1 FROM sync.mirror_consumer WHERE id = 1");
  if (row.rows.length === 0) await tx.query("INSERT INTO sync.mirror_consumer (id) VALUES (1) ON CONFLICT (id) DO NOTHING");
}

/**
 * Creates what is missing; safe to run at every start. Every lock wait is
 * bounded to 5 s, so a start behind a long batch that does need an ALTER
 * fails with 55P03 instead of queueing every halt mark behind it.
 */
export async function applyReverseSchema(sql: SqlClient): Promise<void> {
  await sql.transaction(async (tx) => {
    await tx.query("SET LOCAL lock_timeout = '5s'");
    await ensureReverseSchema(tx);
  });
}
