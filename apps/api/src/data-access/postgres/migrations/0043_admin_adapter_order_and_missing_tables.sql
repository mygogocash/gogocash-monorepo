-- Admin adapter insertion order, missing tables, and unschemed/legacy storage
-- columns (Wave 2 DDL Batch 1).
--
-- Names are unqualified so the migration runner picks the schema through
-- search_path. Existing constraints from 0001..0042 are left intact.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

-- Insertion-order tie-breaker columns noted in 0020_merchandising_banners.sql
-- and needed by admin/offer/user-admin list adapters. Populated via a BEFORE
-- INSERT trigger and per-table sequence so existing tables are not rewritten
-- under an ACCESS EXCLUSIVE lock and pg_attrdef stays free of column defaults.
CREATE FUNCTION assign_row_seq()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.seq IS NULL THEN
    NEW.seq := nextval(
      format('%I.%I', TG_TABLE_SCHEMA, TG_TABLE_NAME || '_seq')::regclass
    );
  END IF;
  RETURN NEW;
END;
$$;

ALTER TABLE banners
  ADD COLUMN seq bigint;
CREATE SEQUENCE banners_seq OWNED BY banners.seq;
CREATE TRIGGER banners_assign_seq
  BEFORE INSERT ON banners
  FOR EACH ROW
  EXECUTE FUNCTION assign_row_seq();

ALTER TABLE all_brand_banners
  ADD COLUMN seq bigint;
CREATE SEQUENCE all_brand_banners_seq OWNED BY all_brand_banners.seq;
CREATE TRIGGER all_brand_banners_assign_seq
  BEFORE INSERT ON all_brand_banners
  FOR EACH ROW
  EXECUTE FUNCTION assign_row_seq();

ALTER TABLE specific_page_banners
  ADD COLUMN seq bigint;
CREATE SEQUENCE specific_page_banners_seq OWNED BY specific_page_banners.seq;
CREATE TRIGGER specific_page_banners_assign_seq
  BEFORE INSERT ON specific_page_banners
  FOR EACH ROW
  EXECUTE FUNCTION assign_row_seq();

ALTER TABLE landing_rail_configs
  ADD COLUMN seq bigint;
CREATE SEQUENCE landing_rail_configs_seq OWNED BY landing_rail_configs.seq;
CREATE TRIGGER landing_rail_configs_assign_seq
  BEFORE INSERT ON landing_rail_configs
  FOR EACH ROW
  EXECUTE FUNCTION assign_row_seq();

ALTER TABLE deeplinks
  ADD COLUMN seq bigint;
CREATE SEQUENCE deeplinks_seq OWNED BY deeplinks.seq;
CREATE TRIGGER deeplinks_assign_seq
  BEFORE INSERT ON deeplinks
  FOR EACH ROW
  EXECUTE FUNCTION assign_row_seq();

ALTER TABLE offers
  ADD COLUMN seq bigint,
  ADD COLUMN terms jsonb,
  ADD COLUMN extra jsonb,
  ADD COLUMN disabled_text text COLLATE "C";
CREATE SEQUENCE offers_seq OWNED BY offers.seq;
CREATE TRIGGER offers_assign_seq
  BEFORE INSERT ON offers
  FOR EACH ROW
  EXECUTE FUNCTION assign_row_seq();
ALTER TABLE offers
  ADD CONSTRAINT offers_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

ALTER TABLE user_admins
  ADD COLUMN seq bigint,
  ADD COLUMN session_version_text text COLLATE "C",
  ADD COLUMN extra jsonb;
CREATE SEQUENCE user_admins_seq OWNED BY user_admins.seq;
CREATE TRIGGER user_admins_assign_seq
  BEFORE INSERT ON user_admins
  FOR EACH ROW
  EXECUTE FUNCTION assign_row_seq();
ALTER TABLE user_admins
  ADD CONSTRAINT user_admins_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

-- Nullable marker and unschemed extra columns on existing tables.
ALTER TABLE brands
  ADD COLUMN extra jsonb;
ALTER TABLE brands
  ADD CONSTRAINT brands_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

ALTER TABLE user_mycashbacks
  ADD COLUMN extra jsonb;
ALTER TABLE user_mycashbacks
  ADD CONSTRAINT user_mycashbacks_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

ALTER TABLE users
  ADD COLUMN extra jsonb;
ALTER TABLE users
  ADD CONSTRAINT users_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

ALTER TABLE memberships
  ADD COLUMN end_date_text text COLLATE "C",
  ADD COLUMN cancelled_at_text text COLLATE "C";

ALTER TABLE quests
  ADD COLUMN extra jsonb,
  ADD COLUMN title text,
  ADD COLUMN provisional_scoring_frozen_at_is_null boolean;
ALTER TABLE quests
  ADD CONSTRAINT quests_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object') NOT VALID;

ALTER TABLE quest_conversion_score_events
  ADD COLUMN version integer;

ALTER TABLE quest_conversion_score_states
  ADD COLUMN version integer;

ALTER TABLE quest_provisional_score_jobs
  ADD COLUMN version integer;

-- Curated Top Brands configuration (MongoDB `topbrandconfigs`).
-- Seeds can omit `market` or store explicit `null` alongside named markets,
-- so no uniqueness constraint is placed on `market`.
CREATE TABLE top_brand_configs (
  id text COLLATE "C" PRIMARY KEY,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  market text COLLATE "C",
  market_is_null boolean,
  brands jsonb,
  brands_desktop jsonb,
  brands_mobile jsonb,
  extra jsonb,
  version integer,
  created_at timestamptz,
  updated_at timestamptz,
  CONSTRAINT top_brand_configs_id_objectid CHECK (id ~ '^[0-9a-f]{24}$'),
  CONSTRAINT top_brand_configs_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE INDEX top_brand_configs_market_idx ON top_brand_configs (market);

-- Admin sign-in brute-force lockout streaks (MongoDB `admin_login_failures`).
CREATE TABLE admin_login_failures (
  id text COLLATE "C" PRIMARY KEY,
  account text COLLATE "C",
  failures integer NOT NULL,
  locked_until timestamptz,
  expires_at timestamptz NOT NULL,
  extra jsonb,
  CONSTRAINT admin_login_failures_failures_min CHECK (failures >= 0),
  CONSTRAINT admin_login_failures_extra_object
    CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object')
);

CREATE INDEX admin_login_failures_expires_at_idx
  ON admin_login_failures (expires_at);

CREATE INDEX admin_login_failures_account_idx
  ON admin_login_failures (account);

-- Superadmin roster mutation fence (MongoDB `admin_security_locks`).
CREATE TABLE admin_security_locks (
  id text COLLATE "C" PRIMARY KEY,
  sequence bigint NOT NULL,
  CONSTRAINT admin_security_locks_sequence_min CHECK (sequence >= 0)
);
