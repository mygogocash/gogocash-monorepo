-- The fee singleton (#6420 Part 1a). The same data as the MongoDB collection
-- `feerates` (withdraw/schemas/feeRate.schema.ts, FeeRegionRule at the top of
-- that file). No adapter writes this table in this migration.
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path. `exact_decimal` is the domain from 0005_core_users.sql.
--
-- Where this file follows 0005, and where it leaves it:
-- - `id` is the MongoDB `_id`: 24 lowercase hex characters, COLLATE "C", and
--   NOT NULL because an `_id` is always stored. The primary key is the only
--   unique key. MongoDB has no other unique index on `feerates`, and a second
--   fee row is legal. A reader of the bare `findOne()` takes the row with the
--   lowest id (ObjectId order is creation order) with `ORDER BY id`, which
--   this primary key serves. Storage order is not that order.
-- - Every FeeRate path is `required: false`, so every one of those columns is
--   nullable. Null is a field that is not stored.
-- - No column DEFAULT. A Mongoose default (`withdraw_regions` [], the global
--   Max cap fields, the processing-day bounds, `referral_bonus_percent`, and
--   a region rule's `max_cap_*`) stays the API's, as 0005 says. An insert
--   that omits the column stores null.
-- - Three reader contracts keep a stored null apart from a missing field, so
--   those columns have a presence marker (the same idea as `user_id_kind` in
--   0003_points.sql): `system_stored`, `max_cap_stored` and
--   `referral_bonus_percent_stored`. The marker is true when the field was
--   stored, including a stored null, and null when the field is missing. A
--   value with no marker is refused, and the marker cannot be false. This is
--   the departure from 0005's "null means not stored". No other column has a
--   marker: no reader contract on main keeps a stored null apart from a
--   missing field there.
-- - Every amount, fee, cap, rate and percent column is `exact_decimal`. The
--   domain refuses NaN and both infinities. A numeric column comes back as
--   text, and the digits of a number are not kept apart from the same digits
--   stored as a string.
-- - The two processing-day bounds are integer. Fractional text is refused by
--   the type. The min and max stay in the API (the fee DTO already takes
--   integers only).
-- - `withdraw_regions` is jsonb. SQL null is a missing field. A JSON null, an
--   object or a string is refused. An array is accepted, including an array
--   whose elements are not objects: the region rule's required keys, enum,
--   min, max, length and uppercase setters stay in the API, and text is
--   stored as given.
-- - `__v` is Mongoose's version key. Nothing reads it, and this table has no
--   column for it.
-- - `created_at` and `updated_at` are the store's own timestamps (Mongoose
--   `timestamps: true`). They are nullable: a raw insert can omit them. The
--   writer supplies them. There is no `DEFAULT now()`.

CREATE TABLE fee_rates (
  id text COLLATE "C" PRIMARY KEY,
  system exact_decimal,
  system_stored boolean,
  store exact_decimal,
  minimum_withdraw exact_decimal,
  minimum_withdraw_thb exact_decimal,
  minimum_withdraw_usd exact_decimal,
  fee_withdraw_thb exact_decimal,
  fee_withdraw_usd exact_decimal,
  max_cap exact_decimal,
  max_cap_stored boolean,
  withdraw_regions jsonb,
  global_max_cap_mode text COLLATE "C",
  global_max_cap_percent exact_decimal,
  global_max_cap_amount exact_decimal,
  global_max_cap_currency text COLLATE "C",
  global_withdraw_fee exact_decimal,
  global_minimum_withdraw exact_decimal,
  global_withdraw_currency text COLLATE "C",
  withdraw_processing_days_min integer,
  withdraw_processing_days_max integer,
  referral_bonus_percent exact_decimal,
  referral_bonus_percent_stored boolean,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT fee_rates_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT fee_rates_system_stored_flag CHECK (system_stored IS NOT FALSE),
  CONSTRAINT fee_rates_system_stored_with_value
    CHECK (system IS NULL OR system_stored IS TRUE),
  CONSTRAINT fee_rates_max_cap_stored_flag CHECK (max_cap_stored IS NOT FALSE),
  CONSTRAINT fee_rates_max_cap_stored_with_value
    CHECK (max_cap IS NULL OR max_cap_stored IS TRUE),
  CONSTRAINT fee_rates_referral_bonus_percent_stored_flag
    CHECK (referral_bonus_percent_stored IS NOT FALSE),
  CONSTRAINT fee_rates_referral_bonus_percent_stored_with_value
    CHECK (referral_bonus_percent IS NULL OR referral_bonus_percent_stored IS TRUE),
  CONSTRAINT fee_rates_withdraw_regions_array
    CHECK (withdraw_regions IS NULL OR jsonb_typeof(withdraw_regions) = 'array')
);
