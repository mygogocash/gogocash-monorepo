-- The brand terms history (#6420 Part 1b, DDL only): one row in
-- `brand_terms_versions` for each MongoDB `brand_terms_versions` document
-- (withdraw/schemas/brand-terms-version.schema.ts:19-74, class
-- BrandTermsVersion, `timestamps: { createdAt: 'recorded_at', updatedAt:
-- false }`, `__v` kept). Append-only: the Fee Structure save
-- (admin.service.ts), the offer save port and the brand save append a
-- version, and nothing updates or deletes one. No port reads or writes this
-- table yet: the readers and writers come in their own slices (#6417 Parts
-- 10g and 10h, the conversion-ingest adapter, #6420 Part 12).
--
-- Names are not qualified: the runner picks the schema through search_path.
--
-- The rules are those of 0005_core_users.sql (lines 10 to 39), with each
-- departure named where it is made:
-- - Null is a field that is not stored, and no column has a default: the
--   Mongoose defaults (`actor_id`, `actor_label`, `actor_role` null) and the
--   `recorded_at` stamp stay the API's. Departure: `scope`, `before` and
--   `after` are nullable although Mongoose says `required`, because the
--   conversion-ingest contract and recorded specs store versions without
--   them; `effective_from` is nullable because a text, a number or a stored
--   null sits beside it (below).
-- - Departure: `scope` has no CHECK. Its enum is not a closed set: the admin
--   offer review contract stores `scope: 'offers'`.
-- - Departure: `effective_from` (a Date path) also keeps the number and the
--   text the review contract and recording store (7, 9, ISO text, 'not a
--   date'), in `effective_from_raw` as stored. The stamp's `$gt` matches a
--   date only, and the history sorts by BSON type: a date, then a text, then
--   a number, then none. `effective_from_kind` says which: 'date', 'string',
--   'number', 'null' (a stored null) or NULL (no field).
-- - Departure: `offer_id` (a Number id) is exact_decimal, not bigint: the
--   save copies any finite offer number (withdraw/brand-terms-versions.ts:
--   209-213), and partner ids above 2^31 occur. The review contract also
--   stores the text '7001', and a stored null beside a missing field, which
--   offerTermsVersions answers apart. `offer_id_kind` says 'number',
--   'string' (the text is in `offer_id_text`), 'null' or NULL (no field).
-- - Departure: `actor_label` and `actor_role` (String paths) are jsonb, so a
--   stored number (7, 42) keeps its type. `before` and `after` (Mixed) are
--   jsonb too, holding an object or the text the review contract stores. In
--   these four, SQL NULL is no field and a jsonb null is a stored null.
--   `actor_id` is text, and `actor_id_is_null` is true only for a stored
--   null (the 0023 marker): no field leaves both NULL, and false is neither.
-- - Ids. `id` (`_id`), `fee_rate_id` (the Fee Structure `_id` as hex text,
--   admin.service.ts:3170) and `offer_ref` (a Mixed ObjectId path that
--   Mongoose never casts, audit/mixed-object-id-paths.ts:585-590) hold 24
--   lowercase hex, checked. No foreign key: MongoDB has none.
-- - Departure: `version` is Mongoose `__v`: 0 on a version a writer creates,
--   NULL when the document has none, never a default. `extra` holds the
--   top-level keys the schema does not declare (the stamp seed's `kind`,
--   `fee_percent` and `global_max_cap`): a non-empty object with no declared
--   key, or NULL when the document has none.
-- - Exact-text keys and the kind markers are COLLATE "C", the byte order in
--   which MongoDB compares strings.
--
-- Every read sorts with an `_id` tie-break (withdraw/brand-terms-versions.ts:
-- 262, admin/admin-offer-review.mongo.adapter.ts:248), so the table needs no
-- write-order column. Bind a time as toISOString()::timestamptz and read it
-- AT TIME ZONE 'UTC'.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE brand_terms_versions (
  id text COLLATE "C" PRIMARY KEY,
  -- 'fee_structure' or 'offer' from the writers; free text (see above).
  scope text COLLATE "C",
  effective_from timestamptz,
  effective_from_kind text COLLATE "C",
  effective_from_raw jsonb,
  before jsonb,
  after jsonb,
  actor_id text COLLATE "C",
  actor_id_is_null boolean,
  actor_label jsonb,
  actor_role jsonb,
  -- `fee_structure` versions only.
  fee_rate_id text COLLATE "C",
  -- `offer` versions only: the offer's `_id`, its `source ?? 'involve'` and
  -- its partner id, the key the purchase stamp joins on.
  offer_ref text COLLATE "C",
  offer_source text COLLATE "C",
  offer_id exact_decimal,
  offer_id_kind text COLLATE "C",
  offer_id_text text COLLATE "C",
  -- Mongoose `timestamps.createdAt`. Nullable: a raw seed has none.
  recorded_at timestamptz,
  version integer,
  extra jsonb,
  CONSTRAINT brand_terms_versions_id_hex CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT brand_terms_versions_fee_rate_id_hex CHECK (
    fee_rate_id ~ '^[0-9a-f]{24}$'
  ),
  CONSTRAINT brand_terms_versions_offer_ref_hex CHECK (
    offer_ref ~ '^[0-9a-f]{24}$'
  ),
  CONSTRAINT brand_terms_versions_actor_id_null_marker CHECK (
    actor_id_is_null IS NULL OR (actor_id_is_null AND actor_id IS NULL)
  ),
  -- Each kind holds its value in one place, and no other value. A CHECK
  -- that is NULL passes, so the whole CASE must be TRUE.
  CONSTRAINT brand_terms_versions_effective_from_kind CHECK ((
    CASE effective_from_kind
      WHEN 'date' THEN effective_from IS NOT NULL AND effective_from_raw IS NULL
      WHEN 'string' THEN effective_from IS NULL
        AND jsonb_typeof(effective_from_raw) = 'string'
      WHEN 'number' THEN effective_from IS NULL
        AND jsonb_typeof(effective_from_raw) = 'number'
      WHEN 'null' THEN effective_from IS NULL AND effective_from_raw IS NULL
      ELSE effective_from_kind IS NULL
        AND effective_from IS NULL AND effective_from_raw IS NULL
    END
  ) IS TRUE),
  -- exact_decimal refuses NaN and +-Infinity (0005), so 'number' is finite.
  CONSTRAINT brand_terms_versions_offer_id_kind CHECK ((
    CASE offer_id_kind
      WHEN 'number' THEN offer_id IS NOT NULL AND offer_id_text IS NULL
      WHEN 'string' THEN offer_id IS NULL AND offer_id_text IS NOT NULL
      WHEN 'null' THEN offer_id IS NULL AND offer_id_text IS NULL
      ELSE offer_id_kind IS NULL AND offer_id IS NULL AND offer_id_text IS NULL
    END
  ) IS TRUE),
  CONSTRAINT brand_terms_versions_extra_object CHECK ((
    extra IS NULL
    OR (jsonb_typeof(extra) = 'object' AND extra <> '{}'::jsonb)
  ) IS TRUE),
  -- A declared path has its own column, so it never sits in `extra`.
  CONSTRAINT brand_terms_versions_extra_undeclared CHECK ((
    extra IS NULL OR NOT extra ?| ARRAY[
      '_id', '__v', 'scope', 'effective_from', 'before', 'after',
      'actor_id', 'actor_label', 'actor_role', 'fee_rate_id', 'offer_ref',
      'offer_source', 'offer_id', 'recorded_at'
    ]
  ) IS TRUE)
);

-- MongoDB's index { scope: 1, offer_source: 1, offer_id: 1,
-- effective_from: 1 } (brand-terms-version.schema.ts:69-74: no options, its
-- default name). Each key is ascending and says NULLS FIRST, as MongoDB sorts
-- a missing value lowest (0023). The offer stamp uses all four keys (a range
-- on the last); the fee stamp uses the `scope` prefix; the history uses the
-- first three (two when it also takes no partner id), and its `offer_ref`
-- filter and the id tie-breaks are outside the index.
CREATE INDEX scope_1_offer_source_1_offer_id_1_effective_from_1
  ON brand_terms_versions (
    scope NULLS FIRST,
    offer_source NULLS FIRST,
    offer_id NULLS FIRST,
    effective_from NULLS FIRST
  );
