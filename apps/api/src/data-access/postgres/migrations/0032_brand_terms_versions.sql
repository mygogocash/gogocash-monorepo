-- Brand terms history (#6420 Part 1b). The migration runner supplies the
-- search_path. This is append-only fee and offer history; there are no
-- foreign keys to the offer or fee collections.
--
-- Departures from the 0005 rules:
-- - Sparse seeds can omit scope, effective_from, before, after and
--   recorded_at, including fields marked required by Mongoose. The admin
--   review contract also stores scope 'offers', so there is no scope CHECK.
-- - effective_from holds a date in timestamptz, a text or number in jsonb,
--   and an explicit null in the kind marker. A NULL kind means missing.
--   History sorts dates above strings above numbers above null/missing,
--   with an id tie-break. The stamp's date range only matches dates.
-- - offer_id holds the same finite double as MongoDB, including fractions
--   and ids above 2^31. A text id stays text. An explicit null and an absent
--   id are distinct on read; only the former has kind 'null'.
-- - before and after are free-form jsonb, including a raw text before.
--   actor_label and actor_role are jsonb to preserve raw numeric seeds.
--   SQL NULL means absent; JSON null is a stored value for these columns.
--   The actor_id marker separately preserves a stored null in the text path.
-- - version holds __v if stored. extra holds undeclared top-level values,
--   including the legacy stamp seed's kind, fee_percent and global_max_cap.
-- - No SQL defaults. The writer supplies recorded_at and any API defaults.
--
-- The stamp's offer lookup and the admin history share the MongoDB
-- compound index. The fee stamp uses its scope prefix. The history
-- offer_ref filter and both id tie-breaks are outside that index.
-- Bind timestamps with toISOString()::timestamptz; read in UTC.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE brand_terms_versions (
  id text COLLATE "C" PRIMARY KEY,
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
  fee_rate_id text COLLATE "C",
  offer_ref text COLLATE "C",
  offer_source text COLLATE "C",
  offer_id double precision,
  offer_id_kind text COLLATE "C",
  offer_id_text text COLLATE "C",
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
  CONSTRAINT brand_terms_versions_effective_from_kind CHECK ((
    CASE effective_from_kind
      WHEN 'date' THEN effective_from IS NOT NULL AND effective_from_raw IS NULL
      WHEN 'number' THEN effective_from IS NULL
        AND jsonb_typeof(effective_from_raw) = 'number'
      WHEN 'string' THEN effective_from IS NULL
        AND jsonb_typeof(effective_from_raw) = 'string'
      WHEN 'null' THEN effective_from IS NULL AND effective_from_raw IS NULL
      ELSE effective_from_kind IS NULL
        AND effective_from IS NULL AND effective_from_raw IS NULL
    END
  ) IS TRUE),
  CONSTRAINT brand_terms_versions_offer_id_kind CHECK ((
    CASE offer_id_kind
      WHEN 'number' THEN offer_id > '-Infinity'::double precision
        AND offer_id < 'Infinity'::double precision AND offer_id_text IS NULL
      WHEN 'string' THEN offer_id IS NULL AND offer_id_text IS NOT NULL
      WHEN 'null' THEN offer_id IS NULL AND offer_id_text IS NULL
      ELSE offer_id_kind IS NULL AND offer_id IS NULL AND offer_id_text IS NULL
    END
  ) IS TRUE)
);

CREATE INDEX scope_1_offer_source_1_offer_id_1_effective_from_1
  ON brand_terms_versions (scope, offer_source, offer_id, effective_from);
