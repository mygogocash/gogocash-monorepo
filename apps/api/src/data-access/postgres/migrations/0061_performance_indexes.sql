-- Hot-path performance indexes (#6744 / Phase 2 S5-B-DDL).
--
-- Adds secondary B-tree indexes on high-traffic conversion, withdrawal,
-- wallet ledger, point, offer, and brand tables where only unique identity
-- indexes existed. Runs inside the migration runner's transaction; uses
-- IF NOT EXISTS and SET LOCAL timeouts per Squawk rules.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

-- Conversions: member history, admin queue, subID attribution, and offer lookups.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS idx_conversions_user_created
  ON conversions (user_id, created_at DESC)
  WHERE user_id IS NOT NULL;

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS idx_conversions_status_created
  ON conversions (conversion_status, created_at DESC);

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS idx_conversions_aff_sub1_created
  ON conversions (aff_sub1, created_at DESC)
  WHERE aff_sub1 IS NOT NULL;

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS idx_conversions_offer_source
  ON conversions (offer_id, source);

-- Withdraws: member payout history, admin queue/SLA sweep, and companion links.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS idx_withdraws_user_created
  ON withdraws (user_id, created_at DESC);

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS idx_withdraws_status_created
  ON withdraws (status, created_at DESC);

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS idx_withdraws_parent_withdraw_id
  ON withdraws (parent_withdraw_id)
  WHERE parent_withdraw_id IS NOT NULL;

-- Wallet adjustments & points: member ledger and history queries.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS idx_wallet_adjustments_user_created
  ON wallet_adjustments (user_id, created_at DESC);

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS idx_points_user_created
  ON points (user_id, created_at DESC);

-- Offers & brands: brand shop lookups and market-scoped catalog queries.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS idx_offers_brand_disabled
  ON offers (brand_id, disabled)
  WHERE brand_id IS NOT NULL;

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS idx_offers_country_disabled
  ON offers (default_country, disabled)
  WHERE default_country IS NOT NULL;

-- squawk-ignore require-concurrent-index-creation
CREATE INDEX IF NOT EXISTS idx_brands_active
  ON brands (id)
  WHERE disabled IS NOT TRUE;
