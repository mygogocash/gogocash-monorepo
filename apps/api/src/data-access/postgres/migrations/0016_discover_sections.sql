-- The discover sections (#6417 Part 1a). The same data as the MongoDB
-- collection `discoversections` (admin/discover/schemas/discover-section.schema.ts).
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- `id` is the section `_id` the port returns and `replaceItems` matches. It is
-- text because a recording and a direct insert store a 24-hex id, and a new
-- section generates one. `type` is the unique key the collection already has
-- (`{ type: 1 }`, unique). Both are COLLATE "C" so equality matches bytes, as
-- MongoDB does, on a server whose default collation would fold case.
--
-- `seq` is write order. The service never sees it. A read orders by it only so
-- a predicate that was dropped returns the oldest row: the contract stores
-- the decoy first. MongoDB has no index on `sort_order`; this file does not
-- add one. `listSections` sorts `sort_order` then `seq`.
--
-- `items` is json, not jsonb. jsonb reorders an object's keys. The recorded
-- responses compare the HTTP body as text, and a lean MongoDB read returns
-- the stored key order, so the array and each object's keys must come back
-- as stored. `version` is MongoDB's `__v`. NULL is a row stored with no
-- version: `replaceItems` then matches on `id` alone. A stored 0 stays 0.
--
-- `created_at` and `updated_at` are the store's own timestamps (Mongoose
-- `timestamps: true`).

CREATE TABLE discover_sections (
  -- Write order. Not the port's id.
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  -- The port's id. The role of MongoDB `_id` for this collection.
  id text COLLATE "C" NOT NULL,
  -- trending | featured | seasonal | new, and the other section types the
  -- service already stores. Required, and unique.
  type text COLLATE "C" NOT NULL,
  title text COLLATE "C" NOT NULL,
  sort_order integer NOT NULL,
  is_active boolean NOT NULL,
  -- The items in stored order. An empty array is a stored section.
  items json NOT NULL,
  -- Absent when the stored row has no `__v`. Not a default of 0.
  version integer,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT discover_sections_pkey PRIMARY KEY (id),
  -- The role of the MongoDB unique index on `type`.
  CONSTRAINT uniq_discover_sections_type UNIQUE (type),
  CONSTRAINT discover_sections_id_present CHECK (id <> ''),
  CONSTRAINT discover_sections_type_present CHECK (type <> ''),
  CONSTRAINT discover_sections_title_present CHECK (title <> ''),
  CONSTRAINT discover_sections_items_array CHECK (json_typeof(items) = 'array'),
  CONSTRAINT discover_sections_version_nonneg CHECK (version IS NULL OR version >= 0)
);
