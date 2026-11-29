-- Featured search terms and the search blacklist (#6417 Part 4b). The same
-- data as the MongoDB collections `featuredsearchterms` and `searchblacklists`
-- (admin/search/schemas/featured-term.schema.ts and blacklist.schema.ts).
-- This file does not create `search_boost_rules`.
--
-- Names are not qualified: the runner (or the deploy step) picks the schema
-- through search_path.
--
-- `id` and `term` are COLLATE "C" so equality matches bytes, as MongoDB does,
-- on a server whose default collation would fold case. Featured terms have no
-- unique key on `term` (the collection's only index is `_id_`). The blacklist
-- term is unique and case sensitive: `synthetic casino` and `Synthetic Casino`
-- are two rows. `doc` is json, not jsonb, so the stored key order comes back
-- as stored (a list response is that order). A missing key stays out of
-- `doc`; a JSON null stays null. `sort_order` and `created_at` are also
-- columns because the lists sort on them: both a missing value and a JSON
-- null are SQL NULL, and MongoDB sorts those the same way. `is_active`,
-- `reason`, `__v` and any extra stored field live only in `doc`.

CREATE TABLE featured_search_terms (
  -- The 24 hex characters of the MongoDB id. The port answers this text.
  id text COLLATE "C" NOT NULL,
  -- Not unique. Two featured rows may share a term. Absent on a legacy row.
  term text COLLATE "C",
  -- Absent and JSON null are both NULL, so both sort first. A fraction is kept.
  sort_order double precision,
  created_at timestamptz,
  updated_at timestamptz,
  doc json NOT NULL,
  CONSTRAINT featured_search_terms_pkey PRIMARY KEY (id),
  CONSTRAINT featured_search_terms_id_hex CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT featured_search_terms_doc_object CHECK (json_typeof(doc) = 'object')
);

CREATE TABLE search_blacklists (
  id text COLLATE "C" NOT NULL,
  -- Case sensitive. An empty string is a stored term. A missing term is NULL,
  -- and this UNIQUE allows many NULLs; MongoDB's unique index allows one.
  term text COLLATE "C",
  created_at timestamptz,
  updated_at timestamptz,
  doc json NOT NULL,
  CONSTRAINT search_blacklists_pkey PRIMARY KEY (id),
  CONSTRAINT search_blacklists_id_hex CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT search_blacklists_doc_object CHECK (json_typeof(doc) = 'object'),
  CONSTRAINT uniq_search_blacklists_term UNIQUE (term)
);
