-- #6412 Part 3a. Tables for the four sponsor ports. Runtime wiring and
-- collection-copy logic belong to later slices.
--
-- Raw rows in the shared contracts can lack schema-required fields. All
-- document fields except _id can be absent, including __v and timestamps.
-- Mongoose defaults and text setters run in the API. No collection foreign
-- keys: readers can seed a document independently of its referenced rows.
--
-- The four Mixed references are stored as ObjectIds by the writers and
-- the raw seeds. Port inputs and projected output represent them as hex
-- text. JSONB holds the two Mixed payloads, including nested values and
-- empty objects. Readers that need BSON Dates must preserve that type
-- when serializing the payload.
--
-- Whole satang uses the finite exact_decimal domain with integral checks.
-- Number.isInteger in the invoice and campaign services has no bigint
-- ceiling. Other numeric columns preserve fractional values, including
-- the CPA input not selected by the campaign's cpa_type.
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE sponsor_accounts (
  id text COLLATE "C" PRIMARY KEY,
  legal_name text COLLATE "C",
  legal_name_th text COLLATE "C",
  tax_id text COLLATE "C",
  billing_email text COLLATE "C",
  billing_phone text COLLATE "C",
  partner_type text COLLATE "C",
  status text COLLATE "C",
  merchant_catalog_id text COLLATE "C",
  saas_app_id text COLLATE "C",
  dpa_accepted_at timestamptz,
  version integer,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT sponsor_accounts_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT sponsor_accounts_partner_type_enum CHECK (partner_type IN ('ecom', 'saas')),
  CONSTRAINT sponsor_accounts_status_enum
    CHECK (status IN ('prospect', 'active', 'suspended', 'closed'))
);

CREATE TABLE sponsor_campaigns (
  id text COLLATE "C" PRIMARY KEY,
  account_id text COLLATE "C",
  quest_id text COLLATE "C",
  month text COLLATE "C",
  sku text COLLATE "C",
  slot_fee_satang exact_decimal,
  cpa_type text COLLATE "C",
  cpa_value_satang exact_decimal,
  cpa_percent_bps exact_decimal,
  paid_converted_kicker_satang exact_decimal,
  -- A stored zero selects the default window at read time.
  attr_window_days exact_decimal,
  multiplier_cap exact_decimal,
  activated_definition text COLLATE "C",
  margin_worksheet_url text COLLATE "C",
  status text COLLATE "C",
  slot_exception_unpaid_live boolean,
  source text COLLATE "C",
  offer_id exact_decimal,
  merchant_id exact_decimal,
  deeplink text COLLATE "C",
  version integer,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT sponsor_campaigns_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT sponsor_campaigns_account_id_objectid CHECK (account_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT sponsor_campaigns_month_shape CHECK (month ~ '^[0-9]{4}-[0-9]{2}$'),
  CONSTRAINT sponsor_campaigns_sku_enum CHECK (sku IN ('spark', 'launch')),
  CONSTRAINT sponsor_campaigns_slot_fee_satang_whole_nonnegative
    CHECK (slot_fee_satang >= 0 AND slot_fee_satang = trunc(slot_fee_satang)),
  CONSTRAINT sponsor_campaigns_cpa_type_enum CHECK (cpa_type IN ('fixed_thb', 'percent_gmv')),
  CONSTRAINT sponsor_campaigns_status_enum
    CHECK (status IN ('draft', 'pending_payment', 'paid', 'live', 'closed', 'reconciled')),
  CONSTRAINT sponsor_campaigns_source_enum
    CHECK (source IN ('involve', 'optimise', 'accesstrade', 'impact'))
);

CREATE TABLE sponsor_invoices (
  id text COLLATE "C" PRIMARY KEY,
  campaign_id text COLLATE "C",
  kind text COLLATE "C",
  amount_satang exact_decimal,
  vat_satang exact_decimal,
  currency text COLLATE "C",
  status text COLLATE "C",
  promptpay_ref text COLLATE "C",
  prepared_by text COLLATE "C",
  signed_off_by text COLLATE "C",
  signed_off_at timestamptz,
  entity_legal_name text COLLATE "C",
  entity_reg text COLLATE "C",
  csv_brand_path text COLLATE "C",
  csv_internal_path text COLLATE "C",
  due_at timestamptz,
  version integer,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT sponsor_invoices_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT sponsor_invoices_campaign_id_objectid CHECK (campaign_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT sponsor_invoices_kind_enum CHECK (kind IN ('slot', 'cpa')),
  CONSTRAINT sponsor_invoices_amount_satang_whole_nonnegative
    CHECK (amount_satang >= 0 AND amount_satang = trunc(amount_satang)),
  CONSTRAINT sponsor_invoices_status_enum
    CHECK (status IN ('draft', 'pending_signoff', 'issued', 'paid', 'void'))
);

CREATE INDEX sponsor_invoice_campaign_kind ON sponsor_invoices (campaign_id, kind);

CREATE TABLE sponsor_links (
  id text COLLATE "C" PRIMARY KEY,
  mission_id text COLLATE "C",
  code text COLLATE "C",
  destination_kind text COLLATE "C",
  affiliate_network text COLLATE "C",
  subid_map_json jsonb,
  is_active boolean,
  -- listActiveLinks has no MongoDB sort. The caller keeps the first link
  -- inserted for each mission, which need not have the lowest ObjectId.
  row_id bigint GENERATED ALWAYS AS IDENTITY,
  version integer,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT sponsor_links_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT sponsor_links_mission_id_objectid CHECK (mission_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT sponsor_links_destination_kind_enum
    CHECK (destination_kind IN ('affiliate_wrap', 'saas_redirect')),
  CONSTRAINT uniq_sponsor_link_code UNIQUE NULLS NOT DISTINCT (code),
  CONSTRAINT uniq_sponsor_links_row_id UNIQUE (row_id)
);

CREATE TABLE sponsored_missions (
  id text COLLATE "C" PRIMARY KEY,
  campaign_id text COLLATE "C",
  merchant_id text COLLATE "C",
  saas_app_id text COLLATE "C",
  title_th text COLLATE "C",
  title_en text COLLATE "C",
  description_th text COLLATE "C",
  cta_label_th text COLLATE "C",
  creative_url text COLLATE "C",
  destination_url text COLLATE "C",
  multiplier exact_decimal,
  sponsored_badge_required boolean,
  -- The admin contract also seeds sidebar.
  placement text COLLATE "C",
  status text COLLATE "C",
  version integer,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT sponsored_missions_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT sponsored_missions_campaign_id_objectid CHECK (campaign_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT sponsored_missions_status_enum
    CHECK (status IN ('draft', 'approved', 'live', 'paused', 'ended'))
);

CREATE TABLE attribution_events (
  id text COLLATE "C" PRIMARY KEY,
  link_id text COLLATE "C",
  type text COLLATE "C",
  quest_id text COLLATE "C",
  mission_id text COLLATE "C",
  sponsor_campaign_id text COLLATE "C",
  click_id text COLLATE "C",
  conversion_id text COLLATE "C",
  -- Upserts can store signed GMV. A raw text seed still counts as a
  -- confirmation at month close, with zero GMV.
  gmv_satang exact_decimal,
  gmv_satang_text text COLLATE "C",
  gmv_satang_kind text COLLATE "C",
  idempotency_key text COLLATE "C",
  user_id_internal text COLLATE "C",
  user_ref text COLLATE "C",
  signature_valid boolean,
  billable boolean,
  billable_reason text COLLATE "C",
  occurred_at timestamptz,
  received_at timestamptz,
  meta_json jsonb,
  sandbox boolean,
  -- Month close takes the first stored event's quest_id for a mission.
  row_id bigint GENERATED ALWAYS AS IDENTITY,
  version integer,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT attribution_events_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT attribution_events_link_id_objectid CHECK (link_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT attribution_events_mission_id_objectid CHECK (mission_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT attribution_events_sponsor_campaign_id_objectid
    CHECK (sponsor_campaign_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT attribution_events_type_enum
    CHECK (type IN ('click', 'track', 'confirm', 'reject', 'trial_started', 'activated', 'paid_converted')),
  CONSTRAINT attribution_events_gmv_satang_shape CHECK ((
    CASE
      WHEN gmv_satang_kind IS NULL
        THEN gmv_satang IS NULL AND gmv_satang_text IS NULL
      WHEN gmv_satang_kind = 'number'
        THEN gmv_satang = trunc(gmv_satang) AND gmv_satang_text IS NULL
      WHEN gmv_satang_kind = 'text'
        THEN gmv_satang IS NULL AND gmv_satang_text IS NOT NULL
      ELSE false
    END
  ) IS TRUE),
  CONSTRAINT uniq_attribution_events_row_id UNIQUE (row_id)
);

-- These ids are text columns. IS NOT NULL is the string-type half of the
-- MongoDB partial filters. A missing key does not participate in either fence.
CREATE UNIQUE INDEX uniq_attribution_conversion_confirm
  ON attribution_events (conversion_id) NULLS NOT DISTINCT
  WHERE type = 'confirm' AND conversion_id IS NOT NULL;

CREATE INDEX attribution_click_id_1
  ON attribution_events (click_id);

CREATE INDEX attribution_user_mission_occurred
  ON attribution_events (user_id_internal, mission_id, occurred_at DESC);

CREATE UNIQUE INDEX uniq_attribution_saas_idempotency
  ON attribution_events (idempotency_key) NULLS NOT DISTINCT
  WHERE type IN ('trial_started', 'activated', 'paid_converted')
    AND idempotency_key IS NOT NULL;
