-- The withdrawals and balance lines of the money core (#6409, Neon S2.2),
-- one table per MongoDB collection, each named in its comment. With
-- `conversions` (0006) they are what a member's balance is built from and
-- what keeps a payout, a reward grant or a fee benefit from happening twice.
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path. The types, ids, null rule and keys follow the rules
-- in 0005_core_users.sql. docs/migration/postgres-core-mapping.md maps every
-- field.

-- MongoDB `withdraws` (withdraw/schemas/withdraw.schema.ts).
CREATE TABLE withdraws (
  id text COLLATE "C" PRIMARY KEY,
  address text,
  account_number text,
  account_name text,
  bank_name text,
  amount_total exact_decimal NOT NULL,
  amount_net exact_decimal NOT NULL,
  percent_fee exact_decimal NOT NULL,
  status text COLLATE "C" NOT NULL,
  method text NOT NULL,
  tx_hash text COLLATE "C",
  tx_hash_record text,
  user_id text COLLATE "C" NOT NULL,
  -- `[Number]`, required: an empty array is a value.
  conversion_id bigint[] NOT NULL,
  currency text NOT NULL,
  slip_file text,
  market text,
  -- Null and an empty array are two states here, as in MongoDB:
  -- `checkWithdraw` selects GoGoCash withdrawals by `mycashback_id: []`.
  mycashback_id text[],
  mycashback_voided_at timestamptz,
  mycashback_void_reason text,
  parent_withdraw_id text COLLATE "C",
  mycashback_companion_amount exact_decimal,
  rate exact_decimal,
  idempotency_key text COLLATE "C",
  idempotency_effect_hash text,
  chain_record_state text,
  chain_record_chain_id bigint,
  chain_record_lease_until timestamptz,
  chain_record_lease_owner text,
  chain_record_confirmed_at timestamptz,
  chain_record_broadcast_hash text COLLATE "C",
  chain_record_broadcast_at timestamptz,
  chain_record_attempts integer,
  flagged boolean,
  flag_reason text,
  admin_flag_reason text,
  flag_source text,
  admin_flag_reason_flagged boolean,
  rejection_reason text,
  payout_correction_fields text[],
  payout_correction_note text,
  payout_correction_requested_at timestamptz,
  payout_correction_requested_by text,
  payout_correction_expires_at timestamptz,
  payout_correction_noticed_at timestamptz,
  payout_correction_reminded_at timestamptz,
  rejection_code text,
  payout_correction_corrected_at timestamptz,
  payout_correction_previous_account_number text,
  payout_correction_previous_account_name text,
  payout_correction_previous_bank_name text,
  -- Mongoose default 'auto'. A document stored before the field has none,
  -- which is not 'manual'.
  withdraw_mode text COLLATE "C",
  chain text,
  authorization_expires_at timestamptz,
  authorization_state text,
  authorization_request_hash text COLLATE "C",
  authorization_signature text,
  -- An amount in the token's smallest unit, stored as text in MongoDB (a
  -- whole number too large for a double). Kept as text: exact already.
  authorization_amount_atomic text,
  authorization_conversion_hash text,
  authorization_chain_id bigint,
  authorization_contract text,
  authorization_slot_active boolean,
  paid_by text,
  paid_at timestamptz,
  approved_by text,
  approved_at timestamptz,
  withdraw_fee_base exact_decimal,
  withdraw_fee_discount exact_decimal,
  withdraw_fee_final exact_decimal,
  gogopass_fee_waiver exact_decimal,
  gogopass_benefit_period_start timestamptz,
  gogopass_benefit_period_end timestamptz,
  gogopass_benefit_slot integer,
  coupon_id text COLLATE "C",
  coupon_code text,
  account_closure_payout boolean,
  returned_at timestamptz,
  returned_by text,
  -- `select: false` in Mongoose: the API reads them only on request.
  return_reason text,
  return_evidence_file text,
  return_fixed_at timestamptz,
  sla_paused_at timestamptz,
  sla_paused_bank_days integer,
  payout_address_differs_from_signin_wallet boolean,
  payout_wallet_step_up_method text,
  payout_wallet_cooldown_ends_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,

  CONSTRAINT withdraws_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT withdraws_user_id_objectid CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT withdraws_parent_withdraw_id_objectid
    CHECK (parent_withdraw_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT withdraws_coupon_id_objectid CHECK (coupon_id ~ '^[0-9a-f]{24}$')
);

-- MongoDB `walletadjustments` (admin/wallets/schemas/wallet-adjustment.schema.ts):
-- the admin credits and debits that move a member's balance, and the system
-- take-back and restore lines. The two optional sub-documents are flattened
-- into prefixed columns; each is all there or not there at all.
CREATE TABLE wallet_adjustments (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  type text NOT NULL,
  amount exact_decimal NOT NULL,
  currency text,
  reason text NOT NULL,
  reward_kind text,
  reference text,
  compensation_order_partner text,
  compensation_order_shop_offer_id bigint,
  compensation_order_shop_merchant_id bigint,
  compensation_order_shop_name text,
  compensation_order_order_number text,
  compensation_order_order_number_key text,
  not_for_order boolean,
  partner_reversal_kind text,
  partner_reversal_conversion_object_id text COLLATE "C",
  partner_reversal_conversion_id text,
  partner_reversal_source text,
  partner_reversal_episode integer,
  partner_reversal_partner_status text,
  partner_reversal_reason_type text,
  partner_reversal_brand text,
  partner_reversal_subject text,
  partner_reversal_bonus_conversion_object_id text COLLATE "C",
  partner_reversal_final boolean,
  admin_id text NOT NULL,
  admin_name text NOT NULL,
  idempotency_key text COLLATE "C" NOT NULL,
  idempotency_effect_hash text NOT NULL,
  scheduled_id text COLLATE "C",
  pay_at timestamptz,
  late boolean,
  created_at timestamptz,
  updated_at timestamptz,

  CONSTRAINT wallet_adjustments_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT wallet_adjustments_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT wallet_adjustments_scheduled_id_objectid
    CHECK (scheduled_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT wallet_adjustments_reversal_conversion_objectid
    CHECK (partner_reversal_conversion_object_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT wallet_adjustments_reversal_bonus_conversion_objectid
    CHECK (partner_reversal_bonus_conversion_object_id ~ '^[0-9a-f]{24}$'),
  -- `compensation_order`: its six fields are each required in the
  -- sub-document, so all six are set or none is.
  CONSTRAINT wallet_adjustments_compensation_order_whole CHECK (
    num_nulls(
      compensation_order_partner,
      compensation_order_shop_offer_id,
      compensation_order_shop_merchant_id,
      compensation_order_shop_name,
      compensation_order_order_number,
      compensation_order_order_number_key
    ) IN (0, 6)
  ),
  -- `partner_reversal`: its seven required fields are all set or none is, and
  -- its four optional ones are set only on a line that has it.
  CONSTRAINT wallet_adjustments_partner_reversal_whole CHECK (
    num_nulls(
      partner_reversal_kind,
      partner_reversal_conversion_object_id,
      partner_reversal_conversion_id,
      partner_reversal_source,
      partner_reversal_episode,
      partner_reversal_partner_status,
      partner_reversal_brand
    ) IN (0, 7)
    AND (
      partner_reversal_kind IS NOT NULL
      OR num_nonnulls(
        partner_reversal_reason_type,
        partner_reversal_subject,
        partner_reversal_bonus_conversion_object_id,
        partner_reversal_final
      ) = 0
    )
  )
);

-- MongoDB `payout_records` (withdraw/schemas/payout-record.schema.ts): the
-- payout ledger the founder-run sync and the dual write fill (#3114). Its
-- amount is a Decimal128 in MongoDB, which exact_decimal holds exactly.
-- No Mongoose timestamps and no `__v` on this collection.
CREATE TABLE payout_records (
  id text COLLATE "C" PRIMARY KEY,
  record_type text NOT NULL,
  kind text NOT NULL,
  user_id text COLLATE "C" NOT NULL,
  amount exact_decimal NOT NULL,
  currency text NOT NULL,
  status text NOT NULL,
  occurred_at timestamptz NOT NULL,
  origin_collection text COLLATE "C" NOT NULL,
  origin_id text COLLATE "C" NOT NULL,
  origin_key text,
  source_conversion_id bigint,
  first_synced_at timestamptz NOT NULL,
  last_synced_at timestamptz NOT NULL,

  CONSTRAINT payout_records_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT payout_records_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT payout_records_origin_id_objectid
    CHECK (origin_id ~ '^[0-9a-f]{24}$')
);

-- MongoDB `withdrawmethods` (withdraw/schemas/withdrawMethod.schema.ts): a
-- member's saved bank accounts.
CREATE TABLE withdraw_methods (
  id text COLLATE "C" PRIMARY KEY,
  account_no text COLLATE "C" NOT NULL,
  account_name text NOT NULL,
  bank_name text NOT NULL,
  bank_code text NOT NULL,
  is_default boolean,
  user_id text COLLATE "C" NOT NULL,
  needs_update_at timestamptz,
  needs_update_reason text,
  created_at timestamptz,
  updated_at timestamptz,

  CONSTRAINT withdraw_methods_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT withdraw_methods_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$')
);

-- MongoDB `scheduled_rewards` (admin/rewards/schemas/scheduled-reward.schema.ts):
-- a reward a list row pays later (#3504).
CREATE TABLE scheduled_rewards (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  idempotency_key text COLLATE "C" NOT NULL,
  idempotency_effect_hash text NOT NULL,
  reward_kind text NOT NULL,
  reason text NOT NULL,
  reference text,
  -- Whole minor units (satang, cents). A Number in MongoDB whose validator
  -- refuses a fraction; exact_decimal like every amount, so no cast rounds it.
  amount_minor exact_decimal NOT NULL,
  currency text NOT NULL,
  pay_at timestamptz NOT NULL,
  status text NOT NULL,
  admin_id text NOT NULL,
  admin_name text NOT NULL,
  attempts integer NOT NULL,
  lease_token text,
  lease_expires_at timestamptz,
  record_id text COLLATE "C",
  late boolean,
  not_given_code text,
  settled_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by text,
  cancelled_by_id text,
  cancel_reason text,
  created_at timestamptz,
  updated_at timestamptz,

  CONSTRAINT scheduled_rewards_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT scheduled_rewards_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT scheduled_rewards_record_id_objectid
    CHECK (record_id ~ '^[0-9a-f]{24}$')
);

-- MongoDB `reward_key_refusals` (admin/rewards/schemas/reward-key.schema.ts):
-- the first refusal of a reward key (#5484). No Mongoose timestamps:
-- `createdAt` is a declared, required field.
CREATE TABLE reward_key_refusals (
  id text COLLATE "C" PRIMARY KEY,
  idempotency_key text COLLATE "C" NOT NULL,
  user_id text COLLATE "C" NOT NULL,
  actor_id text NOT NULL,
  actor_label text NOT NULL,
  code text NOT NULL,
  source text NOT NULL,
  created_at timestamptz NOT NULL,

  CONSTRAINT reward_key_refusals_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT reward_key_refusals_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$')
);

-- MongoDB `reward_key_releases` (the same file): a released reward key,
-- voided for good (#5484).
CREATE TABLE reward_key_releases (
  id text COLLATE "C" PRIMARY KEY,
  idempotency_key text COLLATE "C" NOT NULL,
  user_id text COLLATE "C" NOT NULL,
  refusal_code text NOT NULL,
  asked_by_id text NOT NULL,
  asked_by text NOT NULL,
  released_by_id text NOT NULL,
  released_by text NOT NULL,
  reason text NOT NULL,
  released_at timestamptz NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,

  CONSTRAINT reward_key_releases_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT reward_key_releases_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$')
);

-- MongoDB `withdraw_fee_coupons` (withdraw/schemas/withdraw-fee-coupon.schema.ts).
CREATE TABLE withdraw_fee_coupons (
  id text COLLATE "C" PRIMARY KEY,
  code text COLLATE "C" NOT NULL,
  name text NOT NULL,
  description text,
  discount_mode text NOT NULL,
  -- A fixed amount or a percent, by discount_mode.
  discount_value exact_decimal NOT NULL,
  currency text NOT NULL,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  disabled boolean,
  quantity integer,
  quantity_used integer NOT NULL,
  unlimited_quantity boolean,
  usage_per_user integer NOT NULL,
  applies_to text[],
  min_withdraw_amount exact_decimal,
  created_at timestamptz,
  updated_at timestamptz,

  CONSTRAINT withdraw_fee_coupons_id_objectid CHECK (id ~ '^[0-9a-f]{24}$')
);

-- MongoDB `withdraw_fee_coupon_redemptions`
-- (withdraw/schemas/withdraw-fee-coupon-redemption.schema.ts).
CREATE TABLE withdraw_fee_coupon_redemptions (
  id text COLLATE "C" PRIMARY KEY,
  coupon_id text COLLATE "C" NOT NULL,
  user_id text COLLATE "C" NOT NULL,
  withdraw_id text COLLATE "C" NOT NULL,
  code_snapshot text NOT NULL,
  base_fee exact_decimal NOT NULL,
  discount_amount exact_decimal NOT NULL,
  final_fee exact_decimal NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,

  CONSTRAINT withdraw_fee_coupon_redemptions_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT withdraw_fee_coupon_redemptions_coupon_id_objectid
    CHECK (coupon_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT withdraw_fee_coupon_redemptions_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT withdraw_fee_coupon_redemptions_withdraw_id_objectid
    CHECK (withdraw_id ~ '^[0-9a-f]{24}$')
);

-- MongoDB `gogopass_benefit_redemptions`
-- (withdraw/schemas/gogopass-benefit-redemption.schema.ts): the scarce
-- monthly fee-waiver slots of GoGoPass.
CREATE TABLE gogopass_benefit_redemptions (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  membership_id text COLLATE "C" NOT NULL,
  withdraw_id text COLLATE "C" NOT NULL,
  benefit_key text COLLATE "C" NOT NULL,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  slot integer NOT NULL,
  base_fee exact_decimal NOT NULL,
  discount_amount exact_decimal NOT NULL,
  final_fee exact_decimal NOT NULL,
  policy_version text NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,

  CONSTRAINT gogopass_benefit_redemptions_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT gogopass_benefit_redemptions_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT gogopass_benefit_redemptions_membership_id_objectid
    CHECK (membership_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT gogopass_benefit_redemptions_withdraw_id_objectid
    CHECK (withdraw_id ~ '^[0-9a-f]{24}$')
);

-- The unique keys of these tables (docs/migration/postgres-core-mapping.md
-- lists each with its source and whether production has it, #6348).

-- withdraws: the six unique partial indexes on production, each with its
-- partial filter as the WHERE. `$exists: true, $type: 'string', $gt: ''`
-- is `> ''`; `$type: 'number'` is IS NOT NULL.
CREATE UNIQUE INDEX uniq_active_withdraw_authorization_per_user
  ON withdraws (user_id) NULLS NOT DISTINCT
  WHERE authorization_slot_active;
CREATE UNIQUE INDEX uniq_withdraw_authorization_request
  ON withdraws (user_id, authorization_request_hash) NULLS NOT DISTINCT
  WHERE authorization_request_hash > '';
CREATE UNIQUE INDEX uniq_withdraw_chain_broadcast_hash
  ON withdraws (chain_record_chain_id, chain_record_broadcast_hash)
  NULLS NOT DISTINCT
  WHERE chain_record_chain_id IS NOT NULL
    AND chain_record_broadcast_hash > '';
-- Case-insensitive on MongoDB: the index has the collation
-- `{ locale: 'en', strength: 2 }`. Here the key is lower(tx_hash), the house
-- rule for a collation (docs/migration/mongo-feature-rules.md). tx_hash is
-- COLLATE "C", so lower() folds A to Z only. That is all strength 2 changes
-- on a value the API accepts: every writer takes `0x` and 64 hex digits
-- (withdraw/dto/create-withdraw.dto.ts). The column keeps the case it was
-- written in, as MongoDB does; a lookup by hash compares lower() of both
-- sides and repeats `tx_hash > ''` so this index serves it.
CREATE UNIQUE INDEX uniq_withdraw_tx_hash_ci
  ON withdraws (lower(tx_hash)) NULLS NOT DISTINCT
  WHERE tx_hash > '';
CREATE UNIQUE INDEX uniq_withdraw_user_idempotency_key
  ON withdraws (user_id, idempotency_key) NULLS NOT DISTINCT
  WHERE idempotency_key > '';
-- At most one pending manual request per member. Unnamed in the schema, so
-- MongoDB named it from its key.
CREATE UNIQUE INDEX user_id_1_withdraw_mode_1_status_1
  ON withdraws (user_id, withdraw_mode, status) NULLS NOT DISTINCT
  WHERE withdraw_mode = 'manual' AND status = 'pending';

-- wallet_adjustments: one adjustment per member and command key (on
-- production).
CREATE UNIQUE INDEX uniq_wallet_adjustment_user_command
  ON wallet_adjustments (user_id, idempotency_key) NULLS NOT DISTINCT
  WHERE idempotency_key > '';

-- payout_records: one ledger row per source row. Declared; the collection
-- is not on production yet.
CREATE UNIQUE INDEX uniq_payout_record_origin
  ON payout_records (origin_collection, origin_id) NULLS NOT DISTINCT;

-- withdraw_methods: declared, built by a controlled migration that has not
-- run on production. MongoDB's filter also asks `user_id: { $type:
-- 'objectId' }`; every user_id here is an ObjectId's hex, so that part
-- always holds and is left out (stricter: a member id MongoDB stored as a
-- string is keyed too).
CREATE UNIQUE INDEX uniq_withdraw_method_user_account_no
  ON withdraw_methods (user_id, account_no) NULLS NOT DISTINCT
  WHERE account_no > '';

-- scheduled_rewards, reward_key_refusals, reward_key_releases: built by the
-- API before the first write (ensureScheduledRewardIndexes,
-- ensureRewardKeyIndexes). Production has no row yet, so no index yet.
CREATE UNIQUE INDEX uniq_scheduled_reward_user_key
  ON scheduled_rewards (user_id, idempotency_key) NULLS NOT DISTINCT;
CREATE UNIQUE INDEX uniq_reward_key_refusal_key
  ON reward_key_refusals (idempotency_key) NULLS NOT DISTINCT;
CREATE UNIQUE INDEX uniq_reward_key_release_key
  ON reward_key_releases (idempotency_key) NULLS NOT DISTINCT;

-- withdraw_fee_coupons and their redemptions: on production, under the names
-- Mongoose gave them (the schema's `unique: true` on `code`, and an unnamed
-- compound key).
CREATE UNIQUE INDEX code_1 ON withdraw_fee_coupons (code) NULLS NOT DISTINCT;
CREATE UNIQUE INDEX coupon_id_1_user_id_1_withdraw_id_1
  ON withdraw_fee_coupon_redemptions (coupon_id, user_id, withdraw_id)
  NULLS NOT DISTINCT;

-- gogopass_benefit_redemptions: one benefit per withdrawal, and each monthly
-- slot taken once per member (both on production).
CREATE UNIQUE INDEX uniq_gogopass_withdraw_benefit
  ON gogopass_benefit_redemptions (withdraw_id, benefit_key) NULLS NOT DISTINCT;
CREATE UNIQUE INDEX uniq_gogopass_monthly_benefit_slot
  ON gogopass_benefit_redemptions (user_id, benefit_key, period_start, slot)
  NULLS NOT DISTINCT;
