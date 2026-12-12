-- Rewarded-ad permits record when their points write finished.
--
-- An SSV callback consumes the permit first and writes its points after. If
-- that write fails or the process stops between the two, the permit stays
-- consumed and the points are never written: AdMob does not retry a callback
-- the API answered, and a consumed permit refuses every later one. The API's
-- settlement sweep (RewardedAdsService.settleUnsettledPermits) now finishes
-- such a permit under its own ledger key, and points_settled_at marks the
-- permits it no longer needs to look at.
--
-- No backfill: a consumed permit without the mark is replayed once under its
-- ledger key, which writes nothing where the points already exist, and is
-- then marked. Both columns are nullable with no default (Stage 2 table
-- rule).
-- The table is small and the index partial, so the plain CREATE INDEX holds
-- its lock for well under the 4s timeouts.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

ALTER TABLE rewarded_ad_permits
  ADD COLUMN IF NOT EXISTS points_settled_at timestamptz;

-- Why a permit was marked without its points, or with points a person must
-- check (key_conflict, double_incomplete, member_merged, member_closed,
-- member_missing, double_reversal_unverified), written with the first mark.
-- NULL on a permit paid in full, so operators find every one by this column
-- and no log carries a permit or member id.
ALTER TABLE rewarded_ad_permits
  ADD COLUMN IF NOT EXISTS points_settled_reason text COLLATE "C";

-- The sweep's read: consumed, not yet settled, oldest consume first, ties in
-- permit_id order (unique, so the sweep's cursor never skips a tied permit).
-- squawk-ignore require-concurrent-index-creation -- apply-migration runs every migration in one transaction (CONCURRENTLY cannot run inside one), and rewarded_ad_permits is small
CREATE INDEX IF NOT EXISTS idx_rewarded_ad_permits_unsettled
  ON rewarded_ad_permits (updated_at, permit_id)
  WHERE status = 'consumed' AND points_settled_at IS NULL;
