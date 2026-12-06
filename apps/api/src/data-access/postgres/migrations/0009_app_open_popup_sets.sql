-- The app-open popup sets (#6410 Part 2a). The same data as the MongoDB
-- collection `app_open_popup_sets`
-- (app-open-popup/schemas/app-open-popup.schema.ts).
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- `key` and `market` are COLLATE "C" so the unique key and the adapter's
-- equality match bytes, as MongoDB does, on a server whose default collation
-- would fold case. `market` may be null: the set saved before markets existed
-- (the legacy singleton, key `default`) has none. The partial unique index is
-- the sparse MongoDB index `uniq_app_open_popup_set_market`: several rows may
-- omit market, and a market may appear once. `popups` is jsonb, which keeps
-- the array order. The service writes each popup's fields; jsonb may reorder
-- an object's keys and the port compares them by key, not by key order.
--
-- `created_at` and `updated_at` are the store's own timestamps (Mongoose
-- `timestamps: true`). No reader uses them. They are written, never returned.

CREATE TABLE app_open_popup_sets (
  -- Write order. The service never sees it. A read orders by it only so a
  -- predicate that was dropped returns the oldest row: the contract stores
  -- the decoy first.
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- `default` for the legacy singleton, otherwise the market code. Required,
  -- and Mongoose `required` rejects an empty string.
  key text COLLATE "C" NOT NULL,
  -- Absent on the legacy singleton. Named sets store the market code. The
  -- service checks a market; the table does not.
  market text COLLATE "C",
  -- The popups in display order. An empty array is a stored set.
  popups jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  -- The role of the MongoDB unique index on `key`.
  CONSTRAINT uniq_app_open_popup_set_key UNIQUE (key),
  CONSTRAINT app_open_popup_sets_key_present CHECK (key <> ''),
  -- The schema's `popups` is an array. An object or a scalar is not a set.
  CONSTRAINT app_open_popup_sets_popups_array CHECK (jsonb_typeof(popups) = 'array')
);

-- Sparse unique market. Rows with no market are not indexed, so more than
-- one of them is allowed. A second row for the same market is not. The
-- table is created above, in this file's transaction, so the index waits on
-- no other session. The timeouts are set because building it takes a share
-- lock.
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';
CREATE UNIQUE INDEX uniq_app_open_popup_set_market
  ON app_open_popup_sets (market)
  WHERE market IS NOT NULL;
