-- The bridge's control columns (#3020 S4; plan sections 6.1, 7, 7.3 and 7.5),
-- applied after sync-schema.sql by applySyncSchema, which applies both only
-- when one of their objects, a column here included, is missing. Only ALTER
-- TABLE <schema>.<table> ADD COLUMN IF NOT EXISTS <column>, the shape that
-- check reads, so a repeat changes nothing (a skipped column skips its CHECK
-- too) and a row written before these columns existed is read with the
-- defaults. ALTER TABLE needs the table's owner: a new column here is
-- applied by the schema owner before bridge_rw's next `init`. Statements end
-- with a semicolon at the end of a line; store.ts splits on that. No table is
-- created here.

-- How init derived the start: the archive's oplog bounds, or the archive
-- key's time minus 10 minutes for an archive whose oplog is empty (plan §6.1).
ALTER TABLE sync.checkpoint ADD COLUMN IF NOT EXISTS start_mode text NOT NULL DEFAULT 'archive-oplog' CHECK (start_mode IN ('archive-oplog', 'empty-oplog-fallback'));

-- Where the current halt came from; clear-halt decides from it whether the
-- rolled-back probe must apply a group. Null when not HALTED.
ALTER TABLE sync.checkpoint ADD COLUMN IF NOT EXISTS halt_kind text CHECK (halt_kind IN ('pre-open', 'server', 'capture', 'apply', 'unexpected'));

-- The Route C stale mark (plan §7.3): set once, by the first RESEED_REQUIRED,
-- and kept until a re-seed creates a new checkpoint. A clear-halt never
-- touches it.
ALTER TABLE sync.checkpoint ADD COLUMN IF NOT EXISTS route_c_stale_since timestamptz;

ALTER TABLE sync.checkpoint ADD COLUMN IF NOT EXISTS route_c_stale_reason text;

-- The last clear-halt: when, the halt code it cleared, and the operator name.
ALTER TABLE sync.checkpoint ADD COLUMN IF NOT EXISTS cleared_at timestamptz;

ALTER TABLE sync.checkpoint ADD COLUMN IF NOT EXISTS cleared_reason text;

ALTER TABLE sync.checkpoint ADD COLUMN IF NOT EXISTS cleared_by text;

-- The writer epoch (#3020, #3012): incremented by every writer-lock
-- acquisition, in the one statement on the lock's own session that confirms
-- the lock (src/state/writer-lock.ts). Every apply transaction's checkpoint
-- UPDATE requires the epoch its process claimed, so a process whose lock was
-- taken over cannot commit. A row written before this column existed reads 0.
ALTER TABLE sync.checkpoint ADD COLUMN IF NOT EXISTS writer_epoch bigint NOT NULL DEFAULT 0 CHECK (writer_epoch >= 0);

-- The caught-up heartbeat (W1 S4a): when, on the database clock
-- (statement_timestamp() of the writing statement), the running writer last
-- saw itself caught up with Mongo, and the cluster time, (t << 32) | i, it
-- had applied through then. Only the writer that holds the epoch writes it,
-- and only while STREAMING; both columns are null until the first heartbeat
-- and after any change of state. The admin session snapshot ages it on the
-- database clock alone (packages/db src/ddl/admin-session.ts), so a quiet
-- database reads as fresh and a stopped bridge closes the admin gate.
ALTER TABLE sync.checkpoint ADD COLUMN IF NOT EXISTS caught_up_at timestamptz;

ALTER TABLE sync.checkpoint ADD COLUMN IF NOT EXISTS caught_up_through bigint CHECK (caught_up_through >= 0);
