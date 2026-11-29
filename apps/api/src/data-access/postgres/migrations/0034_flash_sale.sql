-- Flash Sale (#6411 Part 4a). Names are unqualified so the migration runner
-- picks the schema through search_path.
--
-- Raw campaign seeds can omit market, starts_at, createdAt, updatedAt and
-- __v. Store their absence as SQL NULL. A missing appearance is also SQL
-- NULL, while an explicit BSON null is JSON null. Both readers distinguish
-- those cases. The version key is nullable with no default.
--
-- items keeps the array's stored order and accepts legacy entries. Readers
-- interpret positions and tolerate malformed refs. The API supplies its own
-- defaults and validates appearance. Raw SQL preserves a title as supplied.
--
-- findEnabledOverlap uses a bare findOne and names the first clash it sees.
-- seq gives the future reader insertion order even when ids and timestamps
-- tie or sort differently. It is internal and is not a MongoDB path.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE flash_sale_campaigns (
  id text COLLATE "C" PRIMARY KEY,
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  market text COLLATE "C",
  title text NOT NULL,
  subtitle text,
  starts_at timestamptz,
  ends_at timestamptz NOT NULL,
  enabled boolean NOT NULL,
  items jsonb,
  appearance jsonb,
  created_by text NOT NULL,
  updated_by text NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  version integer,
  CONSTRAINT flash_sale_campaigns_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT flash_sale_campaigns_market_check CHECK (market ~ '^[A-Z]{2}$'),
  CONSTRAINT flash_sale_campaigns_title_len CHECK (char_length(title) <= 40),
  CONSTRAINT flash_sale_campaigns_subtitle_len CHECK (char_length(subtitle) <= 60),
  CONSTRAINT flash_sale_campaigns_window_check CHECK (starts_at < ends_at)
);

CREATE INDEX flash_sale_market_window
  ON flash_sale_campaigns (market, enabled, starts_at, ends_at);

-- The validator-free upserts key on exact market text and supply the
-- revision explicitly. This collection has no timestamps or version key.
CREATE TABLE flash_sale_market_locks (
  id text COLLATE "C" PRIMARY KEY,
  rev double precision NOT NULL
);
