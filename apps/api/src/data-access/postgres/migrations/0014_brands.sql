-- Brands and the country routes that point a brand at an offer (#6412 Part 4a).
-- The same data as the MongoDB collections `brands` and `brand_routes`
-- (brand/schemas/brand.schema.ts and brand-route.schema.ts).
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- `id` and every exact-text column are COLLATE "C", so equality matches
-- bytes, as MongoDB does, on a server whose default collation would fold
-- case. `created_at` and `updated_at` are Mongoose `timestamps: true`. A row
-- a contract stores directly can omit them, so they are nullable and have no
-- default: nothing here calls now().
--
-- `__v` is Mongoose's version key. Nothing in the port row types reads it,
-- and this file has no column for it. Keys a reader stores that the schema
-- does not name (`leak`, `legacy_note`, `brand_description`, `market`) are
-- not columns either.
--
-- Departures from the 0005 null rule, named so a later reader can seed the
-- rows its contract already stores:
-- - `brand_name` and `brand_slug` are nullable even though Mongoose marks
--   them required. Reader contracts store a brand with no slug
--   (offer-public-cms-read, quest-task-awards) and a brand with no name
--   (admin-top-brands). Null is a field that is not stored, and an explicit
--   null is the same SQL NULL: no reader asserts those two shapes apart.
-- - The Mongoose defaults are SQL defaults (0005 left them to the API).
--   Omitting the column stores the default. Writing NULL keeps NULL, so a
--   seed can still record "not set" where the contract does.
-- - `switched_off` is unconstrained jsonb. Contracts store an object, a
--   boolean, a string or null (brand-join, brand-match). A CHECK that
--   required the schema's object would refuse those seeds.
-- - `main_links` and `program_orders` are arrays. A null entry is kept:
--   brand-pages stores one and the service writes it back
--   (`brand-pages.service.ts`, "#6002 review L1"). The offer search
--   catalogue also seeds `{url, region}` and `{country, order}` beside the
--   schema's shape, so the CHECK allows an object or JSON null, and a
--   24-hex id only where an offer id key is present.
-- - `logo`, `logo_circle` and `banner` stay text, the schema's String.
--   admin-top-brands seeds `logo: 7` (a number) as a passthrough probe.
--   This column cannot hold that number. The reader slice that runs that
--   contract has to decide what to do with it.
--
-- MongoDB trims `brand_name` and ten other strings, and trims and lowercases
-- `brand_slug` and `shop_slug`, in the schema setters. Those run in the
-- service before a write. This table stores the text it is given.
--
-- Indexes. The two sparse unique slug keys become partial unique indexes:
-- a missing slug is not indexed, and neither is an explicit null (MongoDB's
-- sparse unique index still indexes a stored null, so two nulls collide
-- there and do not collide here). The route unique key and the resolver
-- index keep their MongoDB names. The other MongoDB indexes are not built
-- here; the reader slice that queries them adds them:
--   brands.former_slugs (sparse), brands (disabled, brand_name),
--   brands.is_global, brands (shop_status, shop_visible),
--   brand_routes.brand_id, brand_routes.integration_id.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

-- True when `doc` is null or an array of objects whose `offer_id`, when
-- present, is 24 lowercase hex characters. Immutable so a CHECK can call it.
CREATE FUNCTION brands_main_links_ok(doc jsonb) RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN doc IS NULL THEN true
    WHEN jsonb_typeof(doc) <> 'array' THEN false
    ELSE NOT EXISTS (
      SELECT 1
        FROM jsonb_array_elements(doc) AS elem
       WHERE jsonb_typeof(elem) NOT IN ('object', 'null')
          OR (
            elem ? 'offer_id'
            AND (
              jsonb_typeof(elem -> 'offer_id') <> 'string'
              OR (elem ->> 'offer_id') !~ '^[0-9a-f]{24}$'
            )
          )
    )
  END
$$;

-- Same for `program_orders`: `offer_ids` is an array of 24-hex text when
-- the key is present, and `in_use_offer_id` is 24-hex text or JSON null.
CREATE FUNCTION brands_program_orders_ok(doc jsonb) RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN doc IS NULL THEN true
    WHEN jsonb_typeof(doc) <> 'array' THEN false
    ELSE NOT EXISTS (
      SELECT 1
        FROM jsonb_array_elements(doc) AS elem
       WHERE jsonb_typeof(elem) NOT IN ('object', 'null')
          OR (
            elem ? 'offer_ids'
            AND (
              jsonb_typeof(elem -> 'offer_ids') <> 'array'
              OR EXISTS (
                SELECT 1
                  FROM jsonb_array_elements(elem -> 'offer_ids') AS offer_id
                 WHERE jsonb_typeof(offer_id) <> 'string'
                    OR (offer_id #>> '{}') !~ '^[0-9a-f]{24}$'
              )
            )
          )
          OR (
            elem ? 'in_use_offer_id'
            AND jsonb_typeof(elem -> 'in_use_offer_id') <> 'null'
            AND (
              jsonb_typeof(elem -> 'in_use_offer_id') <> 'string'
              OR (elem ->> 'in_use_offer_id') !~ '^[0-9a-f]{24}$'
            )
          )
    )
  END
$$;

CREATE TABLE brands (
  id text COLLATE "C" NOT NULL,
  brand_name text COLLATE "C",
  brand_slug text COLLATE "C",
  former_slugs text[] COLLATE "C",
  default_country text COLLATE "C",
  is_global boolean DEFAULT false,
  countries text[] COLLATE "C",
  logo text COLLATE "C",
  logo_asset jsonb,
  logo_circle text COLLATE "C",
  logo_circle_asset jsonb,
  banner text COLLATE "C",
  banner_asset jsonb,
  description text COLLATE "C",
  categories text[] COLLATE "C" DEFAULT '{}'::text[],
  shop_slug text COLLATE "C",
  shop_status text COLLATE "C" DEFAULT 'draft',
  shop_visible boolean DEFAULT false,
  fulfillment_owner text COLLATE "C" DEFAULT 'gogocash',
  support_email text COLLATE "C",
  support_url text COLLATE "C",
  return_policy text COLLATE "C",
  shipping_policy text COLLATE "C",
  disabled boolean DEFAULT false,
  route_mode text COLLATE "C" DEFAULT 'legacy',
  main_links jsonb,
  program_orders jsonb,
  switched_off jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT brands_pkey PRIMARY KEY (id),
  CONSTRAINT brands_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT brands_shop_status CHECK (
    shop_status IS NULL
    OR shop_status IN ('draft', 'published', 'archived')
  ),
  CONSTRAINT brands_fulfillment_owner CHECK (
    fulfillment_owner IS NULL OR fulfillment_owner IN ('gogocash')
  ),
  CONSTRAINT brands_route_mode CHECK (
    route_mode IS NULL OR route_mode IN ('legacy', 'route-priority')
  ),
  CONSTRAINT brands_logo_asset_object CHECK (
    logo_asset IS NULL OR jsonb_typeof(logo_asset) = 'object'
  ),
  CONSTRAINT brands_logo_circle_asset_object CHECK (
    logo_circle_asset IS NULL OR jsonb_typeof(logo_circle_asset) = 'object'
  ),
  CONSTRAINT brands_banner_asset_object CHECK (
    banner_asset IS NULL OR jsonb_typeof(banner_asset) = 'object'
  ),
  CONSTRAINT brands_main_links_shape CHECK (brands_main_links_ok(main_links)),
  CONSTRAINT brands_program_orders_shape CHECK (
    brands_program_orders_ok(program_orders)
  )
);

-- Sparse unique on MongoDB (`brand.schema.ts`). The WHERE is the partial
-- filter. Two nulls are kept; two empty strings are not, because an empty
-- string is stored.
CREATE UNIQUE INDEX brand_slug_1
  ON brands (brand_slug)
  WHERE brand_slug IS NOT NULL;
CREATE UNIQUE INDEX shop_slug_1
  ON brands (shop_slug)
  WHERE shop_slug IS NOT NULL;

CREATE TABLE brand_routes (
  id text COLLATE "C" NOT NULL,
  brand_id text COLLATE "C" NOT NULL,
  integration_id text COLLATE "C" NOT NULL,
  country text COLLATE "C" NOT NULL,
  -- Mongoose default 100, minimum 0. `integer` refuses a value above
  -- 2147483647 with SQLSTATE 22003. The route DTO is `@IsInt()` `@Min(0)`
  -- with no upper bound, so the service can send one.
  priority integer NOT NULL DEFAULT 100,
  -- Mongoose does not mark `enabled` required. NOT NULL departs from the
  -- 0005 rule. The service sends `dto.enabled ?? true`.
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT brand_routes_pkey PRIMARY KEY (id),
  CONSTRAINT brand_routes_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT brand_routes_brand_id_objectid CHECK (brand_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT brand_routes_integration_id_objectid
    CHECK (integration_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT brand_routes_country_length
    CHECK (char_length(country) BETWEEN 1 AND 120),
  CONSTRAINT brand_routes_priority_min CHECK (priority >= 0)
);

-- `brand-route.schema.ts`. Not partial: every column of the key is required,
-- so every row is indexed. `country` is COLLATE "C", so TH and th are two
-- routes.
CREATE UNIQUE INDEX brand_route_country_integration_unique
  ON brand_routes (brand_id, country, integration_id);

-- The resolver reads this order: enabled routes of one brand and country,
-- lowest priority, then oldest created_at.
CREATE INDEX brand_route_resolver_priority
  ON brand_routes (brand_id, country, enabled, priority, created_at);
