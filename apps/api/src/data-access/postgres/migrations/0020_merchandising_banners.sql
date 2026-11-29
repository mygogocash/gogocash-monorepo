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
-- - Enum CHECKs. `link_kind_N` is only `external` or `app`, and `target` is
--   only the three page targets. No contract, recording or reader on main
--   stores another value, so the sets are closed. A raw document can still
--   hold another string; these CHECKs refuse it. The admin DTO cannot send it.
-- - `market_kind`. A missing market and a stored null are different documents
--   to the public CMS read and to the admin banner port. NULL means the
--   field is not stored, 'null' means a stored null, and 'string' means
--   `market` holds the text. Each marker CHECK is wrapped in `(...) IS TRUE`,
--   so a NULL kind beside a set market is refused, not accepted as unknown.
--   The unique keys stay on `market` alone, so two stored nulls on a home
--   banner do not collide. A MongoDB sparse index would refuse the second.
-- - `enabled_kind` and `enabled_text` on landing rails. The CMS read stores
--   enabled as a boolean, as null, as a missing field, and as the string
--   'false'. The curated-lists contract also stores the string 'no'. A
--   boolean column cannot hold those strings. The service's toEnabled casts
--   them before a save; the contracts store the raw value.
-- - `position` is `double precision`, the same double MongoDB stores, plus
--   `position_kind` and `position_text`. The admin save sends any finite
--   number (1.5, 3000000000). The curated-lists contract also stores the
--   string 'x', which toPosition never writes; the text pair holds that seed.
-- - `null_fields` names banner slot columns, or rail text and list columns,
--   that were written as null. Absent from the list, NULL means the field is
--   missing. The admin banner write stores `image_1: null` beside rows that
--   lack `image_2`. An array cannot take COLLATE "C" (SQLSTATE 0A000).
-- - `extra` jsonb holds keys the schema does not declare (`legacy_note`, and
--   `target` on `all_brand_banners`). `version` is Mongoose `__v`.
-- - No SQL default. Mongoose defaults stay the API's. An explicit NULL stays
--   NULL, and an omitted column stays NULL. A coordinator ruling that
--   Mongoose defaults become SQL defaults was not applied: the review passed
--   the no-default design, and a default on `market` would stamp TH onto a
--   legacy row whose kind is still NULL.
-- - An empty `rail_id` is allowed. 0005 leaves that refusal to the API.
--   `target` '' still fails its enum CHECK.
--
-- `brands_desktop` and `brands_mobile` keep a missing list (NULL, and not
-- named in `null_fields`) apart from an empty list (`[]`). A stored null
-- list is NULL and named in `null_fields`.
--
-- Timestamps are timestamptz. A writer binds `toISOString()::timestamptz`
-- and reads them with `to_char(... AT TIME ZONE 'UTC', ...)`. `start_date_N`
-- and `end_date_N` stay text, as MongoDB stores them.
--
-- Key columns, the enum texts and the marker words are COLLATE "C".
--
-- `uniq_banner_home_market` is the sparse unique index on `market`.
-- PostgreSQL index names are schema-wide, so the `all_brand_banners` twin
-- is `uniq_all_brand_banner_home_market`: the same column and the same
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
--
-- There is no write-order column. The admin banner and curated-list ports
-- answer "the first row stored". Their adapters add that column. Store order
-- is not an id order and not a created_at order.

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
  -- NULL kind: market is not stored. 'null': a stored null. 'string': market is set.
  market_kind text COLLATE "C",
  -- Names of slot columns written as null. Absent from the list, NULL means missing.
  null_fields text[],
  -- Keys the Mongoose schema does not declare (legacy_note, and target on all_brand_banners).
  extra jsonb,
  -- Mongoose __v. Absent means the document has none.
  version integer,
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
  CONSTRAINT banners_market_kind CHECK ((
    (market_kind IS NULL AND market IS NULL)
    OR (market_kind = 'null' AND market IS NULL)
    OR (market_kind = 'string' AND market IS NOT NULL)
  ) IS TRUE),
  CONSTRAINT banners_null_fields CHECK ((
    null_fields IS NULL
    OR (
      array_position(null_fields, NULL) IS NULL
      AND null_fields <@ ARRAY['start_date', 'end_date', 'link_1', 'link_2', 'link_3', 'link_4', 'link_5', 'link_kind_1', 'link_kind_2', 'link_kind_3', 'link_kind_4', 'link_kind_5', 'image_1', 'image_2', 'image_3', 'image_4', 'image_5', 'enabled_1', 'enabled_2', 'enabled_3', 'enabled_4', 'enabled_5', 'start_date_1', 'start_date_2', 'start_date_3', 'start_date_4', 'start_date_5', 'end_date_1', 'end_date_2', 'end_date_3', 'end_date_4', 'end_date_5']::text[]
    AND (NOT ('start_date' = ANY(null_fields)) OR start_date IS NULL)
    AND (NOT ('end_date' = ANY(null_fields)) OR end_date IS NULL)
    AND (NOT ('link_1' = ANY(null_fields)) OR link_1 IS NULL)
    AND (NOT ('link_2' = ANY(null_fields)) OR link_2 IS NULL)
    AND (NOT ('link_3' = ANY(null_fields)) OR link_3 IS NULL)
    AND (NOT ('link_4' = ANY(null_fields)) OR link_4 IS NULL)
    AND (NOT ('link_5' = ANY(null_fields)) OR link_5 IS NULL)
    AND (NOT ('link_kind_1' = ANY(null_fields)) OR link_kind_1 IS NULL)
    AND (NOT ('link_kind_2' = ANY(null_fields)) OR link_kind_2 IS NULL)
    AND (NOT ('link_kind_3' = ANY(null_fields)) OR link_kind_3 IS NULL)
    AND (NOT ('link_kind_4' = ANY(null_fields)) OR link_kind_4 IS NULL)
    AND (NOT ('link_kind_5' = ANY(null_fields)) OR link_kind_5 IS NULL)
    AND (NOT ('image_1' = ANY(null_fields)) OR image_1 IS NULL)
    AND (NOT ('image_2' = ANY(null_fields)) OR image_2 IS NULL)
    AND (NOT ('image_3' = ANY(null_fields)) OR image_3 IS NULL)
    AND (NOT ('image_4' = ANY(null_fields)) OR image_4 IS NULL)
    AND (NOT ('image_5' = ANY(null_fields)) OR image_5 IS NULL)
    AND (NOT ('enabled_1' = ANY(null_fields)) OR enabled_1 IS NULL)
    AND (NOT ('enabled_2' = ANY(null_fields)) OR enabled_2 IS NULL)
    AND (NOT ('enabled_3' = ANY(null_fields)) OR enabled_3 IS NULL)
    AND (NOT ('enabled_4' = ANY(null_fields)) OR enabled_4 IS NULL)
    AND (NOT ('enabled_5' = ANY(null_fields)) OR enabled_5 IS NULL)
    AND (NOT ('start_date_1' = ANY(null_fields)) OR start_date_1 IS NULL)
    AND (NOT ('start_date_2' = ANY(null_fields)) OR start_date_2 IS NULL)
    AND (NOT ('start_date_3' = ANY(null_fields)) OR start_date_3 IS NULL)
    AND (NOT ('start_date_4' = ANY(null_fields)) OR start_date_4 IS NULL)
    AND (NOT ('start_date_5' = ANY(null_fields)) OR start_date_5 IS NULL)
    AND (NOT ('end_date_1' = ANY(null_fields)) OR end_date_1 IS NULL)
    AND (NOT ('end_date_2' = ANY(null_fields)) OR end_date_2 IS NULL)
    AND (NOT ('end_date_3' = ANY(null_fields)) OR end_date_3 IS NULL)
    AND (NOT ('end_date_4' = ANY(null_fields)) OR end_date_4 IS NULL)
    AND (NOT ('end_date_5' = ANY(null_fields)) OR end_date_5 IS NULL)
    )
  ) IS TRUE),
  CONSTRAINT banners_extra_object CHECK (
    extra IS NULL OR jsonb_typeof(extra) = 'object'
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
  -- NULL kind: market is not stored. 'null': a stored null. 'string': market is set.
  market_kind text COLLATE "C",
  -- Names of slot columns written as null. Absent from the list, NULL means missing.
  null_fields text[],
  -- Keys the Mongoose schema does not declare (legacy_note, and target on all_brand_banners).
  extra jsonb,
  -- Mongoose __v. Absent means the document has none.
  version integer,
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
  CONSTRAINT all_brand_banners_market_kind CHECK ((
    (market_kind IS NULL AND market IS NULL)
    OR (market_kind = 'null' AND market IS NULL)
    OR (market_kind = 'string' AND market IS NOT NULL)
  ) IS TRUE),
  CONSTRAINT all_brand_banners_null_fields CHECK ((
    null_fields IS NULL
    OR (
      array_position(null_fields, NULL) IS NULL
      AND null_fields <@ ARRAY['start_date', 'end_date', 'link_1', 'link_2', 'link_3', 'link_4', 'link_5', 'link_kind_1', 'link_kind_2', 'link_kind_3', 'link_kind_4', 'link_kind_5', 'image_1', 'image_2', 'image_3', 'image_4', 'image_5', 'enabled_1', 'enabled_2', 'enabled_3', 'enabled_4', 'enabled_5', 'start_date_1', 'start_date_2', 'start_date_3', 'start_date_4', 'start_date_5', 'end_date_1', 'end_date_2', 'end_date_3', 'end_date_4', 'end_date_5']::text[]
    AND (NOT ('start_date' = ANY(null_fields)) OR start_date IS NULL)
    AND (NOT ('end_date' = ANY(null_fields)) OR end_date IS NULL)
    AND (NOT ('link_1' = ANY(null_fields)) OR link_1 IS NULL)
    AND (NOT ('link_2' = ANY(null_fields)) OR link_2 IS NULL)
    AND (NOT ('link_3' = ANY(null_fields)) OR link_3 IS NULL)
    AND (NOT ('link_4' = ANY(null_fields)) OR link_4 IS NULL)
    AND (NOT ('link_5' = ANY(null_fields)) OR link_5 IS NULL)
    AND (NOT ('link_kind_1' = ANY(null_fields)) OR link_kind_1 IS NULL)
    AND (NOT ('link_kind_2' = ANY(null_fields)) OR link_kind_2 IS NULL)
    AND (NOT ('link_kind_3' = ANY(null_fields)) OR link_kind_3 IS NULL)
    AND (NOT ('link_kind_4' = ANY(null_fields)) OR link_kind_4 IS NULL)
    AND (NOT ('link_kind_5' = ANY(null_fields)) OR link_kind_5 IS NULL)
    AND (NOT ('image_1' = ANY(null_fields)) OR image_1 IS NULL)
    AND (NOT ('image_2' = ANY(null_fields)) OR image_2 IS NULL)
    AND (NOT ('image_3' = ANY(null_fields)) OR image_3 IS NULL)
    AND (NOT ('image_4' = ANY(null_fields)) OR image_4 IS NULL)
    AND (NOT ('image_5' = ANY(null_fields)) OR image_5 IS NULL)
    AND (NOT ('enabled_1' = ANY(null_fields)) OR enabled_1 IS NULL)
    AND (NOT ('enabled_2' = ANY(null_fields)) OR enabled_2 IS NULL)
    AND (NOT ('enabled_3' = ANY(null_fields)) OR enabled_3 IS NULL)
    AND (NOT ('enabled_4' = ANY(null_fields)) OR enabled_4 IS NULL)
    AND (NOT ('enabled_5' = ANY(null_fields)) OR enabled_5 IS NULL)
    AND (NOT ('start_date_1' = ANY(null_fields)) OR start_date_1 IS NULL)
    AND (NOT ('start_date_2' = ANY(null_fields)) OR start_date_2 IS NULL)
    AND (NOT ('start_date_3' = ANY(null_fields)) OR start_date_3 IS NULL)
    AND (NOT ('start_date_4' = ANY(null_fields)) OR start_date_4 IS NULL)
    AND (NOT ('start_date_5' = ANY(null_fields)) OR start_date_5 IS NULL)
    AND (NOT ('end_date_1' = ANY(null_fields)) OR end_date_1 IS NULL)
    AND (NOT ('end_date_2' = ANY(null_fields)) OR end_date_2 IS NULL)
    AND (NOT ('end_date_3' = ANY(null_fields)) OR end_date_3 IS NULL)
    AND (NOT ('end_date_4' = ANY(null_fields)) OR end_date_4 IS NULL)
    AND (NOT ('end_date_5' = ANY(null_fields)) OR end_date_5 IS NULL)
    )
  ) IS TRUE),
  CONSTRAINT all_brand_banners_extra_object CHECK (
    extra IS NULL OR jsonb_typeof(extra) = 'object'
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
  -- NULL kind: market is not stored. 'null': a stored null. 'string': market is set.
  market_kind text COLLATE "C",
  -- Names of slot columns written as null. Absent from the list, NULL means missing.
  null_fields text[],
  -- Keys the Mongoose schema does not declare (legacy_note, and target on all_brand_banners).
  extra jsonb,
  -- Mongoose __v. Absent means the document has none.
  version integer,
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
  CONSTRAINT specific_page_banners_market_kind CHECK ((
    (market_kind IS NULL AND market IS NULL)
    OR (market_kind = 'null' AND market IS NULL)
    OR (market_kind = 'string' AND market IS NOT NULL)
  ) IS TRUE),
  CONSTRAINT specific_page_banners_null_fields CHECK ((
    null_fields IS NULL
    OR (
      array_position(null_fields, NULL) IS NULL
      AND null_fields <@ ARRAY['start_date', 'end_date', 'link_1', 'link_2', 'link_3', 'link_4', 'link_5', 'link_kind_1', 'link_kind_2', 'link_kind_3', 'link_kind_4', 'link_kind_5', 'image_1', 'image_2', 'image_3', 'image_4', 'image_5', 'enabled_1', 'enabled_2', 'enabled_3', 'enabled_4', 'enabled_5', 'start_date_1', 'start_date_2', 'start_date_3', 'start_date_4', 'start_date_5', 'end_date_1', 'end_date_2', 'end_date_3', 'end_date_4', 'end_date_5']::text[]
    AND (NOT ('start_date' = ANY(null_fields)) OR start_date IS NULL)
    AND (NOT ('end_date' = ANY(null_fields)) OR end_date IS NULL)
    AND (NOT ('link_1' = ANY(null_fields)) OR link_1 IS NULL)
    AND (NOT ('link_2' = ANY(null_fields)) OR link_2 IS NULL)
    AND (NOT ('link_3' = ANY(null_fields)) OR link_3 IS NULL)
    AND (NOT ('link_4' = ANY(null_fields)) OR link_4 IS NULL)
    AND (NOT ('link_5' = ANY(null_fields)) OR link_5 IS NULL)
    AND (NOT ('link_kind_1' = ANY(null_fields)) OR link_kind_1 IS NULL)
    AND (NOT ('link_kind_2' = ANY(null_fields)) OR link_kind_2 IS NULL)
    AND (NOT ('link_kind_3' = ANY(null_fields)) OR link_kind_3 IS NULL)
    AND (NOT ('link_kind_4' = ANY(null_fields)) OR link_kind_4 IS NULL)
    AND (NOT ('link_kind_5' = ANY(null_fields)) OR link_kind_5 IS NULL)
    AND (NOT ('image_1' = ANY(null_fields)) OR image_1 IS NULL)
    AND (NOT ('image_2' = ANY(null_fields)) OR image_2 IS NULL)
    AND (NOT ('image_3' = ANY(null_fields)) OR image_3 IS NULL)
    AND (NOT ('image_4' = ANY(null_fields)) OR image_4 IS NULL)
    AND (NOT ('image_5' = ANY(null_fields)) OR image_5 IS NULL)
    AND (NOT ('enabled_1' = ANY(null_fields)) OR enabled_1 IS NULL)
    AND (NOT ('enabled_2' = ANY(null_fields)) OR enabled_2 IS NULL)
    AND (NOT ('enabled_3' = ANY(null_fields)) OR enabled_3 IS NULL)
    AND (NOT ('enabled_4' = ANY(null_fields)) OR enabled_4 IS NULL)
    AND (NOT ('enabled_5' = ANY(null_fields)) OR enabled_5 IS NULL)
    AND (NOT ('start_date_1' = ANY(null_fields)) OR start_date_1 IS NULL)
    AND (NOT ('start_date_2' = ANY(null_fields)) OR start_date_2 IS NULL)
    AND (NOT ('start_date_3' = ANY(null_fields)) OR start_date_3 IS NULL)
    AND (NOT ('start_date_4' = ANY(null_fields)) OR start_date_4 IS NULL)
    AND (NOT ('start_date_5' = ANY(null_fields)) OR start_date_5 IS NULL)
    AND (NOT ('end_date_1' = ANY(null_fields)) OR end_date_1 IS NULL)
    AND (NOT ('end_date_2' = ANY(null_fields)) OR end_date_2 IS NULL)
    AND (NOT ('end_date_3' = ANY(null_fields)) OR end_date_3 IS NULL)
    AND (NOT ('end_date_4' = ANY(null_fields)) OR end_date_4 IS NULL)
    AND (NOT ('end_date_5' = ANY(null_fields)) OR end_date_5 IS NULL)
    )
  ) IS TRUE),
  CONSTRAINT specific_page_banners_extra_object CHECK (
    extra IS NULL OR jsonb_typeof(extra) = 'object'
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
  position double precision,
  position_text text COLLATE "C",
  position_kind text COLLATE "C",
  enabled boolean,
  enabled_text text COLLATE "C",
  enabled_kind text COLLATE "C",
  brands jsonb,
  brands_desktop jsonb,
  brands_mobile jsonb,
  null_fields text[],
  extra jsonb,
  version integer,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT landing_rail_configs_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT landing_rail_configs_market_kind CHECK ((
    (market_kind IS NULL AND market IS NULL)
    OR (market_kind = 'null' AND market IS NULL)
    OR (market_kind = 'string' AND market IS NOT NULL)
  ) IS TRUE),
  CONSTRAINT landing_rail_configs_position_kind CHECK ((
    (position_kind IS NULL AND position IS NULL AND position_text IS NULL)
    OR (position_kind = 'null' AND position IS NULL AND position_text IS NULL)
    OR (position_kind = 'number' AND position IS NOT NULL AND position_text IS NULL)
    OR (position_kind = 'string' AND position IS NULL AND position_text IS NOT NULL)
  ) IS TRUE),
  CONSTRAINT landing_rail_configs_enabled_kind CHECK ((
    (enabled_kind IS NULL AND enabled IS NULL AND enabled_text IS NULL)
    OR (enabled_kind = 'null' AND enabled IS NULL AND enabled_text IS NULL)
    OR (enabled_kind = 'boolean' AND enabled IS NOT NULL AND enabled_text IS NULL)
    OR (enabled_kind = 'string' AND enabled IS NULL AND enabled_text IS NOT NULL)
  ) IS TRUE),
  CONSTRAINT landing_rail_configs_brands_array CHECK (
    brands IS NULL OR jsonb_typeof(brands) = 'array'
  ),
  CONSTRAINT landing_rail_configs_brands_desktop_array CHECK (
    brands_desktop IS NULL OR jsonb_typeof(brands_desktop) = 'array'
  ),
  CONSTRAINT landing_rail_configs_brands_mobile_array CHECK (
    brands_mobile IS NULL OR jsonb_typeof(brands_mobile) = 'array'
  ),
  CONSTRAINT landing_rail_configs_null_fields CHECK ((
    null_fields IS NULL
    OR (
      array_position(null_fields, NULL) IS NULL
      AND null_fields <@ ARRAY['title', 'emoji', 'link', 'card_variant', 'brands', 'brands_desktop', 'brands_mobile']::text[]
    AND (NOT ('title' = ANY(null_fields)) OR title IS NULL)
    AND (NOT ('emoji' = ANY(null_fields)) OR emoji IS NULL)
    AND (NOT ('link' = ANY(null_fields)) OR link IS NULL)
    AND (NOT ('card_variant' = ANY(null_fields)) OR card_variant IS NULL)
    AND (NOT ('brands' = ANY(null_fields)) OR brands IS NULL)
    AND (NOT ('brands_desktop' = ANY(null_fields)) OR brands_desktop IS NULL)
    AND (NOT ('brands_mobile' = ANY(null_fields)) OR brands_mobile IS NULL)
    )
  ) IS TRUE),
  CONSTRAINT landing_rail_configs_extra_object CHECK (
    extra IS NULL OR jsonb_typeof(extra) = 'object'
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
