-- The untagged-order alert settings (#6416 Part 1e). The same data as the
-- MongoDB collection `untagged_order_alert_settings`
-- (ops-alert/schemas/untagged-order-alert-settings.schema.ts).
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- One row is the live settings, and its id is `singleton`, held by a CHECK.
-- The shared port contract also plants a decoy row with another id, so the
-- spec drops that CHECK for the plant and puts it back NOT VALID: a new row
-- with any other id is still refused. `id` and `updated_by` are COLLATE "C"
-- so equality matches bytes, as MongoDB does, on a server whose default
-- collation would fold case.
--
-- `extra` holds keys the MongoDB document kept that this schema does not
-- name (the contract stores `note`). The adapter never writes it. An update
-- changes the three named fields and `updated_at`, and leaves `extra` and
-- `created_at` as they were.

CREATE TABLE untagged_order_alert_settings (
  -- Write order. The service never sees it. `read` orders by it only so a
  -- read with no id predicate returns the oldest row: the contract stores
  -- the decoy first.
  row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- The singleton id. A second id is refused by the CHECK below.
  id text COLLATE "C" NOT NULL,
  -- Shops at or above this untagged count in one Bangkok ISO week alert.
  -- The same double MongoDB stores for the schema's Number.
  weekly_threshold double precision NOT NULL,
  -- When false, the cron never emails.
  alert_enabled boolean NOT NULL,
  -- The admin who last saved the row. Absent until the first save.
  updated_by text COLLATE "C",
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  -- Keys a MongoDB document can keep that the Mongoose schema does not name.
  extra jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- The role of the MongoDB `_id` index for this collection.
  CONSTRAINT uniq_untagged_order_alert_settings_id UNIQUE (id),
  CONSTRAINT untagged_order_alert_settings_singleton CHECK (id = 'singleton')
);
