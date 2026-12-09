-- Admin activity, notifications read-state, roles, and brand grouping/join
-- tables absent from 0001..0042 (#85, #95). Note: admin_regions is created by
-- Batch 1 in 0044_terms_and_config_tables.sql (#102).

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE admin_activity_events (
  id text COLLATE "C" PRIMARY KEY,
  occurred_at timestamptz NOT NULL,
  actor_type text COLLATE "C" NOT NULL,
  actor_id text COLLATE "C",
  actor_label text,
  action text COLLATE "C" NOT NULL,
  entity_type text COLLATE "C" NOT NULL,
  entity_id text COLLATE "C",
  summary text NOT NULL,
  metadata jsonb,
  access_kind text COLLATE "C",
  via text COLLATE "C",
  expire_at timestamptz,
  CONSTRAINT admin_activity_events_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT admin_activity_events_actor_type_check
    CHECK (actor_type IN ('admin', 'customer', 'system')),
  CONSTRAINT admin_activity_events_metadata_object
    CHECK (metadata IS NULL OR jsonb_typeof(metadata) = 'object'),
  CONSTRAINT admin_activity_events_access_kind_check
    CHECK (access_kind IS NULL OR access_kind IN ('read', 'write'))
);

CREATE INDEX idx_admin_activity_occurred_at
  ON admin_activity_events (occurred_at DESC);

CREATE INDEX idx_admin_activity_actor_occurred
  ON admin_activity_events (actor_id, occurred_at DESC);

CREATE INDEX idx_admin_activity_entity_occurred
  ON admin_activity_events (entity_type, entity_id, occurred_at DESC);

CREATE INDEX idx_admin_activity_action_occurred
  ON admin_activity_events (action, occurred_at DESC);

CREATE INDEX idx_admin_activity_access_occurred
  ON admin_activity_events (access_kind, occurred_at DESC);

CREATE INDEX idx_admin_activity_metadata_gin
  ON admin_activity_events USING GIN (metadata);

CREATE INDEX ttl_admin_activity_read_event
  ON admin_activity_events (expire_at)
  WHERE expire_at IS NOT NULL;

CREATE TABLE admin_notification_reads (
  id text COLLATE "C" PRIMARY KEY,
  item_key text COLLATE "C" NOT NULL,
  read_by_admin_id text COLLATE "C" NOT NULL,
  read_at timestamptz NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT admin_notification_reads_id_objectid CHECK (id ~ '^[0-9a-f]{24}$')
);

CREATE UNIQUE INDEX uniq_admin_notification_read_item_admin
  ON admin_notification_reads (item_key, read_by_admin_id);

CREATE TABLE admin_roles (
  id text COLLATE "C" PRIMARY KEY,
  role_id text COLLATE "C" NOT NULL,
  label text NOT NULL,
  description text NOT NULL,
  system boolean NOT NULL,
  permissions text[] COLLATE "C" NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT admin_roles_id_objectid CHECK (id ~ '^[0-9a-f]{24}$')
);

CREATE UNIQUE INDEX uniq_admin_role_id
  ON admin_roles (role_id);

CREATE TABLE brand_groupings (
  id text COLLATE "C" PRIMARY KEY,
  request_id text COLLATE "C" NOT NULL,
  payload_hash text COLLATE "C" NOT NULL,
  country text COLLATE "C" NOT NULL,
  brand_id text COLLATE "C" NOT NULL,
  brand_created boolean NOT NULL,
  links jsonb NOT NULL,
  brand_before jsonb,
  brand_after jsonb NOT NULL,
  status text COLLATE "C" NOT NULL,
  applied_by jsonb NOT NULL,
  applied_at timestamptz NOT NULL,
  undone_by jsonb,
  undone_at timestamptz,
  undo_result jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT brand_groupings_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT brand_groupings_brand_id_objectid
    CHECK (brand_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT brand_groupings_links_array CHECK (jsonb_typeof(links) = 'array'),
  CONSTRAINT brand_groupings_brand_before_object
    CHECK (brand_before IS NULL OR jsonb_typeof(brand_before) = 'object'),
  CONSTRAINT brand_groupings_brand_after_object
    CHECK (jsonb_typeof(brand_after) = 'object'),
  CONSTRAINT brand_groupings_status_check
    CHECK (status IN ('applied', 'undone')),
  CONSTRAINT brand_groupings_applied_by_object
    CHECK (jsonb_typeof(applied_by) = 'object'),
  CONSTRAINT brand_groupings_undone_by_object
    CHECK (undone_by IS NULL OR jsonb_typeof(undone_by) = 'object'),
  CONSTRAINT brand_groupings_undo_result_object
    CHECK (undo_result IS NULL OR jsonb_typeof(undo_result) = 'object')
);

CREATE UNIQUE INDEX uniq_brand_grouping_request_id
  ON brand_groupings (request_id);

CREATE INDEX idx_brand_grouping_country_applied
  ON brand_groupings (country, applied_at DESC);

CREATE INDEX idx_brand_grouping_brand_applied
  ON brand_groupings (brand_id, applied_at DESC);

CREATE TABLE brand_joins (
  id text COLLATE "C" PRIMARY KEY,
  request_id text COLLATE "C" NOT NULL,
  payload_hash text COLLATE "C" NOT NULL,
  partner text COLLATE "C" NOT NULL,
  campaign_id text COLLATE "C" NOT NULL,
  program_id text COLLATE "C" NOT NULL,
  brand_id text COLLATE "C" NOT NULL,
  brand_name text COLLATE "C" NOT NULL,
  countries text[] COLLATE "C" NOT NULL,
  program_before jsonb NOT NULL,
  status text COLLATE "C" NOT NULL,
  joined_by jsonb NOT NULL,
  joined_at timestamptz NOT NULL,
  undone_by jsonb,
  undone_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT brand_joins_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT brand_joins_program_id_objectid
    CHECK (program_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT brand_joins_brand_id_objectid
    CHECK (brand_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT brand_joins_program_before_object
    CHECK (jsonb_typeof(program_before) = 'object'),
  CONSTRAINT brand_joins_status_check CHECK (status IN ('joined', 'undone')),
  CONSTRAINT brand_joins_joined_by_object
    CHECK (jsonb_typeof(joined_by) = 'object'),
  CONSTRAINT brand_joins_undone_by_object
    CHECK (undone_by IS NULL OR jsonb_typeof(undone_by) = 'object')
);

CREATE UNIQUE INDEX uniq_brand_join_request_id
  ON brand_joins (request_id);

CREATE INDEX idx_brand_join_program_joined
  ON brand_joins (program_id, joined_at DESC);

CREATE INDEX idx_brand_join_brand_joined
  ON brand_joins (brand_id, joined_at DESC);
