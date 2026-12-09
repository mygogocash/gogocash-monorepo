-- Batch 4 admin, point, withdraw, and spend tables (#318, #325, #336, #354):
-- - admin_money_operation_previews, admin_money_operations, missingorders
-- - referralpayouts, quest_media_cleanup, quest_media_write_commands, admin_point_grants
-- - withdraw_payout_identifier_rejections, partner_reread_health, user_contact_otps
-- - spend_bank_connections, spend_import_jobs
--
-- Exact-text keys use COLLATE "C"; numeric/money amounts use exact_decimal.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE admin_money_operation_previews (
  id text COLLATE "C" PRIMARY KEY,
  token text COLLATE "C" NOT NULL,
  kind text COLLATE "C" NOT NULL,
  actor_id text COLLATE "C" NOT NULL,
  params_key text COLLATE "C" NOT NULL,
  state_hash text COLLATE "C" NOT NULL,
  summary jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  version integer,
  extra jsonb,
  CONSTRAINT admin_money_operation_previews_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT admin_money_operation_previews_kind_check CHECK (
    kind IN (
      'held_conversion',
      'mycashback.adjudicate',
      'involve.refresh',
      'partner.refresh',
      'conversion.claim_attach',
      'involve.reread_ids'
    )
  ),
  CONSTRAINT admin_money_operation_previews_summary_object
    CHECK (jsonb_typeof(summary) = 'object'),
  CONSTRAINT admin_money_operation_previews_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX uniq_admin_money_operation_preview_token
  ON admin_money_operation_previews (token);

CREATE INDEX ttl_expires_at_admin_money_operation_previews
  ON admin_money_operation_previews (expires_at);

CREATE TABLE admin_money_operations (
  id text COLLATE "C" PRIMARY KEY,
  idempotency_key text COLLATE "C" NOT NULL,
  operation text COLLATE "C" NOT NULL,
  lock_key text COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL,
  actor_id text COLLATE "C" NOT NULL,
  actor_label text COLLATE "C" NOT NULL,
  reason text NOT NULL,
  params_key text COLLATE "C" NOT NULL,
  preview_token text COLLATE "C" NOT NULL,
  before jsonb,
  after jsonb,
  result jsonb,
  progress jsonb,
  error text,
  late_outcome jsonb,
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  version integer,
  extra jsonb,
  CONSTRAINT admin_money_operations_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT admin_money_operations_operation_check CHECK (
    operation IN (
      'held_conversion.release',
      'held_conversion.keep',
      'mycashback.adjudicate',
      'involve.refresh',
      'partner.refresh',
      'conversion.claim_attach',
      'involve.reread_ids'
    )
  ),
  CONSTRAINT admin_money_operations_status_check CHECK (
    status IN ('running', 'completed', 'refused', 'failed', 'abandoned')
  ),
  CONSTRAINT admin_money_operations_before_object
    CHECK (before IS NULL OR jsonb_typeof(before) = 'object'),
  CONSTRAINT admin_money_operations_after_object
    CHECK (after IS NULL OR jsonb_typeof(after) = 'object'),
  CONSTRAINT admin_money_operations_result_object
    CHECK (result IS NULL OR jsonb_typeof(result) = 'object'),
  CONSTRAINT admin_money_operations_progress_array
    CHECK (progress IS NULL OR jsonb_typeof(progress) = 'array'),
  CONSTRAINT admin_money_operations_late_outcome_object
    CHECK (late_outcome IS NULL OR jsonb_typeof(late_outcome) = 'object'),
  CONSTRAINT admin_money_operations_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX uniq_admin_money_operation_idempotency_key
  ON admin_money_operations (idempotency_key);

CREATE UNIQUE INDEX uniq_running_lock_key
  ON admin_money_operations (lock_key)
  WHERE status = 'running';

CREATE INDEX idx_admin_money_operation_op_started
  ON admin_money_operations (operation, started_at DESC);

CREATE TABLE missingorders (
  id text COLLATE "C" PRIMARY KEY,
  id_kind text COLLATE "C",
  id_raw jsonb,
  user_id text COLLATE "C",
  user_id_kind text COLLATE "C",
  user_id_raw jsonb,
  offer_id text COLLATE "C",
  offer_id_kind text COLLATE "C",
  offer_id_raw jsonb,
  offer_name text COLLATE "C",
  order_id text COLLATE "C",
  status text COLLATE "C",
  amount exact_decimal,
  amount_raw jsonb,
  currency text COLLATE "C",
  rejection_reason text,
  rejection_reason_type text COLLATE "C",
  conversion_ids text[] COLLATE "C",
  remarks text,
  purchase_date timestamptz,
  purchase_date_kind text COLLATE "C",
  purchase_date_raw jsonb,
  resolved_at timestamptz,
  created_at timestamptz,
  created_at_kind text COLLATE "C",
  created_at_raw jsonb,
  updated_at timestamptz,
  version integer,
  extra jsonb,
  CONSTRAINT missingorders_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE INDEX idx_missingorders_user_id
  ON missingorders (user_id);

CREATE TABLE referralpayouts (
  id text COLLATE "C" PRIMARY KEY,
  referrer_id text COLLATE "C" NOT NULL,
  referee_id text COLLATE "C" NOT NULL,
  source_conversion_id bigint NOT NULL,
  source_payout_key text COLLATE "C" NOT NULL,
  source_amount exact_decimal NOT NULL,
  source_net_cashback exact_decimal,
  percent exact_decimal NOT NULL,
  bonus_amount exact_decimal NOT NULL,
  idempotency_key text COLLATE "C" NOT NULL,
  voided_at timestamptz,
  paid_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  version integer,
  extra jsonb,
  CONSTRAINT referralpayouts_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT referralpayouts_referrer_id_objectid
    CHECK (referrer_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT referralpayouts_referee_id_objectid
    CHECK (referee_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT referralpayouts_source_amount_min CHECK (source_amount >= 0),
  CONSTRAINT referralpayouts_source_net_cashback_min
    CHECK (source_net_cashback IS NULL OR source_net_cashback >= 0),
  CONSTRAINT referralpayouts_percent_range CHECK (percent >= 0 AND percent <= 100),
  CONSTRAINT referralpayouts_bonus_amount_min CHECK (bonus_amount >= 0),
  CONSTRAINT referralpayouts_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX uniq_referral_payout_idempotency_key
  ON referralpayouts (idempotency_key);

CREATE INDEX idx_referralpayouts_referrer_id
  ON referralpayouts (referrer_id);

CREATE INDEX idx_referralpayouts_referee_id
  ON referralpayouts (referee_id);

CREATE INDEX referral_payout_created_at_desc
  ON referralpayouts (created_at DESC);

CREATE TABLE quest_media_cleanup (
  id text COLLATE "C" PRIMARY KEY,
  quest_id text COLLATE "C" NOT NULL,
  cleanup_key text COLLATE "C" NOT NULL,
  payload_hash text COLLATE "C" NOT NULL,
  replacement_revision integer NOT NULL,
  reason text COLLATE "C" NOT NULL,
  asset jsonb NOT NULL,
  status text COLLATE "C" NOT NULL,
  attempts integer NOT NULL,
  worker_token text COLLATE "C",
  lease_expires_at timestamptz,
  last_error text,
  deleted_at timestamptz,
  delete_confirm_after timestamptz,
  initial_delete_completed_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  version integer,
  extra jsonb,
  CONSTRAINT quest_media_cleanup_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_media_cleanup_quest_id_objectid
    CHECK (quest_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_media_cleanup_replacement_revision_min
    CHECK (replacement_revision >= 0),
  CONSTRAINT quest_media_cleanup_reason_check CHECK (
    reason IN ('precommit-failure', 'replaced-after-commit', 'qa-acceptance')
  ),
  CONSTRAINT quest_media_cleanup_asset_object
    CHECK (jsonb_typeof(asset) = 'object'),
  CONSTRAINT quest_media_cleanup_status_check
    CHECK (status IN ('pending', 'deleted')),
  CONSTRAINT quest_media_cleanup_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX cleanup_key_1_asset_object_key_1
  ON quest_media_cleanup (cleanup_key, (asset ->> 'object_key'));

CREATE INDEX idx_quest_media_cleanup_quest_id
  ON quest_media_cleanup (quest_id);

CREATE INDEX idx_quest_media_cleanup_worker_token
  ON quest_media_cleanup (worker_token);

CREATE INDEX idx_quest_media_cleanup_lease_expires_at
  ON quest_media_cleanup (lease_expires_at);

CREATE INDEX idx_quest_media_cleanup_delete_confirm_after
  ON quest_media_cleanup (delete_confirm_after);

CREATE TABLE quest_media_write_commands (
  id text COLLATE "C" PRIMARY KEY,
  request_key text COLLATE "C" NOT NULL,
  payload_hash text COLLATE "C" NOT NULL,
  quest_id text COLLATE "C" NOT NULL,
  expected_revision integer NOT NULL,
  expected_config_revision integer,
  economic_change boolean,
  task_v2_economic_change boolean,
  status text COLLATE "C" NOT NULL,
  attempt_token text COLLATE "C" NOT NULL,
  lease_expires_at timestamptz,
  attempts integer NOT NULL,
  planned_assets jsonb NOT NULL,
  superseded_assets jsonb NOT NULL,
  committed_revision integer,
  replacement_cleanup_completed_at timestamptz,
  qa_marker text COLLATE "C",
  qa_cleanup_nonce_hash text COLLATE "C",
  qa_cleanup_objects_deleted_at timestamptz,
  last_error text,
  created_at timestamptz,
  updated_at timestamptz,
  version integer,
  extra jsonb,
  CONSTRAINT quest_media_write_commands_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_media_write_commands_quest_id_objectid
    CHECK (quest_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT quest_media_write_commands_expected_revision_min
    CHECK (expected_revision >= 0),
  CONSTRAINT quest_media_write_commands_expected_config_revision_min
    CHECK (expected_config_revision IS NULL OR expected_config_revision >= 0),
  CONSTRAINT quest_media_write_commands_status_check CHECK (
    status IN ('uploading', 'committing', 'compensating', 'committed', 'failed')
  ),
  CONSTRAINT quest_media_write_commands_attempts_min CHECK (attempts >= 1),
  CONSTRAINT quest_media_write_commands_planned_assets_array
    CHECK (jsonb_typeof(planned_assets) = 'array'),
  CONSTRAINT quest_media_write_commands_superseded_assets_array
    CHECK (jsonb_typeof(superseded_assets) = 'array'),
  CONSTRAINT quest_media_write_commands_committed_revision_min
    CHECK (committed_revision IS NULL OR committed_revision >= 1),
  CONSTRAINT quest_media_write_commands_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX request_key_1
  ON quest_media_write_commands (request_key);

CREATE INDEX idx_quest_media_write_commands_quest_id
  ON quest_media_write_commands (quest_id);

CREATE INDEX idx_quest_media_write_commands_status
  ON quest_media_write_commands (status);

CREATE INDEX idx_quest_media_write_commands_attempt_token
  ON quest_media_write_commands (attempt_token);

CREATE INDEX idx_quest_media_write_commands_lease_expires_at
  ON quest_media_write_commands (lease_expires_at);

CREATE INDEX idx_quest_media_write_commands_cleanup_completed_at
  ON quest_media_write_commands (replacement_cleanup_completed_at);

CREATE TABLE admin_point_grants (
  id text COLLATE "C" PRIMARY KEY,
  status text COLLATE "C" NOT NULL,
  "when" text COLLATE "C" NOT NULL,
  give_at timestamptz,
  user_id text COLLATE "C" NOT NULL,
  point_name text COLLATE "C" NOT NULL,
  points integer NOT NULL,
  action text COLLATE "C" NOT NULL,
  idempotency_key text COLLATE "C" NOT NULL,
  asked_by text COLLATE "C" NOT NULL,
  asked_by_name text COLLATE "C" NOT NULL,
  approved_by text COLLATE "C",
  approved_by_name text COLLATE "C",
  approved_at timestamptz,
  cancelled_by text COLLATE "C",
  cancelled_by_name text COLLATE "C",
  cancelled_at timestamptz,
  cancel_reason text,
  failure_reason text COLLATE "C",
  ledger_point_id text COLLATE "C",
  lease_token text COLLATE "C",
  lease_expires_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  extra jsonb,
  CONSTRAINT admin_point_grants_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT admin_point_grants_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT admin_point_grants_status_check CHECK (
    status IN ('scheduled', 'waiting_approval', 'given', 'could_not_give', 'cancelled')
  ),
  CONSTRAINT admin_point_grants_when_check CHECK ("when" IN ('later', 'approval')),
  CONSTRAINT admin_point_grants_points_min CHECK (points >= 1),
  CONSTRAINT admin_point_grants_failure_reason_check CHECK (
    failure_reason IS NULL
    OR failure_reason IN (
      'account_closed',
      'account_disabled',
      'account_merged',
      'member_missing',
      'wallet_frozen',
      'missed_time',
      'own_account'
    )
  ),
  CONSTRAINT admin_point_grants_ledger_point_id_objectid
    CHECK (ledger_point_id IS NULL OR ledger_point_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT admin_point_grants_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX uniq_admin_point_grant_command_key
  ON admin_point_grants (idempotency_key);

CREATE UNIQUE INDEX uniq_admin_point_grant_ledger
  ON admin_point_grants (ledger_point_id)
  WHERE status = 'given';

CREATE INDEX admin_point_grant_due
  ON admin_point_grants (status, give_at, id)
  WHERE status = 'scheduled';

CREATE INDEX admin_point_grant_list
  ON admin_point_grants (created_at DESC, id DESC);

CREATE INDEX admin_point_grant_expiry
  ON admin_point_grants (created_at ASC, id ASC)
  WHERE status = 'waiting_approval';

CREATE TABLE withdraw_payout_identifier_rejections (
  id text COLLATE "C" PRIMARY KEY,
  day text COLLATE "C" NOT NULL,
  dto text COLLATE "C" NOT NULL,
  field text COLLATE "C" NOT NULL,
  reason text COLLATE "C" NOT NULL,
  count integer NOT NULL,
  updated_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  extra jsonb,
  CONSTRAINT withdraw_payout_identifier_rejections_count_min CHECK (count >= 0),
  CONSTRAINT withdraw_payout_identifier_rejections_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE INDEX idx_withdraw_payout_id_rejections_expires_at
  ON withdraw_payout_identifier_rejections (expires_at);

CREATE INDEX idx_withdraw_payout_id_rejections_day_field_reason
  ON withdraw_payout_identifier_rejections (day, field, reason);

CREATE TABLE partner_reread_health (
  id text COLLATE "C" PRIMARY KEY,
  consecutive_failures integer NOT NULL,
  consecutive_zero_row_runs integer NOT NULL,
  first_zero_row_at timestamptz,
  last_outcome text COLLATE "C",
  last_reason text,
  dropped_no_currency integer NOT NULL,
  failed_orders jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  version integer,
  extra jsonb,
  CONSTRAINT partner_reread_health_outcome_check CHECK (
    last_outcome IS NULL OR last_outcome IN ('ok', 'failed', 'skipped')
  ),
  CONSTRAINT partner_reread_health_failed_orders_array
    CHECK (failed_orders IS NULL OR jsonb_typeof(failed_orders) = 'array'),
  CONSTRAINT partner_reread_health_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE TABLE user_contact_otps (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  channel text COLLATE "C" NOT NULL,
  target text COLLATE "C" NOT NULL,
  otp_hash text COLLATE "C" NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL,
  verified boolean NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  version integer,
  extra jsonb,
  CONSTRAINT user_contact_otps_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT user_contact_otps_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT user_contact_otps_channel_check
    CHECK (channel IN ('email', 'mobile')),
  CONSTRAINT user_contact_otps_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX uniq_user_contact_otp_target
  ON user_contact_otps (user_id, channel, target);

CREATE INDEX idx_user_contact_otps_expires_at
  ON user_contact_otps (expires_at);

CREATE TABLE spend_bank_connections (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  saltedge_customer_id text COLLATE "C" NOT NULL,
  connection_id text COLLATE "C",
  provider_code text COLLATE "C",
  status text COLLATE "C" NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  extra jsonb,
  CONSTRAINT spend_bank_connections_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT spend_bank_connections_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT spend_bank_connections_status_check
    CHECK (status IN ('pending', 'active', 'failed')),
  CONSTRAINT spend_bank_connections_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX uniq_spend_bank_connections_saltedge_customer_id
  ON spend_bank_connections (saltedge_customer_id);

CREATE INDEX idx_spend_bank_connections_user_id
  ON spend_bank_connections (user_id);

CREATE TABLE spend_import_jobs (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  mapper text COLLATE "C",
  import_hash text COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL,
  error_code text COLLATE "C",
  parsed_sum_minor exact_decimal NOT NULL,
  file_sum_minor exact_decimal NOT NULL,
  row_ok integer NOT NULL,
  row_reject integer NOT NULL,
  started_at timestamptz,
  attempts integer NOT NULL,
  finished_at timestamptz,
  payload bytea,
  filename text COLLATE "C" NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  extra jsonb,
  CONSTRAINT spend_import_jobs_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT spend_import_jobs_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT spend_import_jobs_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE UNIQUE INDEX spend_import_user_inflight_unique
  ON spend_import_jobs (user_id)
  WHERE status IN ('queued', 'running');

CREATE UNIQUE INDEX uniq_spend_import_jobs_user_hash
  ON spend_import_jobs (user_id, import_hash);
