-- The five quest provisional-score tables (#6418 Part 6a). The same rows as
-- the MongoDB collections of the same names
-- (quest-provisional-score/schemas/*.schema.ts). No port writes them in this
-- Part. The queue, board and engine adapters come later.
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- Rules, the same ones as 0005_core_users.sql, with the departures named
-- below. A Mongoose String is text COLLATE "C" (byte equality, as MongoDB
-- compares strings). A Date is timestamptz. A Boolean is boolean. A Number
-- that is a score, a rate or a delta is exact_decimal (the domain from
-- 0005). A Number that is a count or a small bounded integer is integer. A
-- Number that is a merchant id is bigint, and the projection's merchant-id
-- list is bigint[]. An ObjectId is 24 lowercase hex characters, checked;
-- NULL passes the check, so a column a contract leaves out can still be
-- null. `required: true` is NOT NULL, except where a reader's contract
-- stores the field as missing (0005 says NULL is a field that is not
-- stored). Unique keys keep their MongoDB names, are NULLS NOT DISTINCT,
-- and have no partial filter: none of these nine indexes is sparse.
--
-- Departures from 0005, each because a contract stores the field as missing
-- or keeps a stored null apart from a missing field:
-- - Events. created_at and updated_at are nullable. The engine contract
--   seeds an event with no timestamps (eventDoc).
-- - States. Every column but id and status is nullable. The queue contract
--   seeds states without the Mongoose-required fields, and drops quest_id,
--   conversion_id, user_id, projection_version and score_active one at a
--   time. status is present on every seeded state.
-- - Jobs. Only id, job_key and the two presence markers are NOT NULL. The
--   board contract stores a job without quest_id, status, createdAt and the
--   rest of the required fields; the queue contract drops status, attempts
--   and source_payload_hash.
-- - Leases. Only id and the two presence markers are NOT NULL. The queue
--   contract stores a lease without lease_key and without owner_token. The
--   engine contract stores a lease without expires_at.
-- - Projections. quest_id, user_id, projection_version, score,
--   merchant_bonus_points, projected_at, created_at and updated_at are
--   nullable. The board contract stores a projection without each of those
--   score and key fields. The other score parts and the two high-water
--   strings stay NOT NULL: every seeded projection carries them.
-- - Presence markers. available_at and lease_expires_at on a job, and
--   expires_at and last_completed_at (the gap-scan cursor time) on a lease,
--   are three states: a time, a stored null, and a field that is not there.
--   NULL alone cannot tell the last two apart (0005). Each has a boolean
--   `*_stored` column, NOT NULL, with no default: true means the field is
--   stored, null included; false means it is absent. A time with the flag
--   false is refused. The claim reads available_at with `$exists: false`
--   (queue.mongo.adapter.ts) and the engine reads expires_at the same way.
-- - active_merchant_ids has DEFAULT '{}', the Mongoose default `[]`. The
--   other Mongoose defaults (job status 'pending', attempts 0,
--   source_authoritative false, backoff_attempts 0) are not column
--   defaults: a missing field stays NULL, which is what a raw seed stores.
--   Mongoose would fill them on a model save. That difference is pinned.
-- - immutable: true on every event field and on the job key fields is not a
--   CHECK and not a trigger. PostgreSQL stores an UPDATE. Mongoose refuses
--   one. The schema spec pins the stored update.
-- - Validators that are CHECKs: every `min`, the job status enum, and
--   last_error_code maxlength 160. No prop on these schemas sets trim,
--   match or an empty-string refusal, so none of those is repeated here.
-- - __v, the Mongoose version key, is not stored.
--
-- The board contract stores a projection score as the string '850'.
-- exact_decimal accepts that text as the number 850 (it is a numeric
-- literal). A non-numeric string is refused. The later harness drops the
-- string seed; this file does not special-case it.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE quest_conversion_score_events (
  id text COLLATE "C" PRIMARY KEY,
  event_key text COLLATE "C" NOT NULL,
  quest_id text COLLATE "C" NOT NULL,
  conversion_id text COLLATE "C" NOT NULL,
  canonical_provider_identity text COLLATE "C" NOT NULL,
  user_id text COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL,
  classification text COLLATE "C" NOT NULL,
  reason text COLLATE "C" NOT NULL,
  frozen_score exact_decimal NOT NULL,
  delta exact_decimal NOT NULL,
  epoch integer NOT NULL,
  fx_currency text COLLATE "C" NOT NULL,
  fx_rate_to_thb exact_decimal NOT NULL,
  fx_source text COLLATE "C" NOT NULL,
  fx_as_of timestamptz NOT NULL,
  source_payload_hash text COLLATE "C" NOT NULL,
  score_input_hash text COLLATE "C" NOT NULL,
  score_conversion_at timestamptz NOT NULL,
  observed_at timestamptz NOT NULL,
  projection_version integer NOT NULL,
  event_kind text COLLATE "C",
  replay_generation integer,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT quest_score_events_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_score_events_quest_id_objectid
    CHECK (quest_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_score_events_conversion_id_objectid
    CHECK (conversion_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_score_events_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_score_events_frozen_score_min CHECK (frozen_score >= 0),
  CONSTRAINT quest_score_events_epoch_min CHECK (epoch >= 0),
  CONSTRAINT quest_score_events_fx_rate_min CHECK (fx_rate_to_thb >= 0),
  CONSTRAINT quest_score_events_projection_version_min
    CHECK (projection_version >= 1),
  CONSTRAINT quest_score_events_replay_generation_min
    CHECK (replay_generation IS NULL OR replay_generation >= 1)
);

-- MongoDB `uniq_quest_conversion_score_event`: `{ event_key: 1 }`, unique.
CREATE UNIQUE INDEX uniq_quest_conversion_score_event
  ON quest_conversion_score_events (event_key) NULLS NOT DISTINCT;

-- MongoDB `quest_score_event_user_timeline`:
-- `{ quest_id, projection_version, user_id, observed_at }`. The later event
-- read of one member walks this order. Not unique.
CREATE INDEX quest_score_event_user_timeline
  ON quest_conversion_score_events (
    quest_id, projection_version, user_id, observed_at
  );

CREATE TABLE quest_conversion_score_states (
  id text COLLATE "C" PRIMARY KEY,
  quest_id text COLLATE "C",
  conversion_id text COLLATE "C",
  canonical_provider_identity text COLLATE "C",
  user_id text COLLATE "C",
  projection_version integer,
  status text COLLATE "C" NOT NULL,
  classification text COLLATE "C",
  reason text COLLATE "C",
  score_active boolean,
  frozen_score exact_decimal,
  fx_currency text COLLATE "C",
  fx_rate_to_thb exact_decimal,
  fx_source text COLLATE "C",
  fx_as_of timestamptz,
  epoch integer,
  merchant_id bigint,
  source_payload_hash text COLLATE "C",
  score_input_hash text COLLATE "C",
  score_conversion_at timestamptz,
  last_observed_at timestamptz,
  source_transition_version integer,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT quest_score_states_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_score_states_quest_id_objectid
    CHECK (quest_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_score_states_conversion_id_objectid
    CHECK (conversion_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_score_states_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_score_states_projection_version_min
    CHECK (projection_version IS NULL OR projection_version >= 1),
  CONSTRAINT quest_score_states_frozen_score_min
    CHECK (frozen_score IS NULL OR frozen_score >= 0),
  CONSTRAINT quest_score_states_fx_rate_min
    CHECK (fx_rate_to_thb IS NULL OR fx_rate_to_thb >= 0),
  CONSTRAINT quest_score_states_epoch_min
    CHECK (epoch IS NULL OR epoch >= 0),
  CONSTRAINT quest_score_states_source_transition_version_min
    CHECK (
      source_transition_version IS NULL OR source_transition_version >= 1
    )
);

-- MongoDB `uniq_quest_conversion_score_state`:
-- `{ quest_id, projection_version, conversion_id }`, unique. A missing key
-- column is NULL, and two NULLs meet, as they do on the MongoDB index.
CREATE UNIQUE INDEX uniq_quest_conversion_score_state
  ON quest_conversion_score_states (quest_id, projection_version, conversion_id)
  NULLS NOT DISTINCT;

-- MongoDB `quest_score_state_active_user`:
-- `{ quest_id, projection_version, user_id, score_active }`. The prize check
-- reads the active rows of one member at one version. Not unique.
CREATE INDEX quest_score_state_active_user
  ON quest_conversion_score_states (
    quest_id, projection_version, user_id, score_active
  );

CREATE TABLE quest_provisional_score_jobs (
  id text COLLATE "C" PRIMARY KEY,
  job_key text COLLATE "C" NOT NULL,
  quest_id text COLLATE "C",
  conversion_id text COLLATE "C",
  source_payload_hash text COLLATE "C",
  observed_at timestamptz,
  source_authoritative boolean,
  source_transition_version integer,
  status text COLLATE "C",
  attempts integer,
  lease_token text COLLATE "C",
  lease_expires_at timestamptz,
  -- See the file header. false is a field that is not stored.
  lease_expires_at_stored boolean NOT NULL,
  available_at timestamptz,
  available_at_stored boolean NOT NULL,
  completed_at timestamptz,
  last_error_code text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT quest_score_jobs_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_score_jobs_quest_id_objectid
    CHECK (quest_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_score_jobs_conversion_id_objectid
    CHECK (conversion_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_score_jobs_status CHECK (
    status IS NULL OR status IN (
      'pending',
      'leased',
      'retryable',
      'completed',
      'quarantined',
      'superseded'
    )
  ),
  CONSTRAINT quest_score_jobs_attempts_min
    CHECK (attempts IS NULL OR attempts >= 0),
  CONSTRAINT quest_score_jobs_source_transition_version_min
    CHECK (
      source_transition_version IS NULL OR source_transition_version >= 1
    ),
  CONSTRAINT quest_score_jobs_last_error_code_len
    CHECK (last_error_code IS NULL OR char_length(last_error_code) <= 160),
  CONSTRAINT quest_score_jobs_lease_expires_at_marker
    CHECK (lease_expires_at IS NULL OR lease_expires_at_stored),
  CONSTRAINT quest_score_jobs_available_at_marker
    CHECK (available_at IS NULL OR available_at_stored)
);

-- MongoDB `uniq_quest_provisional_score_job`: `{ job_key: 1 }`, unique.
CREATE UNIQUE INDEX uniq_quest_provisional_score_job
  ON quest_provisional_score_jobs (job_key) NULLS NOT DISTINCT;

-- MongoDB `quest_provisional_score_job_dispatch`:
-- `{ status, available_at, lease_expires_at, createdAt }`. The claim walks
-- due jobs in created_at order. Not unique. The presence markers are not
-- in the MongoDB index; the later reader names them in the predicate.
CREATE INDEX quest_provisional_score_job_dispatch
  ON quest_provisional_score_jobs (
    status, available_at, lease_expires_at, created_at
  );

CREATE TABLE quest_provisional_score_leases (
  id text COLLATE "C" PRIMARY KEY,
  lease_key text COLLATE "C",
  owner_token text COLLATE "C",
  expires_at timestamptz,
  expires_at_stored boolean NOT NULL,
  last_completed_at timestamptz,
  -- The gap-scan cursor time. The same three states as expires_at.
  last_completed_at_stored boolean NOT NULL,
  point_scan_completed_at timestamptz,
  last_completed_id text COLLATE "C",
  reconciliation_cursor_id text COLLATE "C",
  reconciliation_high_water_id text COLLATE "C",
  last_reconciliation_at timestamptz,
  backoff_until timestamptz,
  backoff_attempts integer,
  last_error_code text COLLATE "C",
  fenced_writes integer,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT quest_score_leases_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_score_leases_last_completed_id_objectid
    CHECK (last_completed_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_score_leases_reconciliation_cursor_id_objectid
    CHECK (reconciliation_cursor_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_score_leases_reconciliation_high_water_id_objectid
    CHECK (reconciliation_high_water_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_score_leases_expires_at_marker
    CHECK (expires_at IS NULL OR expires_at_stored),
  CONSTRAINT quest_score_leases_last_completed_at_marker
    CHECK (last_completed_at IS NULL OR last_completed_at_stored),
  CONSTRAINT quest_score_leases_backoff_attempts_min
    CHECK (backoff_attempts IS NULL OR backoff_attempts >= 0),
  CONSTRAINT quest_score_leases_fenced_writes_min
    CHECK (fenced_writes IS NULL OR fenced_writes >= 0),
  CONSTRAINT quest_score_leases_last_error_code_len
    CHECK (last_error_code IS NULL OR char_length(last_error_code) <= 160)
);

-- MongoDB `uniq_quest_provisional_score_lease`: `{ lease_key: 1 }`, unique.
-- A missing key and a null key are the same key (NULLS NOT DISTINCT).
CREATE UNIQUE INDEX uniq_quest_provisional_score_lease
  ON quest_provisional_score_leases (lease_key) NULLS NOT DISTINCT;

CREATE TABLE quest_user_score_projections (
  id text COLLATE "C" PRIMARY KEY,
  quest_id text COLLATE "C",
  user_id text COLLATE "C",
  projection_version integer,
  conversion_points exact_decimal NOT NULL,
  merchant_bonus_points exact_decimal,
  threshold_bonus_points exact_decimal NOT NULL,
  referral_points exact_decimal NOT NULL,
  social_points exact_decimal NOT NULL,
  score exact_decimal,
  -- Mongoose default `[]`. Omitting the column stores an empty array.
  active_merchant_ids bigint[] NOT NULL DEFAULT '{}',
  source_high_water text COLLATE "C" NOT NULL,
  point_source_high_water text COLLATE "C" NOT NULL,
  projected_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT quest_score_projections_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_score_projections_quest_id_objectid
    CHECK (quest_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_score_projections_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_score_projections_projection_version_min
    CHECK (projection_version IS NULL OR projection_version >= 1),
  CONSTRAINT quest_score_projections_conversion_points_min
    CHECK (conversion_points >= 0),
  CONSTRAINT quest_score_projections_merchant_bonus_points_min
    CHECK (merchant_bonus_points IS NULL OR merchant_bonus_points >= 0),
  CONSTRAINT quest_score_projections_threshold_bonus_points_min
    CHECK (threshold_bonus_points >= 0),
  CONSTRAINT quest_score_projections_referral_points_min
    CHECK (referral_points >= 0),
  CONSTRAINT quest_score_projections_social_points_min
    CHECK (social_points >= 0),
  CONSTRAINT quest_score_projections_score_min
    CHECK (score IS NULL OR score >= 0)
);

-- MongoDB `uniq_quest_user_score_projection`:
-- `{ quest_id, projection_version, user_id }`, unique.
CREATE UNIQUE INDEX uniq_quest_user_score_projection
  ON quest_user_score_projections (quest_id, projection_version, user_id)
  NULLS NOT DISTINCT;

-- MongoDB `quest_user_score_rank`:
-- `{ quest_id, projection_version, score: -1, user_id }`. The board sorts
-- by score descending, then the member. Not unique.
CREATE INDEX quest_user_score_rank
  ON quest_user_score_projections (
    quest_id, projection_version, score DESC, user_id
  );
