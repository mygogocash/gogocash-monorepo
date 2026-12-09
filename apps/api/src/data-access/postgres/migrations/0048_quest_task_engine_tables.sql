-- Quest task engine v2 tables (9 collections under quest-task-engine/schemas/).
-- Exact-text keys use COLLATE "C"; numeric amounts/deltas/rates use exact_decimal.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE quest_account_transitions (
  id text COLLATE "C" PRIMARY KEY,
  transition_id text COLLATE "C" NOT NULL,
  user_id text COLLATE "C" NOT NULL,
  version integer NOT NULL,
  registration_source text COLLATE "C" NOT NULL,
  referrer_id text COLLATE "C",
  occurred_at timestamptz NOT NULL,
  payload_hash text COLLATE "C" NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT quest_account_transitions_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_account_transitions_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_account_transitions_referrer_id_objectid
    CHECK (referrer_id IS NULL OR referrer_id ~ '^[0-9a-f]{24}$')
);

CREATE UNIQUE INDEX uniq_quest_account_transition
  ON quest_account_transitions (user_id, version);

CREATE UNIQUE INDEX uniq_quest_account_transition_id
  ON quest_account_transitions (transition_id);

CREATE INDEX idx_quest_account_transition_occurred_at
  ON quest_account_transitions (occurred_at);

CREATE TABLE quest_task_contributions (
  id text COLLATE "C" PRIMARY KEY,
  quest_id text COLLATE "C" NOT NULL,
  task_key text COLLATE "C" NOT NULL,
  progress_scope_key text COLLATE "C" NOT NULL,
  source_type text COLLATE "C" NOT NULL,
  source_aggregate_id text COLLATE "C" NOT NULL,
  source_transition_version integer NOT NULL,
  source_event_id text COLLATE "C" NOT NULL,
  delta_value exact_decimal NOT NULL,
  original_amount_minor exact_decimal,
  original_currency text COLLATE "C",
  fx_rate_to_thb exact_decimal,
  fx_as_of timestamptz,
  fx_source text COLLATE "C",
  normalized_thb_minor exact_decimal,
  snapshot jsonb NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT quest_task_contributions_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_task_contributions_quest_id_objectid
    CHECK (quest_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_task_contributions_source_version_min
    CHECK (source_transition_version >= 1),
  CONSTRAINT quest_task_contributions_snapshot_object
    CHECK (jsonb_typeof(snapshot) = 'object')
);

CREATE UNIQUE INDEX uniq_quest_contribution_transition
  ON quest_task_contributions (
    quest_id,
    task_key,
    progress_scope_key,
    source_type,
    source_aggregate_id,
    source_transition_version
  );

CREATE TABLE quest_conversion_quarantine (
  id text COLLATE "C" PRIMARY KEY,
  ambiguity_key text COLLATE "C" NOT NULL,
  source text COLLATE "C" NOT NULL,
  provider_account text COLLATE "C" NOT NULL,
  provider_conversion_id text COLLATE "C" NOT NULL,
  reason text COLLATE "C" NOT NULL,
  observed_high_water_version integer NOT NULL,
  payload jsonb NOT NULL,
  authoritative_payload jsonb,
  authoritative_verified_at timestamptz,
  authoritative_source text COLLATE "C",
  status text COLLATE "C" NOT NULL,
  resolved_at timestamptz,
  resolution_transition_id text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT quest_conversion_quarantine_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_conversion_quarantine_hwv_non_negative
    CHECK (observed_high_water_version >= 0),
  CONSTRAINT quest_conversion_quarantine_payload_object
    CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT quest_conversion_quarantine_auth_payload_object
    CHECK (
      authoritative_payload IS NULL
      OR jsonb_typeof(authoritative_payload) = 'object'
    ),
  CONSTRAINT quest_conversion_quarantine_status_check
    CHECK (status IN ('pending', 'resolved', 'dismissed'))
);

CREATE UNIQUE INDEX uniq_quest_conversion_quarantine
  ON quest_conversion_quarantine (ambiguity_key);

CREATE TABLE quest_task_conversion_state (
  id text COLLATE "C" PRIMARY KEY,
  quest_id text COLLATE "C" NOT NULL,
  task_key text COLLATE "C" NOT NULL,
  progress_scope_key text COLLATE "C" NOT NULL,
  conversion_identity text COLLATE "C" NOT NULL,
  high_water_version integer NOT NULL,
  high_water_event_id text COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL,
  active_value exact_decimal NOT NULL,
  active_thb_minor exact_decimal,
  ever_audience_qualified boolean NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT quest_task_conversion_state_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_task_conversion_state_quest_id_objectid
    CHECK (quest_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_task_conversion_state_hwv_non_negative
    CHECK (high_water_version >= 0)
);

CREATE UNIQUE INDEX uniq_quest_conversion_state
  ON quest_task_conversion_state (
    quest_id,
    task_key,
    progress_scope_key,
    conversion_identity
  );

CREATE TABLE quest_conversion_transitions (
  id text COLLATE "C" PRIMARY KEY,
  transition_id text COLLATE "C" NOT NULL,
  source text COLLATE "C" NOT NULL,
  provider_account text COLLATE "C" NOT NULL,
  provider_conversion_id text COLLATE "C" NOT NULL,
  conversion_id text COLLATE "C",
  transition_version integer NOT NULL,
  from_status text COLLATE "C",
  to_status text COLLATE "C" NOT NULL,
  event_type text COLLATE "C" NOT NULL,
  occurred_at timestamptz NOT NULL,
  ordering_key text COLLATE "C" NOT NULL,
  payload_hash text COLLATE "C" NOT NULL,
  previous jsonb,
  "current" jsonb NOT NULL,
  quarantined boolean NOT NULL,
  quarantine_reason text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT quest_conversion_transitions_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_conversion_transitions_conversion_id_objectid
    CHECK (conversion_id IS NULL OR conversion_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_conversion_transitions_version_min
    CHECK (transition_version >= 1),
  CONSTRAINT quest_conversion_transitions_event_type_check CHECK (
    event_type IN (
      'pending',
      'approved',
      'reversed',
      'requalified',
      'correction',
      'ignored',
      'quarantined'
    )
  ),
  CONSTRAINT quest_conversion_transitions_previous_object
    CHECK (previous IS NULL OR jsonb_typeof(previous) = 'object'),
  CONSTRAINT quest_conversion_transitions_current_object
    CHECK (jsonb_typeof("current") = 'object')
);

CREATE UNIQUE INDEX uniq_quest_conversion_transition
  ON quest_conversion_transitions (
    source,
    provider_account,
    provider_conversion_id,
    transition_version
  );

CREATE UNIQUE INDEX uniq_quest_conversion_transition_id
  ON quest_conversion_transitions (transition_id);

CREATE INDEX idx_quest_conversion_transition_purchase_at
  ON quest_conversion_transitions (
    ("current" ->> 'datetime_conversion'),
    quarantined
  );

CREATE TABLE quest_event_ingestions (
  id text COLLATE "C" PRIMARY KEY,
  source_type text COLLATE "C" NOT NULL,
  source_event_id text COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL,
  outcome jsonb,
  error_code text COLLATE "C",
  completed_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT quest_event_ingestions_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_event_ingestions_status_check CHECK (
    status IN (
      'processing',
      'completed',
      'retryable',
      'ignored',
      'quarantined'
    )
  ),
  CONSTRAINT quest_event_ingestions_outcome_object
    CHECK (outcome IS NULL OR jsonb_typeof(outcome) = 'object')
);

CREATE UNIQUE INDEX uniq_quest_event_ingestion
  ON quest_event_ingestions (source_type, source_event_id);

CREATE TABLE quest_outbox (
  id text COLLATE "C" PRIMARY KEY,
  source_type text COLLATE "C" NOT NULL,
  source_event_id text COLLATE "C" NOT NULL,
  aggregate_id text COLLATE "C" NOT NULL,
  event_type text COLLATE "C" NOT NULL,
  transition_version integer NOT NULL,
  occurred_at timestamptz NOT NULL,
  payload jsonb NOT NULL,
  status text COLLATE "C" NOT NULL,
  attempts integer NOT NULL,
  lease_token text COLLATE "C",
  lease_expires_at timestamptz,
  available_at timestamptz,
  completed_at timestamptz,
  last_error text,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT quest_outbox_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_outbox_transition_version_min
    CHECK (transition_version >= 1),
  CONSTRAINT quest_outbox_payload_object CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT quest_outbox_status_check CHECK (
    status IN ('pending', 'leased', 'retryable', 'completed', 'quarantined')
  ),
  CONSTRAINT quest_outbox_attempts_non_negative CHECK (attempts >= 0)
);

CREATE UNIQUE INDEX uniq_quest_outbox_source_event
  ON quest_outbox (source_type, source_event_id);

CREATE INDEX quest_outbox_dispatch
  ON quest_outbox (status, available_at, lease_expires_at, created_at);

-- String business key _id (no 24-hex ObjectId check).
CREATE TABLE quest_source_config_fence (
  id text COLLATE "C" PRIMARY KEY,
  fence_key text COLLATE "C" NOT NULL,
  revision integer NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT quest_source_config_fence_revision_non_negative
    CHECK (revision >= 0)
);

CREATE UNIQUE INDEX uniq_quest_source_config_fence
  ON quest_source_config_fence (fence_key);

CREATE TABLE quest_task_progress (
  id text COLLATE "C" PRIMARY KEY,
  quest_id text COLLATE "C" NOT NULL,
  task_key text COLLATE "C" NOT NULL,
  progress_scope_key text COLLATE "C" NOT NULL,
  beneficiary_user_id text COLLATE "C" NOT NULL,
  referee_user_id text COLLATE "C",
  task_type text COLLATE "C" NOT NULL,
  current_value exact_decimal NOT NULL,
  target_value exact_decimal NOT NULL,
  completed boolean NOT NULL,
  active_award boolean NOT NULL,
  award_epoch integer NOT NULL,
  active_awarded_points exact_decimal NOT NULL,
  active_gogopass_bonus_points exact_decimal NOT NULL,
  cap_reached boolean NOT NULL,
  cap_reason text COLLATE "C",
  config_revision integer NOT NULL,
  completed_at timestamptz,
  compensated_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT quest_task_progress_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_task_progress_quest_id_objectid
    CHECK (quest_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_task_progress_beneficiary_user_id_objectid
    CHECK (beneficiary_user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_task_progress_referee_user_id_objectid
    CHECK (referee_user_id IS NULL OR referee_user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_task_progress_target_value_min CHECK (target_value >= 1),
  CONSTRAINT quest_task_progress_award_epoch_non_negative
    CHECK (award_epoch >= 0),
  CONSTRAINT quest_task_progress_active_awarded_non_negative
    CHECK (active_awarded_points >= 0),
  CONSTRAINT quest_task_progress_active_gogopass_non_negative
    CHECK (active_gogopass_bonus_points >= 0),
  CONSTRAINT quest_task_progress_cap_reason_check CHECK (
    cap_reason IS NULL
    OR cap_reason IN (
      'max_awards_per_user',
      'max_referrals_per_user',
      'max_referrals_per_user_missing'
    )
  ),
  CONSTRAINT quest_task_progress_config_revision_non_negative
    CHECK (config_revision >= 0)
);

CREATE UNIQUE INDEX uniq_quest_task_progress
  ON quest_task_progress (quest_id, task_key, progress_scope_key);

CREATE INDEX quest_progress_customer_read
  ON quest_task_progress (beneficiary_user_id, quest_id);

CREATE INDEX quest_progress_scope_lookup
  ON quest_task_progress (progress_scope_key);
