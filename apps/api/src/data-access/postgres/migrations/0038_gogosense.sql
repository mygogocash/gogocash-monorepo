-- GoGoSense (#6413 Part 2b, DDL only). One table for each MongoDB collection
-- of the five gototrack schemas (gototrack/schemas/gototrack-*.schema.ts,
-- each `timestamps: true` with `__v`): gogosense_merchants,
-- gogosense_user_settings, gogosense_detection_events,
-- gogosense_activation_events and gogosense_screenshot_jobs. No adapter
-- writes these tables yet: the runtime keeps MongoDB until the reader and
-- writer slices (#6413 Part 2c) are wired.
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- The rules are those of 0005_core_users.sql (lines 10 to 39), with each
-- departure named where it is made:
-- - Types. A String is text, a Date is timestamptz, a Boolean is boolean, a
--   string array is text[]. A score or a cap is exact_decimal. A count with a
--   validated bound is integer, and a policy id or version the receipt writer
--   checks as a safe integer is bigint.
-- - Departure: offer_id, network_merchant_id, provider_offer_id and
--   provider_merchant_id are double precision, not bigint, as 0022 keeps the
--   same Involve ids: the merchant map script checks them only with
--   Number.isFinite, and the manual receipt writes network_merchant_id as
--   Number(offer.merchant_id ?? offerId) unchecked, so MongoDB can hold a
--   fraction or NaN there. A double holds every BSON double exactly.
-- - Ids. `id` is the document `_id`, 24 lowercase hex, checked. Member,
--   merchant, brand and detection ids keep the text the writers store
--   (`detection-17`, `u1`, `merchant-shopee`, mixed-case hex): no hex CHECK.
-- - Null is a field that is not stored, and no column has a default: every
--   Mongoose default stays the API's, and so do the trim, lowercase and
--   uppercase setters and the validators of the closed sets below.
-- - Departure: nullable although Mongoose says `required`, because a reader's
--   seeds or the legacy rows omit them: merchant offer_id and
--   network_merchant_id; detection observed_at, platform and expires_at;
--   activation user_id, merchant_id, offer_id, network_merchant_id and
--   source; every created_at and updated_at.
-- - Departure: shape markers where a reader keeps two MongoDB states apart:
--   `user_id_kind` (an owner stored as an ObjectId, as 0003 keeps it), the
--   settings `<flag>_present` markers (a stored null flag), `null_fields`
--   (the keys a row stores as an explicit null), and the activation expiry
--   kind and partner offer text. A marker CHECK that a NULL could reach
--   is written `(...) IS TRUE`.
-- - `version` is `__v`: NULL when the row has none (raw seeds, the manual
--   receipt), never a default of 0.
-- - `extra` holds the top-level keys the schema does not declare, as one
--   JSON object in MongoDB Extended JSON (canonical), so a Date or an
--   ObjectId inside it keeps its type. The PDPA export answers whole rows.
-- - Exact-text keys and ids are COLLATE "C", the byte order in which MongoDB
--   compares strings.
-- - Unique keys keep their MongoDB names. The activation key is NULLS NOT
--   DISTINCT, as MongoDB finds two missing owners equal; the other two are on
--   NOT NULL columns.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE gogosense_merchants (
  id text COLLATE "C" PRIMARY KEY,
  -- Write order. listEnabledMerchants answers in store order and
  -- matchMerchant keeps the first merchant of a tied score; the offer
  -- scripts take the first merchant of a brand_slug. ObjectId order is not
  -- a substitute: a writer may store a lower id after a higher one.
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  merchant_id text COLLATE "C" NOT NULL,
  brand_id text COLLATE "C" NOT NULL,
  brand_slug text COLLATE "C" NOT NULL,
  merchant_name text NOT NULL,
  -- NULL is no array; '{}' is an empty one.
  android_packages text[] COLLATE "C",
  domains text[] COLLATE "C",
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
  -- The schema's enum, a closed set: no writer or seed stores another value.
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
  -- `string` or `objectid`. The PDPA seeds store an ObjectId owner beside
  -- the text one; both readers match the text owner only.
  user_id_kind text COLLATE "C" NOT NULL,
  -- getSettings spreads the stored row over the defaults, so a stored null
  -- flag answers null and a missing one its default. `<flag>_present` is
  -- true when the row holds the key: (false, NULL) is no key, (true, NULL)
  -- a stored null. NOT NULL with no default, so a write says which.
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
  platform text,
  app_version text,
  recommended_action text NOT NULL,
  expires_at timestamptz,
  -- The keys stored as an explicit null. The detect route stores a null
  -- packageName, screenshotJobId or appVersion (each DTO field is
  -- @IsOptional, which lets null through) and the timeline answers rows
  -- whole. The retention backfill reads `$exists` on expires_at,
  -- observed_at and the three observation fields, and stores a null
  -- expires_at for a row with no observed_at and no createdAt.
  null_fields text[] COLLATE "C",
  version integer,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT gogosense_detection_events_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT gogosense_detections_null_fields CHECK ((
    null_fields IS NULL OR (
      null_fields <@ ARRAY['observed_at', 'expires_at', 'package_name', 'url',
        'notification_text', 'screenshot_job_id', 'app_version']::text[]
      AND (NOT ('observed_at' = ANY(null_fields)) OR observed_at IS NULL)
      AND (NOT ('expires_at' = ANY(null_fields)) OR expires_at IS NULL)
      AND (NOT ('package_name' = ANY(null_fields)) OR package_name IS NULL)
      AND (NOT ('url' = ANY(null_fields)) OR url IS NULL)
      AND (NOT ('notification_text' = ANY(null_fields)) OR notification_text IS NULL)
      AND (NOT ('screenshot_job_id' = ANY(null_fields)) OR screenshot_job_id IS NULL)
      AND (NOT ('app_version' = ANY(null_fields)) OR app_version IS NULL)
    )
  ) IS TRUE)
);

-- A descending key is NULLS LAST: MongoDB sorts a missing value lowest.
-- The member prefix also serves the schema's single user_id index.
CREATE INDEX gogosense_detections_member_timeline_idx
  ON gogosense_detection_events (user_id, observed_at DESC NULLS LAST);
CREATE INDEX gogosense_detections_merchant_idx
  ON gogosense_detection_events (merchant_id);
CREATE INDEX gogosense_detections_member_merchant_idx
  ON gogosense_detection_events (user_id, merchant_id);

CREATE TABLE gogosense_activation_events (
  id text COLLATE "C" PRIMARY KEY,
  -- `string` or `objectid`, NULL only with no owner. Conversion ingest
  -- reads an ObjectId owner by its text; the member lists, missing orders
  -- and the PDPA export match the text owner only.
  user_id text COLLATE "C",
  user_id_kind text COLLATE "C",
  detection_event_id text COLLATE "C",
  merchant_id text COLLATE "C",
  offer_id double precision,
  network_merchant_id double precision,
  provider_offer_id double precision,
  -- A partner offer stored as text: the receipt lookup matches a number
  -- only, so '4400' never matches 4400. Set only when the column above is
  -- not.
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
  -- `date` (the column holds it), `text` (a string the `$gt` lookup never
  -- matches, kept in expires_at_text) or `null` (a stored null); NULL is no
  -- expiry at all.
  expires_at timestamptz,
  expires_at_kind text COLLATE "C",
  expires_at_text text,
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
  -- The closed sets: the manual receipt writer validates each before its
  -- raw insert (involve.service.ts), and no seed stores a value outside.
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
  -- The keys stored as an explicit null: the receipt contracts store a null
  -- source and partner offer, a raw insert of an undefined offer_id stores
  -- null, and the conversion ingest read answers the row whole. A null
  -- detection id stays outside the partial key, as MongoDB's `$type` keeps
  -- it outside.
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

-- MongoDB's partial filter (`$exists` and `$type: 'string'`) indexes every
-- text detection id, '' included, and no null or missing one. The owner is
-- not sparse: a missing and a null owner are one key, so NULLS NOT DISTINCT.
-- The owner kind is part of the key: an ObjectId owner and the same hex as
-- text are two owners in MongoDB.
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

-- MongoDB's three TTL indexes (ttl_gototrack_detection_event,
-- manual_offer_activation_expiry_v1, ttl_gototrack_screenshot_job) have no
-- twin here, and no row is deleted. The expires_at columns and the read
-- guards stay; the purges are #6421's.
