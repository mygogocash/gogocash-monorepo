-- #2068 / #6440: shared sliding-window rate-limit store for DATA_STORE=postgres.
-- Mirrors MongoDB `rate_limit_hits` (`_id`, `hits`, `expiresAt`) with a B-tree
-- expiry index swept by PostgresExpirySweepCron (`PG_EXPIRY_RULES`).
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE rate_limit_hits (
  id text COLLATE "C" PRIMARY KEY,
  hits bigint[] NOT NULL DEFAULT ARRAY[]::bigint[],
  expires_at timestamptz NOT NULL
);

CREATE INDEX rate_limit_hits_expires_at_idx ON rate_limit_hits (expires_at);
