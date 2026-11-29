-- Memberships and membership tiers (#6417 Part 6a). The same data as the
-- MongoDB collections `memberships` and `membership_tiers`
-- (admin/membership/schemas/membership.schema.ts and membership-tier.schema.ts).
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- Departures from the 0005 null rule (`required` is NOT NULL). Readers on
-- main store rows that omit fields Mongoose marks required, so those columns
-- are nullable: `tier_id`, `start_date`, `end_date`,
-- `tier_assignment_started_at`, `user_id` and a tier's `name`. A customer
-- entitlement tier is stored with no name. The admin-membership recording
-- step 545 stores `user_id: null`. NULL with the key absent from
-- `stored_null_keys` is a field that is not stored.
--
-- `stored_null_keys` names the columns a reader stored as null and answers
-- apart from a missing field: `end_date`, `original_purchase_at`,
-- `provider_store` and `will_renew` (AdminGoGoPassPort). A listed key's column
-- is NULL. A key that is not listed, with a NULL column, is missing.
-- `source` null and a missing `source` are still one SQL NULL: both readers
-- that branch on source treat them as an admin membership. `created_at` null
-- and a missing `createdAt` are one SQL NULL: the created-since filter leaves
-- both out and no answer reads them apart.
--
-- Mongoose defaults stay the API's. No SQL default. An INSERT that omits
-- `status` stores NULL, which is how a raw reader seed stores a missing
-- field. An explicit NULL is the same column value; `stored_null_keys` is
-- what keeps a stored null apart from that missing field.
--
-- `provider_entitlement_periods` is one jsonb array, not a child table. NULL
-- is a missing field and `[]` is a stored empty array; a child table cannot
-- tell those apart without a marker. Array order is the period order. A period
-- may omit every field but one (the PDPA recording stores
-- `{ entitlement_id: 'gogopass' }`), so the element checks allow a missing
-- `environment` and `tier_id` and refuse a present value outside the enum or
-- the 24 hex form. Period instants are ISO-8601 text inside the array, not
-- timestamptz columns.
--
-- Text is COLLATE "C" so equality matches bytes. `source`,
-- `provider_environment`, `provider_management_url` and
-- `provider_snapshot_sha256` are unconstrained text. Readers store
-- `RevenueCat`, `Production`, `must-not-export` and, through Mongoose's
-- `match`, `''`. A period's `environment`, when present, is still only
-- `production` or `sandbox`: no reader stores another value there. `status`
-- is not an enum (the contract stores `Cancelled`). MongoDB trims and
-- lowercases on a document save; this table stores the text it is given.
-- `sort_order` is `double precision`: the tier DTO accepts any finite number.
--
-- `__v` is not a column. `extra` on each table holds keys the schema does not
-- name. A tier stores `legacy_note`. A membership stores `environment` (the
-- quest-task awards contract reads it back).
-- `assignment_fence` is a plain integer. MongoDB `select: false` is the
-- reader's omission, not a column property. The schema sets `autoIndex:
-- false`; the two indexes below are the ones production builds by script.
--
-- `price` and `cashback_bonus_percent` are exact_decimal (0005).

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE memberships (
  id text COLLATE "C" PRIMARY KEY,
  -- Nullable. The admin-membership recording stores one row with user_id null.
  -- 24 lowercase hex when present. Two nulls are one key (NULLS NOT DISTINCT).
  user_id text COLLATE "C",
  -- Nullable: the contract and the PDPA recording store a membership with no
  -- tier. 24 lowercase hex when present.
  tier_id text COLLATE "C",
  tier_assignment_started_at timestamptz,
  -- Free text. The contract stores `Cancelled` beside `cancelled`.
  status text COLLATE "C",
  start_date timestamptz,
  end_date timestamptz,
  cancelled_at timestamptz,
  cancellation_reason text COLLATE "C",
  source text COLLATE "C",
  provider_app_user_id text COLLATE "C",
  provider_entitlement_id text COLLATE "C",
  provider_product_id text COLLATE "C",
  provider_store text COLLATE "C",
  provider_management_url text COLLATE "C",
  provider_environment text COLLATE "C",
  provider_status text COLLATE "C",
  will_renew boolean,
  original_purchase_at timestamptz,
  last_verified_at timestamptz,
  provider_observed_at timestamptz,
  benefits_terminated_at timestamptz,
  -- NULL: the field is absent. `[]`: stored and empty.
  provider_entitlement_periods jsonb,
  provider_snapshot_sha256 text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  -- Keys stored as null, not merely missing. Only the four AdminGoGoPassPort
  -- answers apart. A listed key's column is NULL.
  stored_null_keys text[],
  -- Keys the Mongoose schema does not name. The quest-task awards contract
  -- stores environment and reads it back.
  extra jsonb,
  CONSTRAINT memberships_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT memberships_user_id_objectid
    CHECK (user_id IS NULL OR user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT memberships_tier_id_objectid
    CHECK (tier_id IS NULL OR tier_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT memberships_stored_null_keys_known
    CHECK (
      stored_null_keys IS NULL
      OR stored_null_keys <@ ARRAY[
        'end_date',
        'original_purchase_at',
        'provider_store',
        'will_renew'
      ]::text[]
    ),
  CONSTRAINT memberships_end_date_stored_null
    CHECK (
      stored_null_keys IS NULL
      OR NOT ('end_date' = ANY (stored_null_keys))
      OR end_date IS NULL
    ),
  CONSTRAINT memberships_original_purchase_at_stored_null
    CHECK (
      stored_null_keys IS NULL
      OR NOT ('original_purchase_at' = ANY (stored_null_keys))
      OR original_purchase_at IS NULL
    ),
  CONSTRAINT memberships_provider_store_stored_null
    CHECK (
      stored_null_keys IS NULL
      OR NOT ('provider_store' = ANY (stored_null_keys))
      OR provider_store IS NULL
    ),
  CONSTRAINT memberships_will_renew_stored_null
    CHECK (
      stored_null_keys IS NULL
      OR NOT ('will_renew' = ANY (stored_null_keys))
      OR will_renew IS NULL
    ),
  CONSTRAINT memberships_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object'),
  CONSTRAINT memberships_periods_array
    CHECK (
      provider_entitlement_periods IS NULL
      OR jsonb_typeof(provider_entitlement_periods) = 'array'
    ),
  CONSTRAINT memberships_periods_elements
    CHECK (
      provider_entitlement_periods IS NULL
      OR jsonb_typeof(provider_entitlement_periods) <> 'array'
      OR NOT jsonb_path_exists(
        provider_entitlement_periods,
        '$[*] ? (
          @.type() != "object"
          || (
            exists(@.environment)
            && @.environment.type() != "null"
            && @.environment != "production"
            && @.environment != "sandbox"
          )
          || (
            exists(@.tier_id)
            && @.tier_id.type() != "null"
            && (
              @.tier_id.type() != "string"
              || !(@.tier_id like_regex "^[a-f0-9]{24}$")
            )
          )
        )'
      )
    )
);

-- The MongoDB unique index `uniq_membership_user_id` (user_id). NULLS NOT
-- DISTINCT: MongoDB's unique index admits one missing or null user_id, and a
-- second null is the same key.
CREATE UNIQUE INDEX uniq_membership_user_id
  ON memberships (user_id) NULLS NOT DISTINCT;

-- The MongoDB index `gogopass_revenuecat_refresh`. Not unique. The partial
-- filter `{ source: 'revenuecat', provider_app_user_id: { $type: 'string' } }`
-- is `source = 'revenuecat' AND provider_app_user_id IS NOT NULL`: on a text
-- column a missing field and a stored null are both NULL, and a string,
-- including the empty string, is not. last_verified_at is NULLS FIRST: the
-- refresh read takes a missing or null verification time before any stored
-- time, which is the order of the MongoDB index.
CREATE INDEX gogopass_revenuecat_refresh ON memberships (
  source,
  provider_environment,
  provider_entitlement_id,
  provider_product_id,
  last_verified_at NULLS FIRST,
  id
) WHERE source = 'revenuecat' AND provider_app_user_id IS NOT NULL;

CREATE TABLE membership_tiers (
  id text COLLATE "C" PRIMARY KEY,
  -- Nullable. The customer-entitlement contract stores a tier with no name.
  name text COLLATE "C",
  price exact_decimal,
  currency text COLLATE "C",
  benefits text[],
  cashback_bonus_percent exact_decimal,
  is_active boolean,
  -- double precision: the tier DTO accepts any finite number, including a
  -- fraction and a value past int4. NaN and Infinity are not a service write
  -- (@IsNumber rejects them) and exact_decimal's domain is not used here.
  sort_order double precision,
  -- The assignment fence. A plain integer, nullable, no default. A missing
  -- fence stays NULL; the adapter's increment is coalesce(n, 0) + 1. No read
  -- of the port selects it (MongoDB `select: false`).
  assignment_fence integer,
  -- Keys the Mongoose schema does not name. The contract stores legacy_note.
  extra jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT membership_tiers_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT membership_tiers_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);
