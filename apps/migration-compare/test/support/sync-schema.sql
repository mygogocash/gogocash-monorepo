-- A test-only copy of the two #3020 bridge tables the compare reads.
--
-- Source: apps/sync-bridge/src/state/sync-schema.sql on the in-flight #3020
-- branch (feat/migration-sync-bridge, uncommitted when this copy was made).
-- The compare never imports that workspace, so this file repeats the DDL of
-- sync.checkpoint_history and raw.docs exactly. When #3020 merges, a change
-- there must be mirrored here. Statements end with a semicolon at the end of
-- a line; test/support/pglite.ts splits on that.

CREATE SCHEMA IF NOT EXISTS sync;

CREATE SCHEMA IF NOT EXISTS raw;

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
