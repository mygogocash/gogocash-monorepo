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

import type { SqlClient } from "../sql/client.ts";

/**
 * The DDL, one statement per entry, in order. App roles get no privilege on
 * either table (plan §4.2): the enqueue functions are SECURITY DEFINER.
 */
export const REVERSE_SCHEMA_STATEMENTS: readonly string[] = [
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

  // V3: the state, read by every batch right after the lock. HALTED keeps
  // the first cause until clear-halt. Every text column is a code, a
  // namespace or an operator name under a CHECK of its shape, so no
  // document value or driver message can be stored here, even by a direct
  // UPDATE. ADD COLUMN IF NOT EXISTS skips a column, constraint included,
  // that an earlier run added.
  `ALTER TABLE sync.mirror_consumer
  ADD COLUMN IF NOT EXISTS state text NOT NULL DEFAULT 'RUNNING' CHECK (state IN ('RUNNING', 'HALTED')),
  ADD COLUMN IF NOT EXISTS halt_code text CHECK (halt_code ~ '^[a-z][a-z0-9-]{0,63}$'),
  ADD COLUMN IF NOT EXISTS halt_kind text CHECK (halt_kind IN ('rejection', 'refusal', 'transient', 'unexpected')),
  ADD COLUMN IF NOT EXISTS halt_ns text CHECK (halt_ns ~ '^[A-Za-z0-9_-]{1,63}[.][A-Za-z0-9_.-]{1,200}$'),
  ADD COLUMN IF NOT EXISTS halt_detail text CHECK (halt_detail ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
  ADD COLUMN IF NOT EXISTS halted_at timestamptz,
  ADD COLUMN IF NOT EXISTS cleared_at timestamptz,
  ADD COLUMN IF NOT EXISTS cleared_reason text CHECK (cleared_reason ~ '^[a-z][a-z0-9-]{0,63}$'),
  ADD COLUMN IF NOT EXISTS cleared_by text CHECK (cleared_by ~ '^[a-z0-9._-]{1,64}$'),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now()`,

  "INSERT INTO sync.mirror_consumer (id) VALUES (1) ON CONFLICT (id) DO NOTHING",

  // The consumer role gets UPDATE here, which is what LOCK TABLE ... IN
  // EXCLUSIVE MODE needs, and SELECT, which the state check and the halt
  // mark's compare-and-set need (V3); nobody else gets anything. Clearing a
  // halt is an operator's step, not the consumer's.
  "REVOKE ALL ON sync.mirror_consumer FROM PUBLIC",
];

/** Creates what is missing; safe to run at every start. */
export async function applyReverseSchema(sql: SqlClient): Promise<void> {
  await sql.transaction(async (tx) => {
    for (const statement of REVERSE_SCHEMA_STATEMENTS) await tx.query(statement);
  });
}
