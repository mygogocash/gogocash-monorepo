-- Policy, category-integrity, and policy-media lifecycle tables plus the two
-- offer category lookup indexes (Wave 2 DDL Batch 1).

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE policies (
  id text COLLATE "C" PRIMARY KEY,
  category_id text COLLATE "C" NOT NULL,
  banner jsonb,
  terms jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT policies_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT policies_category_id_objectid CHECK (category_id ~ '^[0-9a-f]{24}$')
);

CREATE UNIQUE INDEX policies_category_id_1 ON policies (category_id);

CREATE TABLE policy_category_sources (
  id text COLLATE "C" PRIMARY KEY,
  category_id text COLLATE "C" NOT NULL,
  source text COLLATE "C" NOT NULL,
  source_key text COLLATE "C" NOT NULL,
  request_key text COLLATE "C" NOT NULL,
  active boolean NOT NULL,
  tombstoned boolean NOT NULL,
  revision integer NOT NULL,
  retired_at timestamptz,
  purged_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT policy_category_sources_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT policy_category_sources_category_id_objectid
    CHECK (category_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT policy_category_sources_source_check
    CHECK (source IN ('policy-admin', 'involve', 'legacy')),
  CONSTRAINT policy_category_sources_revision_min CHECK (revision >= 1)
);

CREATE UNIQUE INDEX policy_category_source_identity_v2
  ON policy_category_sources (source, source_key);
CREATE INDEX policy_category_source_category_id_v2
  ON policy_category_sources (category_id);
CREATE INDEX policy_category_sources_tombstoned_idx
  ON policy_category_sources (tombstoned);

CREATE TABLE policy_integrity_states (
  id text COLLATE "C" PRIMARY KEY,
  key text COLLATE "C" NOT NULL,
  migration_version integer NOT NULL,
  status text COLLATE "C" NOT NULL,
  applied_at timestamptz,
  migration_attempt_token text COLLATE "C",
  migration_lease_expires_at timestamptz,
  counts jsonb,
  quarantine jsonb,
  last_error text,
  write_epoch integer NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT policy_integrity_states_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT policy_integrity_states_migration_version_min
    CHECK (migration_version >= 1),
  CONSTRAINT policy_integrity_states_status_check
    CHECK (status IN ('applying', 'ready', 'failed')),
  CONSTRAINT policy_integrity_states_write_epoch_min CHECK (write_epoch >= 0)
);

CREATE UNIQUE INDEX policy_integrity_state_key_v2
  ON policy_integrity_states (key);
CREATE INDEX policy_integrity_states_status_idx
  ON policy_integrity_states (status);
CREATE INDEX policy_integrity_states_attempt_idx
  ON policy_integrity_states (migration_attempt_token);
CREATE INDEX policy_integrity_states_lease_idx
  ON policy_integrity_states (migration_lease_expires_at);

CREATE TABLE policy_lifecycle_commands (
  id text COLLATE "C" PRIMARY KEY,
  request_key text COLLATE "C" NOT NULL,
  payload_hash text COLLATE "C" NOT NULL,
  category_id text COLLATE "C" NOT NULL,
  operation text COLLATE "C",
  status text COLLATE "C" NOT NULL,
  attempt_token text COLLATE "C" NOT NULL,
  compensation_token text COLLATE "C",
  compensation_claimed_at timestamptz,
  lease_expires_at timestamptz,
  attempts integer NOT NULL,
  upload_state text COLLATE "C",
  planned_asset jsonb,
  response jsonb,
  last_error text,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT policy_lifecycle_commands_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT policy_lifecycle_commands_category_id_objectid
    CHECK (category_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT policy_lifecycle_commands_operation_check
    CHECK (
      operation IS NULL
      OR operation IN ('aggregate-save', 'delete-content', 'retire', 'purge')
    ),
  CONSTRAINT policy_lifecycle_commands_status_check
    CHECK (status IN ('processing', 'compensating', 'committed', 'failed')),
  CONSTRAINT policy_lifecycle_commands_attempts_min CHECK (attempts >= 0),
  CONSTRAINT policy_lifecycle_commands_upload_state_check
    CHECK (upload_state IS NULL OR upload_state IN ('planned', 'confirmed'))
);

CREATE UNIQUE INDEX policy_lifecycle_commands_request_key_1
  ON policy_lifecycle_commands (request_key);
CREATE INDEX policy_lifecycle_commands_category_id_idx
  ON policy_lifecycle_commands (category_id);
CREATE INDEX policy_lifecycle_commands_status_idx
  ON policy_lifecycle_commands (status);
CREATE INDEX policy_lifecycle_commands_attempt_idx
  ON policy_lifecycle_commands (attempt_token);
CREATE INDEX policy_lifecycle_commands_comp_token_idx
  ON policy_lifecycle_commands (compensation_token);
CREATE INDEX policy_lifecycle_commands_lease_idx
  ON policy_lifecycle_commands (lease_expires_at);

CREATE TABLE policy_media_asset_registry (
  id text COLLATE "C" PRIMARY KEY,
  url_hash text COLLATE "C" NOT NULL,
  url text COLLATE "C" NOT NULL,
  state text COLLATE "C" NOT NULL,
  revision integer NOT NULL,
  provider text COLLATE "C" NOT NULL,
  ownership text COLLATE "C" NOT NULL,
  owner_key text COLLATE "C" NOT NULL,
  owner_attempt_token text COLLATE "C" NOT NULL,
  bucket text COLLATE "C" NOT NULL,
  object_key text COLLATE "C" NOT NULL,
  content_sha256 text COLLATE "C" NOT NULL,
  original_name text NOT NULL,
  content_type text COLLATE "C",
  delete_token text COLLATE "C",
  delete_lease_expires_at timestamptz,
  deleting_at timestamptz,
  deleted_at timestamptz,
  last_failure_at timestamptz,
  last_error text,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT policy_media_asset_registry_id_objectid
    CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT policy_media_asset_registry_state_check
    CHECK (state IN ('active', 'deleting', 'deleted')),
  CONSTRAINT policy_media_asset_registry_revision_min CHECK (revision >= 1),
  CONSTRAINT policy_media_asset_registry_provider_check
    CHECK (provider = 'r2'),
  CONSTRAINT policy_media_asset_registry_ownership_check
    CHECK (ownership = 'command-owned')
);

CREATE UNIQUE INDEX policy_media_asset_registry_url_hash_v1
  ON policy_media_asset_registry (url_hash);
CREATE INDEX policy_media_asset_registry_state_lease_v1
  ON policy_media_asset_registry (state, delete_lease_expires_at);

CREATE TABLE policy_media_cleanup (
  id text COLLATE "C" PRIMARY KEY,
  category_id text COLLATE "C",
  owner_type text COLLATE "C",
  owner_id text COLLATE "C",
  request_key text COLLATE "C" NOT NULL,
  payload_hash text COLLATE "C" NOT NULL,
  attempt_token text COLLATE "C" NOT NULL,
  reason text COLLATE "C" NOT NULL,
  asset jsonb NOT NULL,
  status text COLLATE "C" NOT NULL,
  attempts integer NOT NULL,
  reconciliation_required boolean NOT NULL,
  worker_token text COLLATE "C",
  lease_expires_at timestamptz,
  last_error text,
  deleted_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT policy_media_cleanup_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT policy_media_cleanup_category_id_objectid
    CHECK (category_id IS NULL OR category_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT policy_media_cleanup_owner_type_check
    CHECK (
      owner_type IS NULL OR owner_type IN ('brand', 'category', 'offer')
    ),
  CONSTRAINT policy_media_cleanup_owner_id_objectid
    CHECK (owner_id IS NULL OR owner_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT policy_media_cleanup_reason_check
    CHECK (
      reason IN (
        'precommit-failure',
        'replaced-after-commit',
        'retired-purge',
        'content-delete',
        'category-purge',
        'legacy-category-replaced',
        'offer-replaced',
        'ambiguous-upload'
      )
    ),
  CONSTRAINT policy_media_cleanup_status_check
    CHECK (status IN ('pending', 'deleted')),
  CONSTRAINT policy_media_cleanup_attempts_min CHECK (attempts >= 0)
);

CREATE UNIQUE INDEX policy_media_cleanup_dedup_key_v1
  ON policy_media_cleanup (
    request_key,
    payload_hash,
    attempt_token,
    reason,
    (asset ->> 'object_key')
  )
  WHERE jsonb_typeof(asset -> 'object_key') = 'string';
CREATE INDEX policy_media_cleanup_category_id_idx
  ON policy_media_cleanup (category_id);
CREATE INDEX policy_media_cleanup_owner_id_idx
  ON policy_media_cleanup (owner_id);
CREATE INDEX policy_media_cleanup_reconciliation_idx
  ON policy_media_cleanup (reconciliation_required);
CREATE INDEX policy_media_cleanup_lease_idx
  ON policy_media_cleanup (lease_expires_at);

CREATE TABLE policy_media_write_commands (
  id text COLLATE "C" PRIMARY KEY,
  request_key text COLLATE "C" NOT NULL,
  payload_hash text COLLATE "C" NOT NULL,
  owner_type text COLLATE "C" NOT NULL,
  owner_id text COLLATE "C" NOT NULL,
  operation text COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL,
  attempt_token text COLLATE "C" NOT NULL,
  compensation_token text COLLATE "C",
  lease_expires_at timestamptz,
  attempts integer NOT NULL,
  planned_assets jsonb NOT NULL,
  response jsonb,
  last_error text,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT policy_media_write_commands_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT policy_media_write_commands_owner_type_check
    CHECK (owner_type IN ('brand', 'category', 'offer')),
  CONSTRAINT policy_media_write_commands_owner_id_objectid
    CHECK (owner_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT policy_media_write_commands_operation_check
    CHECK (
      operation IN (
        'brand-create',
        'brand-update',
        'offer-create',
        'offer-update',
        'category-update'
      )
    ),
  CONSTRAINT policy_media_write_commands_status_check
    CHECK (
      status IN (
        'uploading',
        'committing',
        'compensating',
        'committed',
        'failed'
      )
    ),
  CONSTRAINT policy_media_write_commands_attempts_min CHECK (attempts >= 1)
);

CREATE UNIQUE INDEX policy_media_write_commands_request_key_1
  ON policy_media_write_commands (request_key);
CREATE INDEX policy_media_write_commands_owner_id_idx
  ON policy_media_write_commands (owner_id);
CREATE INDEX policy_media_write_commands_status_idx
  ON policy_media_write_commands (status);
CREATE INDEX policy_media_write_commands_attempt_idx
  ON policy_media_write_commands (attempt_token);
CREATE INDEX policy_media_write_commands_lease_idx
  ON policy_media_write_commands (lease_expires_at);

-- Required by PolicyIntegrityFenceService on `offers`.
-- squawk-ignore require-concurrent-index-creation -- apply-migration runs each file in a single transaction where CONCURRENTLY is invalid
CREATE INDEX policy_category_id_1 ON offers (policy_category_id);
-- squawk-ignore require-concurrent-index-creation -- apply-migration runs each file in a single transaction where CONCURRENTLY is invalid
CREATE INDEX categories_normalized_1 ON offers (categories_normalized);
