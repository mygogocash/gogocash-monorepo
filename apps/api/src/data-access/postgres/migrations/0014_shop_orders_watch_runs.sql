-- Shop orders watch runs (#6416 Part 1d). The same data as the MongoDB
-- collection `shop_orders_watch_runs`
-- (ops-alert/schemas/shop-orders-watch-run.schema.ts).
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- `day` is the MongoDB `_id`, the Bangkok day the service sends. COLLATE "C"
-- so equality, the older-than cutoff and the descending list match bytes, as
-- MongoDB does, on a server whose default collation would fold case. `shops`
-- is jsonb, which keeps the array order. The service writes at most 100
-- shops; the table does not count them (a check that rejected 101 would throw,
-- and the cap test has to fail by the stored rows).
--
-- Timestamps are timestamptz. The adapter binds `toISOString()::timestamptz`
-- and reads them with `AT TIME ZONE 'UTC'`.
--
-- `extra` is not a MongoDB schema field. The port contract stores a decoy
-- through the raw collection, which keeps a `note` the mongoose model would
-- strip, and `replaceOne` drops that field when the new document has none.
-- `replaceDay` clears `extra`.

CREATE TABLE shop_orders_watch_runs (
  -- Write order. The service never sees it. `findDay` orders by it only so a
  -- read with the day predicate removed returns the oldest row: the contract
  -- stores the decoy first.
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- The Bangkok day. Required, and not only `yyyy-mm-dd`: the contract and
  -- the scope tests also store a longer key and a different case.
  day text COLLATE "C" NOT NULL,
  ran_at timestamptz NOT NULL,
  -- Nullable: the contract harness stores a day with no mode or status.
  -- `replaceDay` always writes both.
  mode text COLLATE "C",
  status text COLLATE "C",
  tap_read_reason text COLLATE "C",
  baseline_start timestamptz,
  recent_start timestamptz,
  recent_end timestamptz,
  programmes integer,
  judged integer,
  flagged integer,
  near_misses integer,
  shops jsonb,
  shops_left_out integer,
  extra jsonb,
  -- The role of the MongoDB `_id` index: one row per day.
  CONSTRAINT uniq_shop_orders_watch_runs_day UNIQUE (day),
  CONSTRAINT shop_orders_watch_runs_day_present CHECK (day <> ''),
  CONSTRAINT shop_orders_watch_runs_mode CHECK (mode IN ('dry-run', 'apply')),
  CONSTRAINT shop_orders_watch_runs_status CHECK (
    status IN (
      'not_enough_history',
      'taps_unreadable',
      'noop',
      'nothing_judged',
      'dry_run',
      'sent',
      'skipped',
      'failed'
    )
  ),
  CONSTRAINT shop_orders_watch_runs_tap_read_reason CHECK (
    tap_read_reason IS NULL
    OR tap_read_reason IN ('missing_index', 'timeout', 'other')
  ),
  CONSTRAINT shop_orders_watch_runs_shops_array CHECK (
    shops IS NULL OR jsonb_typeof(shops) = 'array'
  ),
  CONSTRAINT shop_orders_watch_runs_programmes_min CHECK (
    programmes IS NULL OR programmes >= 0
  ),
  CONSTRAINT shop_orders_watch_runs_judged_min CHECK (
    judged IS NULL OR judged >= 0
  ),
  CONSTRAINT shop_orders_watch_runs_flagged_min CHECK (
    flagged IS NULL OR flagged >= 0
  ),
  CONSTRAINT shop_orders_watch_runs_near_misses_min CHECK (
    near_misses IS NULL OR near_misses >= 0
  ),
  CONSTRAINT shop_orders_watch_runs_shops_left_out_min CHECK (
    shops_left_out IS NULL OR shops_left_out >= 0
  ),
  CONSTRAINT shop_orders_watch_runs_extra_object CHECK (
    extra IS NULL OR jsonb_typeof(extra) = 'object'
  )
);
