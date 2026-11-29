-- GoGoSense (#6413 Part 2b). These tables mirror the five gototrack schemas.
-- The migration runner selects the schema through search_path. The runtime
-- keeps using MongoDB until the reader and writer slices are wired.
--
-- The API supplies timestamps, Mongoose defaults and normalized values.
-- Raw seeds and legacy writes may omit defaults, timestamps and __v. A
-- nullable version represents missing __v, including on raw manual receipts.
-- Exact text keys use C collation. MongoDB ObjectIds are stored as lowercase
-- hex. Other text ids retain their stored spelling.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE gogosense_merchants (
  id text COLLATE "C" PRIMARY KEY,
  -- listEnabledMerchants returns store order, and matchMerchant keeps the
  -- first merchant at a tied score. ObjectId order is not a substitute.
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  merchant_id text COLLATE "C" NOT NULL,
  brand_id text COLLATE "C" NOT NULL,
  brand_slug text COLLATE "C" NOT NULL,
  merchant_name text NOT NULL,
  android_packages text[] COLLATE "C",
  domains text[] COLLATE "C",
  -- Raw catalogue seeds can omit both numbers. The operator's approval
  -- file accepts JS numbers without an integer restriction.
  offer_id double precision,
  network_merchant_id double precision,
  cashback_rate text,
  affiliate_network text COLLATE "C",
  supported_platforms text[] COLLATE "C",
  enabled boolean,
  confidence_threshold exact_decimal,
  supply_status text COLLATE "C",
  supply_blocker text,
  version integer,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT gogosense_merchants_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT merchant_id_1 UNIQUE (merchant_id),
  CONSTRAINT gogosense_merchants_supply_status
    CHECK (supply_status IN ('catalog_offer', 'partner_required'))
);

CREATE INDEX gogosense_merchants_enabled_seq_idx
  ON gogosense_merchants (enabled, seq);
CREATE INDEX gogosense_merchants_android_packages_idx
  ON gogosense_merchants USING gin (android_packages);
CREATE INDEX gogosense_merchants_domains_idx
  ON gogosense_merchants USING gin (domains);

CREATE TABLE gogosense_user_settings (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  -- The PDPA harness stores an ObjectId owner as a decoy for text reads.
  user_id_kind text COLLATE "C" NOT NULL,
  -- getSettings spreads the stored row over defaults. A present SQL NULL
  -- therefore means an explicit null, while an absent field takes the default.
  enabled boolean,
  enabled_present boolean NOT NULL,
  usage_stats_enabled boolean,
  usage_stats_enabled_present boolean NOT NULL,
  notification_listener_enabled boolean,
  notification_listener_enabled_present boolean NOT NULL,
  screenshot_recovery_enabled boolean,
  screenshot_recovery_enabled_present boolean NOT NULL,
  background_prompts_enabled boolean,
  background_prompts_enabled_present boolean NOT NULL,
  -- PDPA's port returns whole rows and its contract seeds undeclared keys.
  extra jsonb,
  version integer,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT gogosense_user_settings_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT user_id_1 UNIQUE (user_id, user_id_kind),
  CONSTRAINT gogosense_settings_user_id_kind CHECK ((
    CASE user_id_kind
      WHEN 'string' THEN user_id IS NOT NULL
      WHEN 'objectid' THEN user_id ~ '^[0-9a-f]{24}$'
      ELSE false
    END
  ) IS TRUE),
  CONSTRAINT gogosense_settings_enabled_presence
    CHECK (enabled_present OR enabled IS NULL),
  CONSTRAINT gogosense_settings_usage_stats_enabled_presence
    CHECK (usage_stats_enabled_present OR usage_stats_enabled IS NULL),
  CONSTRAINT gogosense_settings_notification_listener_enabled_presence
    CHECK (notification_listener_enabled_present OR notification_listener_enabled IS NULL),
  CONSTRAINT gogosense_settings_screenshot_recovery_enabled_presence
    CHECK (screenshot_recovery_enabled_present OR screenshot_recovery_enabled IS NULL),
  CONSTRAINT gogosense_settings_background_prompts_enabled_presence
    CHECK (background_prompts_enabled_present OR background_prompts_enabled IS NULL),
  CONSTRAINT gogosense_settings_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE TABLE gogosense_detection_events (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  detection_method text NOT NULL,
  merchant_id text COLLATE "C",
  merchant_name text,
  brand_slug text COLLATE "C",
  offer_id double precision,
  network_merchant_id double precision,
  cashback_rate text,
  confidence_score exact_decimal,
  matched boolean,
  package_name text,
  url text,
  notification_text text,
  screenshot_job_id text,
  observed_at timestamptz,
  -- Recorded raw seeds omit platform and older detections have no expiry.
  platform text,
  app_version text,
  recommended_action text NOT NULL,
  expires_at timestamptz,
  -- The legacy backfill selects on field existence, including null-valued
  -- observations and an explicit null expiry produced by an undated row.
  null_fields text[] COLLATE "C",
  version integer,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT gogosense_detection_events_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT gogosense_detections_null_fields CHECK ((
    null_fields IS NULL OR (
      null_fields <@ ARRAY['observed_at', 'expires_at', 'package_name', 'url', 'notification_text']::text[]
      AND (NOT ('observed_at' = ANY(null_fields)) OR observed_at IS NULL)
      AND (NOT ('expires_at' = ANY(null_fields)) OR expires_at IS NULL)
      AND (NOT ('package_name' = ANY(null_fields)) OR package_name IS NULL)
      AND (NOT ('url' = ANY(null_fields)) OR url IS NULL)
      AND (NOT ('notification_text' = ANY(null_fields)) OR notification_text IS NULL)
    )
  ) IS TRUE)
);

-- The member prefix also serves the standalone MongoDB user_id index.
CREATE INDEX gogosense_detections_member_timeline_idx
  ON gogosense_detection_events (user_id, observed_at DESC NULLS LAST);
CREATE INDEX gogosense_detections_merchant_idx
  ON gogosense_detection_events (merchant_id);
CREATE INDEX gogosense_detections_member_merchant_idx
  ON gogosense_detection_events (user_id, merchant_id);

CREATE TABLE gogosense_activation_events (
  id text COLLATE "C" PRIMARY KEY,
  -- Conversion ingest reads ObjectId and string ownership by text in its
  -- linkage lookup. Missing orders, GoGoTrack and PDPA match only strings.
  user_id text COLLATE "C",
  user_id_kind text COLLATE "C",
  detection_event_id text COLLATE "C",
  merchant_id text COLLATE "C",
  offer_id double precision,
  network_merchant_id double precision,
  provider_offer_id double precision,
  -- The raw ingest contract also stores this as text. Equality against the
  -- numeric partner offer must never match that BSON string.
  provider_offer_id_text text,
  provider_merchant_id double precision,
  catalog_offer_id bigint,
  catalog_offer_source text COLLATE "C",
  catalog_max_cap exact_decimal,
  catalog_currency text,
  catalog_policy_version bigint,
  tracking_days integer,
  confirm_days integer,
  retention_days integer,
  source text COLLATE "C",
  deeplink text,
  expires_at timestamptz,
  -- A MongoDB date comparison excludes strings, including ISO-looking ones.
  -- The text and explicit null forms never fill the timestamp column.
  expires_at_kind text COLLATE "C",
  expires_at_text text,
  -- Raw reader seeds include explicit nulls beside missing fields.
  null_fields text[] COLLATE "C",
  extra jsonb,
  version integer,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT gogosense_activation_events_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT gogosense_activations_user_id_kind CHECK ((
    CASE
      WHEN user_id_kind IS NULL THEN user_id IS NULL
      WHEN user_id_kind = 'string' THEN user_id IS NOT NULL
      WHEN user_id_kind = 'objectid' THEN user_id ~ '^[0-9a-f]{24}$'
      ELSE false
    END
  ) IS TRUE),
  CONSTRAINT gogosense_activations_provider_offer_id_kind
    CHECK (provider_offer_id IS NULL OR provider_offer_id_text IS NULL),
  CONSTRAINT gogosense_activations_catalog_offer_source
    CHECK (catalog_offer_source = 'manual'),
  CONSTRAINT gogosense_activations_catalog_max_cap CHECK (catalog_max_cap >= 0),
  CONSTRAINT gogosense_activations_catalog_currency
    CHECK (char_length(catalog_currency) BETWEEN 3 AND 8),
  CONSTRAINT gogosense_activations_catalog_policy_version CHECK (catalog_policy_version >= 1),
  CONSTRAINT gogosense_activations_tracking_days CHECK (tracking_days BETWEEN 1 AND 365),
  CONSTRAINT gogosense_activations_confirm_days CHECK (confirm_days BETWEEN 1 AND 365),
  CONSTRAINT gogosense_activations_retention_days CHECK (retention_days BETWEEN 1 AND 730),
  CONSTRAINT gogosense_activations_expires_at_kind CHECK ((
    CASE
      WHEN expires_at_kind IS NULL OR expires_at_kind = 'null'
        THEN expires_at IS NULL AND expires_at_text IS NULL
      WHEN expires_at_kind = 'date'
        THEN expires_at IS NOT NULL AND expires_at_text IS NULL
      WHEN expires_at_kind = 'text'
        THEN expires_at IS NULL AND expires_at_text IS NOT NULL
      ELSE false
    END
  ) IS TRUE),
  CONSTRAINT gogosense_activations_null_fields CHECK ((
    null_fields IS NULL OR (
      null_fields <@ ARRAY['detection_event_id', 'offer_id', 'provider_offer_id', 'source']::text[]
      AND (NOT ('detection_event_id' = ANY(null_fields)) OR detection_event_id IS NULL)
      AND (NOT ('offer_id' = ANY(null_fields)) OR offer_id IS NULL)
      AND (NOT ('provider_offer_id' = ANY(null_fields))
           OR (provider_offer_id IS NULL AND provider_offer_id_text IS NULL))
      AND (NOT ('source' = ANY(null_fields)) OR source IS NULL)
    )
  ) IS TRUE),
  CONSTRAINT gogosense_activations_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

-- The MongoDB partial key includes every string detection id, including ''.
-- Its non-sparse owner component treats missing and null owners as one key.
CREATE UNIQUE INDEX user_id_1_detection_event_id_1
  ON gogosense_activation_events (user_id, user_id_kind, detection_event_id)
  NULLS NOT DISTINCT WHERE detection_event_id IS NOT NULL;
CREATE INDEX gogosense_activations_member_timeline_idx
  ON gogosense_activation_events (user_id, user_id_kind, created_at DESC NULLS LAST);
CREATE INDEX gogosense_activations_detection_idx
  ON gogosense_activation_events (detection_event_id);
CREATE INDEX gogosense_activations_merchant_idx
  ON gogosense_activation_events (merchant_id);

CREATE TABLE gogosense_screenshot_jobs (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  status text,
  upload_url text,
  extracted_text text,
  merchant_id text,
  confidence_score exact_decimal,
  expires_at timestamptz NOT NULL,
  version integer,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT gogosense_screenshot_jobs_id_objectid CHECK (id ~ '^[0-9a-f]{24}$')
);

CREATE INDEX gogosense_screenshots_member_timeline_idx
  ON gogosense_screenshot_jobs (user_id, created_at DESC NULLS LAST);
CREATE INDEX gogosense_screenshots_member_expiry_idx
  ON gogosense_screenshot_jobs (user_id, expires_at);

-- MongoDB's three TTL indexes have no SQL counterpart in this migration.
-- #6421 owns the detection, manual activation and screenshot retention jobs.
