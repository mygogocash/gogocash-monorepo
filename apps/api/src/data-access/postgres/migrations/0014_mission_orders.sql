-- Member missing-order claims (#6412 Part 5i). The same documents as the
-- MongoDB collection `missionorders`
-- (offer/schemas/missing-order.schema.ts, class MissionOrder,
-- timestamps: true). DDL only: no adapter writes this table yet.
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- Departures from the money-core null rule (0005_core_users.sql):
-- - A column a claim document can omit is nullable, including paths Mongoose
--   marks required (`user_id`, `offer_id`, `status`, `schema_version`). The
--   claim contract stores legacy rows that lack them, and stores `offer_id`
--   as a real id, as null, as absent, or as text that is not an id.
-- - `user_id`, `offer_id` and `tap_id` are Mixed id paths. The kind column
--   beside each one tells an ObjectId, a string, and a stored null apart.
--   A null kind and a null id together mean the field is absent. This is the
--   marker `0003_points.sql` uses for `user_id_kind`.
-- - The Mongoose defaults are SQL defaults, so an insert that omits the
--   column stores them. An insert that names the column and passes null
--   stores null: that is a field the document does not have. No default
--   calls `now()`. The application clock writes every instant.
-- - `order_amount` is exact decimal text. `numeric` would drop a leading
--   zero, and `double precision` would not keep the digits as written.
-- - `__v` is not stored. Nothing in the claim row type reads it.
--
-- The non-unique MongoDB index on `status` (`status_1`) is not built here.
-- The reader that filters on status adds it. The three partial unique keys
-- are the integrity keys, under the MongoDB names.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE mission_orders (
  -- MongoDB `_id`, 24 lowercase hex characters.
  id text COLLATE "C" PRIMARY KEY,
  -- Mixed id. Kind null and id null: the field is absent.
  user_id text COLLATE "C",
  user_id_kind text COLLATE "C",
  offer_id text COLLATE "C",
  offer_id_kind text COLLATE "C",
  -- Absent when the document has no snapshot. Keys inside may themselves
  -- be absent. jsonb may reorder keys; a reader compares by key.
  customer_snapshot jsonb,
  offer_snapshot jsonb,
  order_id text COLLATE "C",
  purchase_date timestamptz,
  -- Exact decimal text, or null when the document has no amount.
  order_amount text COLLATE "C",
  currency text COLLATE "C" DEFAULT 'THB',
  remarks text COLLATE "C" DEFAULT '',
  evidence_refs text[] COLLATE "C" DEFAULT '{}',
  notes jsonb DEFAULT '[]'::jsonb,
  assigned_to text COLLATE "C",
  resolution_note text COLLATE "C",
  rejection_reason text COLLATE "C",
  rejection_reason_type text COLLATE "C",
  resolved_at timestamptz,
  schema_version integer DEFAULT 2,
  legacy_collection text COLLATE "C",
  legacy_id text COLLATE "C",
  dedupe_key text COLLATE "C",
  migration_checksum text COLLATE "C",
  source_updated_at timestamptz,
  migrated_at timestamptz,
  seed_marker text COLLATE "C",
  seed_record_key text COLLATE "C",
  attachments text[] COLLATE "C",
  -- Legacy camelCase paths, distinct from order_id and purchase_date.
  order_id_legacy text COLLATE "C",
  purchase_date_legacy text COLLATE "C",
  note text COLLATE "C",
  tap_id text COLLATE "C",
  tap_id_kind text COLLATE "C",
  tap_occurred_at timestamptz,
  tap_partner text COLLATE "C",
  tap_flow text COLLATE "C",
  tap_client_platform text COLLATE "C",
  tap_client_version text COLLATE "C",
  status text COLLATE "C" DEFAULT 'pending',
  -- Legacy string amount, distinct from order_amount.
  amount text COLLATE "C",
  partner_submitted_at timestamptz,
  partner_submitted_by text COLLATE "C",
  partner_submitted_by_name text COLLATE "C",
  partner_submitted_to text COLLATE "C",
  partner_record_conversion_ids text[] COLLATE "C",
  partner_record_status text COLLATE "C",
  partner_record_linked_at timestamptz,
  resolved_by text COLLATE "C",
  -- Mongoose `timestamps: true` (`createdAt`, `updatedAt`). Nullable: a
  -- legacy document can omit both. A stray `created_at` key on a legacy
  -- document is not a schema path and is not this column.
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT mission_orders_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  -- CASE, not OR. A NULL comparison in an OR makes the whole CHECK
  -- unknown, and a CHECK that is unknown passes. An unknown kind, or a
  -- kind that does not match the stored id, has to be false.
  CONSTRAINT mission_orders_user_id_shape CHECK (
    CASE user_id_kind
      WHEN 'objectid' THEN user_id IS NOT NULL AND user_id ~ '^[0-9a-f]{24}$'
      WHEN 'string' THEN user_id IS NOT NULL
      WHEN 'null' THEN user_id IS NULL
      ELSE user_id_kind IS NULL AND user_id IS NULL
    END
  ),
  CONSTRAINT mission_orders_offer_id_shape CHECK (
    CASE offer_id_kind
      WHEN 'objectid' THEN offer_id IS NOT NULL AND offer_id ~ '^[0-9a-f]{24}$'
      WHEN 'string' THEN offer_id IS NOT NULL
      WHEN 'null' THEN offer_id IS NULL
      ELSE offer_id_kind IS NULL AND offer_id IS NULL
    END
  ),
  CONSTRAINT mission_orders_tap_id_shape CHECK (
    CASE tap_id_kind
      WHEN 'objectid' THEN tap_id IS NOT NULL AND tap_id ~ '^[0-9a-f]{24}$'
      WHEN 'string' THEN tap_id IS NOT NULL
      WHEN 'null' THEN tap_id IS NULL
      ELSE tap_id_kind IS NULL AND tap_id IS NULL
    END
  ),
  CONSTRAINT mission_orders_status_known CHECK (
    status IS NULL
    OR status IN ('pending', 'under_review', 'approved', 'rejected')
  ),
  CONSTRAINT mission_orders_partner_record_status_known CHECK (
    partner_record_status IS NULL
    OR partner_record_status IN ('pending', 'approved', 'rejected')
  ),
  CONSTRAINT mission_orders_order_amount_text CHECK (
    order_amount IS NULL
    OR order_amount ~ '^-?([0-9]+(\.[0-9]*)?|\.[0-9]+)$'
  ),
  CONSTRAINT mission_orders_customer_snapshot_object CHECK (
    customer_snapshot IS NULL
    OR (
      jsonb_typeof(customer_snapshot) = 'object'
      AND (customer_snapshot - 'name' - 'email' - 'phone') = '{}'::jsonb
      AND (
        NOT jsonb_exists(customer_snapshot, 'name')
        OR jsonb_typeof(customer_snapshot -> 'name') IN ('string', 'null')
      )
      AND (
        NOT jsonb_exists(customer_snapshot, 'email')
        OR jsonb_typeof(customer_snapshot -> 'email') IN ('string', 'null')
      )
      AND (
        NOT jsonb_exists(customer_snapshot, 'phone')
        OR jsonb_typeof(customer_snapshot -> 'phone') IN ('string', 'null')
      )
    )
  ),
  CONSTRAINT mission_orders_offer_snapshot_object CHECK (
    offer_snapshot IS NULL
    OR (
      jsonb_typeof(offer_snapshot) = 'object'
      AND (offer_snapshot - 'source' - 'provider_offer_id' - 'name') = '{}'::jsonb
      AND (
        NOT jsonb_exists(offer_snapshot, 'source')
        OR jsonb_typeof(offer_snapshot -> 'source') = 'string'
      )
      AND (
        NOT jsonb_exists(offer_snapshot, 'provider_offer_id')
        OR jsonb_typeof(offer_snapshot -> 'provider_offer_id') = 'number'
      )
      AND (
        NOT jsonb_exists(offer_snapshot, 'name')
        OR jsonb_typeof(offer_snapshot -> 'name') = 'string'
      )
    )
  ),
  CONSTRAINT mission_orders_notes_array CHECK (
    notes IS NULL OR jsonb_typeof(notes) = 'array'
  )
);

-- `{ dedupe_key: { $type: 'string' } }`. An empty string is a string, so it
-- is indexed. A null is not. NULLS NOT DISTINCT makes dropping the filter
-- collide the nulls the decoy rows store.
CREATE UNIQUE INDEX missionorder_dedupe_key_unique
  ON mission_orders (dedupe_key) NULLS NOT DISTINCT
  WHERE dedupe_key IS NOT NULL;

-- `{ legacy_collection: { $exists: true }, legacy_id: { $exists: true } }`.
-- `$exists` also indexes a stored null. `IS NOT NULL` does not. The one
-- writer stores strings. A row with only one of the two columns set is
-- outside the key.
CREATE UNIQUE INDEX missionorder_migration_provenance_unique
  ON mission_orders (legacy_collection, legacy_id) NULLS NOT DISTINCT
  WHERE legacy_collection IS NOT NULL AND legacy_id IS NOT NULL;

-- `{ seed_record_key: { $type: 'string' } }`. Same rule as dedupe_key.
CREATE UNIQUE INDEX missionorder_seed_record_key_unique
  ON mission_orders (seed_record_key) NULLS NOT DISTINCT
  WHERE seed_record_key IS NOT NULL;
