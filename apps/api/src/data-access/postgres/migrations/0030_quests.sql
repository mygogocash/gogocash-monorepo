-- The quest catalogue (#6418 Part 8a). The same documents as the MongoDB
-- collection `quests` (point/schemas/quest.schema.ts). No port writes this
-- table yet. The eight readers seed rows that omit fields Mongoose marks
-- required, so those columns are nullable and have no default: null is a
-- field that is not stored (0005). Each departure is named in the PR body.
--
-- Names are not qualified: the runner picks the schema through search_path.
--
-- `id` is the document `_id`. Exact-text columns are COLLATE "C" so equality
-- matches bytes, as MongoDB does. `created_at` and `updated_at` are Mongoose
-- `timestamps`. Raw seeds omit them, so they are nullable.
--
-- `__v` is Mongoose's version key. This table has no column for it.
--
-- `tasks`, `rewards` and `banner_assets` stay jsonb. Eight readers take a
-- whole quest or its rewards in one read, and the only element query on main
-- is `countIncompatibleQuests`' `tasks` `$elemMatch`. A child table would
-- push this file past the size guideline. Amounts inside `rewards` are JSON
-- numbers, not `exact_decimal` columns, for that reason.
--
-- `provisional_scoring` is flattened. The queue contract stores a window end
-- that is null apart from one that is missing, so
-- `provisional_scoring_window_end_exclusive_at_is_null` is true only for a
-- stored null. A missing end leaves both the timestamp and the marker null.
-- There is no all-eight CHECK: the same contract stores a scoring object
-- with one field missing, and the entitlement contract stores `{state}`
-- alone. A quest with no scoring leaves every scoring column null.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE quests (
  id text COLLATE "C" NOT NULL,
  revision_of text COLLATE "C",
  revision_number integer,
  revision_source_campaign_revision integer,
  revision_source_config_revision integer,
  revision_reason text,
  revision_created_by text,
  revision_request_key text COLLATE "C",
  revision_payload_hash text COLLATE "C",
  publication_status text COLLATE "C",
  published_at timestamptz,
  published_by text,
  publish_request_key text COLLATE "C",
  publish_payload_hash text COLLATE "C",
  blocked_decisions text[],
  campaign_revision integer,
  config_revision integer,
  reward_model text COLLATE "C",
  quest_type text COLLATE "C",
  description_en text,
  description_th text,
  -- `default: undefined` on the schema, so null and an empty array stay two
  -- states. There is no SQL default.
  hidden_backup_offer_ids text[],
  timezone text COLLATE "C",
  audience_kind text COLLATE "C",
  audience_tier_ids text[],
  reward_caps_max_awards_per_user integer,
  reward_caps_max_referrals_per_user integer,
  task_v2_state_frozen_at timestamptz,
  task_v2_state_frozen_revision integer,
  task_v2_state_frozen_reason text COLLATE "C",
  legacy_payout_reconciliation_status text COLLATE "C",
  legacy_payout_reconciliation_version integer,
  legacy_payout_reconciled_at timestamptz,
  legacy_payout_config_checksum text COLLATE "C",
  legacy_payout_resolution_command_key text COLLATE "C",
  legacy_payout_resolution_plan_checksum text COLLATE "C",
  legacy_payout_resolution_started_at timestamptz,
  -- The tasks reader fences a paid special-point round with
  -- `$exists: false` (tasks.mongo.adapter.ts). A stored null is not due and
  -- is not stamped again. A missing stamp is. The marker is true only for
  -- the stored null. Writers on main set a Date; the contract stores null
  -- as the fail-closed case.
  legacy_special_point_completed_at timestamptz,
  legacy_special_point_completed_at_is_null boolean,
  legacy_rank_payout_completed_at timestamptz,
  media_command_key text COLLATE "C",
  media_attempt_token text COLLATE "C",
  qa_marker text COLLATE "C",
  name text,
  -- Nullable: the dashboard seeds a quest with a missing or null end, and
  -- six reader contracts omit the dates Mongoose marks required.
  start_date timestamptz,
  end_date timestamptz,
  status text COLLATE "C",
  -- Nullable, and no default. Six reader contracts seed a quest without it.
  -- Only the tasks contract sets it. Mongoose's default `false` stays in the API.
  reward_status boolean,
  reward_distribution_mode text COLLATE "C",
  reward_distribution_delay_days integer,
  reward_distribution_scheduled_at timestamptz,
  facebook_post text,
  facebook_page text,
  line text,
  banner_en text,
  banner_th text,
  sub_banner_en text,
  sub_banner_th text,
  sub_banner_right_en text,
  sub_banner_right_th text,
  card_banner_en text,
  card_banner_th text,
  banner_assets jsonb,
  tasks jsonb,
  rewards jsonb,
  provisional_scoring_policy text COLLATE "C",
  provisional_scoring_state text COLLATE "C",
  provisional_scoring_projection_version integer,
  provisional_scoring_window_start_at timestamptz,
  provisional_scoring_window_end_exclusive_at timestamptz,
  provisional_scoring_window_end_exclusive_at_is_null boolean,
  provisional_scoring_arrival_grace_end_at timestamptz,
  provisional_scoring_frozen_at timestamptz,
  provisional_scoring_economics_epoch integer,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT quests_pkey PRIMARY KEY (id),
  CONSTRAINT quests_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quests_revision_of_objectid
    CHECK (revision_of IS NULL OR revision_of ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quests_revision_payload_hash_match
    CHECK (revision_payload_hash IS NULL OR revision_payload_hash ~ '^[a-f0-9]{64}$'),
  CONSTRAINT quests_publish_payload_hash_match
    CHECK (publish_payload_hash IS NULL OR publish_payload_hash ~ '^[a-f0-9]{64}$'),
  CONSTRAINT quests_legacy_payout_config_checksum_match
    CHECK (
      legacy_payout_config_checksum IS NULL
      OR legacy_payout_config_checksum ~ '^[a-f0-9]{64}$'
    ),
  CONSTRAINT quests_legacy_payout_resolution_plan_checksum_match
    CHECK (
      legacy_payout_resolution_plan_checksum IS NULL
      OR legacy_payout_resolution_plan_checksum ~ '^[a-f0-9]{64}$'
    ),
  CONSTRAINT quests_tasks_array
    CHECK (tasks IS NULL OR jsonb_typeof(tasks) = 'array'),
  CONSTRAINT quests_rewards_array
    CHECK (rewards IS NULL OR jsonb_typeof(rewards) = 'array'),
  CONSTRAINT quests_banner_assets_object
    CHECK (banner_assets IS NULL OR jsonb_typeof(banner_assets) = 'object'),
  -- A stored null is the marker alone. A date is the timestamp alone.
  -- `false` is neither, and a date together with the marker is neither.
  CONSTRAINT quests_window_end_null_marker CHECK (
    (
      provisional_scoring_window_end_exclusive_at_is_null IS NULL
      OR provisional_scoring_window_end_exclusive_at_is_null
    )
    AND (
      provisional_scoring_window_end_exclusive_at IS NULL
      OR provisional_scoring_window_end_exclusive_at_is_null IS NULL
    )
  ),
  -- Same shape as the window-end marker. A date is the timestamp alone.
  -- A stored null is the marker alone. `false`, or both set, is neither.
  CONSTRAINT quests_special_point_stamp_null_marker CHECK (
    (
      legacy_special_point_completed_at_is_null IS NULL
      OR legacy_special_point_completed_at_is_null
    )
    AND (
      legacy_special_point_completed_at IS NULL
      OR legacy_special_point_completed_at_is_null IS NULL
    )
  )
);

-- Sparse unique keys. MongoDB indexes a missing field as null and finds two
-- nulls equal, so each key is NULLS NOT DISTINCT and its WHERE is the sparse
-- filter (the field is present). The empty string is present, and collides.
-- The names are the ones Mongoose gives the indexes on quest.schema.ts.

CREATE UNIQUE INDEX revision_request_key_1
  ON quests (revision_request_key) NULLS NOT DISTINCT
  WHERE revision_request_key IS NOT NULL;

CREATE UNIQUE INDEX publish_request_key_1
  ON quests (publish_request_key) NULLS NOT DISTINCT
  WHERE publish_request_key IS NOT NULL;

-- A compound sparse index contains a document when EITHER field is present.
-- Two rows that share `revision_of` and omit `revision_number` collide.
-- Two rows that store neither field are outside the index.
CREATE UNIQUE INDEX revision_of_1_revision_number_1
  ON quests (revision_of, revision_number) NULLS NOT DISTINCT
  WHERE revision_of IS NOT NULL OR revision_number IS NOT NULL;

-- Not unique. The dashboard and the catalogue filter on this order.
CREATE INDEX publication_status_1_start_date_1_end_date_1
  ON quests (publication_status, start_date, end_date);

-- `index: true` on the schema. Not unique: two quests may share a key.
CREATE INDEX media_command_key_1 ON quests (media_command_key);
CREATE INDEX media_attempt_token_1 ON quests (media_attempt_token);
CREATE INDEX qa_marker_1 ON quests (qa_marker);
