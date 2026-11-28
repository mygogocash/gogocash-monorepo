-- Scheduler heartbeats and per-flow health (#6416 Part 1c). The same data as
-- the MongoDB collections `scheduler_heartbeats` and `scheduled_flow_health`
-- (ops-alert/schemas/scheduler-heartbeat.schema.ts and
-- scheduled-flow-health.schema.ts).
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- `id` and `flow` are COLLATE "C" so the unique key and the adapter's
-- equality match bytes, as MongoDB does, on a server whose default collation
-- would fold case. `last_outcome` is COLLATE "C" too: the CHECK is the
-- schema's enum, byte for byte. `created_at` and `updated_at` are the store's
-- own timestamps (Mongoose `timestamps: true`). The watchdog and the digest
-- do not read them. They are written, and a heartbeat's `created_at` stays
-- on the second beat.
--
-- `__v` is Mongoose's version key. Nothing reads it, and this table has no
-- column for it.

CREATE TABLE scheduler_heartbeats (
  -- Write order. `listHeartbeats` orders by it so the rows come back in the
  -- order they were stored, which is the order MongoDB's natural order gives
  -- the contract. A read that dropped an id predicate would return the oldest
  -- row first: the contract stores the decoy first.
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- The service name. MongoDB stores it as `_id`.
  id text COLLATE "C" NOT NULL,
  -- Per-process boot UUID. The service always sends one.
  owner_token text COLLATE "C" NOT NULL,
  beat_at timestamptz NOT NULL,
  boot_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT uniq_scheduler_heartbeat_id UNIQUE (id),
  CONSTRAINT scheduler_heartbeats_id_present CHECK (id <> ''),
  CONSTRAINT scheduler_heartbeats_owner_token_present CHECK (owner_token <> '')
);

CREATE TABLE scheduled_flow_health (
  -- Write order, for the same reason as `scheduler_heartbeats.seq`.
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- The flow name. MongoDB stores it as `_id`.
  flow text COLLATE "C" NOT NULL,
  last_run_at timestamptz NOT NULL,
  -- 'ok' or 'failed', the schema's enum.
  last_outcome text COLLATE "C" NOT NULL,
  -- Absent on a failure that has never succeeded. A later failure must not
  -- clear a success that is already stored: the adapter keeps this column
  -- when the new outcome is 'failed'.
  last_ok_at timestamptz,
  -- Cleared (NULL) on success. A failure stores the short reason.
  last_error text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT uniq_scheduled_flow_health_flow UNIQUE (flow),
  CONSTRAINT scheduled_flow_health_flow_present CHECK (flow <> ''),
  CONSTRAINT scheduled_flow_health_outcome CHECK (last_outcome IN ('ok', 'failed'))
);
