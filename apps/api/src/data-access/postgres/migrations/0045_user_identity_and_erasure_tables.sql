-- User identity links, MyCashback claim OTPs, quest task engagement, PDPA
-- export claim fence, and notification/push erasure targets (Wave 2 DDL Batch 1).

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE user_identities (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  provider text COLLATE "C" NOT NULL,
  external_user_id text COLLATE "C" NOT NULL,
  released boolean NOT NULL,
  verified_by text COLLATE "C",
  metadata jsonb,
  linked_at timestamptz,
  released_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT user_identities_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT user_identities_user_id_objectid CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT user_identities_metadata_object
    CHECK (metadata IS NULL OR jsonb_typeof(metadata) = 'object')
);

CREATE UNIQUE INDEX uniq_user_identity
  ON user_identities (provider, external_user_id)
  WHERE released = false;
CREATE INDEX user_identity_user_id ON user_identities (user_id);

CREATE TABLE mycashback_claim_otps (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  channel text COLLATE "C" NOT NULL,
  target text COLLATE "C" NOT NULL,
  delivery_email text COLLATE "C",
  otp_hash text COLLATE "C" NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL,
  verified boolean NOT NULL,
  linked_mycashback_ids text[] COLLATE "C" NOT NULL,
  conflicted_mycashback_ids text[] COLLATE "C" NOT NULL,
  verified_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT mycashback_claim_otps_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT mycashback_claim_otps_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT mycashback_claim_otps_channel_check
    CHECK (channel IN ('email', 'phone')),
  CONSTRAINT mycashback_claim_otps_attempts_min CHECK (attempts >= 0)
);

CREATE INDEX mycashback_claim_otps_user_id_idx
  ON mycashback_claim_otps (user_id);
CREATE UNIQUE INDEX uniq_mycashback_claim_target
  ON mycashback_claim_otps (user_id, channel, target);
CREATE UNIQUE INDEX uniq_live_mycashback_claim_contact
  ON mycashback_claim_otps (channel, target)
  WHERE verified = false AND otp_hash <> 'consumed';

CREATE TABLE quest_task_activities (
  id text COLLATE "C" PRIMARY KEY,
  quest_id text COLLATE "C" NOT NULL,
  task_key text COLLATE "C" NOT NULL,
  event_type text COLLATE "C" NOT NULL,
  actor_key text COLLATE "C" NOT NULL,
  actor_kind text COLLATE "C" NOT NULL,
  day_bucket text COLLATE "C" NOT NULL,
  dedupe_key text COLLATE "C" NOT NULL,
  occurrences integer NOT NULL,
  last_occurred_at timestamptz NOT NULL,
  task_type text COLLATE "C",
  surface text COLLATE "C",
  config_revision integer,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT quest_task_activities_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_task_activities_quest_id_objectid
    CHECK (quest_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_task_activities_event_type_check
    CHECK (event_type IN ('view', 'click')),
  CONSTRAINT quest_task_activities_actor_kind_check
    CHECK (actor_kind IN ('user', 'anonymous')),
  CONSTRAINT quest_task_activities_occurrences_min CHECK (occurrences >= 1),
  CONSTRAINT quest_task_activities_surface_check
    CHECK (
      surface IS NULL
      OR surface IN ('quest_tasks', 'quest_tasks_desktop')
    ),
  CONSTRAINT quest_task_activities_config_revision_min
    CHECK (config_revision IS NULL OR config_revision >= 0)
);

CREATE UNIQUE INDEX quest_task_activities_dedupe_key_idx
  ON quest_task_activities (dedupe_key);
CREATE INDEX quest_task_activities_quest_id_idx
  ON quest_task_activities (quest_id);
CREATE INDEX quest_task_activities_task_timeline_idx
  ON quest_task_activities (quest_id, event_type, task_key, occurred_at DESC);
CREATE INDEX quest_task_activities_actor_timeline_idx
  ON quest_task_activities (quest_id, event_type, occurred_at DESC, actor_key);

-- MongoDB `data-export-claim` (string fence _id keys, no 24-hex ObjectId constraint).
CREATE TABLE data_export_claims (
  id text COLLATE "C" PRIMARY KEY,
  claimed_at timestamptz NOT NULL,
  token text COLLATE "C" NOT NULL
);

CREATE TABLE notification_deliveries (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  event_key text COLLATE "C" NOT NULL,
  channel text COLLATE "C" NOT NULL,
  idempotency_key text COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL,
  skip_reason text COLLATE "C",
  undeliverable_reason text COLLATE "C",
  provider_message_id text COLLATE "C",
  sent_at timestamptz,
  provider_error_kind text COLLATE "C",
  vars jsonb,
  provider_outcome jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT notification_deliveries_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT notification_deliveries_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT notification_deliveries_status_check
    CHECK (status IN ('claimed', 'sent', 'failed', 'skipped')),
  CONSTRAINT notification_deliveries_skip_reason_check
    CHECK (skip_reason IS NULL OR skip_reason IN ('undeliverable'))
);

CREATE UNIQUE INDEX uniq_notification_delivery_idempotency_key
  ON notification_deliveries (idempotency_key)
  WHERE idempotency_key <> '';
CREATE INDEX notification_deliveries_user_created_idx
  ON notification_deliveries (user_id, created_at DESC);
CREATE INDEX notification_deliveries_user_channel_created_idx
  ON notification_deliveries (user_id, channel, created_at DESC);

CREATE TABLE push_devices (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  transport text COLLATE "C" NOT NULL,
  token text COLLATE "C" NOT NULL,
  subscription jsonb,
  platform text COLLATE "C" NOT NULL,
  locale text COLLATE "C" NOT NULL,
  last_seen_at timestamptz NOT NULL,
  endpoint_refused_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT push_devices_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT push_devices_user_id_objectid CHECK (user_id ~ '^[0-9a-f]{24}$')
);

CREATE INDEX push_devices_user_id_idx ON push_devices (user_id);
CREATE UNIQUE INDEX uniq_push_device_token
  ON push_devices (token)
  WHERE token <> '';

CREATE TABLE notification_preferences (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  email_enabled boolean NOT NULL,
  line_enabled boolean NOT NULL,
  push_enabled boolean NOT NULL,
  marketing_in_app_enabled boolean,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT notification_preferences_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT notification_preferences_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$')
);

CREATE UNIQUE INDEX uniq_notification_preference_user
  ON notification_preferences (user_id);

CREATE TABLE push_outbox (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  device_id text COLLATE "C" NOT NULL,
  transport text COLLATE "C" NOT NULL,
  idempotency_key text COLLATE "C" NOT NULL,
  payload jsonb NOT NULL,
  locale text COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL,
  attempts integer NOT NULL,
  lease_token text COLLATE "C",
  lease_expires_at timestamptz,
  available_at timestamptz NOT NULL,
  completed_at timestamptz,
  error_class text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT push_outbox_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT push_outbox_user_id_objectid CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT push_outbox_device_id_objectid CHECK (device_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT push_outbox_attempts_min CHECK (attempts >= 0)
);

CREATE UNIQUE INDEX uniq_push_outbox_idempotency_key
  ON push_outbox (idempotency_key);
CREATE INDEX push_outbox_dispatch
  ON push_outbox (status, available_at, lease_expires_at, created_at);
CREATE INDEX push_outbox_retention ON push_outbox (status, completed_at);
