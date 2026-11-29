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
--   claim contract stores legacy rows that lack them.
-- - `user_id`, `offer_id` and `tap_id` are Mixed. The kind column tells an
--   ObjectId, a string, a stored null, and a JSON object or array apart.
--   The raw jsonb column holds the object or array. Both the text and the
--   raw null, with a null kind, means the field is absent.
-- - `purchase_date`, `partner_submitted_at` and `created_at` are the same
--   shape. A real Date is kind `date` in the timestamptz column. Text and
--   numbers stay in the raw jsonb column and are not cast to an instant:
--   a date-range read must not match text, which is what MongoDB does.
-- - `evidence_refs` and `partner_record_conversion_ids` are text[] when the
--   stored value is a list of strings (kind `array`). Any other JSON value
--   is kind `json` in the raw column. Mongoose stores `[]` for
--   `evidence_refs`; the API writes that list. This table has no SQL default.
-- - `status` and `partner_record_status` are unconstrained text. Production
--   and the reader contracts store values outside the Mongoose enum
--   (`investigating`, `open`, `confirmed`). No closed set is complete.
-- - Snapshot objects may hold keys the Mongoose class does not declare.
--   The known keys still have to be a string, a number, or null.
-- - `notes` is jsonb with no array check. A recording stores a string.
-- - No SQL DEFAULT. `0005_core_users.sql` keeps a Mongoose default in the
--   API. An omitted column is NULL, which is a field that is not stored.
--   An explicit NULL is the same stored value here: readers on main tell a
--   missing `remarks`, `evidence_refs` or `schema_version` from the value
--   Mongoose would have filled, so a default would change a recorded answer.
-- - `order_amount` is exact decimal text, including a leading minus, a
--   leading zero and a bare fraction such as `.5`. `numeric` would drop the
--   zero.
-- - `attachments` is an array path Mongoose fills with `[]` on create. The
--   API writes that list. The column has no default.
-- - `__v` is not stored. Nothing in the claim row type reads it.
--
-- The non-unique MongoDB index on `status` (`status_1`) is not built here.
-- Several readers filter on status (the member list, the admin lists, the
-- claim window, support retention, the unsent-submitted migration, and the
-- daily report). The reader slice that needs the index adds it.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE mission_orders (
  -- MongoDB `_id`, 24 lowercase hex characters.
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C",
  user_id_kind text COLLATE "C",
  user_id_raw jsonb,
  offer_id text COLLATE "C",
  offer_id_kind text COLLATE "C",
  offer_id_raw jsonb,
  -- Absent when the document has no snapshot. Extra keys are kept.
  -- jsonb may reorder keys; a reader compares by key.
  customer_snapshot jsonb,
  offer_snapshot jsonb,
  order_id text COLLATE "C",
  purchase_date timestamptz,
  purchase_date_kind text COLLATE "C",
  purchase_date_raw jsonb,
  -- Exact decimal text, or null when the document has no amount.
  order_amount text COLLATE "C",
  currency text COLLATE "C",
  remarks text COLLATE "C",
  evidence_refs text[] COLLATE "C",
  evidence_refs_kind text COLLATE "C",
  evidence_refs_raw jsonb,
  notes jsonb,
  assigned_to text COLLATE "C",
  resolution_note text COLLATE "C",
  rejection_reason text COLLATE "C",
  rejection_reason_type text COLLATE "C",
  resolved_at timestamptz,
  schema_version integer,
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
  tap_id_raw jsonb,
  tap_occurred_at timestamptz,
  tap_partner text COLLATE "C",
  tap_flow text COLLATE "C",
  tap_client_platform text COLLATE "C",
  tap_client_version text COLLATE "C",
  status text COLLATE "C",
  -- Legacy string amount, distinct from order_amount.
  amount text COLLATE "C",
  partner_submitted_at timestamptz,
  partner_submitted_at_kind text COLLATE "C",
  partner_submitted_at_raw jsonb,
  partner_submitted_by text COLLATE "C",
  partner_submitted_by_name text COLLATE "C",
  partner_submitted_to text COLLATE "C",
  partner_record_conversion_ids text[] COLLATE "C",
  partner_record_conversion_ids_kind text COLLATE "C",
  partner_record_conversion_ids_raw jsonb,
  partner_record_status text COLLATE "C",
  partner_record_linked_at timestamptz,
  resolved_by text COLLATE "C",
  -- Mongoose `timestamps: true` (`createdAt`, `updatedAt`). Nullable: a
  -- legacy document can omit both. Text in `createdAt` stays in
  -- `created_at_raw` and is not this timestamptz. A stray `created_at` key
  -- that is not `createdAt` is not a schema path. Admin and PDPA readers
  -- fall back to it. The reader slice adds that column. It is not stored here.
  created_at timestamptz,
  created_at_kind text COLLATE "C",
  created_at_raw jsonb,
  updated_at timestamptz,
  CONSTRAINT mission_orders_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  -- CASE, not OR. A NULL comparison in an OR makes the whole CHECK
  -- unknown, and a CHECK that is unknown passes.
  CONSTRAINT mission_orders_user_id_shape CHECK ((
    CASE user_id_kind
      WHEN 'objectid' THEN user_id IS NOT NULL
        AND user_id ~ '^[0-9a-f]{24}$'
        AND user_id_raw IS NULL
      WHEN 'string' THEN user_id IS NOT NULL AND user_id_raw IS NULL
      WHEN 'null' THEN user_id IS NULL AND user_id_raw IS NULL
      WHEN 'json' THEN user_id IS NULL
        AND jsonb_typeof(user_id_raw) IN ('object', 'array')
      ELSE user_id_kind IS NULL AND user_id IS NULL AND user_id_raw IS NULL
    END
  ) IS TRUE),
  CONSTRAINT mission_orders_offer_id_shape CHECK ((
    CASE offer_id_kind
      WHEN 'objectid' THEN offer_id IS NOT NULL
        AND offer_id ~ '^[0-9a-f]{24}$'
        AND offer_id_raw IS NULL
      WHEN 'string' THEN offer_id IS NOT NULL AND offer_id_raw IS NULL
      WHEN 'null' THEN offer_id IS NULL AND offer_id_raw IS NULL
      WHEN 'json' THEN offer_id IS NULL
        AND jsonb_typeof(offer_id_raw) IN ('object', 'array')
      ELSE offer_id_kind IS NULL AND offer_id IS NULL AND offer_id_raw IS NULL
    END
  ) IS TRUE),
  CONSTRAINT mission_orders_tap_id_shape CHECK ((
    CASE tap_id_kind
      WHEN 'objectid' THEN tap_id IS NOT NULL
        AND tap_id ~ '^[0-9a-f]{24}$'
        AND tap_id_raw IS NULL
      WHEN 'string' THEN tap_id IS NOT NULL AND tap_id_raw IS NULL
      WHEN 'null' THEN tap_id IS NULL AND tap_id_raw IS NULL
      WHEN 'json' THEN tap_id IS NULL
        AND jsonb_typeof(tap_id_raw) IN ('object', 'array')
      ELSE tap_id_kind IS NULL AND tap_id IS NULL AND tap_id_raw IS NULL
    END
  ) IS TRUE),
  CONSTRAINT mission_orders_purchase_date_shape CHECK ((
    CASE purchase_date_kind
      WHEN 'date' THEN purchase_date IS NOT NULL AND purchase_date_raw IS NULL
      WHEN 'text' THEN purchase_date IS NULL
        AND jsonb_typeof(purchase_date_raw) = 'string'
      WHEN 'number' THEN purchase_date IS NULL
        AND jsonb_typeof(purchase_date_raw) = 'number'
      WHEN 'null' THEN purchase_date IS NULL AND purchase_date_raw IS NULL
      ELSE purchase_date_kind IS NULL
        AND purchase_date IS NULL
        AND purchase_date_raw IS NULL
    END
  ) IS TRUE),
  CONSTRAINT mission_orders_partner_submitted_at_shape CHECK ((
    CASE partner_submitted_at_kind
      WHEN 'date' THEN partner_submitted_at IS NOT NULL
        AND partner_submitted_at_raw IS NULL
      WHEN 'text' THEN partner_submitted_at IS NULL
        AND jsonb_typeof(partner_submitted_at_raw) = 'string'
      WHEN 'number' THEN partner_submitted_at IS NULL
        AND jsonb_typeof(partner_submitted_at_raw) = 'number'
      WHEN 'null' THEN partner_submitted_at IS NULL
        AND partner_submitted_at_raw IS NULL
      ELSE partner_submitted_at_kind IS NULL
        AND partner_submitted_at IS NULL
        AND partner_submitted_at_raw IS NULL
    END
  ) IS TRUE),
  CONSTRAINT mission_orders_created_at_shape CHECK ((
    CASE created_at_kind
      WHEN 'date' THEN created_at IS NOT NULL AND created_at_raw IS NULL
      WHEN 'text' THEN created_at IS NULL
        AND jsonb_typeof(created_at_raw) = 'string'
      WHEN 'number' THEN created_at IS NULL
        AND jsonb_typeof(created_at_raw) = 'number'
      WHEN 'null' THEN created_at IS NULL AND created_at_raw IS NULL
      ELSE created_at_kind IS NULL
        AND created_at IS NULL
        AND created_at_raw IS NULL
    END
  ) IS TRUE),
  CONSTRAINT mission_orders_evidence_refs_shape CHECK ((
    CASE evidence_refs_kind
      WHEN 'array' THEN evidence_refs IS NOT NULL AND evidence_refs_raw IS NULL
      WHEN 'json' THEN evidence_refs IS NULL AND evidence_refs_raw IS NOT NULL
      WHEN 'null' THEN evidence_refs IS NULL AND evidence_refs_raw IS NULL
      ELSE evidence_refs_kind IS NULL
        AND evidence_refs IS NULL
        AND evidence_refs_raw IS NULL
    END
  ) IS TRUE),
  CONSTRAINT mission_orders_partner_record_conversion_ids_shape CHECK ((
    CASE partner_record_conversion_ids_kind
      WHEN 'array' THEN partner_record_conversion_ids IS NOT NULL
        AND partner_record_conversion_ids_raw IS NULL
      WHEN 'json' THEN partner_record_conversion_ids IS NULL
        AND partner_record_conversion_ids_raw IS NOT NULL
      WHEN 'null' THEN partner_record_conversion_ids IS NULL
        AND partner_record_conversion_ids_raw IS NULL
      ELSE partner_record_conversion_ids_kind IS NULL
        AND partner_record_conversion_ids IS NULL
        AND partner_record_conversion_ids_raw IS NULL
    END
  ) IS TRUE),
  CONSTRAINT mission_orders_order_amount_text CHECK (
    order_amount IS NULL
    OR order_amount ~ '^-?([0-9]+(\.[0-9]*)?|\.[0-9]+)$'
  ),
  CONSTRAINT mission_orders_customer_snapshot_object CHECK (
    customer_snapshot IS NULL
    OR (
      jsonb_typeof(customer_snapshot) = 'object'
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
