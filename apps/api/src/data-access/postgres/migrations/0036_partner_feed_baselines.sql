-- #6413 Part 4a: one row per network. The MongoDB _id is exact text
-- (including the accesstrade seed); its primary key is the sole index.
--
-- Reader seeds include fractional and negative counts (12.5, 2.5 and -1).
-- Refusal reasons also include the legacy value 'other'. The guard writes
-- only its current verdict reasons. Keep the stored values unrestricted.
--
-- raw_fields preserves out-of-type values and undeclared keys as an object
-- keyed by MongoDB path. An entry with a JSON null marks a stored null;
-- a NULL typed column with no entry means the path is missing. A path
-- cannot be present in both representations. Store actual dates in the
-- timestamptz columns, and legacy text dates verbatim in raw_fields.
--
-- Mongoose supplies timestamps and __v on the upsert. Earlier raw rows can
-- omit either, so the columns are nullable and the writer supplies them.
CREATE TABLE partner_feed_baselines (
  id text COLLATE "C" PRIMARY KEY,
  last_good_count double precision,
  last_good_at timestamptz,
  last_refused_count double precision,
  last_refused_at timestamptz,
  last_refused_why text COLLATE "C",
  accepted_count double precision,
  accepted_previous_count double precision,
  accepted_refused_at timestamptz,
  accepted_at timestamptz,
  accepted_by_id text,
  accepted_by_label text,
  accepted_reason text,
  created_at timestamptz,
  updated_at timestamptz,
  version integer,
  raw_fields jsonb,

  CONSTRAINT pfb_accepted_by_id_length CHECK (char_length(accepted_by_id) <= 128),
  CONSTRAINT pfb_accepted_by_label_length CHECK (char_length(accepted_by_label) <= 320),
  CONSTRAINT pfb_accepted_reason_length CHECK (char_length(accepted_reason) <= 500),
  CONSTRAINT pfb_raw_fields_shape CHECK ((
    raw_fields IS NULL OR (
      jsonb_typeof(raw_fields) = 'object'
      AND NOT (raw_fields ? '_id')
      AND jsonb_typeof(raw_fields -> 'accepted_by_id') IS DISTINCT FROM 'string'
      AND jsonb_typeof(raw_fields -> 'accepted_by_label') IS DISTINCT FROM 'string'
      AND jsonb_typeof(raw_fields -> 'accepted_reason') IS DISTINCT FROM 'string'
    )
  ) IS TRUE),
  CONSTRAINT pfb_raw_fields_overlap CHECK ((
    raw_fields IS NULL OR NOT (raw_fields ?| array_remove(ARRAY[
      CASE WHEN last_good_count IS NOT NULL THEN 'last_good_count' END,
      CASE WHEN last_good_at IS NOT NULL THEN 'last_good_at' END,
      CASE WHEN last_refused_count IS NOT NULL THEN 'last_refused_count' END,
      CASE WHEN last_refused_at IS NOT NULL THEN 'last_refused_at' END,
      CASE WHEN last_refused_why IS NOT NULL THEN 'last_refused_why' END,
      CASE WHEN accepted_count IS NOT NULL THEN 'accepted_count' END,
      CASE WHEN accepted_previous_count IS NOT NULL THEN 'accepted_previous_count' END,
      CASE WHEN accepted_refused_at IS NOT NULL THEN 'accepted_refused_at' END,
      CASE WHEN accepted_at IS NOT NULL THEN 'accepted_at' END,
      CASE WHEN accepted_by_id IS NOT NULL THEN 'accepted_by_id' END,
      CASE WHEN accepted_by_label IS NOT NULL THEN 'accepted_by_label' END,
      CASE WHEN accepted_reason IS NOT NULL THEN 'accepted_reason' END,
      CASE WHEN created_at IS NOT NULL THEN 'createdAt' END,
      CASE WHEN updated_at IS NOT NULL THEN 'updatedAt' END,
      CASE WHEN version IS NOT NULL THEN '__v' END
    ], NULL))
  ) IS TRUE)
);
