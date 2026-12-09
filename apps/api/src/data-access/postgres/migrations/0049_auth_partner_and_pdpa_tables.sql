-- Auth, Partner, and PDPA tables absent from 0001..0042.
-- Excludes data_export_claims (created by Batch 1 in
-- 0045_user_identity_and_erasure_tables.sql).

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE email_otp_verifications (
  id text COLLATE "C" PRIMARY KEY,
  email text COLLATE "C" NOT NULL,
  otp_hash text COLLATE "C" NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL,
  failed_total integer NOT NULL,
  locked_until timestamptz,
  verified boolean NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT email_otp_verifications_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT email_otp_verifications_attempts_non_negative
    CHECK (attempts >= 0),
  CONSTRAINT email_otp_verifications_failed_total_non_negative
    CHECK (failed_total >= 0)
);

CREATE UNIQUE INDEX uniq_email_otp_email
  ON email_otp_verifications (email);

CREATE INDEX ttl_email_otp_expires_at
  ON email_otp_verifications (expires_at);

CREATE TABLE mobile_auth_handoffs (
  id text COLLATE "C" PRIMARY KEY,
  code_hash text COLLATE "C" NOT NULL,
  state_hash text COLLATE "C" NOT NULL,
  code_challenge text COLLATE "C" NOT NULL,
  user_id text COLLATE "C" NOT NULL,
  session jsonb NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT mobile_auth_handoffs_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT mobile_auth_handoffs_session_object
    CHECK (jsonb_typeof(session) = 'object')
);

CREATE UNIQUE INDEX uniq_mobile_auth_handoff_code_hash
  ON mobile_auth_handoffs (code_hash);

CREATE INDEX idx_mobile_auth_handoff_state_hash
  ON mobile_auth_handoffs (state_hash);

CREATE INDEX ttl_mobile_auth_handoff_created_at
  ON mobile_auth_handoffs (created_at);

CREATE TABLE reauth_proofs (
  id text COLLATE "C" PRIMARY KEY,
  proof_hash text COLLATE "C" NOT NULL,
  user_id text COLLATE "C" NOT NULL,
  purpose text COLLATE "C" NOT NULL,
  method text COLLATE "C" NOT NULL,
  subject_hash text COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT reauth_proofs_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT reauth_proofs_user_id_objectid CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT reauth_proofs_purpose_check CHECK (
    purpose IN (
      'phone_change',
      'email_change',
      'phone_add',
      'social_link',
      'email_password_link',
      'line_link',
      'telegram_link',
      'minipay_link',
      'payout_wallet'
    )
  ),
  CONSTRAINT reauth_proofs_method_check CHECK (
    method IN (
      'phone_code',
      'email_code',
      'password',
      'google',
      'facebook',
      'telegram',
      'line',
      'minipay'
    )
  ),
  CONSTRAINT reauth_proofs_status_check CHECK (status IN ('issued', 'consumed'))
);

CREATE UNIQUE INDEX uniq_reauth_proof_hash
  ON reauth_proofs (proof_hash);

CREATE INDEX ttl_reauth_proof_expires_at
  ON reauth_proofs (expires_at);

CREATE TABLE siwe_nonces (
  id text COLLATE "C" PRIMARY KEY,
  nonce text COLLATE "C" NOT NULL,
  address text COLLATE "C" NOT NULL,
  user_id text COLLATE "C",
  purpose text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT siwe_nonces_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT siwe_nonces_user_id_objectid
    CHECK (user_id IS NULL OR user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT siwe_nonces_purpose_check CHECK (
    purpose IS NULL
    OR purpose IN (
      'phone_add',
      'social_link',
      'email_password_link',
      'line_link',
      'telegram_link',
      'minipay_link',
      'payout_wallet'
    )
  )
);

CREATE UNIQUE INDEX uniq_siwe_nonce
  ON siwe_nonces (nonce);

CREATE INDEX idx_siwe_nonce_address
  ON siwe_nonces (address);

CREATE INDEX ttl_siwe_nonce_created_at
  ON siwe_nonces (created_at);

CREATE TABLE telegram_auth_replays (
  id text COLLATE "C" PRIMARY KEY,
  signature_digest text COLLATE "C" NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT telegram_auth_replays_id_objectid CHECK (id ~ '^[0-9a-f]{24}$')
);

CREATE UNIQUE INDEX uniq_telegram_auth_replay_digest
  ON telegram_auth_replays (signature_digest);

CREATE INDEX ttl_telegram_auth_replay
  ON telegram_auth_replays (expires_at);

CREATE TABLE partner_apps (
  id text COLLATE "C" PRIMARY KEY,
  partner_key text COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL,
  display_name text NOT NULL,
  identity jsonb NOT NULL,
  auth_mode text COLLATE "C" NOT NULL,
  actions jsonb NOT NULL,
  chain_config jsonb,
  ingest_limits jsonb NOT NULL,
  deeplink_key text COLLATE "C" NOT NULL,
  daily_point_cap exact_decimal,
  config_revision integer NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT partner_apps_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT partner_apps_status_check
    CHECK (status IN ('draft', 'sandbox', 'live', 'suspended')),
  CONSTRAINT partner_apps_identity_object
    CHECK (jsonb_typeof(identity) = 'object'),
  CONSTRAINT partner_apps_actions_array CHECK (jsonb_typeof(actions) = 'array'),
  CONSTRAINT partner_apps_chain_config_object
    CHECK (chain_config IS NULL OR jsonb_typeof(chain_config) = 'object'),
  CONSTRAINT partner_apps_ingest_limits_object
    CHECK (jsonb_typeof(ingest_limits) = 'object'),
  CONSTRAINT partner_apps_daily_point_cap_non_negative
    CHECK (daily_point_cap IS NULL OR daily_point_cap >= 0),
  CONSTRAINT partner_apps_config_revision_non_negative
    CHECK (config_revision >= 0)
);

CREATE UNIQUE INDEX uniq_partner_app_key
  ON partner_apps (partner_key);

CREATE INDEX idx_partner_app_status_key
  ON partner_apps (status, partner_key);

CREATE TABLE partner_chain_claims (
  id text COLLATE "C" PRIMARY KEY,
  partner_key text COLLATE "C" NOT NULL,
  chain_id integer NOT NULL,
  tx_hash text COLLATE "C" NOT NULL,
  log_index integer NOT NULL,
  event_id text COLLATE "C" NOT NULL,
  token_address text COLLATE "C" NOT NULL,
  recipient text COLLATE "C" NOT NULL,
  amount_minor text COLLATE "C" NOT NULL,
  confirmations integer NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT partner_chain_claims_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT partner_chain_claims_chain_id_non_negative CHECK (chain_id >= 0),
  CONSTRAINT partner_chain_claims_log_index_non_negative
    CHECK (log_index >= 0),
  CONSTRAINT partner_chain_claims_confirmations_non_negative
    CHECK (confirmations >= 0)
);

CREATE UNIQUE INDEX uniq_partner_chain_claim
  ON partner_chain_claims (chain_id, tx_hash, log_index);

CREATE INDEX partner_chain_claim_partner_recent
  ON partner_chain_claims (partner_key, created_at DESC);

CREATE TABLE partner_credentials (
  id text COLLATE "C" PRIMARY KEY,
  partner_key text COLLATE "C" NOT NULL,
  credential_id text COLLATE "C" NOT NULL,
  env text COLLATE "C" NOT NULL,
  secret_hash text COLLATE "C" NOT NULL,
  secret_salt text COLLATE "C" NOT NULL,
  hmac_secret_encrypted text COLLATE "C",
  status text COLLATE "C" NOT NULL,
  last_used_at timestamptz,
  created_at timestamptz,
  CONSTRAINT partner_credentials_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT partner_credentials_env_check CHECK (env IN ('sandbox', 'live')),
  CONSTRAINT partner_credentials_status_check
    CHECK (status IN ('active', 'revoked'))
);

CREATE UNIQUE INDEX uniq_partner_credential_id
  ON partner_credentials (credential_id);

CREATE INDEX idx_partner_credential_rotation
  ON partner_credentials (partner_key, env, status);

CREATE TABLE partner_circuit_breaker_events (
  id text COLLATE "C" PRIMARY KEY,
  partner_key text COLLATE "C" NOT NULL,
  action_key text COLLATE "C",
  reason text COLLATE "C" NOT NULL,
  day_utc text COLLATE "C",
  attempted_points exact_decimal NOT NULL,
  cap_points exact_decimal,
  detail text,
  created_at timestamptz,
  CONSTRAINT partner_circuit_breaker_events_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT partner_circuit_breaker_events_reason_check CHECK (
    reason IN (
      'kill_switch',
      'daily_point_cap_exhausted',
      'daily_event_cap_exhausted'
    )
  ),
  CONSTRAINT partner_circuit_breaker_events_attempted_non_negative
    CHECK (attempted_points >= 0),
  CONSTRAINT partner_circuit_breaker_events_cap_non_negative
    CHECK (cap_points IS NULL OR cap_points >= 0)
);

CREATE INDEX idx_partner_cb_partner_created
  ON partner_circuit_breaker_events (partner_key, created_at DESC);

CREATE INDEX idx_partner_cb_daily_cap
  ON partner_circuit_breaker_events (partner_key, action_key, day_utc);

CREATE TABLE partner_event_receipts (
  id text COLLATE "C" PRIMARY KEY,
  partner_key text COLLATE "C" NOT NULL,
  credential_env text COLLATE "C" NOT NULL,
  event_id text COLLATE "C" NOT NULL,
  action_key text COLLATE "C" NOT NULL,
  outcome text COLLATE "C" NOT NULL,
  quarantine_reason text COLLATE "C",
  rejection_code text COLLATE "C",
  rejection_message text,
  user_id text COLLATE "C",
  identity_provider text COLLATE "C",
  external_user_id text COLLATE "C",
  occurred_at timestamptz,
  amount_minor exact_decimal,
  tx_hash text COLLATE "C",
  log_index integer,
  chain_id integer,
  config_revision integer NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT partner_event_receipts_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT partner_event_receipts_env_check
    CHECK (credential_env IN ('sandbox', 'live')),
  CONSTRAINT partner_event_receipts_outcome_check CHECK (
    outcome IN ('accepted', 'duplicate', 'quarantined', 'rejected')
  ),
  CONSTRAINT partner_event_receipts_quarantine_reason_check CHECK (
    quarantine_reason IS NULL
    OR quarantine_reason IN (
      'PARTNER_IDENTITY_UNLINKED',
      'RATE_LIMITED_PER_USER',
      'SETTLEMENT_HELD',
      'PARTNER_KILL_SWITCH_TRIPPED',
      'PARTNER_DAILY_CAP_EXHAUSTED'
    )
  ),
  CONSTRAINT partner_event_receipts_rejection_code_check CHECK (
    rejection_code IS NULL
    OR rejection_code IN (
      'INVALID_PAYLOAD',
      'UNKNOWN_ACTION',
      'ACTION_DISABLED',
      'PARTNER_STATUS_BLOCKED',
      'IDENTITY_MISSING',
      'REPLAY_WINDOW_EXCEEDED',
      'AMOUNT_FORBIDDEN_FOR_CHAIN_RECEIPT',
      'AMOUNT_REQUIRED',
      'CHAIN_PROVENANCE_MISSING',
      'CHAIN_VERIFICATION_FAILED'
    )
  ),
  CONSTRAINT partner_event_receipts_user_id_objectid
    CHECK (user_id IS NULL OR user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT partner_event_receipts_config_revision_non_negative
    CHECK (config_revision >= 0)
);

CREATE UNIQUE INDEX uniq_partner_event
  ON partner_event_receipts (partner_key, event_id);

CREATE INDEX partner_event_identity_scan
  ON partner_event_receipts (identity_provider, external_user_id, outcome);

CREATE INDEX partner_event_partner_env_recent
  ON partner_event_receipts (partner_key, credential_env, created_at DESC);

CREATE TABLE data_export_requests (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  requested_at timestamptz NOT NULL,
  delivery text COLLATE "C",
  status text COLLATE "C" NOT NULL,
  size_bytes bigint,
  may_have_been_delivered boolean,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT data_export_requests_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT data_export_requests_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT data_export_requests_delivery_check
    CHECK (delivery IS NULL OR delivery IN ('attachment', 'link')),
  CONSTRAINT data_export_requests_status_check
    CHECK (status IN ('sent', 'failed'))
);

CREATE INDEX idx_data_export_request_user_requested
  ON data_export_requests (user_id, requested_at DESC);

CREATE TABLE pdpa_consents (
  id text COLLATE "C" PRIMARY KEY,
  consent_id text COLLATE "C" NOT NULL,
  user_id text COLLATE "C",
  method text COLLATE "C" NOT NULL,
  purposes jsonb NOT NULL,
  locale text COLLATE "C",
  policy_version integer,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT pdpa_consents_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT pdpa_consents_user_id_objectid
    CHECK (user_id IS NULL OR user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT pdpa_consents_purposes_array CHECK (jsonb_typeof(purposes) = 'array')
);

CREATE INDEX idx_pdpa_consent_id_created
  ON pdpa_consents (consent_id, created_at DESC);

CREATE INDEX idx_pdpa_consent_user_method_created
  ON pdpa_consents (user_id, method, created_at DESC);
