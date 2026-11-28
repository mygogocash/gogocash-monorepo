-- Memberships and membership tiers (#6417 Part 6a). The same data as the
-- MongoDB collections `memberships` and `membership_tiers`
-- (admin/membership/schemas/membership.schema.ts and membership-tier.schema.ts).
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- Departures from the 0005 null rule (`required` is NOT NULL). The membership
-- contract and the PDPA gather recording store rows that omit fields Mongoose
-- marks required: `tier_id`, `start_date`, `end_date` and
-- `tier_assignment_started_at` (a PDPA row is `_id`, `user_id` and one partial
-- period). Those columns are nullable. NULL is the field not stored. A stored
-- null and a missing field are one SQL NULL here: the contract's answers treat
-- `source` null and a missing `source` the same (both are an admin membership),
-- and `will_renew` null and a missing `will_renew` the same (`renews: false`
-- matches both). `created_at` null and a missing `createdAt` are the same SQL
-- NULL: the created-since filter leaves both out and no answer reads them apart.
-- No marker column. `user_id` and a tier's `name` stay NOT NULL: no contract
-- row omits them, and a tier with no name is refused.
--
-- Mongoose defaults stay the API's. No SQL default: a row inserted without
-- `status`, `source`, `price`, `currency`, `is_active`, `sort_order` or the
-- fence stores NULL, not active, admin, 0, THB or true.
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
-- Text is COLLATE "C" so equality matches bytes. The match rules and the
-- enums are CHECKs: `source` is admin or revenuecat, `provider_environment`
-- is production or sandbox, `provider_management_url` starts with `https://`,
-- and `provider_snapshot_sha256` is 64 lowercase hex. `status` is not an enum
-- (the contract stores `Cancelled`). MongoDB trims and lowercases on a
-- document save; this table stores the text it is given.
--
-- `__v` is not a column. `extra` on a tier holds keys the schema does not
-- name: the membership contract stores `legacy_note` and reads it back.
-- `assignment_fence` is a plain integer. MongoDB `select: false` is the
-- reader's omission, not a column property. The schema sets `autoIndex:
-- false`; the two indexes below are the ones production builds by script.
--
-- `price` and `cashback_bonus_percent` are exact_decimal (0005).

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE memberships (
  id text COLLATE "C" PRIMARY KEY,
  -- One membership per member. The contract never omits it.
  user_id text COLLATE "C" NOT NULL,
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
  CONSTRAINT memberships_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT memberships_user_id_objectid CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT memberships_tier_id_objectid
    CHECK (tier_id IS NULL OR tier_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT memberships_source_known
    CHECK (source IS NULL OR source IN ('admin', 'revenuecat')),
  CONSTRAINT memberships_provider_environment_known
    CHECK (
      provider_environment IS NULL
      OR provider_environment IN ('production', 'sandbox')
    ),
  CONSTRAINT memberships_provider_management_url_https
    CHECK (
      provider_management_url IS NULL
      OR provider_management_url ~ '^https://'
    ),
  CONSTRAINT memberships_provider_snapshot_sha256_hex
    CHECK (
      provider_snapshot_sha256 IS NULL
      OR provider_snapshot_sha256 ~ '^[a-f0-9]{64}$'
    ),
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

-- The MongoDB unique index `uniq_membership_user_id` (user_id). Plain unique:
-- user_id is NOT NULL, so NULLS NOT DISTINCT would not change a row.
CREATE UNIQUE INDEX uniq_membership_user_id ON memberships (user_id);

-- The MongoDB index `gogopass_revenuecat_refresh`. Not unique. The partial
-- filter `{ source: 'revenuecat', provider_app_user_id: { $type: 'string' } }`
-- is `source = 'revenuecat' AND provider_app_user_id IS NOT NULL`: on a text
-- column a missing field and a stored null are both NULL, and a string,
-- including the empty string, is not.
CREATE INDEX gogopass_revenuecat_refresh ON memberships (
  source,
  provider_environment,
  provider_entitlement_id,
  provider_product_id,
  last_verified_at,
  id
) WHERE source = 'revenuecat' AND provider_app_user_id IS NOT NULL;

CREATE TABLE membership_tiers (
  id text COLLATE "C" PRIMARY KEY,
  name text COLLATE "C" NOT NULL,
  price exact_decimal,
  currency text COLLATE "C",
  benefits text[],
  cashback_bonus_percent exact_decimal,
  is_active boolean,
  sort_order integer,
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
