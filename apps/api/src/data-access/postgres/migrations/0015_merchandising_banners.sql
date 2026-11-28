-- Home banners, the All Brands carousel, page banners and landing rails
-- (#6412 Part 5g). The same fields as Banner
-- (offer/schemas/banner.schema.ts, timestamps: true) on `banners` and, as a
-- second collection of that schema, `all_brand_banners`. Page banners add
-- `target` (specific-page-banner.schema.ts). Landing rails are
-- LandingRailConfig (landing-rail-config.schema.ts), whose MongoDB
-- collection is `landingrailconfigs`.
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- Departures from the 0005 rules, each named here:
-- - Enum CHECKs. 0005 leaves an enum to the API. `link_kind_N` and `target`
--   are checked here, because this Part's cases say those enums become CHECKs.
-- - `market_kind`. The public CMS read treats a missing market and a stored
--   null as different documents (`{ market: { $exists: false } }` versus a
--   stored null, which that read refuses). One text column cannot tell them
--   apart, so `market_kind` sits beside `market`: NULL means the field is
--   not stored, 'null' means a stored null, and 'string' means `market`
--   holds the text. The unique keys stay on `market` alone, as this Part
--   specifies, so two stored nulls do not collide here. A MongoDB sparse
--   index would index an explicit null and refuse the second one.
-- - `enabled_kind` and `enabled_text` on landing rails. The public CMS read
--   stores `enabled` as a boolean, as null, as a missing field, and as the
--   string 'false', and `{ enabled: { $ne: false } }` keeps every one of
--   those except boolean false. A boolean column cannot hold the string.
-- - No SQL default. Mongoose defaults (`link_N` '', `link_kind_N`
--   'external', a rail's `market` 'TH', `title` '', `emoji` '', `link` '',
--   `card_variant` 'brandLogoBadge', `position` 0, `enabled` true,
--   `brands` []) stay the API's. NULL is a field that is not stored.
-- - `__v` is not stored. A key the schema does not declare is not stored.
-- - `position` is integer. A Mongoose Number would also store a fraction;
--   no reader contract does, and a fraction is refused by the type.
--
-- An empty `rail_id` is allowed. 0005 leaves the refusal of an empty
-- required string to the API. `target` '' still fails its enum CHECK.
-- Banner slot booleans and the other optional strings collapse a stored
-- null and a missing field: no reader contract keeps those apart.
--
-- `brands_desktop` and `brands_mobile` keep a missing list (NULL, the reader
-- falls back to `brands`) apart from an empty list (`[]`).
--
-- Timestamps are timestamptz. A writer binds `toISOString()::timestamptz`
-- and reads them with `to_char(... AT TIME ZONE 'UTC', ...)`. `start_date_N`
-- and `end_date_N` stay text, as MongoDB stores them.
--
-- Key columns, the enum texts and the marker words are COLLATE "C".
--
-- `uniq_banner_home_market` is the sparse unique index on `market`
-- (banner.schema.ts). PostgreSQL index names are schema-wide, so the
-- `all_brand_banners` twin cannot reuse that name: it is
-- `uniq_all_brand_banner_home_market`, the same column and the same
-- `WHERE market IS NOT NULL`. The MongoDB index name on that collection is
-- still `uniq_banner_home_market`.
--
-- `uniq_specific_page_banner_target_market` is UNIQUE NULLS NOT DISTINCT
-- (target, market) with no partial filter. `target` is required, so
-- MongoDB's compound sparse index keys every row, and two rows of one
-- target with no market collide. The schema comment that untagged rows stay
-- off the index does not hold.
--
-- `uniq_railid_market` is UNIQUE NULLS NOT DISTINCT (rail_id, market). The
-- MongoDB index is unique and not sparse, so two rails with one railId and
-- no market collide.

CREATE TABLE banners (
  id text COLLATE "C" PRIMARY KEY,
  start_date text,
  end_date text,
  link_1 text,
  link_2 text,
  link_3 text,
  link_4 text,
  link_5 text,
  link_kind_1 text COLLATE "C",
  link_kind_2 text COLLATE "C",
  link_kind_3 text COLLATE "C",
  link_kind_4 text COLLATE "C",
  link_kind_5 text COLLATE "C",
  image_1 text,
  image_2 text,
  image_3 text,
  image_4 text,
  image_5 text,
  enabled_1 boolean,
  enabled_2 boolean,
  enabled_3 boolean,
  enabled_4 boolean,
  enabled_5 boolean,
  start_date_1 text,
  start_date_2 text,
  start_date_3 text,
  start_date_4 text,
  start_date_5 text,
  end_date_1 text,
  end_date_2 text,
  end_date_3 text,
  end_date_4 text,
  end_date_5 text,
  market text COLLATE "C",
  -- NULL: market is not stored. 'null': a stored null. 'string': market is set.
  market_kind text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT banners_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT banners_link_kind_1 CHECK (
    link_kind_1 IS NULL OR link_kind_1 IN ('external', 'app')
  ),
  CONSTRAINT banners_link_kind_2 CHECK (
    link_kind_2 IS NULL OR link_kind_2 IN ('external', 'app')
  ),
  CONSTRAINT banners_link_kind_3 CHECK (
    link_kind_3 IS NULL OR link_kind_3 IN ('external', 'app')
  ),
  CONSTRAINT banners_link_kind_4 CHECK (
    link_kind_4 IS NULL OR link_kind_4 IN ('external', 'app')
  ),
  CONSTRAINT banners_link_kind_5 CHECK (
    link_kind_5 IS NULL OR link_kind_5 IN ('external', 'app')
  ),
  CONSTRAINT banners_market_kind CHECK (
    (market_kind IS NULL AND market IS NULL)
    OR (market_kind = 'null' AND market IS NULL)
    OR (market_kind = 'string' AND market IS NOT NULL)
  )
);

CREATE TABLE all_brand_banners (
  id text COLLATE "C" PRIMARY KEY,
  start_date text,
  end_date text,
  link_1 text,
  link_2 text,
  link_3 text,
  link_4 text,
  link_5 text,
  link_kind_1 text COLLATE "C",
  link_kind_2 text COLLATE "C",
  link_kind_3 text COLLATE "C",
  link_kind_4 text COLLATE "C",
  link_kind_5 text COLLATE "C",
  image_1 text,
  image_2 text,
  image_3 text,
  image_4 text,
  image_5 text,
  enabled_1 boolean,
  enabled_2 boolean,
  enabled_3 boolean,
  enabled_4 boolean,
  enabled_5 boolean,
  start_date_1 text,
  start_date_2 text,
  start_date_3 text,
  start_date_4 text,
  start_date_5 text,
  end_date_1 text,
  end_date_2 text,
  end_date_3 text,
  end_date_4 text,
  end_date_5 text,
  market text COLLATE "C",
  market_kind text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT all_brand_banners_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT all_brand_banners_link_kind_1 CHECK (
    link_kind_1 IS NULL OR link_kind_1 IN ('external', 'app')
  ),
  CONSTRAINT all_brand_banners_link_kind_2 CHECK (
    link_kind_2 IS NULL OR link_kind_2 IN ('external', 'app')
  ),
  CONSTRAINT all_brand_banners_link_kind_3 CHECK (
    link_kind_3 IS NULL OR link_kind_3 IN ('external', 'app')
  ),
  CONSTRAINT all_brand_banners_link_kind_4 CHECK (
    link_kind_4 IS NULL OR link_kind_4 IN ('external', 'app')
  ),
  CONSTRAINT all_brand_banners_link_kind_5 CHECK (
    link_kind_5 IS NULL OR link_kind_5 IN ('external', 'app')
  ),
  CONSTRAINT all_brand_banners_market_kind CHECK (
    (market_kind IS NULL AND market IS NULL)
    OR (market_kind = 'null' AND market IS NULL)
    OR (market_kind = 'string' AND market IS NOT NULL)
  )
);

CREATE TABLE specific_page_banners (
  id text COLLATE "C" PRIMARY KEY,
  target text COLLATE "C" CONSTRAINT specific_page_banners_target_not_null NOT NULL,
  start_date text,
  end_date text,
  link_1 text,
  link_2 text,
  link_3 text,
  link_4 text,
  link_5 text,
  link_kind_1 text COLLATE "C",
  link_kind_2 text COLLATE "C",
  link_kind_3 text COLLATE "C",
  link_kind_4 text COLLATE "C",
  link_kind_5 text COLLATE "C",
  image_1 text,
  image_2 text,
  image_3 text,
  image_4 text,
  image_5 text,
  enabled_1 boolean,
  enabled_2 boolean,
  enabled_3 boolean,
  enabled_4 boolean,
  enabled_5 boolean,
  start_date_1 text,
  start_date_2 text,
  start_date_3 text,
  start_date_4 text,
  start_date_5 text,
  end_date_1 text,
  end_date_2 text,
  end_date_3 text,
  end_date_4 text,
  end_date_5 text,
  market text COLLATE "C",
  market_kind text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT specific_page_banners_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT specific_page_banners_target CHECK (
    target IN ('all-brands', 'all-shops', 'product-discovery')
  ),
  CONSTRAINT specific_page_banners_link_kind_1 CHECK (
    link_kind_1 IS NULL OR link_kind_1 IN ('external', 'app')
  ),
  CONSTRAINT specific_page_banners_link_kind_2 CHECK (
    link_kind_2 IS NULL OR link_kind_2 IN ('external', 'app')
  ),
  CONSTRAINT specific_page_banners_link_kind_3 CHECK (
    link_kind_3 IS NULL OR link_kind_3 IN ('external', 'app')
  ),
  CONSTRAINT specific_page_banners_link_kind_4 CHECK (
    link_kind_4 IS NULL OR link_kind_4 IN ('external', 'app')
  ),
  CONSTRAINT specific_page_banners_link_kind_5 CHECK (
    link_kind_5 IS NULL OR link_kind_5 IN ('external', 'app')
  ),
  CONSTRAINT specific_page_banners_market_kind CHECK (
    (market_kind IS NULL AND market IS NULL)
    OR (market_kind = 'null' AND market IS NULL)
    OR (market_kind = 'string' AND market IS NOT NULL)
  ),
  CONSTRAINT uniq_specific_page_banner_target_market
    UNIQUE NULLS NOT DISTINCT (target, market)
);

CREATE TABLE landing_rail_configs (
  id text COLLATE "C" PRIMARY KEY,
  rail_id text COLLATE "C" CONSTRAINT landing_rail_configs_rail_id_not_null NOT NULL,
  market text COLLATE "C",
  market_kind text COLLATE "C",
  title text,
  emoji text,
  link text,
  card_variant text,
  position integer,
  enabled boolean,
  enabled_text text COLLATE "C",
  enabled_kind text COLLATE "C",
  brands jsonb,
  brands_desktop jsonb,
  brands_mobile jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT landing_rail_configs_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT landing_rail_configs_market_kind CHECK (
    (market_kind IS NULL AND market IS NULL)
    OR (market_kind = 'null' AND market IS NULL)
    OR (market_kind = 'string' AND market IS NOT NULL)
  ),
  CONSTRAINT landing_rail_configs_enabled_kind CHECK (
    (enabled_kind IS NULL AND enabled IS NULL AND enabled_text IS NULL)
    OR (enabled_kind = 'null' AND enabled IS NULL AND enabled_text IS NULL)
    OR (enabled_kind = 'boolean' AND enabled IS NOT NULL AND enabled_text IS NULL)
    OR (enabled_kind = 'string' AND enabled IS NULL AND enabled_text IS NOT NULL)
  ),
  CONSTRAINT landing_rail_configs_brands_array CHECK (
    brands IS NULL OR jsonb_typeof(brands) = 'array'
  ),
  CONSTRAINT landing_rail_configs_brands_desktop_array CHECK (
    brands_desktop IS NULL OR jsonb_typeof(brands_desktop) = 'array'
  ),
  CONSTRAINT landing_rail_configs_brands_mobile_array CHECK (
    brands_mobile IS NULL OR jsonb_typeof(brands_mobile) = 'array'
  ),
  CONSTRAINT uniq_railid_market UNIQUE NULLS NOT DISTINCT (rail_id, market)
);

-- The tables above are created in this file's transaction, so these indexes
-- wait on no other session. The timeouts are set because building an index
-- takes a share lock.
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';
CREATE UNIQUE INDEX uniq_banner_home_market
  ON banners (market)
  WHERE market IS NOT NULL;
CREATE UNIQUE INDEX uniq_all_brand_banner_home_market
  ON all_brand_banners (market)
  WHERE market IS NOT NULL;
