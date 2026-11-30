-- The fee singleton (#6420 Part 1a). The same data as the MongoDB collection
-- `feerates` (withdraw/schemas/feeRate.schema.ts, FeeRegionRule at the top of
-- that file). No adapter writes this table in this migration.
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path. `exact_decimal` is the domain from 0005_core_users.sql.
--
-- Where this file follows 0005, and where a later ruling leaves it:
-- - `id` is the MongoDB `_id`: 24 lowercase hex characters, COLLATE "C", and
--   NOT NULL because an `_id` is always stored. It is the primary key.
--   MongoDB has no other unique index on `feerates`, and a second fee row is
--   legal. `row_id` is write order (`GENERATED ALWAYS AS IDENTITY`), never
--   written or updated by an adapter. A bare `findOne()` reads the oldest
--   stored row: `ORDER BY row_id LIMIT 1`. ObjectId order is not that order.
--   `admin-offer-review` stores a lower id after the first row and expects
--   the first row. The copy from MongoDB inserts rows in natural order.
-- - Every FeeRate path is `required: false`, so every one of those columns
--   is nullable. Null is a field that is not stored (0005). An explicit
--   NULL stays NULL. A Mongoose default stays with the writer: omitting
--   `withdraw_regions`, `global_max_cap_mode`, the two global Max cap
--   numbers, `global_max_cap_currency`, the processing-day bounds or
--   `referral_bonus_percent` stores null, not [], 'percent', 0, 'THB',
--   3, 5 or 10. The API fills those. A region rule's `max_cap_*` defaults
--   stay with the writer too.
-- - `system`, `max_cap` and `referral_bonus_percent` keep a presence marker
--   and a kind plus a raw text column. The marker is true when the field
--   was stored, including a stored null, and null when the field is missing.
--   Kind `text` keeps the original characters in `*_raw` and leaves the
--   number null, so `'30'`, `'1000'` and `'20'` are not folded into the
--   decimal. Each reader applies its MongoDB adapter's behavior: hydrated
--   reads cast numeric text; lean reads keep it or treat it as absent.
--   The kind set is NULL (implicit), number, null or text. Explicit number
--   and null kinds must agree with the value and any presence marker.
--   The other amount columns have the same kind and raw pair:
--   MongoDB can store text in any Number path.
-- - `extra` holds keys the Mongoose schema does not name. Compare reads
--   `note`. Brand pages reads `user`.
-- - Every amount, fee, cap, rate and percent column is `exact_decimal` when
--   the stored value is a number. The domain refuses NaN and both
--   infinities. Dashboard recording 058 seeds Infinity; its reader slice
--   adds a non-finite kind (coordinator ruling), not this DDL-only Part.
-- - The two processing-day bounds are integer. Fractional text is refused
--   by the type. The min and max stay in the API.
-- - `withdraw_regions` is jsonb. An explicit SQL NULL stays NULL. A JSON
--   null, an object or a string is refused: a service writes an array or
--   leaves the field out. An array may hold a non-object. The region
--   rule's enum, min, max, length and uppercase setters stay in the API.
-- - `__v` has no column. `GET admin/get-fee-rate` returns it, and Part 12
--   lists that as a known difference. No port on main reads it.
-- - `created_at` and `updated_at` are timestamptz. The writer supplies them.
--   There is no `DEFAULT now()`.

CREATE TABLE fee_rates (
  -- Write order. An adapter never writes it and never updates it.
  row_id bigint GENERATED ALWAYS AS IDENTITY,
  id text COLLATE "C" PRIMARY KEY,
  system exact_decimal,
  system_stored boolean,
  system_kind text,
  system_raw text,
  store exact_decimal,
  store_kind text,
  store_raw text,
  minimum_withdraw exact_decimal,
  minimum_withdraw_kind text,
  minimum_withdraw_raw text,
  minimum_withdraw_thb exact_decimal,
  minimum_withdraw_thb_kind text,
  minimum_withdraw_thb_raw text,
  minimum_withdraw_usd exact_decimal,
  minimum_withdraw_usd_kind text,
  minimum_withdraw_usd_raw text,
  fee_withdraw_thb exact_decimal,
  fee_withdraw_thb_kind text,
  fee_withdraw_thb_raw text,
  fee_withdraw_usd exact_decimal,
  fee_withdraw_usd_kind text,
  fee_withdraw_usd_raw text,
  max_cap exact_decimal,
  max_cap_stored boolean,
  max_cap_kind text,
  max_cap_raw text,
  withdraw_regions jsonb,
  global_max_cap_mode text COLLATE "C",
  global_max_cap_percent exact_decimal,
  global_max_cap_percent_kind text,
  global_max_cap_percent_raw text,
  global_max_cap_amount exact_decimal,
  global_max_cap_amount_kind text,
  global_max_cap_amount_raw text,
  global_max_cap_currency text COLLATE "C",
  global_withdraw_fee exact_decimal,
  global_withdraw_fee_kind text,
  global_withdraw_fee_raw text,
  global_minimum_withdraw exact_decimal,
  global_minimum_withdraw_kind text,
  global_minimum_withdraw_raw text,
  global_withdraw_currency text COLLATE "C",
  withdraw_processing_days_min integer,
  withdraw_processing_days_max integer,
  referral_bonus_percent exact_decimal,
  referral_bonus_percent_stored boolean,
  referral_bonus_percent_kind text,
  referral_bonus_percent_raw text,
  created_at timestamptz,
  updated_at timestamptz,
  -- Keys a MongoDB document can keep that FeeRateSchema does not name.
  extra jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT uniq_fee_rates_row_id UNIQUE (row_id),
  CONSTRAINT fee_rates_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT fee_rates_system_stored_flag CHECK (system_stored IS NOT FALSE),
  CONSTRAINT fee_rates_system_stored_with_value
    CHECK (system IS NULL OR system_stored IS TRUE),
  CONSTRAINT fee_rates_system_text CHECK ((
    CASE
      WHEN system_kind IS NULL THEN system_raw IS NULL
      WHEN system_kind = 'number' THEN
        system IS NOT NULL AND system_raw IS NULL
        AND system_stored IS TRUE
      WHEN system_kind = 'null' THEN
        system IS NULL AND system_raw IS NULL
        AND system_stored IS TRUE
      WHEN system_kind = 'text' THEN
        system IS NULL AND system_raw IS NOT NULL
        AND system_stored IS TRUE
      ELSE FALSE
    END
  ) IS TRUE),
  CONSTRAINT fee_rates_store_text CHECK ((
    CASE
      WHEN store_kind IS NULL THEN store_raw IS NULL
      WHEN store_kind = 'number' THEN
        store IS NOT NULL AND store_raw IS NULL
      WHEN store_kind = 'null' THEN
        store IS NULL AND store_raw IS NULL
      WHEN store_kind = 'text' THEN
        store IS NULL AND store_raw IS NOT NULL
      ELSE FALSE
    END
  ) IS TRUE),
  CONSTRAINT fee_rates_minimum_withdraw_text CHECK ((
    CASE
      WHEN minimum_withdraw_kind IS NULL THEN minimum_withdraw_raw IS NULL
      WHEN minimum_withdraw_kind = 'number' THEN
        minimum_withdraw IS NOT NULL AND minimum_withdraw_raw IS NULL
      WHEN minimum_withdraw_kind = 'null' THEN
        minimum_withdraw IS NULL AND minimum_withdraw_raw IS NULL
      WHEN minimum_withdraw_kind = 'text' THEN
        minimum_withdraw IS NULL AND minimum_withdraw_raw IS NOT NULL
      ELSE FALSE
    END
  ) IS TRUE),
  CONSTRAINT fee_rates_minimum_withdraw_thb_text CHECK ((
    CASE
      WHEN minimum_withdraw_thb_kind IS NULL THEN minimum_withdraw_thb_raw IS NULL
      WHEN minimum_withdraw_thb_kind = 'number' THEN
        minimum_withdraw_thb IS NOT NULL AND minimum_withdraw_thb_raw IS NULL
      WHEN minimum_withdraw_thb_kind = 'null' THEN
        minimum_withdraw_thb IS NULL AND minimum_withdraw_thb_raw IS NULL
      WHEN minimum_withdraw_thb_kind = 'text' THEN
        minimum_withdraw_thb IS NULL AND minimum_withdraw_thb_raw IS NOT NULL
      ELSE FALSE
    END
  ) IS TRUE),
  CONSTRAINT fee_rates_minimum_withdraw_usd_text CHECK ((
    CASE
      WHEN minimum_withdraw_usd_kind IS NULL THEN minimum_withdraw_usd_raw IS NULL
      WHEN minimum_withdraw_usd_kind = 'number' THEN
        minimum_withdraw_usd IS NOT NULL AND minimum_withdraw_usd_raw IS NULL
      WHEN minimum_withdraw_usd_kind = 'null' THEN
        minimum_withdraw_usd IS NULL AND minimum_withdraw_usd_raw IS NULL
      WHEN minimum_withdraw_usd_kind = 'text' THEN
        minimum_withdraw_usd IS NULL AND minimum_withdraw_usd_raw IS NOT NULL
      ELSE FALSE
    END
  ) IS TRUE),
  CONSTRAINT fee_rates_fee_withdraw_thb_text CHECK ((
    CASE
      WHEN fee_withdraw_thb_kind IS NULL THEN fee_withdraw_thb_raw IS NULL
      WHEN fee_withdraw_thb_kind = 'number' THEN
        fee_withdraw_thb IS NOT NULL AND fee_withdraw_thb_raw IS NULL
      WHEN fee_withdraw_thb_kind = 'null' THEN
        fee_withdraw_thb IS NULL AND fee_withdraw_thb_raw IS NULL
      WHEN fee_withdraw_thb_kind = 'text' THEN
        fee_withdraw_thb IS NULL AND fee_withdraw_thb_raw IS NOT NULL
      ELSE FALSE
    END
  ) IS TRUE),
  CONSTRAINT fee_rates_fee_withdraw_usd_text CHECK ((
    CASE
      WHEN fee_withdraw_usd_kind IS NULL THEN fee_withdraw_usd_raw IS NULL
      WHEN fee_withdraw_usd_kind = 'number' THEN
        fee_withdraw_usd IS NOT NULL AND fee_withdraw_usd_raw IS NULL
      WHEN fee_withdraw_usd_kind = 'null' THEN
        fee_withdraw_usd IS NULL AND fee_withdraw_usd_raw IS NULL
      WHEN fee_withdraw_usd_kind = 'text' THEN
        fee_withdraw_usd IS NULL AND fee_withdraw_usd_raw IS NOT NULL
      ELSE FALSE
    END
  ) IS TRUE),
  CONSTRAINT fee_rates_max_cap_stored_flag CHECK (max_cap_stored IS NOT FALSE),
  CONSTRAINT fee_rates_max_cap_stored_with_value
    CHECK (max_cap IS NULL OR max_cap_stored IS TRUE),
  CONSTRAINT fee_rates_max_cap_text CHECK ((
    CASE
      WHEN max_cap_kind IS NULL THEN max_cap_raw IS NULL
      WHEN max_cap_kind = 'number' THEN
        max_cap IS NOT NULL AND max_cap_raw IS NULL
        AND max_cap_stored IS TRUE
      WHEN max_cap_kind = 'null' THEN
        max_cap IS NULL AND max_cap_raw IS NULL
        AND max_cap_stored IS TRUE
      WHEN max_cap_kind = 'text' THEN
        max_cap IS NULL AND max_cap_raw IS NOT NULL
        AND max_cap_stored IS TRUE
      ELSE FALSE
    END
  ) IS TRUE),
  CONSTRAINT fee_rates_global_max_cap_percent_text CHECK ((
    CASE
      WHEN global_max_cap_percent_kind IS NULL THEN global_max_cap_percent_raw IS NULL
      WHEN global_max_cap_percent_kind = 'number' THEN
        global_max_cap_percent IS NOT NULL AND global_max_cap_percent_raw IS NULL
      WHEN global_max_cap_percent_kind = 'null' THEN
        global_max_cap_percent IS NULL AND global_max_cap_percent_raw IS NULL
      WHEN global_max_cap_percent_kind = 'text' THEN
        global_max_cap_percent IS NULL AND global_max_cap_percent_raw IS NOT NULL
      ELSE FALSE
    END
  ) IS TRUE),
  CONSTRAINT fee_rates_global_max_cap_amount_text CHECK ((
    CASE
      WHEN global_max_cap_amount_kind IS NULL THEN global_max_cap_amount_raw IS NULL
      WHEN global_max_cap_amount_kind = 'number' THEN
        global_max_cap_amount IS NOT NULL AND global_max_cap_amount_raw IS NULL
      WHEN global_max_cap_amount_kind = 'null' THEN
        global_max_cap_amount IS NULL AND global_max_cap_amount_raw IS NULL
      WHEN global_max_cap_amount_kind = 'text' THEN
        global_max_cap_amount IS NULL AND global_max_cap_amount_raw IS NOT NULL
      ELSE FALSE
    END
  ) IS TRUE),
  CONSTRAINT fee_rates_global_withdraw_fee_text CHECK ((
    CASE
      WHEN global_withdraw_fee_kind IS NULL THEN global_withdraw_fee_raw IS NULL
      WHEN global_withdraw_fee_kind = 'number' THEN
        global_withdraw_fee IS NOT NULL AND global_withdraw_fee_raw IS NULL
      WHEN global_withdraw_fee_kind = 'null' THEN
        global_withdraw_fee IS NULL AND global_withdraw_fee_raw IS NULL
      WHEN global_withdraw_fee_kind = 'text' THEN
        global_withdraw_fee IS NULL AND global_withdraw_fee_raw IS NOT NULL
      ELSE FALSE
    END
  ) IS TRUE),
  CONSTRAINT fee_rates_global_minimum_withdraw_text CHECK ((
    CASE
      WHEN global_minimum_withdraw_kind IS NULL THEN global_minimum_withdraw_raw IS NULL
      WHEN global_minimum_withdraw_kind = 'number' THEN
        global_minimum_withdraw IS NOT NULL AND global_minimum_withdraw_raw IS NULL
      WHEN global_minimum_withdraw_kind = 'null' THEN
        global_minimum_withdraw IS NULL AND global_minimum_withdraw_raw IS NULL
      WHEN global_minimum_withdraw_kind = 'text' THEN
        global_minimum_withdraw IS NULL AND global_minimum_withdraw_raw IS NOT NULL
      ELSE FALSE
    END
  ) IS TRUE),
  CONSTRAINT fee_rates_referral_bonus_percent_stored_flag
    CHECK (referral_bonus_percent_stored IS NOT FALSE),
  CONSTRAINT fee_rates_referral_bonus_percent_stored_with_value CHECK ((
    (
      referral_bonus_percent_stored IS NULL
      AND referral_bonus_percent_kind IS NULL
      AND referral_bonus_percent_raw IS NULL
      AND referral_bonus_percent IS NULL
    )
    OR (
      referral_bonus_percent_stored IS TRUE
      AND referral_bonus_percent IS NOT NULL
      AND referral_bonus_percent_raw IS NULL
      AND (
        referral_bonus_percent_kind IS NULL
        OR referral_bonus_percent_kind = 'number'
      )
    )
    OR (
      referral_bonus_percent_stored IS TRUE
      AND referral_bonus_percent IS NULL
      AND referral_bonus_percent_raw IS NULL
      AND (
        referral_bonus_percent_kind IS NULL
        OR referral_bonus_percent_kind = 'null'
      )
    )
    OR (
      referral_bonus_percent_stored IS TRUE
      AND referral_bonus_percent_kind = 'text'
      AND referral_bonus_percent IS NULL
      AND referral_bonus_percent_raw IS NOT NULL
    )
  ) IS TRUE),
  CONSTRAINT fee_rates_withdraw_regions_array
    CHECK (withdraw_regions IS NULL OR jsonb_typeof(withdraw_regions) = 'array')
);
