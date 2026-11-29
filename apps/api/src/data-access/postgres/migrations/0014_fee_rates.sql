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
--   is nullable. An explicit NULL stays NULL.
-- - A Mongoose default that the schema fills at write time is a SQL DEFAULT:
--   `withdraw_regions` [], `global_max_cap_mode` 'percent', the two global
--   Max cap numbers 0, `global_max_cap_currency` 'THB', processing days 3
--   and 5, and `referral_bonus_percent` 10. Omitting the column stores the
--   default. A region rule's `max_cap_*` defaults live inside the jsonb
--   array; the column default does not fill them.
-- - `system`, `max_cap` and `referral_bonus_percent` keep a presence marker
--   and a kind plus a raw text column. The marker is true when the field
--   was stored, including a stored null, and null when the field is missing.
--   Kind `text` keeps the original characters in `*_raw` and leaves the
--   number null, so `'30'`, `'1000'` and `'20'` are not folded into the
--   decimal. The other amount columns have the same kind and raw pair:
--   MongoDB can store text in any Number path.
-- - `extra` holds keys the Mongoose schema does not name. Compare reads
--   `note`. Brand pages reads `user`.
-- - Every amount, fee, cap, rate and percent column is `exact_decimal` when
--   the stored value is a number. The domain refuses NaN and both
--   infinities, which a Mongoose Number does not keep.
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
  withdraw_regions jsonb DEFAULT '[]'::jsonb,
  global_max_cap_mode text COLLATE "C" DEFAULT 'percent',
  global_max_cap_percent exact_decimal DEFAULT 0,
  global_max_cap_percent_kind text,
  global_max_cap_percent_raw text,
  global_max_cap_amount exact_decimal DEFAULT 0,
  global_max_cap_amount_kind text,
  global_max_cap_amount_raw text,
  global_max_cap_currency text COLLATE "C" DEFAULT 'THB',
  global_withdraw_fee exact_decimal,
  global_withdraw_fee_kind text,
  global_withdraw_fee_raw text,
  global_minimum_withdraw exact_decimal,
  global_minimum_withdraw_kind text,
  global_minimum_withdraw_raw text,
  global_withdraw_currency text COLLATE "C",
  withdraw_processing_days_min integer DEFAULT 3,
  withdraw_processing_days_max integer DEFAULT 5,
  referral_bonus_percent exact_decimal DEFAULT 10,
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
  CONSTRAINT fee_rates_system_text CHECK (
    (system_raw IS NULL AND system_kind IS DISTINCT FROM 'text')
    OR (
      system_kind = 'text'
      AND system IS NULL
      AND system_raw IS NOT NULL
      AND system_stored IS TRUE
    )
  ),
  CONSTRAINT fee_rates_store_text CHECK (
    (store_raw IS NULL AND store_kind IS DISTINCT FROM 'text')
    OR (store_kind = 'text' AND store IS NULL AND store_raw IS NOT NULL)
  ),
  CONSTRAINT fee_rates_minimum_withdraw_text CHECK (
    (minimum_withdraw_raw IS NULL AND minimum_withdraw_kind IS DISTINCT FROM 'text')
    OR (
      minimum_withdraw_kind = 'text'
      AND minimum_withdraw IS NULL
      AND minimum_withdraw_raw IS NOT NULL
    )
  ),
  CONSTRAINT fee_rates_minimum_withdraw_thb_text CHECK (
    (
      minimum_withdraw_thb_raw IS NULL
      AND minimum_withdraw_thb_kind IS DISTINCT FROM 'text'
    )
    OR (
      minimum_withdraw_thb_kind = 'text'
      AND minimum_withdraw_thb IS NULL
      AND minimum_withdraw_thb_raw IS NOT NULL
    )
  ),
  CONSTRAINT fee_rates_minimum_withdraw_usd_text CHECK (
    (
      minimum_withdraw_usd_raw IS NULL
      AND minimum_withdraw_usd_kind IS DISTINCT FROM 'text'
    )
    OR (
      minimum_withdraw_usd_kind = 'text'
      AND minimum_withdraw_usd IS NULL
      AND minimum_withdraw_usd_raw IS NOT NULL
    )
  ),
  CONSTRAINT fee_rates_fee_withdraw_thb_text CHECK (
    (
      fee_withdraw_thb_raw IS NULL
      AND fee_withdraw_thb_kind IS DISTINCT FROM 'text'
    )
    OR (
      fee_withdraw_thb_kind = 'text'
      AND fee_withdraw_thb IS NULL
      AND fee_withdraw_thb_raw IS NOT NULL
    )
  ),
  CONSTRAINT fee_rates_fee_withdraw_usd_text CHECK (
    (
      fee_withdraw_usd_raw IS NULL
      AND fee_withdraw_usd_kind IS DISTINCT FROM 'text'
    )
    OR (
      fee_withdraw_usd_kind = 'text'
      AND fee_withdraw_usd IS NULL
      AND fee_withdraw_usd_raw IS NOT NULL
    )
  ),
  CONSTRAINT fee_rates_max_cap_stored_flag CHECK (max_cap_stored IS NOT FALSE),
  CONSTRAINT fee_rates_max_cap_stored_with_value
    CHECK (max_cap IS NULL OR max_cap_stored IS TRUE),
  CONSTRAINT fee_rates_max_cap_text CHECK (
    (max_cap_raw IS NULL AND max_cap_kind IS DISTINCT FROM 'text')
    OR (
      max_cap_kind = 'text'
      AND max_cap IS NULL
      AND max_cap_raw IS NOT NULL
      AND max_cap_stored IS TRUE
    )
  ),
  CONSTRAINT fee_rates_global_max_cap_percent_text CHECK (
    (
      global_max_cap_percent_raw IS NULL
      AND global_max_cap_percent_kind IS DISTINCT FROM 'text'
    )
    OR (
      global_max_cap_percent_kind = 'text'
      AND global_max_cap_percent IS NULL
      AND global_max_cap_percent_raw IS NOT NULL
    )
  ),
  CONSTRAINT fee_rates_global_max_cap_amount_text CHECK (
    (
      global_max_cap_amount_raw IS NULL
      AND global_max_cap_amount_kind IS DISTINCT FROM 'text'
    )
    OR (
      global_max_cap_amount_kind = 'text'
      AND global_max_cap_amount IS NULL
      AND global_max_cap_amount_raw IS NOT NULL
    )
  ),
  CONSTRAINT fee_rates_global_withdraw_fee_text CHECK (
    (
      global_withdraw_fee_raw IS NULL
      AND global_withdraw_fee_kind IS DISTINCT FROM 'text'
    )
    OR (
      global_withdraw_fee_kind = 'text'
      AND global_withdraw_fee IS NULL
      AND global_withdraw_fee_raw IS NOT NULL
    )
  ),
  CONSTRAINT fee_rates_global_minimum_withdraw_text CHECK (
    (
      global_minimum_withdraw_raw IS NULL
      AND global_minimum_withdraw_kind IS DISTINCT FROM 'text'
    )
    OR (
      global_minimum_withdraw_kind = 'text'
      AND global_minimum_withdraw IS NULL
      AND global_minimum_withdraw_raw IS NOT NULL
    )
  ),
  CONSTRAINT fee_rates_referral_bonus_percent_stored_flag
    CHECK (referral_bonus_percent_stored IS NOT FALSE),
  CONSTRAINT fee_rates_referral_bonus_percent_stored_with_value CHECK (
    (
      referral_bonus_percent_stored IS NULL
      AND referral_bonus_percent_kind IS NULL
      AND referral_bonus_percent_raw IS NULL
      AND referral_bonus_percent = 10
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
  ),
  CONSTRAINT fee_rates_withdraw_regions_array
    CHECK (withdraw_regions IS NULL OR jsonb_typeof(withdraw_regions) = 'array')
);
