-- Quest reconciliation cursors, conversion merchant-order claims, and PDPA
-- gather tables (spend_wallets, spend_categories, spend_txs, commerce_orders,
-- social_rewards) (Wave 3 DDL Batch 3).
--
-- Names are unqualified so the migration runner picks the schema through
-- search_path.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

-- String cursor id (`quest-task-v2:outbox-reconciliation:v1`, no 24-hex check).
CREATE TABLE quest_reconciliation_cursors (
  id text COLLATE "C" PRIMARY KEY,
  owner_token text COLLATE "C",
  lease_expires_at timestamptz,
  account_high_water_id text COLLATE "C",
  conversion_high_water_id text COLLATE "C",
  updated_at timestamptz,
  extra jsonb,
  CONSTRAINT quest_reconciliation_cursors_account_hw_objectid CHECK (
    account_high_water_id IS NULL OR account_high_water_id ~ '^[0-9a-f]{24}$'
  ),
  CONSTRAINT quest_reconciliation_cursors_conversion_hw_objectid CHECK (
    conversion_high_water_id IS NULL
    OR conversion_high_water_id ~ '^[0-9a-f]{24}$'
  ),
  CONSTRAINT quest_reconciliation_cursors_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

-- String claim id (`merchant-order:v1:...` or `v2:...`, no 24-hex check).
CREATE TABLE conversion_merchant_order_claims (
  id text COLLATE "C" PRIMARY KEY,
  canonical_identity text COLLATE "C" NOT NULL,
  merchant_id bigint NOT NULL,
  source text COLLATE "C" NOT NULL,
  provider_account text COLLATE "C" NOT NULL,
  provider_conversion_id text COLLATE "C" NOT NULL,
  normalized_order_id text COLLATE "C",
  line_item_key text COLLATE "C",
  strategy text COLLATE "C",
  created_at timestamptz NOT NULL,
  extra jsonb,
  CONSTRAINT conversion_merchant_order_claims_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE TABLE spend_wallets (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C",
  user_id_kind text COLLATE "C",
  name text COLLATE "C",
  kind text COLLATE "C",
  currency text COLLATE "C",
  source text COLLATE "C",
  import_id text COLLATE "C",
  extra jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT spend_wallets_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT spend_wallets_user_id_kind_check
    CHECK (user_id_kind IS NULL OR user_id_kind IN ('objectid', 'string')),
  CONSTRAINT spend_wallets_kind_check
    CHECK (kind IS NULL OR kind IN ('cash', 'bank', 'card')),
  CONSTRAINT spend_wallets_import_id_objectid
    CHECK (import_id IS NULL OR import_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT spend_wallets_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX uniq_spend_wallet_user_name
  ON spend_wallets (user_id, name)
  WHERE user_id IS NOT NULL AND name IS NOT NULL;
CREATE INDEX spend_wallets_user_id_idx ON spend_wallets (user_id);

CREATE TABLE spend_categories (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C",
  user_id_kind text COLLATE "C",
  name text COLLATE "C",
  "type" text COLLATE "C",
  source text COLLATE "C",
  emoji text,
  hue text COLLATE "C",
  extra jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT spend_categories_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT spend_categories_user_id_kind_check
    CHECK (user_id_kind IS NULL OR user_id_kind IN ('objectid', 'string')),
  CONSTRAINT spend_categories_type_check
    CHECK ("type" IS NULL OR "type" IN ('expense', 'income')),
  CONSTRAINT spend_categories_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX uniq_spend_category_user_name_type
  ON spend_categories (user_id, name, "type")
  WHERE user_id IS NOT NULL AND name IS NOT NULL AND "type" IS NOT NULL;
CREATE INDEX spend_categories_user_id_idx ON spend_categories (user_id);

CREATE TABLE spend_txs (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C",
  user_id_kind text COLLATE "C",
  wallet_id text COLLATE "C",
  category_id text COLLATE "C",
  "type" text COLLATE "C",
  amount_minor exact_decimal,
  occurred_on text COLLATE "C",
  note text,
  merchant text,
  external_ref text COLLATE "C",
  tags text[],
  source text COLLATE "C",
  import_id text COLLATE "C",
  fingerprint text COLLATE "C",
  extra jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT spend_txs_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT spend_txs_user_id_kind_check
    CHECK (user_id_kind IS NULL OR user_id_kind IN ('objectid', 'string')),
  CONSTRAINT spend_txs_wallet_id_objectid
    CHECK (wallet_id IS NULL OR wallet_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT spend_txs_category_id_objectid
    CHECK (category_id IS NULL OR category_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT spend_txs_type_check
    CHECK ("type" IS NULL OR "type" IN ('expense', 'income')),
  CONSTRAINT spend_txs_amount_minor_non_negative
    CHECK (amount_minor IS NULL OR amount_minor >= 0),
  CONSTRAINT spend_txs_import_id_objectid
    CHECK (import_id IS NULL OR import_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT spend_txs_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX uniq_spend_tx_user_fingerprint
  ON spend_txs (user_id, fingerprint)
  WHERE user_id IS NOT NULL AND fingerprint IS NOT NULL;
CREATE INDEX spend_txs_user_occurred_type_idx
  ON spend_txs (user_id, occurred_on, "type");

CREATE TABLE commerce_orders (
  id text COLLATE "C" PRIMARY KEY,
  order_number text COLLATE "C",
  user_id text COLLATE "C",
  items jsonb,
  currency text COLLATE "C",
  subtotal_amount exact_decimal,
  total_amount exact_decimal,
  status text COLLATE "C",
  payment_status text COLLATE "C",
  payment_provider text COLLATE "C",
  checkout_session_id text COLLATE "C",
  shipping_address jsonb,
  admin_note text,
  paid_at timestamptz,
  fulfilled_at timestamptz,
  history jsonb,
  extra jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT commerce_orders_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT commerce_orders_items_array
    CHECK (items IS NULL OR jsonb_typeof(items) = 'array'),
  CONSTRAINT commerce_orders_subtotal_non_negative
    CHECK (subtotal_amount IS NULL OR subtotal_amount >= 0),
  CONSTRAINT commerce_orders_total_non_negative
    CHECK (total_amount IS NULL OR total_amount >= 0),
  CONSTRAINT commerce_orders_status_check CHECK (
    status IS NULL
    OR status IN (
      'pending_payment',
      'paid',
      'processing',
      'fulfilled',
      'cancelled',
      'refunded'
    )
  ),
  CONSTRAINT commerce_orders_payment_status_check CHECK (
    payment_status IS NULL
    OR payment_status IN ('unpaid', 'pending', 'paid', 'failed', 'refunded')
  ),
  CONSTRAINT commerce_orders_shipping_object
    CHECK (shipping_address IS NULL OR jsonb_typeof(shipping_address) = 'object'),
  CONSTRAINT commerce_orders_history_array
    CHECK (history IS NULL OR jsonb_typeof(history) = 'array'),
  CONSTRAINT commerce_orders_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX uniq_commerce_orders_order_number
  ON commerce_orders (order_number)
  WHERE order_number IS NOT NULL;
CREATE INDEX commerce_orders_user_created_idx
  ON commerce_orders (user_id, created_at DESC);
CREATE INDEX commerce_orders_status_payment_idx
  ON commerce_orders (status, payment_status);

CREATE TABLE social_rewards (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C",
  user_id_kind text COLLATE "C",
  quest_id text COLLATE "C",
  reward_status boolean,
  "type" text COLLATE "C",
  action text COLLATE "C",
  legacy_payout_key text COLLATE "C",
  extra jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT social_rewards_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT social_rewards_user_id_kind_check
    CHECK (user_id_kind IS NULL OR user_id_kind IN ('objectid', 'string')),
  CONSTRAINT social_rewards_quest_id_objectid
    CHECK (quest_id IS NULL OR quest_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT social_rewards_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX uniq_social_reward_legacy_payout_key
  ON social_rewards (legacy_payout_key)
  WHERE legacy_payout_key IS NOT NULL AND legacy_payout_key > '';
CREATE INDEX social_rewards_user_id_idx ON social_rewards (user_id);
