-- #6411 Part 5a. One row per document in legal_documents and
-- legal_document_revisions. The legal-document adapter and market-availability
-- reader stay on MongoDB. No foreign key joins the two collections.
--
-- Names are unqualified: the migration runner sets search_path. Exact keys
-- use COLLATE "C". Timestamps are bound as ISO instants and read in UTC.
-- Mongoose defaults and trim setters stay in the API. SQL NULL represents
-- an absent field except where a marker preserves an explicit BSON value.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

CREATE TABLE legal_documents (
  id text COLLATE "C" PRIMARY KEY,
  slug text COLLATE "C" NOT NULL,
  type text COLLATE "C" NOT NULL,
  singleton_key text COLLATE "C",
  market text COLLATE "C",
  revision integer NOT NULL,
  archived_at timestamptz,
  -- The contract and baseline seeder store archived_at: null. A missing
  -- archive stamp leaves both this marker and the timestamp absent.
  archived_at_is_null boolean,
  archived_by text,
  mongo_version integer,
  -- Raw contract seeds can omit Mongoose's timestamps and version key.
  created_at timestamptz,
  updated_at timestamptz,

  CONSTRAINT legal_documents_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT legal_documents_type_known
    CHECK (type IN ('general', 'terms_of_service', 'privacy_notice')),
  CONSTRAINT legal_documents_archived_at_shape CHECK (
    archived_at_is_null IS NULL
    OR (archived_at_is_null IS TRUE AND archived_at IS NULL)
  )
);

CREATE UNIQUE INDEX uniq_legal_document_slug
  ON legal_documents (slug) NULLS NOT DISTINCT;

-- The runtime singleton-index migration replaces the old singleton-only
-- key. Base documents have no market and share one slot per singleton key.
-- General documents have no singleton key and do not occupy a slot.
CREATE UNIQUE INDEX uniq_legal_document_singleton_market
  ON legal_documents (singleton_key, market) NULLS NOT DISTINCT
  WHERE singleton_key IS NOT NULL;

CREATE TABLE legal_document_revisions (
  id text COLLATE "C" PRIMARY KEY,
  slug text COLLATE "C" NOT NULL,
  type text COLLATE "C" NOT NULL,
  -- Recording 123 stores a numeric title through the raw collection.
  title text,
  title_kind text COLLATE "C" NOT NULL,
  title_number jsonb,
  version text COLLATE "C" NOT NULL,
  -- Recording 103 stores a string in the BSON Date path. It must reach the
  -- publish re-check but must stay outside comparisons against Date bounds.
  effective_at timestamptz,
  effective_at_kind text COLLATE "C" NOT NULL,
  effective_at_text text,
  markdown text NOT NULL,
  content_sha256 text COLLATE "C" NOT NULL,
  publication_status text COLLATE "C" NOT NULL,
  revision integer NOT NULL,
  -- This _id-free subdocument keeps the JSON types and values as stored.
  -- The publish re-check sees invalid labels, booleans and orders here.
  navigation jsonb NOT NULL,
  -- Required by Mongoose, omitted by the raw writer contract's revision seed.
  created_by text,
  updated_by text,
  published_at timestamptz,
  published_by text,
  publish_request_key text COLLATE "C",
  publish_payload_hash text COLLATE "C",
  cancelled_at timestamptz,
  cancelled_by text,
  cancellation_reason text,
  mongo_version integer,
  created_at timestamptz,
  updated_at timestamptz,
  -- listAdminRevisions sorts by slug and createdAt, with no _id tie-break.
  write_order bigint GENERATED ALWAYS AS IDENTITY,

  CONSTRAINT legal_document_revisions_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT legal_document_revisions_type_known
    CHECK (type IN ('general', 'terms_of_service', 'privacy_notice')),
  CONSTRAINT legal_document_revisions_status_known
    CHECK (publication_status IN ('draft', 'scheduled', 'published', 'cancelled')),
  CONSTRAINT legal_document_revisions_title_shape CHECK ((
    CASE title_kind
      WHEN 'string' THEN title IS NOT NULL AND title_number IS NULL
      WHEN 'number' THEN title IS NULL AND jsonb_typeof(title_number) = 'number'
      ELSE false
    END
  ) IS TRUE),
  CONSTRAINT legal_document_revisions_effective_at_shape CHECK ((
    CASE effective_at_kind
      WHEN 'date' THEN effective_at IS NOT NULL AND effective_at_text IS NULL
      WHEN 'string' THEN effective_at IS NULL AND effective_at_text IS NOT NULL
      ELSE false
    END
  ) IS TRUE),
  CONSTRAINT legal_document_revisions_content_sha256_shape
    CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  CONSTRAINT legal_document_revisions_publish_payload_hash_shape
    CHECK (publish_payload_hash ~ '^[a-f0-9]{64}$'),
  CONSTRAINT legal_document_revisions_cancellation_reason_max
    CHECK (char_length(cancellation_reason) <= 500)
);

CREATE UNIQUE INDEX uniq_legal_document_version
  ON legal_document_revisions (slug, version) NULLS NOT DISTINCT;

CREATE UNIQUE INDEX uniq_legal_publish_request_key
  ON legal_document_revisions (publish_request_key) NULLS NOT DISTINCT
  WHERE publish_request_key IS NOT NULL;

CREATE UNIQUE INDEX uniq_editable_legal_draft_per_slug
  ON legal_document_revisions (slug) NULLS NOT DISTINCT
  WHERE publication_status = 'draft';

CREATE INDEX slug_1 ON legal_document_revisions (slug);
CREATE INDEX "slug_1_publication_status_1_effective_at_-1__id_-1"
  ON legal_document_revisions (slug, publication_status, effective_at DESC, id DESC);
CREATE INDEX "type_1_publication_status_1_effective_at_-1__id_-1"
  ON legal_document_revisions (type, publication_status, effective_at DESC, id DESC);
