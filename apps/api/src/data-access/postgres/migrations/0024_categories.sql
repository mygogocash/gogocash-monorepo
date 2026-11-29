-- Categories (#6411 Part 6a). The same documents as the MongoDB collection
-- `categories` (offer/schemas/category.schema.ts, class Category,
-- `timestamps: true`). This file creates the table only. No adapter writes it.
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- Exact-text keys are COLLATE "C" so equality matches bytes, as MongoDB does,
-- on a server whose default collation would fold case. `Food` and `food` are
-- two names. Times are timestamptz. A later adapter binds
-- `toISOString()::timestamptz` and reads them with `AT TIME ZONE 'UTC'`.
--
-- NULL is a field that is not stored (0005). Where a reader's contract keeps a
-- stored null apart from a missing field, a `*_kind` column tells them apart
-- (`0003_points.sql` does this for a Mixed id). `name_normalized`,
-- `lifecycle_status`, `sort_order`, `retired_at` and `purge_after` are those
-- fields. Each kind/value CHECK is wrapped in coalesce(..., false): a bare
-- AND of a NULL kind is NULL, and a CHECK passes on NULL.
-- `lifecycle_status` also keeps a `raw` kind: the category-order contract
-- stores '', 'Active', 'ACTIVE' and a status with a space. The enum set is
-- not closed, so kind `enum` is the closed set and kind `raw` holds the rest.
-- `icon_key` keeps a `raw` kind for the same reason (a rival write stores
-- `gadgets`). `revision` keeps a number (default 1, minimum 1), a text
-- (`revision_text`, the admin contract stores `'1'`), and a `raw` number the
-- minimum refuses (the integrity recordings store 0). `purge_after_text`
-- holds the retention end the category-integrity contract stores as text.
--
-- `image` and `banner` are jsonb, not text. The admin contract stores a
-- number beside the string the schema names, and jsonb keeps 7 apart from
-- '7'. SQL NULL is a missing field; jsonb null is a stored null.
-- `image_asset` and `banner_asset` are the CategoryMediaAsset object, jsonb.
-- `extra` is not a schema path. The admin contract stores `synthetic_unschemed`
-- on the raw row and reads it back. `__v` is Mongoose's version key. Nothing
-- in the table stores it.
--
-- `sort_order` is double precision with no default. Missing and a stored null
-- both mean unplaced, and the contract still returns them as different rows.
-- A present 1.5 and a present -1 are placed. `name` is nullable: the lifecycle
-- recording seeds one row with neither name. `name_1` is NULLS NOT DISTINCT,
-- so a second nameless row collides, as MongoDB's unique `name_1` does.
-- An empty name is still refused.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE categories (
  -- The MongoDB `_id`: 24 lowercase hex characters.
  id text COLLATE "C" PRIMARY KEY,
  -- Unique. Nullable: one legacy row stores no name. `Food` and `food` differ.
  name text COLLATE "C",
  -- A string, including ''. Kind `null` is a stored null. Both null is missing.
  name_normalized text COLLATE "C",
  name_normalized_kind text COLLATE "C",
  icon_key text COLLATE "C",
  -- 'enum' is one of CATEGORY_ICON_KEYS. 'raw' is any other stored text.
  -- Both null means the field is not stored.
  icon_key_kind text COLLATE "C",
  -- Mongoose default 'active'. Omitted on INSERT, this default applies.
  -- An explicit NULL does not: that is a missing field or a stored null,
  -- which `lifecycle_status_kind` tells apart.
  lifecycle_status text COLLATE "C" DEFAULT 'active',
  lifecycle_status_kind text COLLATE "C" DEFAULT 'enum',
  -- Mongoose default 1 and minimum 1, for kind 'number' only.
  revision double precision DEFAULT 1,
  revision_text text COLLATE "C",
  revision_kind text COLLATE "C" DEFAULT 'number',
  retired_at timestamptz,
  retired_at_kind text COLLATE "C",
  purge_after timestamptz,
  -- The retention end when a contract stores it as text, not a date.
  purge_after_text text COLLATE "C",
  purge_after_kind text COLLATE "C",
  -- A string, a number, jsonb null, or SQL NULL (missing).
  image jsonb,
  banner jsonb,
  image_asset jsonb,
  banner_asset jsonb,
  -- No default. NULL with no kind is unplaced and missing. NULL with kind
  -- 'null' is unplaced and stored as null. A number is the placed index.
  sort_order double precision,
  sort_order_kind text COLLATE "C",
  extra jsonb,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT categories_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT categories_name_present CHECK (name <> ''),
  CONSTRAINT categories_name_normalized CHECK (coalesce((
    (name_normalized_kind IS NULL AND name_normalized IS NULL)
    OR (name_normalized_kind = 'null' AND name_normalized IS NULL)
    OR (name_normalized_kind = 'string' AND name_normalized IS NOT NULL)
  ), false)),
  CONSTRAINT categories_icon_key CHECK (coalesce((
    (icon_key_kind IS NULL AND icon_key IS NULL)
    OR (
      icon_key_kind = 'enum'
      AND icon_key IN (
        'shopping',
        'travel',
        'food',
        'finance',
        'entertainment',
        'electronics',
        'fashion',
        'beauty',
        'health',
        'home',
        'education',
        'gift',
        'sports',
        'pets',
        'baby',
        'auto',
        'services',
        'default'
      )
    )
    OR (
      icon_key_kind = 'raw'
      AND icon_key IS NOT NULL
      AND icon_key NOT IN (
        'shopping',
        'travel',
        'food',
        'finance',
        'entertainment',
        'electronics',
        'fashion',
        'beauty',
        'health',
        'home',
        'education',
        'gift',
        'sports',
        'pets',
        'baby',
        'auto',
        'services',
        'default'
      )
    )
  ), false)),
  CONSTRAINT categories_lifecycle_status CHECK (coalesce((
    (lifecycle_status_kind IS NULL AND lifecycle_status IS NULL)
    OR (lifecycle_status_kind = 'null' AND lifecycle_status IS NULL)
    OR (
      lifecycle_status_kind = 'enum'
      AND lifecycle_status IN ('active', 'retired', 'purging')
    )
    OR (
      lifecycle_status_kind = 'raw'
      AND lifecycle_status IS NOT NULL
      AND lifecycle_status NOT IN ('active', 'retired', 'purging')
    )
  ), false)),
  CONSTRAINT categories_revision CHECK (coalesce((
    (
      revision_kind IS NULL
      AND revision IS NULL
      AND revision_text IS NULL
    )
    OR (
      revision_kind = 'number'
      AND revision IS NOT NULL
      AND revision >= 1
      AND revision <> 'NaN'
      AND revision_text IS NULL
    )
    OR (
      revision_kind = 'string'
      AND revision IS NULL
      AND revision_text IS NOT NULL
    )
    OR (
      revision_kind = 'raw'
      AND revision IS NOT NULL
      AND revision <> 'NaN'
      AND NOT (revision >= 1)
      AND revision_text IS NULL
    )
  ), false)),
  CONSTRAINT categories_retired_at CHECK (coalesce((
    (retired_at_kind IS NULL AND retired_at IS NULL)
    OR (retired_at_kind = 'null' AND retired_at IS NULL)
    OR (retired_at_kind = 'date' AND retired_at IS NOT NULL)
  ), false)),
  CONSTRAINT categories_purge_after CHECK (coalesce((
    (
      purge_after_kind IS NULL
      AND purge_after IS NULL
      AND purge_after_text IS NULL
    )
    OR (
      purge_after_kind = 'null'
      AND purge_after IS NULL
      AND purge_after_text IS NULL
    )
    OR (
      purge_after_kind = 'date'
      AND purge_after IS NOT NULL
      AND purge_after_text IS NULL
    )
    OR (
      purge_after_kind = 'text'
      AND purge_after IS NULL
      AND purge_after_text IS NOT NULL
    )
  ), false)),
  CONSTRAINT categories_image CHECK (
    image IS NULL OR jsonb_typeof(image) IN ('string', 'number', 'null')
  ),
  CONSTRAINT categories_banner CHECK (
    banner IS NULL OR jsonb_typeof(banner) IN ('string', 'number', 'null')
  ),
  CONSTRAINT categories_image_asset CHECK (
    image_asset IS NULL OR jsonb_typeof(image_asset) = 'object'
  ),
  CONSTRAINT categories_banner_asset CHECK (
    banner_asset IS NULL OR jsonb_typeof(banner_asset) = 'object'
  ),
  CONSTRAINT categories_sort_order CHECK (coalesce((
    (sort_order_kind IS NULL AND sort_order IS NULL)
    OR (sort_order_kind = 'null' AND sort_order IS NULL)
    OR (
      sort_order_kind = 'number'
      AND sort_order IS NOT NULL
      AND sort_order <> 'NaN'
    )
  ), false)),
  CONSTRAINT categories_extra CHECK (
    extra IS NULL OR jsonb_typeof(extra) = 'object'
  )
);

-- The MongoDB unique index `name_1` (`unique: true` on `name`).
CREATE UNIQUE INDEX name_1 ON categories (name) NULLS NOT DISTINCT;

-- The MongoDB partial unique index `policy_category_name_normalized_v2`.
-- Its filter is `name_normalized: { $type: 'string' }`. On text, that is
-- `IS NOT NULL`, which still indexes '' so two empty strings collide, and
-- leaves two missing values (NULL) out so legacy rows do not.
CREATE UNIQUE INDEX policy_category_name_normalized_v2
  ON categories (name_normalized)
  NULLS NOT DISTINCT
  WHERE name_normalized IS NOT NULL;

-- The MongoDB index from `lifecycle_status: { index: true }`. Not unique.
CREATE INDEX lifecycle_status_1 ON categories (lifecycle_status);
