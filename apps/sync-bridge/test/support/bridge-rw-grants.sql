-- The grants the sync bridge's role needs, and nothing more (#3020; for the
-- #3026 role manifest). test/support/least-privilege-suite.ts creates a role
-- that holds exactly these grants, no membership and no ownership, and runs
-- `init` (on a schema the owner created), `run`, `clear-halt` and
-- `export-evidence` as that role on PGlite and on postgres:18. A statement the
-- bridge runs that needs a grant missing here fails that suite with SQLSTATE
-- 42501; the static checks in test/least-privilege.test.ts fail on any other
-- statement shape, privilege or column list.
--
-- Apply as the schema owner, after sync-schema.sql, control-schema.sql, the
-- D1 draft sync.sql and the D1 domain DDL. The suite replaces `bridge_rw` with
-- its own role name.
--
-- What this file relies on and does not grant:
-- - CONNECT on the database, through PUBLIC: roles.sql keeps the PostgreSQL 18
--   defaults until D1 final (#3026). If D1 final revokes it from PUBLIC, the
--   manifest grants CONNECT ON DATABASE to bridge_rw.
-- - EXECUTE on the other built-in functions the bridge calls (nextval,
--   pg_get_serial_sequence, pg_try_advisory_lock, set_config,
--   current_setting, pg_backend_pid, now), through PUBLIC.
--   pg_current_wal_insert_lsn() is granted below because a provider may
--   restrict WAL functions; the suite revokes it from PUBLIC first, so this
--   grant is what lets the applier read the LSN. Whether PlanetScale's default
--   role may grant EXECUTE on a pg_catalog function is UNVERIFIED.
-- - SELECT on the catalogs the bridge reads, through PUBLIC: pg_namespace,
--   pg_class and pg_attribute (init's check for the schema's objects,
--   src/state/store.ts), pg_locks and pg_database (the writer lock's
--   confirmation), and information_schema (the binder's table shapes).
-- - The session settings of the writer lock's session (src/sql/pg.ts): every
--   one is user-settable, and `sync_bridge.lock_owner` is a custom setting.
--
-- Not covered: the reverse mirror's tables (sync.ownership, sync.mirror_outbox
-- and the consumer's tables, #3016), which nothing in init, run, clear-halt or
-- export-evidence touches.

-- The bridge's schemas. In production the domain schemas' USAGE comes through
-- domain_usage (packages/db/roles/roles.sql); the suite's role has no
-- membership, so it is granted here.
GRANT USAGE ON SCHEMA sync, raw TO bridge_rw;
GRANT USAGE ON SCHEMA identity, money_core TO bridge_rw;

-- The checkpoint row: init inserts it, run reads it under its row lock and
-- updates it (the token, the writer epoch claim, the HALTED and
-- RESEED_REQUIRED marks), and clear-halt updates it. Never deleted.
GRANT SELECT, INSERT, UPDATE ON sync.checkpoint TO bridge_rw;

-- One row per committed group; the applier draws seq from the sequence and
-- reads the last row. Append-only for the bridge: no UPDATE, no DELETE.
GRANT SELECT, INSERT ON sync.checkpoint_history TO bridge_rw;
GRANT USAGE ON SEQUENCE sync.checkpoint_history_seq_seq TO bridge_rw;

-- The latest exact BSON per document: read under the row lock, upserted and
-- deleted.
GRANT SELECT, INSERT, UPDATE, DELETE ON raw.docs TO bridge_rw;

-- Insert-only logs (ON CONFLICT DO NOTHING without a target reads nothing).
GRANT INSERT ON sync.delete_log TO bridge_rw;
GRANT INSERT ON sync.image_rebuilds TO bridge_rw;

-- Erasure ledger (I9; #3390): append + read for dual-store scan evidence.
-- Digest-gated replay apply runs as erasure_orchestrator (roles.sql), not here.
GRANT SELECT, INSERT ON sync.erasure_ledger TO bridge_rw;

-- Unmapped events are inserted by run and counted by export-evidence.
GRANT SELECT, INSERT ON sync.unmapped_events TO bridge_rw;
GRANT USAGE ON SEQUENCE sync.unmapped_events_seq_seq TO bridge_rw;

-- Stream counts are upserted by run (the update reads the stored count) and
-- read by export-evidence.
GRANT SELECT, INSERT, UPDATE ON sync.stream_counts TO bridge_rw;

-- The D1 money anomaly register (packages/db/ddl/draft/sync.sql), upserted
-- with a money document's typed rows.
GRANT SELECT, INSERT, UPDATE ON sync.money_conversion_anomalies TO bridge_rw;

-- The WAL insert position each group's transaction records first.
GRANT EXECUTE ON FUNCTION pg_catalog.pg_current_wal_insert_lsn() TO bridge_rw;

-- Typed tables of Mongo-owned groups: column-level only (zero-loss plan §4
-- split tables and §7: "column-level write only on Mongo-owned groups and
-- their metadata"). The upsert's ON CONFLICT DO UPDATE reads every column it
-- sets, so SELECT lists the same columns as INSERT; UPDATE lists them without
-- the key. DELETE has no column form; the bridge deletes a document's rows
-- by key. _migrated_at and _row_hash are not the bridge's (the loader and the
-- compare). The manifest generates these per table from the D1 contracts and
-- sync.ownership; every group of these examples is Mongo-owned.
--
-- The binder reads each table's columns from information_schema, which shows
-- only the columns the role holds a privilege on: a column missing here is a
-- column-not-in-ddl halt for a cell that needs it, and _src_ts or
-- _image_source missing here would not be written at all (src/apply/bind.ts
-- writes them only when it sees them). So would a codec column (_extra_bson,
-- <c>_neg_zero, <c>__subtype, #3026): the binder clears one only when it sees
-- it, and a missing one would keep a stale value.
GRANT SELECT (id, "__v", "address", "createdAt", "nonce", "updatedAt", _ttl_expires_at, _null_present, _extra_ejson, _extra_bson, _extra, _src_ts, _image_source),
  INSERT (id, "__v", "address", "createdAt", "nonce", "updatedAt", _ttl_expires_at, _null_present, _extra_ejson, _extra_bson, _extra, _src_ts, _image_source),
  UPDATE ("__v", "address", "createdAt", "nonce", "updatedAt", _ttl_expires_at, _null_present, _extra_ejson, _extra_bson, _extra, _src_ts, _image_source)
  ON identity.siwenonces TO bridge_rw;
GRANT DELETE ON identity.siwenonces TO bridge_rw;

GRANT SELECT (id, "__v", "address", "balance_state", "banned", "bannedNote", "binded", "buyerId", "buyerToken", "city", "createdAt", "creditScoreType__t", "creditScoreType", "creditScoreType_neg_zero", "dateOfBirth", "email", "emailVerified", "facebookIdentity", "firstName", "flags_ejson", "flags", "flags_state", "gender", "instagramIdentity", "isReSeller", "lastName", "lineIdentity", "metadata_ejson", "metadata", "metadata_state", "metadata__firstTimeBonusAmount", "note", "phoneNumber", "phoneNumberVerified", "pictureProfile", "publisherId_ejson", "publisherId", "publisherId_state", "rating__t", "rating", "rating_neg_zero", "twitterIdentity", "updatedAt", "withdrawalPassword", "zipCode", _null_present, _extra_ejson, _extra_bson, _extra, _src_ts, _image_source),
  INSERT (id, "__v", "address", "balance_state", "banned", "bannedNote", "binded", "buyerId", "buyerToken", "city", "createdAt", "creditScoreType__t", "creditScoreType", "creditScoreType_neg_zero", "dateOfBirth", "email", "emailVerified", "facebookIdentity", "firstName", "flags_ejson", "flags", "flags_state", "gender", "instagramIdentity", "isReSeller", "lastName", "lineIdentity", "metadata_ejson", "metadata", "metadata_state", "metadata__firstTimeBonusAmount", "note", "phoneNumber", "phoneNumberVerified", "pictureProfile", "publisherId_ejson", "publisherId", "publisherId_state", "rating__t", "rating", "rating_neg_zero", "twitterIdentity", "updatedAt", "withdrawalPassword", "zipCode", _null_present, _extra_ejson, _extra_bson, _extra, _src_ts, _image_source),
  UPDATE ("__v", "address", "balance_state", "banned", "bannedNote", "binded", "buyerId", "buyerToken", "city", "createdAt", "creditScoreType__t", "creditScoreType", "creditScoreType_neg_zero", "dateOfBirth", "email", "emailVerified", "facebookIdentity", "firstName", "flags_ejson", "flags", "flags_state", "gender", "instagramIdentity", "isReSeller", "lastName", "lineIdentity", "metadata_ejson", "metadata", "metadata_state", "metadata__firstTimeBonusAmount", "note", "phoneNumber", "phoneNumberVerified", "pictureProfile", "publisherId_ejson", "publisherId", "publisherId_state", "rating__t", "rating", "rating_neg_zero", "twitterIdentity", "updatedAt", "withdrawalPassword", "zipCode", _null_present, _extra_ejson, _extra_bson, _extra, _src_ts, _image_source)
  ON money_core.usermycashbacks TO bridge_rw;
GRANT DELETE ON money_core.usermycashbacks TO bridge_rw;

-- A child table: its rows are replaced (deleted by parent_id, then inserted)
-- and never upserted, so it needs no UPDATE, and SELECT only on the column
-- the delete reads.
GRANT SELECT (parent_id),
  INSERT (parent_id, ordinal, "_id", "amount__t", "amount", "amount_neg_zero", "createdAt", "currency", "lastUpdated", "updatedAt", _null_present, _extra_ejson, _extra_bson)
  ON money_core.usermycashbacks__balance TO bridge_rw;
GRANT DELETE ON money_core.usermycashbacks__balance TO bridge_rw;
