-- Involve extras, offer extras, support-inbox extras, customer-billing
-- webhook inbox, and gogopass_benefit_redemptions usage index (#80).

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE rejection_reason_note_maps (
  id text COLLATE "C" PRIMARY KEY,
  note_key text COLLATE "C" NOT NULL,
  "type" text COLLATE "C" NOT NULL,
  mapped_by text COLLATE "C" NOT NULL,
  mapped_at timestamptz NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT rejection_reason_note_maps_id_objectid CHECK (id ~ '^[0-9a-f]{24}$')
);

CREATE UNIQUE INDEX uniq_rejection_reason_note_map_key
  ON rejection_reason_note_maps (note_key);

CREATE TABLE unmapped_rejection_notes (
  id text COLLATE "C" PRIMARY KEY,
  note_key text COLLATE "C" NOT NULL,
  sample_note text NOT NULL,
  source text COLLATE "C" NOT NULL,
  sightings integer NOT NULL,
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  open boolean NOT NULL,
  mapped_type text COLLATE "C",
  mapped_by text COLLATE "C",
  mapped_at timestamptz,
  example_conversion_ids bigint[],
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT unmapped_rejection_notes_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT unmapped_rejection_notes_sightings_non_negative
    CHECK (sightings >= 0)
);

CREATE UNIQUE INDEX uniq_unmapped_rejection_note_key
  ON unmapped_rejection_notes (note_key);

CREATE INDEX unmapped_rejection_notes_open_recent
  ON unmapped_rejection_notes (open, last_seen_at DESC);

CREATE TABLE involve_tracking_liveness_runs (
  id text COLLATE "C" PRIMARY KEY,
  kind text COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL,
  total integer NOT NULL,
  completed integer NOT NULL,
  counts jsonb NOT NULL,
  error_code text COLLATE "C",
  started_at timestamptz,
  finished_at timestamptz,
  actor_type text COLLATE "C" NOT NULL,
  actor_id text COLLATE "C" NOT NULL,
  actor_label text NOT NULL,
  country_set jsonb NOT NULL,
  progressed_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT involve_tracking_liveness_runs_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT involve_tracking_liveness_runs_kind_check
    CHECK (kind IN ('catalog_probe', 'relink_scan', 'catalog_sync')),
  CONSTRAINT involve_tracking_liveness_runs_status_check
    CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
  CONSTRAINT involve_tracking_liveness_runs_counts_object
    CHECK (jsonb_typeof(counts) = 'object'),
  CONSTRAINT involve_tracking_liveness_runs_actor_type_check
    CHECK (actor_type IN ('admin', 'system')),
  CONSTRAINT involve_tracking_liveness_runs_country_set_shape
    CHECK (jsonb_typeof(country_set) IN ('string', 'array'))
);

CREATE UNIQUE INDEX involve_tracking_liveness_kind_inflight_unique
  ON involve_tracking_liveness_runs (kind)
  WHERE status IN ('queued', 'running');

CREATE INDEX involve_tracking_liveness_finished_ttl
  ON involve_tracking_liveness_runs (finished_at)
  WHERE finished_at IS NOT NULL;

CREATE TABLE favorite_offers (
  id text COLLATE "C" PRIMARY KEY,
  offer_id text COLLATE "C",
  user_id text COLLATE "C",
  seq bigint GENERATED ALWAYS AS IDENTITY,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT favorite_offers_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT favorite_offers_offer_id_objectid
    CHECK (offer_id IS NULL OR offer_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT favorite_offers_user_id_objectid
    CHECK (user_id IS NULL OR user_id ~ '^[0-9a-f]{24}$')
);

CREATE INDEX favorite_user_offer_v1
  ON favorite_offers (user_id, offer_id);

CREATE TABLE search_boost_rules (
  id text COLLATE "C" PRIMARY KEY,
  offer_id text COLLATE "C" NOT NULL,
  treatment text COLLATE "C" NOT NULL,
  keywords text[] COLLATE "C" NOT NULL,
  weight exact_decimal,
  boost_weight exact_decimal NOT NULL,
  reason text,
  is_active boolean NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT search_boost_rules_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT search_boost_rules_treatment_check
    CHECK (treatment IN ('pinned', 'boost', 'blocked')),
  CONSTRAINT search_boost_rules_weight_non_negative
    CHECK (weight IS NULL OR weight >= 0)
);

CREATE TABLE coupon_activities (
  id text COLLATE "C" PRIMARY KEY,
  coupon_id text COLLATE "C" NOT NULL,
  event_type text COLLATE "C" NOT NULL,
  dedupe_key text COLLATE "C" NOT NULL,
  reference_id text COLLATE "C",
  user_id text COLLATE "C",
  user_email text COLLATE "C",
  recorded_by_admin_id text COLLATE "C",
  recorded_by_admin_email text COLLATE "C",
  occurred_at timestamptz NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT coupon_activities_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT coupon_activities_coupon_id_objectid
    CHECK (coupon_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT coupon_activities_event_type_check
    CHECK (event_type IN ('view', 'copy', 'redemption'))
);

CREATE UNIQUE INDEX uniq_coupon_activity_dedupe_key
  ON coupon_activities (dedupe_key);

CREATE INDEX idx_coupon_activity_coupon_type_occurred
  ON coupon_activities (coupon_id, event_type, occurred_at DESC);

CREATE TABLE support_member_notes (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  text text NOT NULL,
  author_id text COLLATE "C" NOT NULL,
  author_label text NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT support_member_notes_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT support_member_notes_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$')
);

CREATE INDEX support_member_notes_user_created
  ON support_member_notes (user_id, created_at DESC, id DESC);

CREATE TABLE support_saved_replies (
  id text COLLATE "C" PRIMARY KEY,
  title text NOT NULL,
  body text NOT NULL,
  updated_by_admin_id text COLLATE "C" NOT NULL,
  updated_by_label text NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT support_saved_replies_id_objectid CHECK (id ~ '^[0-9a-f]{24}$')
);

CREATE TABLE revenuecat_webhook_inbox (
  id text COLLATE "C" PRIMARY KEY,
  event_id text COLLATE "C" NOT NULL,
  event_type text COLLATE "C" NOT NULL,
  body_sha256 text COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL,
  processing_started_at timestamptz,
  processing_expires_at timestamptz,
  processing_lease_id text COLLATE "C",
  processed_at timestamptz,
  failure_code text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT revenuecat_webhook_inbox_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT revenuecat_webhook_inbox_body_sha256_shape
    CHECK (body_sha256 ~ '^[a-f0-9]{64}$'),
  CONSTRAINT revenuecat_webhook_inbox_status_check CHECK (
    status IN ('received', 'processing', 'processed', 'unmatched', 'failed')
  ),
  CONSTRAINT revenuecat_webhook_inbox_lease_uuid CHECK (
    processing_lease_id IS NULL
    OR processing_lease_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  ),
  CONSTRAINT revenuecat_webhook_inbox_failure_code_len
    CHECK (failure_code IS NULL OR char_length(failure_code) <= 64)
);

CREATE UNIQUE INDEX uniq_revenuecat_webhook_event_id
  ON revenuecat_webhook_inbox (event_id);

-- Non-unique usage index for GoGoPassIndexReadinessPort (#80).
-- squawk-ignore require-concurrent-index-creation -- apply-migration runs every migration in one transaction (CONCURRENTLY cannot run inside a transaction) and gogopass_benefit_redemptions has zero rows pre-cutover
CREATE INDEX IF NOT EXISTS gogopass_monthly_benefit_usage
  ON gogopass_benefit_redemptions (user_id, benefit_key, period_start);
