-- The conversions of the money core (#6409, Neon S2.2): one row for each
-- MongoDB `conversions` document (withdraw/schemas/conversion.schema.ts): a
-- partner order's cashback, and the synthetic rows that pay a reward, a
-- quest prize or a referral bonus. A member's balance is built from these
-- rows, `wallet_adjustments` and `withdraws` (0007); no balance is stored.
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path. The types, ids, null rule and keys follow the rules
-- in 0005_core_users.sql. docs/migration/postgres-core-mapping.md maps every
-- field.

CREATE TABLE conversions (
  id text COLLATE "C" PRIMARY KEY,
  -- The partner's order id as a number, or a negative hash on a bonus row:
  -- whole numbers within 52 bits (affiliate/network-conversion-id.ts), which
  -- bigint holds exactly.
  conversion_id bigint NOT NULL,
  provider_conversion_id text COLLATE "C",
  provider_account text COLLATE "C",
  offer_id bigint NOT NULL,
  catalog_offer_id bigint,
  catalog_offer_source text,
  catalog_max_cap exact_decimal,
  catalog_currency text,
  catalog_policy_version integer,
  offer_name text NOT NULL,
  market text,
  merchant_id bigint NOT NULL,
  -- Mongoose default 'involve'. A document stored before the field has none,
  -- and the balance reads read it as 'involve'; here it stays null.
  source text COLLATE "C",
  network_account text,
  aff_sub1 text,
  aff_sub2 text,
  aff_sub3 text,
  aff_sub4 text,
  aff_sub5 text,
  tap_id text COLLATE "C",
  tap_occurred_at timestamptz,
  tap_partner text,
  tap_flow text,
  tap_client_platform text,
  tap_client_version text,
  user_id text COLLATE "C",
  merged_from_user_id text COLLATE "C",
  attribution_source text,
  activation_event_id text COLLATE "C",
  adv_sub1 text,
  adv_sub2 text,
  adv_sub3 text,
  adv_sub4 text,
  adv_sub5 text,
  -- Null is "not keyed yet"; an empty array is "names no order".
  order_number_keys text[],
  provider_shop_id text,
  provider_shop_type text,
  provider_same_shop boolean,
  conversion_status text NOT NULL,
  partner_status text,
  partner_paid_at timestamptz,
  partner_approved_at timestamptz,
  partner_reversal_open_at timestamptz,
  partner_reversal_count integer,
  datetime_conversion timestamptz NOT NULL,
  upsize_window_matched boolean,
  upsize_max_cap_snapshot exact_decimal,
  upsize_snapshot_at timestamptz,
  terms_fee_percent exact_decimal,
  terms_max_cap exact_decimal,
  terms_member_rate exact_decimal,
  terms_snapshot_at timestamptz,
  locked_cashback exact_decimal,
  locked_payout exact_decimal,
  locked_at timestamptz,
  affiliate_remarks text,
  rejection_reason_type text,
  currency text NOT NULL,
  sale_amount exact_decimal NOT NULL,
  payout exact_decimal NOT NULL,
  base_payout exact_decimal,
  bonus_payout exact_decimal,
  original_currency text,
  original_sale_amount exact_decimal,
  original_payout exact_decimal,
  original_base_payout exact_decimal,
  original_bonus_payout exact_decimal,
  ingest_fx_rate exact_decimal,
  ingest_fx_at timestamptz,
  ingest_fx_pending boolean,
  ingest_fx_source text,
  ingest_fx_bot_day text,
  ingest_fx_last_good boolean,
  -- Mixed paths: the partner payload and two receipts. A date or an ObjectId
  -- inside one has no JSON type of its own; the adapter Part that writes
  -- these columns says how it keeps them.
  raw jsonb,
  add_point boolean,
  flagged boolean,
  flag_reason text,
  admin_flag_reason text,
  flag_source text,
  admin_flag_reason_flagged boolean,
  hold_release jsonb,
  hold_keep jsonb,
  programme_cashback_held_at timestamptz,
  cap_currency_held_at timestamptz,
  lifecycle_transition_version bigint,
  lifecycle_transition_id text,
  lifecycle_occurred_at timestamptz,
  lifecycle_ordering_key text,
  lifecycle_payload_hash text,
  quest_synthetic_reward boolean,
  reward_idempotency_key text COLLATE "C",
  reward_idempotency_effect_hash text,
  reward_idempotency_actor_id text,
  admin_manual_effect_hash text,
  quest_payout_key text COLLATE "C",
  referral_bonus_payout_key text COLLATE "C",
  referral_bonus_source_conversion_id bigint,
  referral_bonus_settled_at timestamptz,
  referral_bonus_void_reason text,
  referral_bonus_slot_freed_at timestamptz,
  referral_bonus_reversal_open_at timestamptz,
  referral_bonus_reversal_count integer,
  referral_bonus_reversal_final_at timestamptz,
  referral_bonus_dispatch_status text,
  referral_bonus_dispatch_outcome text,
  referral_bonus_dispatch_settled_at timestamptz,
  referral_bonus_dispatch_attempts integer,
  referral_bonus_dispatch_last_error text,
  referral_bonus_dispatch_next_attempt_at timestamptz,
  referral_bonus_dispatch_percent exact_decimal,
  legacy_point_reconciliation_status text,
  legacy_point_reconciliation_version integer,
  legacy_point_payout_key text,
  legacy_point_amount exact_decimal,
  legacy_point_reconciled_at timestamptz,
  legacy_point_completed_at timestamptz,
  legacy_point_reversal_key text,
  legacy_point_reversed_at timestamptz,
  legacy_point_balance_only boolean,
  purchase_points_held_at timestamptz,
  purchase_points_hold_reason text,
  created_at timestamptz,
  updated_at timestamptz,

  CONSTRAINT conversions_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT conversions_tap_id_objectid CHECK (tap_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT conversions_user_id_objectid CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT conversions_merged_from_user_id_objectid
    CHECK (merged_from_user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT conversions_activation_event_id_objectid
    CHECK (activation_event_id ~ '^[0-9a-f]{24}$')
);

-- The unique keys of conversions (docs/migration/postgres-core-mapping.md
-- lists each with its source). Three are on production; the provider
-- identity and the quest payout key are declared only (#6348 counted no
-- repeat under either).

-- Unique on production. The schema declares only `index: true`.
CREATE UNIQUE INDEX conversion_id_1 ON conversions (conversion_id)
  NULLS NOT DISTINCT;

-- The filter is `$type: 'string'` on the account and the id, with no
-- `$gt: ''`: an empty string is keyed. `source` is outside the filter, so a
-- row without it is keyed with a null source, and two such rows meet, as
-- they do in MongoDB.
CREATE UNIQUE INDEX uniq_conversion_provider_identity
  ON conversions (source, provider_account, provider_conversion_id)
  NULLS NOT DISTINCT
  WHERE provider_account IS NOT NULL AND provider_conversion_id IS NOT NULL;

CREATE UNIQUE INDEX uniq_conversion_quest_payout_key
  ON conversions (quest_payout_key)
  NULLS NOT DISTINCT WHERE quest_payout_key > '';

-- `$type: 'string'` only: an empty key is keyed too.
CREATE UNIQUE INDEX uniq_referral_bonus_payout
  ON conversions (referral_bonus_payout_key)
  NULLS NOT DISTINCT WHERE referral_bonus_payout_key IS NOT NULL;

CREATE UNIQUE INDEX uniq_conversion_reward_idempotency_key
  ON conversions (reward_idempotency_key)
  NULLS NOT DISTINCT WHERE reward_idempotency_key > '';
