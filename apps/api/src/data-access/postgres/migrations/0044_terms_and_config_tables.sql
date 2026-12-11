-- Terms acceptance/decision ledgers, countries, admin regions, floating
-- widgets, programme rules, and product access tables (Wave 2 DDL Batch 1).
-- Also validates the NOT VALID extra-object check constraints added in 0043
-- in a separate transaction.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

ALTER TABLE offers VALIDATE CONSTRAINT offers_extra_object;
ALTER TABLE user_admins VALIDATE CONSTRAINT user_admins_extra_object;
ALTER TABLE brands VALIDATE CONSTRAINT brands_extra_object;
ALTER TABLE user_mycashbacks VALIDATE CONSTRAINT user_mycashbacks_extra_object;
ALTER TABLE users VALIDATE CONSTRAINT users_extra_object;
ALTER TABLE quests VALIDATE CONSTRAINT quests_extra_object;

CREATE TABLE terms_acceptances (
  id text COLLATE "C" PRIMARY KEY,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  user_id text COLLATE "C" NOT NULL,
  version text COLLATE "C" NOT NULL,
  content_sha256 text COLLATE "C" NOT NULL,
  accepted_at timestamptz NOT NULL,
  source text COLLATE "C",
  CONSTRAINT terms_acceptances_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT terms_acceptances_user_id_objectid CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT terms_acceptances_sha256_check
    CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  CONSTRAINT terms_acceptances_source_check
    CHECK (
      source IS NULL
      OR source IN ('registration', 'reauthenticated_acceptance')
    )
);

CREATE INDEX terms_acceptances_user_id_idx ON terms_acceptances (user_id);
CREATE UNIQUE INDEX uniq_user_terms_acceptance
  ON terms_acceptances (user_id, version, content_sha256);

CREATE TABLE terms_decisions (
  id text COLLATE "C" PRIMARY KEY,
  user_id text COLLATE "C" NOT NULL,
  version text COLLATE "C" NOT NULL,
  content_sha256 text COLLATE "C" NOT NULL,
  decision text COLLATE "C" NOT NULL,
  decided_at timestamptz NOT NULL,
  source text COLLATE "C" NOT NULL,
  CONSTRAINT terms_decisions_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT terms_decisions_user_id_objectid CHECK (user_id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT terms_decisions_sha256_check
    CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  CONSTRAINT terms_decisions_decision_check
    CHECK (decision IN ('accepted', 'not_now')),
  CONSTRAINT terms_decisions_source_check
    CHECK (source IN ('registration', 'reauthentication_notice'))
);

CREATE INDEX terms_decisions_user_id_idx ON terms_decisions (user_id);
CREATE INDEX terms_decision_user_timeline
  ON terms_decisions (user_id, decided_at DESC);
CREATE INDEX terms_decision_revision_summary
  ON terms_decisions (version, decision, decided_at DESC);

CREATE TABLE countries (
  id text COLLATE "C" PRIMARY KEY,
  iso2 text COLLATE "C" NOT NULL,
  name text NOT NULL,
  timezone text COLLATE "C" NOT NULL,
  locale_ids text[] COLLATE "C" NOT NULL,
  payout_rails text[] COLLATE "C" NOT NULL,
  fee_lane text COLLATE "C" NOT NULL,
  updated_at timestamptz NOT NULL,
  updated_by text NOT NULL,
  CONSTRAINT countries_id_objectid CHECK (id ~ '^[0-9a-f]{24}$')
);

CREATE UNIQUE INDEX uniq_country_iso2 ON countries (iso2);

CREATE TABLE admin_regions (
  id text COLLATE "C" PRIMARY KEY,
  slug text COLLATE "C" NOT NULL,
  label text NOT NULL,
  country_codes text[] COLLATE "C" NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT admin_regions_id_objectid CHECK (id ~ '^[0-9a-f]{24}$')
);

CREATE UNIQUE INDEX admin_regions_slug_idx ON admin_regions (slug);

CREATE TABLE floating_widget_sets (
  id text COLLATE "C" PRIMARY KEY,
  key text COLLATE "C" NOT NULL,
  market text COLLATE "C",
  widgets jsonb NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT floating_widget_sets_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT floating_widget_sets_widgets_array
    CHECK (jsonb_typeof(widgets) = 'array')
);

CREATE UNIQUE INDEX floating_widget_sets_key_idx
  ON floating_widget_sets (key);
CREATE UNIQUE INDEX uniq_floating_widget_set_market
  ON floating_widget_sets (market)
  WHERE market IS NOT NULL;

CREATE TABLE programme_rules (
  id text COLLATE "C" PRIMARY KEY,
  source text COLLATE "C" NOT NULL,
  programme_id text COLLATE "C" NOT NULL,
  kind text COLLATE "C" NOT NULL,
  sequence integer NOT NULL,
  allowed_methods text[] COLLATE "C" NOT NULL,
  prohibited_methods text[] COLLATE "C" NOT NULL,
  status text COLLATE "C" NOT NULL,
  recorded_at timestamptz NOT NULL,
  programme_name text,
  terms_hash text COLLATE "C",
  terms_text text,
  parse_status text COLLATE "C",
  offer_ref text COLLATE "C",
  source_url text,
  checked_on timestamptz,
  note text,
  recorded_by_id text COLLATE "C",
  recorded_by_label text,
  against_terms_hash text COLLATE "C",
  contradicts_partner_terms boolean,
  CONSTRAINT programme_rules_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT programme_rules_programme_id_len
    CHECK (char_length(programme_id) <= 80),
  CONSTRAINT programme_rules_kind_check
    CHECK (kind IN ('operator', 'partner_terms')),
  CONSTRAINT programme_rules_sequence_min CHECK (sequence >= 1),
  CONSTRAINT programme_rules_programme_name_len
    CHECK (programme_name IS NULL OR char_length(programme_name) <= 300),
  CONSTRAINT programme_rules_parse_status_check
    CHECK (parse_status IS NULL OR parse_status IN ('parsed', 'unparsed')),
  CONSTRAINT programme_rules_offer_ref_objectid
    CHECK (offer_ref IS NULL OR offer_ref ~ '^[0-9a-f]{24}$')
);

CREATE UNIQUE INDEX programme_rules_sequence_unique_v1
  ON programme_rules (source, programme_id, kind, sequence DESC);

CREATE TABLE product_access (
  id text COLLATE "C" PRIMARY KEY,
  product text COLLATE "C" NOT NULL,
  mode text COLLATE "C" NOT NULL,
  updated_by text NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT product_access_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT product_access_product_check CHECK (product IN ('spend', 'compare')),
  CONSTRAINT product_access_mode_check
    CHECK (mode IN ('off', 'allowlist', 'everyone'))
);

CREATE UNIQUE INDEX product_access_product_idx ON product_access (product);

CREATE TABLE product_access_grants (
  id text COLLATE "C" PRIMARY KEY,
  product text COLLATE "C" NOT NULL,
  user_id text COLLATE "C" NOT NULL,
  granted_by text NOT NULL,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT product_access_grants_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT product_access_grants_product_check
    CHECK (product IN ('spend', 'compare')),
  CONSTRAINT product_access_grants_user_id_objectid
    CHECK (user_id ~ '^[0-9a-f]{24}$')
);

CREATE UNIQUE INDEX product_access_grants_product_user_idx
  ON product_access_grants (product, user_id);
CREATE INDEX product_access_grants_user_id_idx
  ON product_access_grants (user_id);
