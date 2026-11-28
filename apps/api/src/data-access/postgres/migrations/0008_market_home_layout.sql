-- The home layout's one row per market (#6410 Part 1a). The same data as the
-- MongoDB collection `market_home_layout` (home-layout/schemas/home-layout.schema.ts).
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- `market` is COLLATE "C" so the unique key and the adapter's equality match
-- bytes, as MongoDB does, on a server whose default collation would fold
-- case. `modules` is jsonb: PostgreSQL keeps the array order, which is the
-- layout order. The service writes `{ id, state }` objects; jsonb may reorder
-- an object's keys and the port compares them by key, not by key order.

CREATE TABLE market_home_layout (
  -- Write order. The service never sees it. `findByMarket` orders by it only
  -- so a read with no market predicate returns the oldest row: the contract
  -- stores the decoy first.
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- Uppercase ISO-2. The service checks it; the table does not.
  market text COLLATE "C" NOT NULL,
  -- The modules in layout order. An empty array is a stored layout.
  modules jsonb NOT NULL,
  updated_at timestamptz NOT NULL,
  -- An admin user id.
  updated_by text NOT NULL,
  -- The role of the MongoDB unique index `uniq_market_home_layout`.
  CONSTRAINT uniq_market_home_layout UNIQUE (market)
);
