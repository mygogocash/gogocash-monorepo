-- Admin session refresh chains, admin invite tokens/states, credit scores,
-- member merges, subscriptions, shop links, and affiliate product imports
-- (Wave 3 DDL Batch 3).
--
-- Names are unqualified so the migration runner picks the schema through
-- search_path.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE admin_refresh_chains (
  id text COLLATE "C" PRIMARY KEY,
  admin_id text COLLATE "C" NOT NULL,
  chain_id text COLLATE "C" NOT NULL,
  session_channel text COLLATE "C" NOT NULL,
  current_jti text COLLATE "C" NOT NULL,
  revoked_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT admin_refresh_chains_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT admin_refresh_chains_admin_id_objectid
    CHECK (admin_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT admin_refresh_chains_channel_check
    CHECK (session_channel IN ('web', 'mcp'))
);

CREATE UNIQUE INDEX uniq_admin_refresh_chains_chain_id
  ON admin_refresh_chains (chain_id);
CREATE INDEX admin_refresh_chains_admin_id_idx
  ON admin_refresh_chains (admin_id);
CREATE INDEX admin_refresh_chains_expires_at_idx
  ON admin_refresh_chains (expires_at);

CREATE TABLE admin_tokens (
  id text COLLATE "C" PRIMARY KEY,
  email text COLLATE "C" NOT NULL,
  token_hash text COLLATE "C" NOT NULL,
  purpose text COLLATE "C" NOT NULL,
  admin_id text COLLATE "C",
  session_version integer,
  role text COLLATE "C",
  scope jsonb,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT admin_tokens_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT admin_tokens_purpose_check CHECK (purpose IN ('invite', 'reset')),
  CONSTRAINT admin_tokens_admin_id_objectid
    CHECK (admin_id IS NULL OR admin_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT admin_tokens_session_version_non_negative
    CHECK (session_version IS NULL OR session_version >= 0),
  CONSTRAINT admin_tokens_scope_object
    CHECK (scope IS NULL OR jsonb_typeof(scope) = 'object')
);

CREATE UNIQUE INDEX uniq_admin_tokens_token_hash
  ON admin_tokens (token_hash);
CREATE INDEX admin_tokens_email_idx ON admin_tokens (email);
CREATE INDEX admin_tokens_admin_id_idx ON admin_tokens (admin_id);
CREATE INDEX admin_tokens_expires_at_idx ON admin_tokens (expires_at);

CREATE TABLE admin_invite_states (
  id text COLLATE "C" PRIMARY KEY,
  email text COLLATE "C" NOT NULL,
  active_token_hash text COLLATE "C",
  lease_owner text COLLATE "C",
  lease_expires_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT admin_invite_states_id_objectid CHECK (id ~ '^[0-9a-f]{24}$')
);

CREATE UNIQUE INDEX uniq_admin_invite_states_email
  ON admin_invite_states (email);

CREATE TABLE credit_score_configs (
  id text COLLATE "C" PRIMARY KEY,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  tiers jsonb,
  weights jsonb,
  max_score exact_decimal,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT credit_score_configs_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT credit_score_configs_tiers_array
    CHECK (tiers IS NULL OR jsonb_typeof(tiers) = 'array'),
  CONSTRAINT credit_score_configs_weights_object
    CHECK (weights IS NULL OR jsonb_typeof(weights) = 'object')
);

CREATE TABLE credit_score_audits (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  previous_score exact_decimal NOT NULL,
  new_score exact_decimal NOT NULL,
  previous_tier text COLLATE "C" NOT NULL,
  new_tier text COLLATE "C" NOT NULL,
  change_type text COLLATE "C" NOT NULL,
  reason text NOT NULL,
  admin_id text COLLATE "C",
  admin_label text,
  admin_role text COLLATE "C",
  score_breakdown jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT credit_score_audits_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT credit_score_audits_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT credit_score_audits_breakdown_object
    CHECK (score_breakdown IS NULL OR jsonb_typeof(score_breakdown) = 'object')
);

CREATE INDEX credit_score_audits_user_created_idx
  ON credit_score_audits (user_id, created_at DESC, id DESC);

CREATE TABLE member_merges (
  id text COLLATE "C" PRIMARY KEY,
  merge_id text COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL,
  kept_user_id text COLLATE "C" NOT NULL,
  closed_user_id text COLLATE "C" NOT NULL,
  merged_by_id text COLLATE "C" NOT NULL,
  merged_by_label text NOT NULL,
  reason text NOT NULL,
  pictures jsonb,
  started_at timestamptz NOT NULL,
  merged_at timestamptz,
  moved jsonb NOT NULL,
  result jsonb,
  audit jsonb,
  moved_ids jsonb,
  removed_ids jsonb,
  moved_ids_truncated text[] COLLATE "C",
  late_sweep_due boolean,
  late_sweep_lease_until timestamptz,
  late_sweep_lease_token text COLLATE "C",
  late_sweep_attempts integer,
  late_sweep_moved integer,
  late_sweep_last_error text,
  late_sweep_cleared_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT member_merges_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT member_merges_status_check CHECK (status IN ('running', 'done')),
  CONSTRAINT member_merges_kept_user_id_objectid
    CHECK (kept_user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT member_merges_closed_user_id_objectid
    CHECK (closed_user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT member_merges_pictures_array
    CHECK (pictures IS NULL OR jsonb_typeof(pictures) = 'array'),
  CONSTRAINT member_merges_moved_object
    CHECK (jsonb_typeof(moved) = 'object'),
  CONSTRAINT member_merges_result_object
    CHECK (result IS NULL OR jsonb_typeof(result) = 'object'),
  CONSTRAINT member_merges_audit_object
    CHECK (audit IS NULL OR jsonb_typeof(audit) = 'object'),
  CONSTRAINT member_merges_moved_ids_object
    CHECK (moved_ids IS NULL OR jsonb_typeof(moved_ids) = 'object'),
  CONSTRAINT member_merges_removed_ids_object
    CHECK (removed_ids IS NULL OR jsonb_typeof(removed_ids) = 'object')
);

CREATE UNIQUE INDEX uniq_member_merges_merge_id
  ON member_merges (merge_id);
CREATE INDEX member_merges_late_sweep_due_idx
  ON member_merges (late_sweep_due, late_sweep_lease_until)
  WHERE late_sweep_due IS TRUE;
CREATE INDEX member_merges_created_at_idx
  ON member_merges (created_at DESC, id DESC);

CREATE TABLE subscription_plans (
  id text COLLATE "C" PRIMARY KEY,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  name text,
  description text,
  price exact_decimal,
  currency text COLLATE "C",
  billing_cycle text COLLATE "C",
  features text[],
  trial_days integer,
  is_active boolean,
  extra jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT subscription_plans_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT subscription_plans_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE TABLE subscriptions (
  id text COLLATE "C" PRIMARY KEY,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  user_id text COLLATE "C",
  user_id_kind text COLLATE "C",
  user_id_raw jsonb,
  plan_id text COLLATE "C",
  plan_id_kind text COLLATE "C",
  plan_id_raw jsonb,
  status text COLLATE "C",
  current_period_start timestamptz,
  current_period_end timestamptz,
  paused_at timestamptz,
  paused_at_is_null boolean,
  cancelled_at timestamptz,
  cancelled_at_is_null boolean,
  extra jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT subscriptions_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT subscriptions_user_id_kind_check
    CHECK (user_id_kind IS NULL OR user_id_kind IN ('objectid', 'string')),
  CONSTRAINT subscriptions_plan_id_kind_check
    CHECK (plan_id_kind IS NULL OR plan_id_kind IN ('objectid', 'string')),
  CONSTRAINT subscriptions_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE INDEX subscriptions_user_id_idx ON subscriptions (user_id);
CREATE INDEX subscriptions_status_idx ON subscriptions (status);

CREATE TABLE shop_links (
  id text COLLATE "C" PRIMARY KEY,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  shop_name text COLLATE "C",
  marketplace text COLLATE "C",
  country text COLLATE "C",
  shop_url text COLLATE "C",
  shop_key text COLLATE "C",
  offer_id text COLLATE "C",
  offer_id_kind text COLLATE "C",
  cashback_rate exact_decimal,
  logo_url text,
  source text COLLATE "C",
  involve_shop_id bigint,
  xtra_valid_from timestamptz,
  xtra_valid_until timestamptz,
  enabled boolean,
  admin_edited_at timestamptz,
  imported_at timestamptz,
  created_by text COLLATE "C",
  updated_by text COLLATE "C",
  extra jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT shop_links_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT shop_links_marketplace_check
    CHECK (marketplace IS NULL OR marketplace IN ('shopee', 'lazada')),
  CONSTRAINT shop_links_offer_id_kind_check
    CHECK (offer_id_kind IS NULL OR offer_id_kind IN ('objectid', 'string')),
  CONSTRAINT shop_links_cashback_rate_range
    CHECK (cashback_rate IS NULL OR (cashback_rate >= 0 AND cashback_rate <= 100)),
  CONSTRAINT shop_links_source_check
    CHECK (source IS NULL OR source IN ('admin', 'involve_xtra')),
  CONSTRAINT shop_links_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX shop_link_key_unique_v1
  ON shop_links (shop_key)
  WHERE shop_key IS NOT NULL;
CREATE UNIQUE INDEX shop_link_involve_shop_unique_v1
  ON shop_links (involve_shop_id)
  WHERE involve_shop_id IS NOT NULL;
CREATE INDEX shop_link_market_country_enabled_v1
  ON shop_links (marketplace, country, enabled);
CREATE INDEX shop_link_offer_v1 ON shop_links (offer_id);

CREATE TABLE affiliate_product_imports (
  id text COLLATE "C" PRIMARY KEY,
  brand_id text COLLATE "C" NOT NULL,
  integration_id text COLLATE "C" NOT NULL,
  external_product_id text COLLATE "C" NOT NULL,
  partner_title text NOT NULL,
  partner_description text,
  destination_url text,
  partner_currency text COLLATE "C",
  partner_price_amount exact_decimal,
  partner_availability text COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL,
  approved_catalog_product_id text COLLATE "C",
  reviewed_by text COLLATE "C",
  reviewed_at timestamptz,
  rejection_reason text,
  partner_last_synced_at timestamptz NOT NULL,
  partner_last_sync_state text COLLATE "C" NOT NULL,
  partner_payload_hash text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT affiliate_product_imports_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT affiliate_product_imports_brand_id_objectid
    CHECK (brand_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT affiliate_product_imports_integration_id_objectid
    CHECK (integration_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT affiliate_product_imports_price_non_negative
    CHECK (partner_price_amount IS NULL OR partner_price_amount >= 0),
  CONSTRAINT affiliate_product_imports_availability_check
    CHECK (partner_availability IN ('available', 'unavailable', 'unknown')),
  CONSTRAINT affiliate_product_imports_status_check
    CHECK (status IN ('pending_review', 'approved', 'rejected')),
  CONSTRAINT affiliate_product_imports_catalog_id_objectid
    CHECK (
      approved_catalog_product_id IS NULL
      OR approved_catalog_product_id ~ '^[0-9a-f]{24}$'
    ),
  CONSTRAINT affiliate_product_imports_sync_state_check
    CHECK (partner_last_sync_state IN ('succeeded', 'failed'))
);

CREATE UNIQUE INDEX affiliate_product_import_external_identity_unique
  ON affiliate_product_imports (brand_id, integration_id, external_product_id);
CREATE INDEX affiliate_product_imports_brand_status_updated_idx
  ON affiliate_product_imports (brand_id, status, updated_at DESC);
