-- Minted tracking links (#6413 Part 5a). The same rows as the MongoDB
-- collection `deeplinks` (involve/schemas/deeplink.schema.ts, `timestamps:
-- true`, `autoIndex: false`). The two indexes declared on that schema were
-- built out of band in production; this file creates them.
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- Departures from the 0005 null rule (`0005_core_users.sql`): NULL there means
-- "a field that is not stored", and `required: true` is NOT NULL. Readers of
-- this collection keep a stored null apart from a missing field, and some
-- keep a non-string apart from a string (`involve-read.port.contract.ts`,
-- `involve-storage-index.port.contract.ts`,
-- `dashboard-engagement.port.contract.ts`, `offer-delete.port.contract.ts`).
-- A kind column records which one is stored. There is no column default:
-- MongoDB's default `source` `'involve'` stays the writer's, so a legacy row
-- with no source is stored absent.
--
-- `offer_id`, `merchant_id`, `user_id` and `deeplink` are nullable for the
-- same reason. Mongoose marks them required. The delete and tracking-link
-- contracts store rows that omit `merchant_id`, `user_id` or `deeplink`, and
-- the delete contract stores `offer_id` as the number 501 and as the text
-- `'501'`, which are different values. A number lives in `offer_id`; text
-- lives in `offer_id_text` with `offer_id` NULL, so the partial unique index
-- (which keys the bigint) does not treat the text as that number.
-- `merchant_id` has no kind: no reader contract keeps a stored null, a string
-- or a number apart for it. NULL is a missing field. A non-integer is refused
-- by the bigint cast (22P02). The service writes integers.
--
-- `click_date` is `timestamptz[]` for a list of instants. A missing list, a
-- stored null, an empty list, one bare date and a non-date string are
-- different stored values (the click insights read counts only a list). The
-- bare date and the non-date string live in `click_date_scalar` as the text
-- the writer sent; the array column stays NULL so it cannot be unwound as a
-- list. `__v` and any key the schema does not declare (a `legacy_note`) are
-- not stored.
--
-- Exact-text columns are COLLATE "C" so equality matches bytes, as MongoDB
-- does, on a server whose default collation would fold case.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE deeplinks (
  -- The MongoDB `_id`, 24 lower-case hex characters.
  id text COLLATE "C" PRIMARY KEY,

  -- Affiliate programme number, or the text a raw row stored instead.
  offer_id bigint,
  offer_id_text text COLLATE "C",
  -- NULL absent, 'null' a stored null, 'number', 'string'.
  offer_id_kind text COLLATE "C",

  merchant_id bigint,

  -- 24 lower-case hex when present. 'objectid' and 'string' are different
  -- values even when the hex matches: the dashboard count treats them as two
  -- members. NULL kind is a missing field; 'null' is a stored null, which
  -- that count treats as one member and a missing field as none.
  user_id text COLLATE "C",
  user_id_kind text COLLATE "C",

  -- The minted URL. NULL is a missing field (a tracking-link row omits it).
  deeplink text COLLATE "C",

  click_date timestamptz[],
  -- NULL absent, 'array', 'null', 'date', 'text'.
  click_date_kind text COLLATE "C",
  click_date_scalar text COLLATE "C",

  -- Network. No default. NULL kind is absent (legacy rows, and the mint
  -- readers that match "involve OR missing"). 'null' is a stored null, which
  -- findLegacyGeneralDestination does not match. 'number' is the non-string
  -- the destination-identity index leaves out.
  source text COLLATE "C",
  source_kind text COLLATE "C",
  source_number double precision,

  destination_url text COLLATE "C",
  -- NULL absent, 'string' (the empty string included), 'null'.
  destination_url_kind text COLLATE "C",

  destination_hash text COLLATE "C",
  destination_hash_kind text COLLATE "C",
  destination_hash_number double precision,

  -- Mongoose `timestamps: true`. Nullable: a raw row can omit either.
  created_at timestamptz,
  updated_at timestamptz,

  CONSTRAINT deeplinks_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT deeplinks_user_id_hex CHECK (
    user_id IS NULL OR user_id ~ '^[0-9a-f]{24}$'
  ),
  -- CASE, not OR. A comparison with a null kind is null, and a CHECK
  -- treats null as success, so `kind = 'string' OR ...` would store a value
  -- whose kind was absent.
  CONSTRAINT deeplinks_user_id_kind_agrees CHECK (
    CASE
      WHEN user_id_kind IS NULL THEN user_id IS NULL
      WHEN user_id_kind = 'null' THEN user_id IS NULL
      WHEN user_id_kind = 'objectid' THEN user_id IS NOT NULL
      WHEN user_id_kind = 'string' THEN user_id IS NOT NULL
      ELSE FALSE
    END
  ),
  CONSTRAINT deeplinks_offer_id_kind_agrees CHECK (
    CASE
      WHEN offer_id_kind IS NULL THEN offer_id IS NULL AND offer_id_text IS NULL
      WHEN offer_id_kind = 'null' THEN offer_id IS NULL AND offer_id_text IS NULL
      WHEN offer_id_kind = 'number' THEN offer_id IS NOT NULL AND offer_id_text IS NULL
      WHEN offer_id_kind = 'string' THEN offer_id IS NULL AND offer_id_text IS NOT NULL
      ELSE FALSE
    END
  ),
  CONSTRAINT deeplinks_click_date_kind_agrees CHECK (
    CASE
      WHEN click_date_kind IS NULL THEN click_date IS NULL AND click_date_scalar IS NULL
      WHEN click_date_kind = 'array' THEN click_date IS NOT NULL AND click_date_scalar IS NULL
      WHEN click_date_kind = 'null' THEN click_date IS NULL AND click_date_scalar IS NULL
      WHEN click_date_kind = 'date' THEN click_date IS NULL AND click_date_scalar IS NOT NULL
      WHEN click_date_kind = 'text' THEN click_date IS NULL AND click_date_scalar IS NOT NULL
      ELSE FALSE
    END
  ),
  CONSTRAINT deeplinks_source_kind_agrees CHECK (
    CASE
      WHEN source_kind IS NULL THEN source IS NULL AND source_number IS NULL
      WHEN source_kind = 'string' THEN source IS NOT NULL AND source_number IS NULL
      WHEN source_kind = 'null' THEN source IS NULL AND source_number IS NULL
      WHEN source_kind = 'number' THEN source IS NULL AND source_number IS NOT NULL
      ELSE FALSE
    END
  ),
  -- A JS number can be NaN. PostgreSQL float8 treats NaN as equal to NaN, so
  -- this refuses it. Infinity is a number and is kept.
  CONSTRAINT deeplinks_source_number_finite CHECK (
    source_number IS NULL OR source_number <> 'NaN'::double precision
  ),
  CONSTRAINT deeplinks_destination_url_kind_agrees CHECK (
    CASE
      WHEN destination_url_kind IS NULL THEN destination_url IS NULL
      WHEN destination_url_kind = 'null' THEN destination_url IS NULL
      WHEN destination_url_kind = 'string' THEN destination_url IS NOT NULL
      ELSE FALSE
    END
  ),
  CONSTRAINT deeplinks_destination_hash_kind_agrees CHECK (
    CASE
      WHEN destination_hash_kind IS NULL THEN
        destination_hash IS NULL AND destination_hash_number IS NULL
      WHEN destination_hash_kind = 'string' THEN
        destination_hash IS NOT NULL AND destination_hash_number IS NULL
      WHEN destination_hash_kind = 'null' THEN
        destination_hash IS NULL AND destination_hash_number IS NULL
      WHEN destination_hash_kind = 'number' THEN
        destination_hash IS NULL AND destination_hash_number IS NOT NULL
      ELSE FALSE
    END
  ),
  CONSTRAINT deeplinks_destination_hash_number_finite CHECK (
    destination_hash_number IS NULL
    OR destination_hash_number <> 'NaN'::double precision
  )
);

-- MongoDB `affiliate_destination_identity_unique_v1`
-- (deeplink.schema.ts): unique on (source, user_id, offer_id, merchant_id,
-- destination_hash) where both source and destination_hash are strings
-- (`$type: 'string'`, which includes the empty string and excludes null,
-- missing and a number). NULLS NOT DISTINCT is the 0005 rule, so a row that
-- slipped into the index with a null key would collide; the WHERE keeps
-- those rows out, and two of them are both stored.
CREATE UNIQUE INDEX affiliate_destination_identity_unique_v1
  ON deeplinks (source, user_id, offer_id, merchant_id, destination_hash)
  NULLS NOT DISTINCT
  WHERE destination_hash IS NOT NULL AND source IS NOT NULL;

-- MongoDB `deeplink_owner_offer_merchant_v1`
-- (deeplink-identity-index.migration.ts): not unique. It only makes the
-- owner, offer and merchant prefix available. Two destinations for one
-- member stay two rows.
CREATE INDEX deeplink_owner_offer_merchant_v1
  ON deeplinks (user_id, offer_id, merchant_id);
