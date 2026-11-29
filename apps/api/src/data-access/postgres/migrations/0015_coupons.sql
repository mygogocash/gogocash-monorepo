-- Coupons (#6412 Part 6a). The same documents as the MongoDB collection
-- `coupons` (offer/schemas/coupon.schema.ts). DDL only: no adapter.
--
-- Names are not qualified: the runner picks the schema through search_path.
--
-- Departures from the 0005 null rule (0005_core_users.sql):
-- - `name`, `start_date` and `end_date` are required on the Mongoose schema
--   and would be NOT NULL under 0005. They are nullable. A reader's harness
--   stores a coupon that leaves `start_date` and `end_date` out
--   (describeCouponInsightsLegacyCountContract), and the public-read
--   contract stores a coupon that leaves `quantity_used` and `disabled` out
--   and reads those keys back as absent. NULL is a field that is not stored.
-- - `quantity_used` (Mongoose default 0) and `disabled` (Mongoose default
--   false) have no SQL DEFAULT. 0005 leaves a Mongoose default to the writer.
--   NULL is a field that is not stored. The public-read contract deletes
--   both and expects the keys absent. The save path does not send
--   `quantity_used`; the API fills 0.
-- - `offer_id` and `archived_at` keep a stored null apart from a missing
--   field (offer-coupon-read and offer-coupon-write contracts).
--   `offer_id_present` and `archived_at_present` are the markers, the role
--   `user_id_kind` plays in 0003_points.sql. Each defaults to false, so an
--   insert that omits the column stores a missing field. A true marker with
--   a null value is a stored null. The presence CHECKs refuse a value whose
--   marker says the field is missing.
-- - `quantity_used >= 0`, the `discount_type` enum and the 24-hex id checks
--   are CHECKs. 0005 would leave enum and min to the API. This table's plan
--   requires them. An `offer_id` that is not 24 lowercase hex is refused,
--   including the write-contract harness value `not-an-id`.
--
-- `__v` is Mongoose's version key. This table has no column for it: a named
-- exclusion. The brand-pages contract answers a stored `__v`. No production
-- reader in offer/, admin/brand-pages/ or flash-sale/ reads `__v`,
-- `legacy_note`, `note`, `start_at` or `expire_at`. Those contract seeds are
-- named in the PR and are not columns in this slice. The Mongoose virtual
-- `id` is the same value as `_id`.
--
-- No secondary index and no unique key beyond `_id`. The schema declares
-- none. `id` is that `_id`. `offer_id` has no foreign key: `offers` is not
-- on main yet.
--
-- Text is COLLATE "C" so a case-variant `code` is a second value, as MongoDB
-- compares strings by bytes. `start_date`, `end_date`, `start_time` and
-- `end_time` stay text: they are strings on MongoDB. `archived_at`,
-- `created_at` and `updated_at` are timestamptz. A writer binds
-- `toISOString()::timestamptz` and reads them with `AT TIME ZONE 'UTC'`.
--
-- `discount`, `max_cap`, `quantity` and `usage_per_user` are exact_decimal.
-- `quantity` is a Mongoose Number the save path stores unrounded
-- (`UpdateCouponDto` is `@IsNumber()` with no `@IsInt` or `@Max`).
-- `usage_per_user` is `@IsInt() @Min(1)` with no `@Max`. `normalizeStrictNumber`
-- turns a numeric string into a JavaScript number, so `"9999999999999999999"`
-- and `"9223372036854775807"` pass `@IsInt()` and exceed bigint. exact_decimal
-- keeps every finite value. The DTO still refuses a fraction. `quantity_used`
-- stays integer: the insights
-- contract reads a non-number as 0, and the min CHECK is the schema's
-- `min: 0`. `created_at` and `updated_at` have no SQL default. Mongoose
-- stamps them; `DEFAULT now()` would be the database clock.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE coupons (
  id text COLLATE "C" PRIMARY KEY,
  name text COLLATE "C",
  description text COLLATE "C",
  code text COLLATE "C",
  code_enabled boolean,
  offer_id text COLLATE "C",
  -- False: `offer_id` is not stored. True and null: a stored null.
  offer_id_present boolean NOT NULL DEFAULT false,
  start_date text COLLATE "C",
  end_date text COLLATE "C",
  start_time text COLLATE "C",
  end_time text COLLATE "C",
  eligibility text COLLATE "C",
  min_spend text COLLATE "C",
  min_spend_currency text COLLATE "C",
  max_cap exact_decimal,
  max_cap_enabled boolean,
  max_cap_currency text COLLATE "C",
  discount exact_decimal,
  discount_type text COLLATE "C",
  discount_currency text COLLATE "C",
  -- Any finite double the save path stores. Not integer: 2.5 and
  -- 3000000000 are both accepted by UpdateCouponDto.
  quantity exact_decimal,
  unlimited_amount_enabled boolean,
  one_time_use_enabled boolean,
  -- Every finite number the save path stores, including past 2^63-1.
  -- A fraction is refused by the DTO, not by this column.
  usage_per_user exact_decimal,
  -- Mongoose default 0 stays with the writer. NULL is a missing field.
  quantity_used integer,
  -- Mongoose default false stays with the writer. NULL is a missing field.
  disabled boolean,
  archived_at timestamptz,
  -- False: `archived_at` is not stored. True and null: a stored null,
  -- which the reads treat as archived.
  archived_at_present boolean NOT NULL DEFAULT false,
  archived_by_admin_id text COLLATE "C",
  archived_by_admin_email text COLLATE "C",
  link text COLLATE "C",
  terms_and_conditions text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT coupons_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT coupons_offer_id_objectid CHECK (
    offer_id IS NULL OR offer_id ~ '^[0-9a-f]{24}$'
  ),
  CONSTRAINT coupons_offer_id_presence CHECK (
    offer_id IS NULL OR offer_id_present
  ),
  CONSTRAINT coupons_quantity_used_min CHECK (quantity_used >= 0),
  CONSTRAINT coupons_discount_type CHECK (
    discount_type IS NULL OR discount_type IN ('percent', 'cash')
  ),
  CONSTRAINT coupons_archived_at_presence CHECK (
    archived_at IS NULL OR archived_at_present
  )
);
