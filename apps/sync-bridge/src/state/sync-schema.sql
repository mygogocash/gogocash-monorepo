-- The sync bridge's own state (#3020 S2; plan sections 7, 7.1 and 7.4).
-- Idempotent: every statement creates only what is missing. Only `init`
-- applies it, then control-schema.sql, in one transaction, and only when one
-- of their schemas, tables or columns is missing (store.ts applySyncSchema);
-- `run` and `clear-halt` never do. The schema owner applies both files, so
-- the least-privilege bridge_rw role, which may not create here (Postgres
-- checks that before IF NOT EXISTS), runs `init` on a complete schema and
-- runs no DDL (README "Least privilege"). Each statement is a CREATE SCHEMA
-- IF NOT EXISTS or a CREATE TABLE IF NOT EXISTS <schema>.<table> (, the
-- shapes that check reads; a statement of any other shape makes `init` apply
-- the whole DDL every time. The "sync" schema is shared with the generated D1
-- draft (packages/db/ddl/draft/sync.sql, sync.money_conversion_anomalies),
-- which this file never creates or alters. Statements end with a semicolon at
-- the end of a line; store.ts splits on that.

CREATE SCHEMA IF NOT EXISTS sync;

CREATE SCHEMA IF NOT EXISTS raw;

-- The plan's sync.state: one row. An OplogTs is held as one int64,
-- (t << 32) | i, so the column orders as the timestamp does.
CREATE TABLE IF NOT EXISTS sync.checkpoint (
  id smallint PRIMARY KEY CHECK (id = 1),
  state text NOT NULL CHECK (state IN ('STREAMING', 'HALTED', 'RESEED_REQUIRED')),
  reason text,
  resume_token bytea,
  start_at bigint NOT NULL,
  t0 bigint NOT NULL,
  last_seq bigint,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- One row per committed group. lsn_before is the first statement of the
-- group's transaction: the WAL insert position before any of its writes.
CREATE TABLE IF NOT EXISTS sync.checkpoint_history (
  seq bigserial PRIMARY KEY,
  group_max_cluster_time bigint NOT NULL,
  resume_token bytea NOT NULL,
  lsn_before pg_lsn NOT NULL,
  committed_at timestamptz NOT NULL DEFAULT now()
);

-- Latest state only: the exact BSON of applyDisposition(post-image), keyed by
-- the documentKey's raw bytes, removed on a delete event.
CREATE TABLE IF NOT EXISTS raw.docs (
  ns text COLLATE "C" NOT NULL,
  id bytea NOT NULL,
  doc bytea NOT NULL,
  cluster_time bigint NOT NULL,
  token bytea NOT NULL,
  sha256 bytea NOT NULL CHECK (octet_length(sha256) = 32),
  PRIMARY KEY (ns, id)
);

-- Id and time only. The key makes a re-applied group's delete a no-op.
CREATE TABLE IF NOT EXISTS sync.delete_log (
  ns text COLLATE "C" NOT NULL,
  id bytea NOT NULL,
  cluster_time bigint NOT NULL,
  logged_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ns, id, cluster_time)
);

-- Erasure ledger (plan §11.2; I9). User id (12-byte ObjectId) and keyed
-- HMACs of email/phone only — never plaintext. I9 replays entries newer than
-- a restore point; the dual-store scan checks this table for ids only.
-- Re-recording the same (user_id, erased_at) is a no-op.
CREATE TABLE IF NOT EXISTS sync.erasure_ledger (
  user_id bytea NOT NULL CHECK (octet_length(user_id) = 12),
  email_hmac bytea CHECK (email_hmac IS NULL OR octet_length(email_hmac) = 32),
  phone_hmac bytea CHECK (phone_hmac IS NULL OR octet_length(phone_hmac) = 32),
  erased_at timestamptz NOT NULL,
  stores_completed text[] NOT NULL DEFAULT '{}',
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, erased_at)
);

-- No CREATE INDEX here: applySyncSchema's presence check only accepts
-- CREATE SCHEMA / CREATE TABLE / ADD COLUMN (see header). An erased_at
-- lookup index, if needed at scale, is created by the erasure module.

-- Metadata only: never an event's documents or descriptions.
CREATE TABLE IF NOT EXISTS sync.unmapped_events (
  seq bigserial PRIMARY KEY,
  ns text,
  operation_type text NOT NULL,
  cluster_time bigint NOT NULL,
  token bytea NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

-- The CRUD events the stream delivered per (ns, op), counted before the fold
-- and added in the transaction of the group that carried them, so a count
-- commits or rolls back with that group's token. The D4 coverage export
-- (src/evidence) reads it. Names and counts only.
CREATE TABLE IF NOT EXISTS sync.stream_counts (
  ns text COLLATE "C" NOT NULL,
  op text NOT NULL CHECK (op IN ('insert', 'update', 'replace', 'delete')),
  events bigint NOT NULL CHECK (events >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ns, op)
);

-- One row per post-image rebuilt from an update description (plan §7.1,
-- "Missing post-image"): the documents the compare must re-verify. Id and
-- time only. The key makes a re-applied group's rebuild a no-op.
CREATE TABLE IF NOT EXISTS sync.image_rebuilds (
  ns text COLLATE "C" NOT NULL,
  id bytea NOT NULL,
  cluster_time bigint NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ns, id, cluster_time)
);
