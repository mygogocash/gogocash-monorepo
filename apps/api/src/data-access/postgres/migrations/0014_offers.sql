-- The offer catalogue (#6412 Part 5a). The same documents as the MongoDB
-- collection `offers` (offer/schemas/offer.schema.ts, class Offer,
-- `timestamps: true`).
--
-- Names are not qualified: the runner picks the schema through search_path.
--
-- `__v` is Mongoose's version key. Nothing reads it, and this table has no
-- column for it. `createdAt` and `updatedAt` are `created_at` and
-- `updated_at`. Every timestamp is timestamptz with no default, so a row
-- that never went through Mongoose keeps the column null. There is no
-- DEFAULT now().
--
-- `offer_id`, `merchant_id` and `offer_name` are nullable even though
-- Mongoose marks them required. Reader contracts store rows without them
-- (offer-delete.port.contract.ts offerRow; offer-coupon-read.port.contract.ts
-- deletes offer_name; offer-cashback-allowed.port.contract.ts and
-- involve-click-write.port.contract.ts omit offer_name). Null is a field
-- that is not stored. An empty offer_name is stored; Mongoose's refusal of
-- an empty required string stays in the API.
--
-- A value Mongoose fills at write time is a SQL DEFAULT. That includes the
-- implicit `[]` on array paths (`merchant_domains`, `countries_iso`,
-- `commissions`, `special_commissions`, `product_type`, `competitor_rates`).
-- Omitting the column stores that default. An explicit NULL stays NULL.
-- `tracking_mode`, `confirm_mode` and `fee_mode` have no default on purpose.
-- `cashback_allowed` has none: null and a missing field are both unanswered.
-- `upsize_*` defaults are null. No timestamptz column has DEFAULT now().
--
-- Network ids are bigint. Counts and day numbers are integer. Caps, rates
-- and `extra_point` are exact_decimal: admin create stores a fraction
-- (`parseOptionalNumber`). `countries_iso` is jsonb, not text[], because a
-- reader contract stores a number in the array
-- (tracking-tap.port.contract.ts readOfferCountries). `countries_iso_kinds`
-- is the parallel kind marker (`string` or `number` per element).
--
-- A CHECK stays only where the stored set is closed and MongoDB could not
-- hold another value through a service write. `source`, `status`,
-- `fee_mode` and `cap_currency` stay unconstrained text: contracts store
-- `sponsor`, `live`, `active` and `partner`, and `cap_currency` has no
-- Mongoose enum. `partner_display_name` and `partner_description` have no
-- length CHECK: the managed sync upserts them with no validator.
-- Exact-text keys, closed enums, and the sort and scan keys are COLLATE "C".
--
-- Unique keys: the two schema indexes, plus
-- `manual_offer_provider_identity_unique_v1` (created at boot, not in the
-- schema file). Every other MongoDB index waits for the reader that queries
-- it. `brand_id` is 24 lowercase hex and is not a foreign key.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE offers (
  id text COLLATE "C" PRIMARY KEY,
  offer_id bigint,
  merchant_id bigint,
  offer_name text COLLATE "C",
  description text,
  preview_url text,
  merchant_domains text[] DEFAULT '{}',
  shop_now_url text,
  allows_deep_linking boolean,
  is_require_approval integer DEFAULT 0,
  currency text,
  cap_currency text COLLATE "C",
  logo text,
  logo_asset jsonb,
  lookup_value text,
  validation_terms integer,
  payment_terms integer,
  tracking_period_mode text COLLATE "C" DEFAULT 'auto',
  tracking_mode text COLLATE "C",
  confirm_mode text COLLATE "C",
  tracking_days integer,
  confirm_days integer,
  flow_type text COLLATE "C" DEFAULT 'three_step',
  tracking_subtitle text,
  confirm_subtitle text,
  datetime_updated timestamptz,
  datetime_created timestamptz,
  marketplace_store_offer boolean DEFAULT false,
  categories text,
  categories_normalized text COLLATE "C",
  countries text COLLATE "C",
  countries_iso jsonb DEFAULT '[]'::jsonb,
  countries_iso_kinds jsonb DEFAULT '[]'::jsonb,
  commissions jsonb DEFAULT '[]'::jsonb,
  special_commissions jsonb DEFAULT '[]'::jsonb,
  tracking_link text,
  provider_offer_id bigint,
  provider_merchant_id bigint,
  manual_policy_reserved_by_offer_id bigint,
  commission_tracking text,
  tracking_type text,
  directory_page text,
  logo_desktop text,
  logo_mobile text,
  offer_name_display text COLLATE "C",
  brand_color text,
  banner text,
  banner_asset jsonb,
  logo_circle text,
  disabled boolean,
  commission_store exact_decimal,
  fee_mode text COLLATE "C",
  competitor_rates jsonb DEFAULT '[]'::jsonb,
  max_cap exact_decimal,
  banner_mobile text,
  "type" text,
  extra_store boolean,
  extra_store_sort integer,
  extra_point exact_decimal DEFAULT 1,
  product_type jsonb DEFAULT '[]'::jsonb,
  all_product_types boolean,
  upsize_start_date text,
  upsize_end_date text,
  upsize_start_time text,
  upsize_end_time text,
  upsize_special_commission exact_decimal,
  upsize_max_cap exact_decimal,
  partner_currency_held jsonb,
  upsize_all_product_types boolean,
  upsize_product_types jsonb,
  source text COLLATE "C" DEFAULT 'involve',
  sync_mode text COLLATE "C",
  provider_external_id text COLLATE "C",
  partner_display_name text,
  partner_description text,
  partner_availability text COLLATE "C" DEFAULT 'unknown',
  partner_last_synced_at timestamptz,
  partner_last_sync_state text COLLATE "C" DEFAULT 'never',
  partner_last_sync_error text,
  partner_hidden_reason text COLLATE "C",
  partner_hidden_at timestamptz,
  partner_hidden_by_type text COLLATE "C",
  partner_hidden_by_id text,
  partner_hidden_by_label text,
  partner_hidden_was_live boolean,
  tracking_hop_class text COLLATE "C",
  tracking_hop_probed_at timestamptz,
  tracking_hop_status integer,
  tracking_hop_host text,
  tracking_hop_error text,
  tracking_hop_remap_previous_offer_id bigint,
  tracking_hop_remap_next_offer_id bigint,
  tracking_relinked_at timestamptz,
  tracking_relink_from_offer_id bigint,
  tracking_relink_to_offer_id bigint,
  tracking_liveness_applied_by_type text COLLATE "C",
  tracking_liveness_applied_by_id text,
  tracking_liveness_applied_by_label text,
  tracking_liveness_applied_at timestamptz,
  tracking_liveness_unhide_override_reason text,
  tracking_liveness_skip_auto_hide boolean,
  cashback_allowed boolean,
  consecutive_mint_failures integer,
  mint_circuit_last_failure_at timestamptz,
  mint_circuit_updated_at timestamptz,
  affiliate_network_id text,
  deeplink_store_id text,
  status text COLLATE "C" DEFAULT 'approved',
  reviewed_by text,
  reviewed_at timestamptz,
  rejection_reason text,
  ops_alerted_at timestamptz,
  brand_id text COLLATE "C",
  is_global boolean DEFAULT false,
  is_platform boolean DEFAULT false,
  default_country text,
  policy_category_id text COLLATE "C",
  custom_terms text,
  note_to_user text,
  app_deeplink text,
  offer_display_tags jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT offers_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT offers_brand_id_objectid CHECK (
    brand_id IS NULL OR brand_id ~ '^[0-9a-f]{24}$'
  ),
  CONSTRAINT offers_tracking_period_mode_check CHECK (
    tracking_period_mode IS NULL OR tracking_period_mode IN ('auto', 'manual')
  ),
  CONSTRAINT offers_tracking_mode_check CHECK (
    tracking_mode IS NULL OR tracking_mode IN ('auto', 'manual')
  ),
  CONSTRAINT offers_confirm_mode_check CHECK (
    confirm_mode IS NULL OR confirm_mode IN ('auto', 'manual')
  ),
  CONSTRAINT offers_flow_type_check CHECK (
    flow_type IS NULL OR flow_type IN ('three_step', 'two_step')
  ),
  CONSTRAINT offers_sync_mode_check CHECK (
    sync_mode IS NULL OR sync_mode IN ('manual', 'managed')
  ),
  CONSTRAINT offers_partner_availability_check CHECK (
    partner_availability IS NULL OR partner_availability IN (
      'unknown', 'available', 'unavailable'
    )
  ),
  CONSTRAINT offers_partner_last_sync_state_check CHECK (
    partner_last_sync_state IS NULL OR partner_last_sync_state IN (
      'never', 'succeeded', 'failed'
    )
  ),
  CONSTRAINT offers_partner_hidden_reason_check CHECK (
    partner_hidden_reason IS NULL OR partner_hidden_reason IN (
      'partner_dropped', 'link_paused', 'mint_failures'
    )
  ),
  CONSTRAINT offers_partner_hidden_by_type_check CHECK (
    partner_hidden_by_type IS NULL OR partner_hidden_by_type IN ('admin', 'system')
  ),
  CONSTRAINT offers_tracking_hop_class_check CHECK (
    tracking_hop_class IS NULL OR tracking_hop_class IN (
      'merchant', 'paused_interstitial', 'identity_remap', 'unknown'
    )
  ),
  CONSTRAINT offers_tracking_liveness_applied_by_type_check CHECK (
    tracking_liveness_applied_by_type IS NULL
    OR tracking_liveness_applied_by_type IN ('admin', 'system')
  ),
  CONSTRAINT offers_partner_last_sync_error_len CHECK (
    partner_last_sync_error IS NULL OR char_length(partner_last_sync_error) <= 1000
  ),
  CONSTRAINT offers_partner_hidden_by_id_len CHECK (
    partner_hidden_by_id IS NULL OR char_length(partner_hidden_by_id) <= 128
  ),
  CONSTRAINT offers_partner_hidden_by_label_len CHECK (
    partner_hidden_by_label IS NULL OR char_length(partner_hidden_by_label) <= 320
  ),
  CONSTRAINT offers_tracking_hop_host_len CHECK (
    tracking_hop_host IS NULL OR char_length(tracking_hop_host) <= 253
  ),
  CONSTRAINT offers_tracking_hop_error_len CHECK (
    tracking_hop_error IS NULL OR char_length(tracking_hop_error) <= 200
  ),
  CONSTRAINT offers_tracking_liveness_applied_by_id_len CHECK (
    tracking_liveness_applied_by_id IS NULL
    OR char_length(tracking_liveness_applied_by_id) <= 128
  ),
  CONSTRAINT offers_tracking_liveness_applied_by_label_len CHECK (
    tracking_liveness_applied_by_label IS NULL
    OR char_length(tracking_liveness_applied_by_label) <= 320
  ),
  CONSTRAINT offers_tracking_liveness_unhide_override_reason_len CHECK (
    tracking_liveness_unhide_override_reason IS NULL
    OR char_length(tracking_liveness_unhide_override_reason) <= 500
  )
);

-- MongoDB's unique index on { source: 1, offer_id: 1 }. Two missing sources
-- collide, and so do two missing offer ids under one source.
CREATE UNIQUE INDEX source_1_offer_id_1
  ON offers (source, offer_id) NULLS NOT DISTINCT;

-- MongoDB partial filter { provider_external_id: { $type: 'string' } }. On
-- text, that is every non-null value, including the empty string.
CREATE UNIQUE INDEX offer_source_provider_external_identity_unique
  ON offers (source, provider_external_id) NULLS NOT DISTINCT
  WHERE provider_external_id IS NOT NULL;

-- Runtime index manual_offer_provider_identity_unique_v1
-- (offer/manual-offer-provider-identity.ts). One manual financial policy per
-- provider offer and merchant. Null provider ids stay outside it.
CREATE UNIQUE INDEX manual_offer_provider_identity_unique_v1
  ON offers (source, provider_offer_id, provider_merchant_id)
  WHERE source = 'manual'
    AND provider_offer_id IS NOT NULL
    AND provider_merchant_id IS NOT NULL;
