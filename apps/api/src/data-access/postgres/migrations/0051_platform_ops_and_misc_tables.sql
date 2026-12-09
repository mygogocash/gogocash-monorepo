-- Platform, ops, config, and compliance tables absent from 0001..0042:
-- analytics, email, fx, media, common (scheduler_locks), market-availability,
-- member-sign-in, auth-provider-availability, saved, ads, play-integrity,
-- problem-report, tasks.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE analytics_outbox (
  id text COLLATE "C" PRIMARY KEY,
  source_type text COLLATE "C" NOT NULL,
  source_event_id text COLLATE "C" NOT NULL,
  event_name text COLLATE "C" NOT NULL,
  distinct_id text COLLATE "C" NOT NULL,
  payload jsonb NOT NULL,
  occurred_at timestamptz NOT NULL,
  status text COLLATE "C" NOT NULL,
  attempts integer NOT NULL,
  lease_token text COLLATE "C",
  lease_expires_at timestamptz,
  available_at timestamptz NOT NULL,
  completed_at timestamptz,
  last_error text,
  delivered_at timestamptz,
  error_class text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT analytics_outbox_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT analytics_outbox_payload_object
    CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT analytics_outbox_status_check CHECK (
    status IN ('pending', 'leased', 'retryable', 'completed', 'quarantined')
  ),
  CONSTRAINT analytics_outbox_attempts_non_negative CHECK (attempts >= 0)
);

CREATE UNIQUE INDEX uniq_analytics_outbox_source_event
  ON analytics_outbox (source_type, source_event_id);

CREATE INDEX analytics_outbox_dispatch
  ON analytics_outbox (status, available_at, lease_expires_at, created_at);

CREATE INDEX analytics_outbox_retention
  ON analytics_outbox (status, delivered_at);

CREATE TABLE posthog_person_deletions (
  id text COLLATE "C" PRIMARY KEY,
  distinct_id text COLLATE "C" NOT NULL,
  user_id_hash text COLLATE "C",
  status text COLLATE "C" NOT NULL,
  attempts integer NOT NULL,
  available_at timestamptz NOT NULL,
  lease_token text COLLATE "C",
  lease_expires_at timestamptz,
  completed_at timestamptz,
  last_error text,
  vendor_job_id text COLLATE "C",
  vendor_person_uuids text[] COLLATE "C",
  vendor_person_requested_at timestamptz,
  vendor_requests_sent integer,
  vendor_answers_read integer,
  vendor_receipt jsonb,
  error_count integer NOT NULL,
  verified_at timestamptz,
  verification text COLLATE "C",
  requested_at timestamptz NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT posthog_person_deletions_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT posthog_person_deletions_status_check CHECK (
    status IN ('pending', 'leased', 'completed', 'failed', 'suppressed')
  ),
  CONSTRAINT posthog_person_deletions_attempts_non_negative CHECK (attempts >= 0),
  CONSTRAINT posthog_person_deletions_requests_sent_non_negative
    CHECK (vendor_requests_sent IS NULL OR vendor_requests_sent >= 0),
  CONSTRAINT posthog_person_deletions_answers_read_non_negative
    CHECK (vendor_answers_read IS NULL OR vendor_answers_read >= 0),
  CONSTRAINT posthog_person_deletions_vendor_receipt_object
    CHECK (vendor_receipt IS NULL OR jsonb_typeof(vendor_receipt) = 'object'),
  CONSTRAINT posthog_person_deletions_error_count_non_negative
    CHECK (error_count >= 0),
  CONSTRAINT posthog_person_deletions_verification_check CHECK (
    verification IS NULL
    OR verification IN (
      'provider_completed',
      'no_person_found',
      'person_absent_events_unverified'
    )
  )
);

CREATE UNIQUE INDEX uniq_posthog_person_deletion_distinct_id
  ON posthog_person_deletions (distinct_id);

CREATE INDEX posthog_person_deletion_dispatch
  ON posthog_person_deletions (status, available_at, lease_expires_at);

CREATE TABLE resend_webhook_events (
  id text COLLATE "C" PRIMARY KEY,
  webhook_id text COLLATE "C" NOT NULL,
  event_type text COLLATE "C" NOT NULL,
  provider_message_id text COLLATE "C",
  occurred_at timestamptz NOT NULL,
  outcome text COLLATE "C" NOT NULL,
  tag_event text COLLATE "C",
  tag_category text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT resend_webhook_events_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT resend_webhook_events_outcome_check
    CHECK (outcome IN ('notification', 'ops_alert', 'unmatched'))
);

CREATE UNIQUE INDEX uniq_resend_webhook_event_id
  ON resend_webhook_events (webhook_id);

CREATE INDEX ttl_resend_webhook_event_created_at
  ON resend_webhook_events (created_at);

-- String ISO base currency _id (no 24-hex ObjectId check).
CREATE TABLE fx_rate_snapshots (
  id text COLLATE "C" PRIMARY KEY,
  rates jsonb NOT NULL,
  fetched_at timestamptz NOT NULL,
  source text COLLATE "C" NOT NULL,
  bot_day text COLLATE "C",
  bot_day_is_null boolean,
  CONSTRAINT fx_rate_snapshots_rates_object
    CHECK (jsonb_typeof(rates) = 'object'),
  CONSTRAINT fx_rate_snapshots_bot_day_null CHECK (
    bot_day_is_null IS NULL OR (bot_day_is_null AND bot_day IS NULL)
  )
);

-- String business key _id (no 24-hex ObjectId check).
CREATE TABLE fx_source_health (
  id text COLLATE "C" PRIMARY KEY,
  failing_since timestamptz NOT NULL,
  last_failed_at timestamptz NOT NULL,
  refused_pairs text[] COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz
);

CREATE TABLE media_original_archive (
  id text COLLATE "C" PRIMARY KEY,
  object_key text COLLATE "C" NOT NULL,
  served_url text NOT NULL,
  folder text COLLATE "C" NOT NULL,
  drive_file_id text COLLATE "C" NOT NULL,
  drive_url text NOT NULL,
  content_type text COLLATE "C",
  sha256 text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT media_original_archive_id_objectid CHECK (id ~ '^[0-9a-f]{24}$')
);

CREATE UNIQUE INDEX uniq_media_original_archive_object_key
  ON media_original_archive (object_key);

-- String lock key _id (no 24-hex ObjectId check).
CREATE TABLE scheduler_locks (
  id text COLLATE "C" PRIMARY KEY,
  owner_token text COLLATE "C" NOT NULL,
  counter integer NOT NULL,
  expires_at timestamptz NOT NULL,
  incarnation text COLLATE "C",
  fenced_writes integer,
  CONSTRAINT scheduler_locks_counter_min CHECK (counter >= 1),
  CONSTRAINT scheduler_locks_fenced_writes_non_negative
    CHECK (fenced_writes IS NULL OR fenced_writes >= 0)
);

CREATE TABLE market_availability (
  id text COLLATE "C" PRIMARY KEY,
  market text COLLATE "C" NOT NULL,
  launched boolean,
  withdrawals_enabled boolean,
  hold_reason text,
  updated_at timestamptz NOT NULL,
  updated_by text COLLATE "C" NOT NULL,
  CONSTRAINT market_availability_id_objectid CHECK (id ~ '^[0-9a-f]{24}$')
);

CREATE UNIQUE INDEX uniq_market
  ON market_availability (market);

CREATE TABLE member_sign_in_events (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  at timestamptz NOT NULL,
  action text COLLATE "C" NOT NULL,
  auth_method text COLLATE "C" NOT NULL,
  ip text COLLATE "C" NOT NULL,
  ip_trusted boolean NOT NULL,
  platform text COLLATE "C",
  app_version text COLLATE "C",
  user_agent text,
  expires_at timestamptz NOT NULL,
  CONSTRAINT member_sign_in_events_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT member_sign_in_events_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$')
);

CREATE INDEX member_sign_in_user_at
  ON member_sign_in_events (user_id, at DESC);

CREATE INDEX ttl_member_sign_in_event
  ON member_sign_in_events (expires_at);

CREATE TABLE auth_provider_availability (
  id text COLLATE "C" PRIMARY KEY,
  platform text COLLATE "C" NOT NULL,
  provider text COLLATE "C" NOT NULL,
  market text COLLATE "C",
  enabled boolean NOT NULL,
  updated_at timestamptz NOT NULL,
  updated_by text COLLATE "C" NOT NULL,
  CONSTRAINT auth_provider_availability_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$')
);

CREATE UNIQUE INDEX uniq_platform_provider_market
  ON auth_provider_availability (platform, provider, market)
  NULLS NOT DISTINCT;

CREATE TABLE saved_items (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  kind text COLLATE "C" NOT NULL,
  ref text COLLATE "C" NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT saved_items_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT saved_items_user_id_objectid CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT saved_items_kind_check CHECK (kind IN ('shop', 'product'))
);

CREATE UNIQUE INDEX uniq_saved_item_user_kind_ref_v1
  ON saved_items (user_id, kind, ref);

CREATE INDEX saved_item_user_kind_created_v1
  ON saved_items (user_id, kind, created_at DESC);

CREATE TABLE rewarded_ad_permits (
  id text COLLATE "C" PRIMARY KEY,
  permit_id text COLLATE "C" NOT NULL,
  user_id text COLLATE "C" NOT NULL,
  placement_id text COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL,
  day_key text COLLATE "C" NOT NULL,
  expires_at timestamptz NOT NULL,
  ssv_transaction_id text COLLATE "C",
  point_idempotency_key text COLLATE "C",
  grant_source text COLLATE "C",
  grant_key text COLLATE "C",
  reward_points exact_decimal,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT rewarded_ad_permits_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT rewarded_ad_permits_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT rewarded_ad_permits_status_check
    CHECK (status IN ('issued', 'consumed', 'expired'))
);

CREATE UNIQUE INDEX uniq_rewarded_ad_permit_id
  ON rewarded_ad_permits (permit_id);

CREATE UNIQUE INDEX uniq_rewarded_ad_issued_permit_per_user
  ON rewarded_ad_permits (user_id)
  WHERE status = 'issued';

CREATE UNIQUE INDEX uniq_rewarded_ad_ssv_transaction_id
  ON rewarded_ad_permits (ssv_transaction_id)
  WHERE ssv_transaction_id IS NOT NULL AND ssv_transaction_id <> '';

CREATE INDEX idx_rewarded_ad_permits_user_day_status
  ON rewarded_ad_permits (user_id, day_key, status);

CREATE UNIQUE INDEX uniq_rewarded_ad_consumed_grant
  ON rewarded_ad_permits (grant_key)
  WHERE status = 'consumed' AND grant_key IS NOT NULL AND grant_key <> '';

CREATE TABLE play_integrity_challenges (
  id text COLLATE "C" PRIMARY KEY,
  nonce_hash text COLLATE "C" NOT NULL,
  user_id text COLLATE "C" NOT NULL,
  action text COLLATE "C" NOT NULL,
  idempotency_key text COLLATE "C",
  status text COLLATE "C" NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT play_integrity_challenges_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT play_integrity_challenges_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT play_integrity_challenges_status_check
    CHECK (status IN ('issued', 'consumed'))
);

CREATE UNIQUE INDEX uniq_play_integrity_challenge_nonce_hash
  ON play_integrity_challenges (nonce_hash);

CREATE INDEX ttl_play_integrity_challenge_expires_at
  ON play_integrity_challenges (expires_at);

CREATE INDEX play_integrity_challenge_user
  ON play_integrity_challenges (user_id);

CREATE TABLE play_integrity_verdicts (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  action text COLLATE "C" NOT NULL,
  idempotency_key text COLLATE "C",
  mode text COLLATE "C" NOT NULL,
  outcome text COLLATE "C" NOT NULL,
  blocked boolean NOT NULL,
  reasons text[] COLLATE "C" NOT NULL,
  risk_signals text[] COLLATE "C" NOT NULL,
  remediation text COLLATE "C",
  client_error_code integer,
  decode_ms integer,
  signals jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT play_integrity_verdicts_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT play_integrity_verdicts_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT play_integrity_verdicts_mode_check
    CHECK (mode IN ('shadow', 'enforce', 'require')),
  CONSTRAINT play_integrity_verdicts_outcome_check
    CHECK (outcome IN ('pass', 'fail', 'missing', 'outage')),
  CONSTRAINT play_integrity_verdicts_signals_object
    CHECK (jsonb_typeof(signals) = 'object')
);

CREATE INDEX ttl_play_integrity_verdict_expires_at
  ON play_integrity_verdicts (expires_at);

CREATE INDEX play_integrity_verdict_user_created
  ON play_integrity_verdicts (user_id, created_at DESC);

CREATE TABLE problem_report_records (
  id text COLLATE "C" PRIMARY KEY,
  admin_id text COLLATE "C" NOT NULL,
  route text COLLATE "C" NOT NULL,
  error_code text COLLATE "C",
  request_id text COLLATE "C",
  created_at timestamptz,
  CONSTRAINT problem_report_records_id_objectid CHECK (id ~ '^[0-9a-f]{24}$')
);

-- String singleton _id 'singleton' (no 24-hex ObjectId check).
CREATE TABLE problem_report_settings (
  id text COLLATE "C" PRIMARY KEY,
  email text COLLATE "C",
  updated_by text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz
);

CREATE TABLE legacy_reward_manifests (
  id text COLLATE "C" PRIMARY KEY,
  manifest_key text COLLATE "C" NOT NULL,
  quest_id text COLLATE "C" NOT NULL,
  reward_type text COLLATE "C" NOT NULL,
  reconciliation_version integer NOT NULL,
  status text COLLATE "C" NOT NULL,
  recipients jsonb NOT NULL,
  manifest_hash text COLLATE "C" NOT NULL,
  quest_config_checksum text COLLATE "C" NOT NULL,
  completed_at timestamptz,
  reviewed_by text COLLATE "C",
  review_reference text COLLATE "C",
  resolution_evidence_checksum text COLLATE "C",
  no_recipient_reason text,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT legacy_reward_manifests_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT legacy_reward_manifests_quest_id_objectid
    CHECK (quest_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT legacy_reward_manifests_reward_type_check
    CHECK (reward_type IN ('rank', 'special-next-round')),
  CONSTRAINT legacy_reward_manifests_reconciliation_version_min
    CHECK (reconciliation_version >= 1),
  CONSTRAINT legacy_reward_manifests_status_check
    CHECK (status IN ('ready', 'completed', 'quarantined')),
  CONSTRAINT legacy_reward_manifests_recipients_array
    CHECK (jsonb_typeof(recipients) = 'array'),
  CONSTRAINT legacy_reward_manifests_config_checksum_shape
    CHECK (quest_config_checksum ~ '^[a-f0-9]{64}$')
);

CREATE UNIQUE INDEX uniq_legacy_reward_manifest_key
  ON legacy_reward_manifests (manifest_key);

CREATE UNIQUE INDEX uniq_legacy_reward_manifest_quest_type
  ON legacy_reward_manifests (quest_id, reward_type);

CREATE TABLE legacy_reward_resolution_commands (
  id text COLLATE "C" PRIMARY KEY,
  command_key text COLLATE "C" NOT NULL,
  quest_id text COLLATE "C" NOT NULL,
  reconciliation_version integer NOT NULL,
  status text COLLATE "C" NOT NULL,
  plan_checksum text COLLATE "C" NOT NULL,
  quest_snapshot_checksum text COLLATE "C" NOT NULL,
  quest_config_checksum text COLLATE "C" NOT NULL,
  evidence_checksum text COLLATE "C" NOT NULL,
  expected_manifest_hashes text[] COLLATE "C" NOT NULL,
  completed_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT legacy_reward_resolution_commands_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT legacy_reward_resolution_commands_quest_id_objectid
    CHECK (quest_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT legacy_reward_resolution_commands_version_min
    CHECK (reconciliation_version >= 1),
  CONSTRAINT legacy_reward_resolution_commands_status_check
    CHECK (status IN ('preparing', 'complete'))
);

CREATE UNIQUE INDEX uniq_legacy_reward_resolution_command
  ON legacy_reward_resolution_commands (command_key);

-- String Bangkok calendar day _id 'YYYY-MM-DD' (no 24-hex ObjectId check).
CREATE TABLE tracking_tap_drop_counts (
  id text COLLATE "C" PRIMARY KEY,
  count bigint NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT tracking_tap_drop_counts_count_non_negative CHECK (count >= 0)
);
