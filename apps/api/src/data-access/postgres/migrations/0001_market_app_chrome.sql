-- The app chrome's cells (#6589). One row for each (market, slot) pair, the
-- same data as the MongoDB collection `market_app_chrome`.
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.

CREATE TABLE market_app_chrome (
  -- Keeps the order the cells were first written. An update does not change
  -- it. The service never sees it: the adapter does not return it.
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- Uppercase ISO-2. The service checks it; the table does not.
  market text NOT NULL,
  slot text NOT NULL,
  destination text NOT NULL,
  -- Null means no badge was recorded. The adapter leaves the field out of the
  -- row it returns then, as MongoDB does for a field that is not stored.
  badge text,
  updated_at timestamptz NOT NULL,
  -- An admin user id, or `seed:app-chrome` for the first-boot seed.
  updated_by text NOT NULL,
  -- The role of the MongoDB unique index `uniq_market_slot`.
  CONSTRAINT uniq_market_slot UNIQUE (market, slot)
);
