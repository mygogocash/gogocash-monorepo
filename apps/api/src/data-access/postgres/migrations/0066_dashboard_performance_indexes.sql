-- Admin dashboard insights performance indexes.
--
-- Eliminates sequential table scans during GET /admin/dashboard/insights across
-- user_mycashbacks (1.41M rows), users, and conversions (datetime_conversion).
-- Runs inside the migration runner's transaction; uses IF NOT EXISTS and
-- SET LOCAL timeouts per Squawk rules (lock_timeout stays tight at 4s while
-- statement_timeout allows a 1.41M-row index build on automated preview runs).
-- For zero-lock rollout on live Neon databases, operators apply the same 3
-- indexes CONCURRENTLY first so this migration is a fast no-op.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '300s';

-- user_mycashbacks: index-only range counts on valid join dates.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS idx_user_mycashbacks_created_at_kind
  ON user_mycashbacks (created_at, created_at_kind)
  WHERE created_at IS NOT NULL;

-- users: index-only range counts and Bangkok-day time series on join dates.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS idx_users_created_at_kind
  ON users (created_at, created_at_kind)
  WHERE created_at IS NOT NULL;

-- conversions: dashboard current/prior period range scans on datetime_conversion.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS idx_conversions_datetime_conversion
  ON conversions (datetime_conversion DESC)
  WHERE datetime_conversion IS NOT NULL;
