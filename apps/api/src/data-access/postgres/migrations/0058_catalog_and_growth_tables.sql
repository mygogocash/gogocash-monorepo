-- Batch 4 catalog and referral tables (#341, #354):
-- - catalog_banners, catalog_products, commerce_carts,
--   commerce_payment_attempts, commerce_inventory_reservations
-- - referralvisits, referralprogrammes, referralfunneldays, referrallinkopens,
--   referralcodeentries, referralclaims, referralshares,
--   referral_attribution_repairs
--
-- Exact-text keys use COLLATE "C"; numeric/money amounts use exact_decimal.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE catalog_banners (
  id text COLLATE "C" PRIMARY KEY,
  title text COLLATE "C" NOT NULL,
  subtitle text COLLATE "C",
  image_url text COLLATE "C" NOT NULL,
  image_alt text COLLATE "C",
  placement text COLLATE "C" NOT NULL,
  locale text COLLATE "C" NOT NULL,
  device text COLLATE "C" NOT NULL,
  cta_type text COLLATE "C" NOT NULL,
  cta_value text COLLATE "C",
  priority integer NOT NULL,
  status text COLLATE "C" NOT NULL,
  starts_at timestamptz,
  ends_at timestamptz,
  created_by text COLLATE "C",
  updated_by text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  version integer,
  extra jsonb,
  CONSTRAINT catalog_banners_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT catalog_banners_placement_check CHECK (
    placement IN ('home_hero', 'home_grid', 'shop_list', 'product_detail', 'modal')
  ),
  CONSTRAINT catalog_banners_device_check
    CHECK (device IN ('all', 'mobile', 'tablet', 'desktop')),
  CONSTRAINT catalog_banners_cta_type_check
    CHECK (cta_type IN ('none', 'shop', 'product', 'offer', 'url')),
  CONSTRAINT catalog_banners_priority_min CHECK (priority >= 0),
  CONSTRAINT catalog_banners_status_check
    CHECK (status IN ('draft', 'published', 'archived')),
  CONSTRAINT catalog_banners_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE INDEX idx_catalog_banners_placement_status_priority
  ON catalog_banners (placement, status, priority DESC);

CREATE INDEX idx_catalog_banners_status_window
  ON catalog_banners (status, starts_at, ends_at);

CREATE TABLE catalog_products (
  id text COLLATE "C" PRIMARY KEY,
  title text COLLATE "C" NOT NULL,
  slug text COLLATE "C" NOT NULL,
  description text,
  brand_id text COLLATE "C" NOT NULL,
  offer_id text COLLATE "C",
  shop_slug text COLLATE "C",
  default_sku text COLLATE "C" NOT NULL,
  price_amount exact_decimal NOT NULL,
  currency text COLLATE "C" NOT NULL,
  inventory_quantity integer NOT NULL,
  reserved_quantity integer NOT NULL,
  images text[] COLLATE "C" NOT NULL,
  variants jsonb NOT NULL,
  tags text[] COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL,
  published_at timestamptz,
  scheduled_start_at timestamptz,
  scheduled_end_at timestamptz,
  seo_title text,
  seo_description text,
  created_by text COLLATE "C",
  updated_by text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  version integer,
  extra jsonb,
  CONSTRAINT catalog_products_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT catalog_products_brand_id_objectid
    CHECK (brand_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT catalog_products_offer_id_objectid
    CHECK (offer_id IS NULL OR offer_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT catalog_products_price_amount_min CHECK (price_amount >= 0),
  CONSTRAINT catalog_products_inventory_min CHECK (inventory_quantity >= 0),
  CONSTRAINT catalog_products_reserved_min CHECK (reserved_quantity >= 0),
  CONSTRAINT catalog_products_variants_array
    CHECK (jsonb_typeof(variants) = 'array'),
  CONSTRAINT catalog_products_status_check
    CHECK (status IN ('draft', 'published', 'archived')),
  CONSTRAINT catalog_products_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX uniq_catalog_products_slug
  ON catalog_products (slug);

CREATE INDEX idx_catalog_products_status_schedule
  ON catalog_products (status, scheduled_start_at, scheduled_end_at);

CREATE INDEX idx_catalog_products_brand_status
  ON catalog_products (brand_id, status);

CREATE INDEX idx_catalog_products_shop_status
  ON catalog_products (shop_slug, status);

CREATE TABLE commerce_carts (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  items jsonb NOT NULL,
  currency text COLLATE "C" NOT NULL,
  subtotal_amount exact_decimal NOT NULL,
  status text COLLATE "C" NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  version integer,
  extra jsonb,
  CONSTRAINT commerce_carts_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT commerce_carts_items_array CHECK (jsonb_typeof(items) = 'array'),
  CONSTRAINT commerce_carts_subtotal_min CHECK (subtotal_amount >= 0),
  CONSTRAINT commerce_carts_status_check
    CHECK (status IN ('active', 'converted', 'abandoned')),
  CONSTRAINT commerce_carts_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE INDEX idx_commerce_carts_user_status
  ON commerce_carts (user_id, status);

CREATE TABLE commerce_payment_attempts (
  id text COLLATE "C" PRIMARY KEY,
  order_id text COLLATE "C" NOT NULL,
  user_id text COLLATE "C" NOT NULL,
  provider text COLLATE "C" NOT NULL,
  provider_session_id text COLLATE "C",
  checkout_url text COLLATE "C",
  idempotency_key text COLLATE "C" NOT NULL,
  amount exact_decimal NOT NULL,
  currency text COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL,
  provider_event_ids text[] COLLATE "C" NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  extra jsonb,
  CONSTRAINT commerce_payment_attempts_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT commerce_payment_attempts_order_id_objectid
    CHECK (order_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT commerce_payment_attempts_amount_min CHECK (amount >= 0),
  CONSTRAINT commerce_payment_attempts_status_check CHECK (
    status IN ('created', 'pending', 'succeeded', 'failed', 'expired', 'refunded')
  ),
  CONSTRAINT commerce_payment_attempts_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX uniq_commerce_payment_attempt_user_idempotency
  ON commerce_payment_attempts (user_id, idempotency_key);

CREATE INDEX idx_commerce_payment_attempts_provider_session
  ON commerce_payment_attempts (provider, provider_session_id);

CREATE TABLE commerce_inventory_reservations (
  id text COLLATE "C" PRIMARY KEY,
  product_id text COLLATE "C" NOT NULL,
  order_id text COLLATE "C" NOT NULL,
  user_id text COLLATE "C" NOT NULL,
  variant_sku text COLLATE "C" NOT NULL,
  quantity integer NOT NULL,
  status text COLLATE "C" NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  extra jsonb,
  CONSTRAINT commerce_inventory_reservations_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT commerce_inventory_reservations_product_id_objectid
    CHECK (product_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT commerce_inventory_reservations_order_id_objectid
    CHECK (order_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT commerce_inventory_reservations_quantity_min CHECK (quantity >= 1),
  CONSTRAINT commerce_inventory_reservations_status_check
    CHECK (status IN ('active', 'committed', 'released')),
  CONSTRAINT commerce_inventory_reservations_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE INDEX idx_commerce_inventory_reservations_lookup
  ON commerce_inventory_reservations (product_id, variant_sku, status);

CREATE TABLE referralvisits (
  id text COLLATE "C" PRIMARY KEY,
  view_id text COLLATE "C" NOT NULL,
  referral_code text COLLATE "C" NOT NULL,
  link_shape text COLLATE "C",
  device text COLLATE "C" NOT NULL,
  consent_granted boolean NOT NULL,
  steps_reached text[] COLLATE "C" NOT NULL,
  trail jsonb NOT NULL,
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  converted_user_id text COLLATE "C",
  converted_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  version integer,
  extra jsonb,
  CONSTRAINT referralvisits_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT referralvisits_link_shape_check CHECK (
    link_shape IS NULL OR link_shape IN ('ref', 'referral_id', 'liff_state')
  ),
  CONSTRAINT referralvisits_trail_array CHECK (jsonb_typeof(trail) = 'array'),
  CONSTRAINT referralvisits_converted_user_id_objectid
    CHECK (converted_user_id IS NULL OR converted_user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT referralvisits_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX referral_visit_view_code
  ON referralvisits (view_id, referral_code);

CREATE INDEX ttl_referral_visit
  ON referralvisits (expires_at);

CREATE INDEX referral_visit_code_last_seen
  ON referralvisits (referral_code, last_seen_at DESC);

CREATE TABLE referralprogrammes (
  id text COLLATE "C" PRIMARY KEY,
  cash_tag_en text,
  cash_tag_th text,
  cash_lead_en text,
  cash_lead_th text,
  cash_body_en text,
  cash_body_th text,
  cash_fine_en text,
  cash_fine_th text,
  inviter_reward_percent exact_decimal,
  inviter_max_cap exact_decimal,
  inviter_max_conversions integer,
  friend_purchase_window_days integer,
  referral_bonus_enabled boolean,
  referral_bonus_paused boolean,
  inviter_bonus_started_at timestamptz,
  referral_v2_started_at timestamptz,
  bonus_period_starts_at timestamptz,
  bonus_period_ends_at timestamptz,
  bonus_period_max_conversions integer,
  bonus_period_max_cap exact_decimal,
  singleton_key text COLLATE "C",
  updated_by text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  version integer,
  extra jsonb,
  CONSTRAINT referralprogrammes_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT referralprogrammes_inviter_reward_percent_range CHECK (
    inviter_reward_percent IS NULL
    OR (inviter_reward_percent >= 0 AND inviter_reward_percent <= 100)
  ),
  CONSTRAINT referralprogrammes_inviter_max_cap_min
    CHECK (inviter_max_cap IS NULL OR inviter_max_cap >= 0),
  CONSTRAINT referralprogrammes_inviter_max_conversions_min
    CHECK (inviter_max_conversions IS NULL OR inviter_max_conversions >= 1),
  CONSTRAINT referralprogrammes_friend_window_days_min
    CHECK (friend_purchase_window_days IS NULL OR friend_purchase_window_days >= 1),
  CONSTRAINT referralprogrammes_bonus_period_max_conversions_min
    CHECK (bonus_period_max_conversions IS NULL OR bonus_period_max_conversions >= 0),
  CONSTRAINT referralprogrammes_bonus_period_max_cap_min
    CHECK (bonus_period_max_cap IS NULL OR bonus_period_max_cap >= 0),
  CONSTRAINT referralprogrammes_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX uniq_referral_programme_singleton
  ON referralprogrammes (singleton_key)
  WHERE singleton_key IS NOT NULL;

CREATE TABLE referralfunneldays (
  id text COLLATE "C" PRIMARY KEY,
  day text COLLATE "C" NOT NULL,
  device text COLLATE "C" NOT NULL,
  step text COLLATE "C" NOT NULL,
  consent_granted boolean NOT NULL,
  count integer NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  version integer,
  extra jsonb,
  CONSTRAINT referralfunneldays_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT referralfunneldays_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX referral_funnel_day_identity
  ON referralfunneldays (day, device, step, consent_granted);

CREATE TABLE referrallinkopens (
  id text COLLATE "C" PRIMARY KEY,
  referral_code text COLLATE "C" NOT NULL,
  link_shape text COLLATE "C" NOT NULL,
  resolved boolean NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  version integer,
  extra jsonb,
  CONSTRAINT referrallinkopens_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT referrallinkopens_link_shape_check
    CHECK (link_shape IN ('ref', 'referral_id', 'liff_state')),
  CONSTRAINT referrallinkopens_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE INDEX ttl_referral_link_open
  ON referrallinkopens (expires_at);

CREATE INDEX referral_link_open_code_created_at
  ON referrallinkopens (referral_code, created_at DESC);

CREATE TABLE referralcodeentries (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  typed text COLLATE "C" NOT NULL,
  resolved_inviter_id text COLLATE "C",
  source text COLLATE "C" NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  version integer,
  extra jsonb,
  CONSTRAINT referralcodeentries_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT referralcodeentries_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT referralcodeentries_resolved_inviter_id_objectid
    CHECK (
      resolved_inviter_id IS NULL OR resolved_inviter_id ~ '^[0-9a-f]{24}$'
    ),
  CONSTRAINT referralcodeentries_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE INDEX idx_referralcodeentries_user_id
  ON referralcodeentries (user_id);

CREATE INDEX referral_code_entry_typed
  ON referralcodeentries (typed, created_at DESC);

CREATE TABLE referralclaims (
  id text COLLATE "C" PRIMARY KEY,
  claimant_id text COLLATE "C",
  named_by text COLLATE "C",
  evidence text COLLATE "C",
  masked text COLLATE "C",
  referral_code text COLLATE "C",
  inviter_id text COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL,
  decided_by text COLLATE "C",
  decided_at timestamptz,
  decided_reason text,
  created_at timestamptz,
  updated_at timestamptz,
  version integer,
  extra jsonb,
  CONSTRAINT referralclaims_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT referralclaims_claimant_id_objectid
    CHECK (claimant_id IS NULL OR claimant_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT referralclaims_inviter_id_objectid
    CHECK (inviter_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT referralclaims_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX uniq_referral_claim_pending_claimant
  ON referralclaims (claimant_id)
  WHERE status = 'pending';

CREATE INDEX idx_referralclaims_status_created_at
  ON referralclaims (status, created_at ASC);

CREATE INDEX idx_referralclaims_claimant_status
  ON referralclaims (claimant_id, status);

CREATE INDEX idx_referralclaims_inviter_created_at
  ON referralclaims (inviter_id, created_at DESC);

CREATE TABLE referralshares (
  id text COLLATE "C" PRIMARY KEY,
  referrer_id text COLLATE "C" NOT NULL,
  referral_code text COLLATE "C" NOT NULL,
  channel text COLLATE "C" NOT NULL,
  shared_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  version integer,
  extra jsonb,
  CONSTRAINT referralshares_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT referralshares_referrer_id_objectid
    CHECK (referrer_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT referralshares_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE INDEX ttl_referral_share
  ON referralshares (expires_at);

CREATE INDEX referral_share_code_shared_at
  ON referralshares (referral_code, shared_at DESC);

CREATE INDEX referral_share_referrer_shared_at
  ON referralshares (referrer_id, shared_at DESC);

CREATE TABLE referral_attribution_repairs (
  id text COLLATE "C" PRIMARY KEY,
  seq integer NOT NULL,
  action text COLLATE "C" NOT NULL,
  friend_id text COLLATE "C" NOT NULL,
  from_inviter text COLLATE "C",
  to_inviter text COLLATE "C",
  actor_id text COLLATE "C" NOT NULL,
  actor_label text COLLATE "C" NOT NULL,
  reason text NOT NULL,
  occurred_at timestamptz NOT NULL,
  reverts text COLLATE "C",
  prev_hash text COLLATE "C",
  hash text COLLATE "C" NOT NULL,
  extra jsonb,
  CONSTRAINT referral_attribution_repairs_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT referral_attribution_repairs_seq_min CHECK (seq >= 1),
  CONSTRAINT referral_attribution_repairs_action_check
    CHECK (action IN ('set', 'undo')),
  CONSTRAINT referral_attribution_repairs_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX uniq_referral_attribution_repair_seq
  ON referral_attribution_repairs (seq);

CREATE UNIQUE INDEX uniq_referral_attribution_repair_reverts
  ON referral_attribution_repairs (reverts)
  WHERE reverts IS NOT NULL;

CREATE INDEX idx_referral_attribution_repair_friend_seq
  ON referral_attribution_repairs (friend_id, seq);
