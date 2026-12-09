-- Batch 4 companion markers, seq tie-breakers, and compatibility columns
-- (#318, #336, #341, #354, #356) preserving all 0001..0056 constraints.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

-- 1. users (0005): username numeric/raw marker (QuestReferralEarningsPort #341).
ALTER TABLE users
  ADD COLUMN username_kind text COLLATE "C",
  ADD COLUMN username_raw jsonb;

-- 2. conversions (0006): id_kind/source_kind/null markers (ConversionTermsStore,
--    WithdrawCronjob #336), flag shape companions (TransactionsPort #318), and
--    referral digest companions (ReferralDigestsPort #341).
ALTER TABLE conversions
  ADD COLUMN id_kind text COLLATE "C",
  ADD COLUMN source_kind text COLLATE "C",
  ADD COLUMN upsize_window_matched_is_null boolean,
  ADD COLUMN terms_fee_percent_is_null boolean,
  ADD COLUMN flagged_kind text COLLATE "C",
  ADD COLUMN flagged_raw jsonb,
  ADD COLUMN flag_source_kind text COLLATE "C",
  ADD COLUMN flag_source_raw jsonb,
  ADD COLUMN flag_reason_kind text COLLATE "C",
  ADD COLUMN flag_reason_raw jsonb,
  ADD COLUMN referral_bonus_payout_key_kind text COLLATE "C",
  ADD COLUMN referral_bonus_payout_key_raw jsonb,
  ADD COLUMN referral_bonus_source_conversion_id_kind text COLLATE "C",
  ADD COLUMN referral_bonus_source_conversion_id_raw jsonb,
  ADD COLUMN updated_at_kind text COLLATE "C",
  ADD COLUMN updated_at_raw jsonb,
  ADD COLUMN referral_bonus_dispatch_status_kind text COLLATE "C",
  ADD COLUMN referral_bonus_dispatch_status_raw jsonb;

-- 3. withdraws (0007): seq tie-breaker (#356), version, id/market/updated_at
--    markers (WithdrawalDetailPort #318), and flag shapes (TransactionsPort #318).
ALTER TABLE withdraws
  ADD COLUMN seq bigint,
  ADD COLUMN version integer,
  ADD COLUMN id_kind text COLLATE "C",
  ADD COLUMN id_raw jsonb,
  ADD COLUMN market_is_null boolean,
  ADD COLUMN updated_at_kind text COLLATE "C",
  ADD COLUMN updated_at_raw jsonb,
  ADD COLUMN flagged_kind text COLLATE "C",
  ADD COLUMN flagged_raw jsonb,
  ADD COLUMN flag_source_kind text COLLATE "C",
  ADD COLUMN flag_source_raw jsonb,
  ADD COLUMN flag_reason_kind text COLLATE "C",
  ADD COLUMN flag_reason_raw jsonb;

CREATE SEQUENCE withdraws_seq OWNED BY withdraws.seq;
CREATE TRIGGER withdraws_assign_seq
  BEFORE INSERT ON withdraws
  FOR EACH ROW
  EXECUTE FUNCTION assign_row_seq();

-- 4. withdraw_methods (0007): user_id kind/raw and null/absent/extra markers
--    (AccountClosurePayoutPort #336).
ALTER TABLE withdraw_methods
  ADD COLUMN user_id_kind text COLLATE "C",
  ADD COLUMN user_id_raw jsonb,
  ADD COLUMN stored_null_keys text[] COLLATE "C",
  ADD COLUMN stored_absent_keys text[] COLLATE "C",
  ADD COLUMN extra jsonb;

ALTER TABLE withdraw_methods
  ADD CONSTRAINT withdraw_methods_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

-- 5. wallet_adjustments (0007): partial partner_reversal_raw & absent/null
--    markers without relaxing wallet_adjustments_partner_reversal_whole (#341).
ALTER TABLE wallet_adjustments
  ADD COLUMN stored_absent_keys text[] COLLATE "C",
  ADD COLUMN stored_null_keys text[] COLLATE "C",
  ADD COLUMN partner_reversal_raw jsonb;

-- 6. withdraw_fee_coupons & withdraw_fee_coupon_redemptions (0007): seq
--    tie-breakers, version, extra, and mixed scalar/null markers (#356).
ALTER TABLE withdraw_fee_coupons
  ADD COLUMN seq bigint,
  ADD COLUMN version integer,
  ADD COLUMN extra jsonb;

ALTER TABLE withdraw_fee_coupons
  ADD CONSTRAINT withdraw_fee_coupons_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

CREATE SEQUENCE withdraw_fee_coupons_seq OWNED BY withdraw_fee_coupons.seq;
CREATE TRIGGER withdraw_fee_coupons_assign_seq
  BEFORE INSERT ON withdraw_fee_coupons
  FOR EACH ROW
  EXECUTE FUNCTION assign_row_seq();

ALTER TABLE withdraw_fee_coupon_redemptions
  ADD COLUMN seq bigint,
  ADD COLUMN version integer,
  ADD COLUMN user_id_kind text COLLATE "C",
  ADD COLUMN user_id_raw jsonb,
  ADD COLUMN discount_amount_kind text COLLATE "C",
  ADD COLUMN discount_amount_raw jsonb,
  ADD COLUMN stored_absent_keys text[] COLLATE "C",
  ADD COLUMN stored_null_keys text[] COLLATE "C",
  ADD COLUMN extra jsonb;

ALTER TABLE withdraw_fee_coupon_redemptions
  ADD CONSTRAINT withdraw_fee_coupon_redemptions_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

CREATE SEQUENCE withdraw_fee_coupon_redemptions_seq
  OWNED BY withdraw_fee_coupon_redemptions.seq;
CREATE TRIGGER withdraw_fee_coupon_redemptions_assign_seq
  BEFORE INSERT ON withdraw_fee_coupon_redemptions
  FOR EACH ROW
  EXECUTE FUNCTION assign_row_seq();

-- 7. coupons (0028), brands (0032), offers (0033): seq on coupons (#356),
--    brand_name_key for Unicode BrandMatchPort (#356), and upsize_max_cap_is_null
--    for ReferralDigestsPort (#341).
ALTER TABLE coupons
  ADD COLUMN seq bigint;

CREATE SEQUENCE coupons_seq OWNED BY coupons.seq;
CREATE TRIGGER coupons_assign_seq
  BEFORE INSERT ON coupons
  FOR EACH ROW
  EXECUTE FUNCTION assign_row_seq();

ALTER TABLE brands
  ADD COLUMN brand_name_key text COLLATE "C";

-- squawk-ignore require-concurrent-index-creation -- apply-migration runs every migration in one transaction (CONCURRENTLY cannot run inside a transaction) and brands has zero rows pre-cutover
CREATE INDEX IF NOT EXISTS idx_brands_brand_name_key
  ON brands (brand_name_key)
  WHERE brand_name_key IS NOT NULL;

ALTER TABLE offers
  ADD COLUMN upsize_max_cap_is_null boolean;

-- 8. affiliate_mint_reservations (0029): extra jsonb (StuckReservationsPort #318).
ALTER TABLE affiliate_mint_reservations
  ADD COLUMN extra jsonb;

ALTER TABLE affiliate_mint_reservations
  ADD CONSTRAINT affiliate_mint_reservations_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

-- 9. search_boost_rules (0050): negative/raw weight & mixed offer_id markers
--    (SearchRulesPort #318).
ALTER TABLE search_boost_rules
  ADD COLUMN weight_kind text COLLATE "C",
  ADD COLUMN weight_raw jsonb,
  ADD COLUMN offer_id_kind text COLLATE "C",
  ADD COLUMN offer_id_raw jsonb;

-- 10. quests (0030) & quest_task_progress (0048): scalar/string markers for
--     QuestReferralEarningsPort (#341).
ALTER TABLE quests
  ADD COLUMN reward_caps_max_referrals_per_user_kind text COLLATE "C",
  ADD COLUMN reward_caps_max_referrals_per_user_raw jsonb;

ALTER TABLE quest_task_progress
  ADD COLUMN stored_absent_keys text[] COLLATE "C",
  ADD COLUMN stored_null_keys text[] COLLATE "C",
  ADD COLUMN completed_kind text COLLATE "C",
  ADD COLUMN completed_raw jsonb,
  ADD COLUMN active_award_kind text COLLATE "C",
  ADD COLUMN active_award_raw jsonb,
  ADD COLUMN current_value_kind text COLLATE "C",
  ADD COLUMN current_value_raw jsonb,
  ADD COLUMN target_value_kind text COLLATE "C",
  ADD COLUMN target_value_raw jsonb,
  ADD COLUMN award_epoch_kind text COLLATE "C",
  ADD COLUMN award_epoch_raw jsonb,
  ADD COLUMN active_awarded_points_kind text COLLATE "C",
  ADD COLUMN active_awarded_points_raw jsonb,
  ADD COLUMN extra jsonb;

ALTER TABLE quest_task_progress
  ADD CONSTRAINT quest_task_progress_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;
