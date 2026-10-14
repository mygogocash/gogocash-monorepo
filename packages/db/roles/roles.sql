-- SQL role manifest for the production database (#3024, gate G3).
--
-- Target: PlanetScale Postgres 18 (approved program Amendment A1; Neon is the
-- fallback). Role names follow the approved program §4 (least privilege) and
-- the zero-loss plan §2.3. The provider-created default `postgres` role is
-- break-glass only (A1.3, Roles row); no service connects as it, and it is the
-- role that applies this file.
--
-- Scope:
-- - Roles, group memberships, schema-level USAGE, and bridge_rw's table and
--   column grants (#3026). App and reporting roles still have no table
--   privilege. The bridge grants follow
--   apps/sync-bridge/test/support/bridge-rw-grants.sql and are generated from
--   the sync-bridge schema plus the D1 draft CREATE TABLE statements
--   (packages/db/src/roles/bridge-rw-grants.ts), including codec columns
--   (_extra_bson, <c>_neg_zero, <c>__subtype). _migrated_at and _row_hash stay
--   off the list. Table GRANTs are existence-guarded (to_regclass /
--   to_regprocedure) so this file still applies to an empty database.
-- - The admin read model (W1 S4a; W1 Gate-1 Q8): admin_rw's only privilege
--   beyond USAGE is EXECUTE on the SECURITY DEFINER entry points of
--   ddl/draft/admin-session.sql and ddl/draft/w1-reads.sql, granted once
--   they exist. admin_fn_owner, NOLOGIN, owns those functions and their
--   helper, with SELECT on exactly the columns they declare
--   (src/roles/definers.ts), USAGE on sync, and no table privilege. The
--   ADMIN DEFINER GRANTS block below is generated from the declarations
--   (node src/cli/generate-admin-definers.ts, from packages/db). This file
--   never alters ownership, so roles/admin-definer-owner.sql, generated
--   beside it, hands the functions to admin_fn_owner after this file.
-- - No passwords. Login roles are created with LOGIN and no PASSWORD.
--   Credentials are issued later through the secure credential workflow
--   (CLAUDE.md §8, docs/migration/g3-checklist.md), never in this file.
-- - Every role keeps the PostgreSQL defaults for the elevated attributes, so
--   none can create roles or databases, replicate, bypass row security or act
--   as a superuser. test/roles-manifest.spec.ts proves this on PGlite.
-- - USAGE without table privileges reads nothing, but it does let a role call
--   functions in the schema that PUBLIC may execute. D1 final must revoke
--   PUBLIC EXECUTE before any SECURITY DEFINER money function exists (§4).
-- - etl_loader has USAGE only. It cannot CREATE on the database or on the
--   schemas this file creates, so a load as etl_loader must open the
--   load-window files first (etl-load-open.sql and etl-load-defaults.sql
--   as the applying role; defaults use FOR ROLE etl_loader). Close with etl-load-close.sql,
--   then apply this file again so the existence-guarded bridge_rw grants
--   attach to the typed tables. verify_ro SELECT is not granted here; it
--   comes from etl-load-defaults.sql (ALTER DEFAULT PRIVILEGES) and from
--   etl-load-close.sql (GRANT SELECT ON ALL TABLES after REASSIGN). The
--   same gap exists on production: this file is shared, and D4 load is
--   also as etl_loader. Preview and production use the same window files.
-- - The schemas are the D1 draft schemas in ddl/domains.json (W1-W7) plus
--   raw and sync for the forward bridge. They are created here with IF NOT
--   EXISTS, as the D1 draft DDL does, so the grants apply to an empty
--   database. domain_usage gets USAGE on the eight D1 schemas; only
--   bridge_rw gets USAGE on raw and sync in this file (etl_loader and
--   verify_ro get USAGE on raw and sync in etl-load-open.sql; close
--   revokes etl_loader's). The applying role owns
--   the schemas it creates.
-- - The reverse mirror's roles, bridge_reverse and mirror_fn_owner (zero-loss
--   plan §8.1, ADR-0002), get their sync and mirrored-table grants, and the
--   rest of bridge_rw's per-group column grants, from the sync bridge's grant
--   generator (apps/sync-bridge/src/flip/grants.ts). This file creates the
--   roles and the fixture-shaped bridge_rw grants (every group Mongo-owned).
--   The generator first runs at the reverse-mirror install, with every group
--   Mongo-owned, before the enqueue functions and the TRUNCATE guard are
--   handed to mirror_fn_owner: from then on every write to a mirrored table
--   runs them as that role. Until V4's and V5's sync tables exist, the
--   install runs only the owner's part (functionOwnerGrantStatements). It
--   runs again at each flip and at rollback step 5.
-- - PUBLIC keeps its PostgreSQL 18 defaults on purpose until D1 final
--   (#3026): CONNECT and TEMPORARY on the database and USAGE on schema
--   public. PUBLIC already lacks CREATE on both, so the #3024 spec's baseline
--   REVOKEs would change only USAGE on public. A database-level REVOKE must
--   name the database, which is UNVERIFIED on PlanetScale, and this file
--   allows no dynamic SQL. test/roles-manifest.spec.ts pins these defaults.
--
-- Applying:
-- - Apply as the provider default role in one transaction, for example
--   `psql -v ON_ERROR_STOP=1 -f roles.sql`. It is safe to apply again. An
--   existing manifest role is adopted only if it already matches: the drift
--   check runs before any GRANT and aborts the whole transaction if an
--   existing manifest role holds an elevated attribute, a different login
--   attribute, a membership the manifest does not grant, or a manifest
--   membership with other ADMIN, INHERIT or SET options. The only changes
--   this file makes to existing roles are granting a manifest membership a
--   role lacks, re-asserting domain_usage's USAGE on the eight schemas, and
--   re-asserting bridge_rw's grants when those objects exist. After a
--   migration-loader load, apply etl-load-close.sql then this file again
--   so those guarded grants see the typed tables. After this file, apply
--   roles/admin-definer-owner.sql (the admin read model's ownership
--   hand-off). Run the role diff after every apply.
-- - ops_break_glass is NOLOGIN. A ledgered break-glass enables LOGIN with a
--   VALID UNTIL bound and disables it again afterwards; while it is enabled
--   this file refuses to apply. PostgreSQL cannot unset VALID UNTIL, so the
--   bound stays behind. The drift check does not read VALID UNTIL. The role
--   diff accepts a bound that has passed on a role that is NOLOGIN again and
--   fails one still in the future, so when a break-glass closes before its
--   bound, set the bound to the past (VALID UNTIL 'now') or wait for it to
--   pass before running the role diff.

-- Role list. The static guard (test/roles-manifest.spec.ts) and the role diff
-- read the lines between the two markers: name, kind, login, member_of
-- (comma-separated, or "-") and a free-text purpose.
--
-- BEGIN ROLE LIST
-- domain_usage     group        NOLOGIN  -             USAGE on the eight D1 draft schemas and nothing else
-- customer_rw      service      LOGIN    domain_usage  gogocash-customer-api Worker (approved program §3, §4)
-- admin_rw         service      LOGIN    domain_usage  gogocash-admin-api Worker (approved program §3, §4)
-- ingress_rw       service      LOGIN    domain_usage  gogocash-ingress Worker: postbacks and webhooks (§3, §4)
-- jobs_rw          service      LOGIN    domain_usage  gogocash-jobs Worker: schedulers, queues, workflows (§3, §4)
-- signer_ro        service      LOGIN    domain_usage  gogocash-signer Worker, SELECT-only (§3, §4)
-- bridge_rw        service      LOGIN    domain_usage  Sync bridge (approved program §4; zero-loss plan §7)
-- bridge_reverse   service      LOGIN    domain_usage  Reverse-mirror consumer, Postgres to Mongo (zero-loss plan §8.1; ADR-0002, consumer role grants)
-- mirror_fn_owner  owner        NOLOGIN  domain_usage  Owner of the reverse-mirror enqueue functions: INSERT (and SELECT on its ON CONFLICT key) on sync.mirror_outbox, SELECT on sync.ownership (ADR-0002)
-- admin_fn_owner   owner        NOLOGIN  domain_usage  Owner of the admin read model's functions (W1 S4a): SELECT on exactly the columns they read; no login, no table privilege
-- shadow_ro        service      LOGIN    domain_usage  Live shadow of safe reads (approved program §4, P3-P9)
-- ops_ro           service      LOGIN    domain_usage  ops-run, read-only (approved program §4, script path)
-- ops_break_glass  break-glass  NOLOGIN  domain_usage  Time-boxed ops-run break-glass; LOGIN only during a ledgered break-glass
-- etl_loader       service      LOGIN    domain_usage  migration-loader: rehearsal 3, D4 seeding, re-seeds (zero-loss plan §2.3)
-- verify_ro        service      LOGIN    domain_usage  compare service (zero-loss plan §2.3, §7.4)
-- backup_ro        service      LOGIN    domain_usage  Nightly pg_dump (approved program §10); pg_backup_ro in the #3024 plan, renamed because PostgreSQL reserves the pg_ prefix
-- erasure_orchestrator service LOGIN domain_usage  Erasure orchestrator and I9 ledger replay (plan §11; founder D1 item 3)
-- END ROLE LIST

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'domain_usage') THEN
    CREATE ROLE domain_usage NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'customer_rw') THEN
    CREATE ROLE customer_rw LOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'admin_rw') THEN
    CREATE ROLE admin_rw LOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'ingress_rw') THEN
    CREATE ROLE ingress_rw LOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'jobs_rw') THEN
    CREATE ROLE jobs_rw LOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'signer_ro') THEN
    CREATE ROLE signer_ro LOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'bridge_rw') THEN
    CREATE ROLE bridge_rw LOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'bridge_reverse') THEN
    CREATE ROLE bridge_reverse LOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'mirror_fn_owner') THEN
    CREATE ROLE mirror_fn_owner NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'admin_fn_owner') THEN
    CREATE ROLE admin_fn_owner NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'shadow_ro') THEN
    CREATE ROLE shadow_ro LOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'ops_ro') THEN
    CREATE ROLE ops_ro LOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'ops_break_glass') THEN
    CREATE ROLE ops_break_glass NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'etl_loader') THEN
    CREATE ROLE etl_loader LOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'verify_ro') THEN
    CREATE ROLE verify_ro LOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'backup_ro') THEN
    CREATE ROLE backup_ro LOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'erasure_orchestrator') THEN
    CREATE ROLE erasure_orchestrator LOGIN NOINHERIT;
  END IF;
END
$$;

-- Drift check: an existing role is adopted only if it matches the manifest.
-- It runs before any GRANT, because re-granting a membership WITH INHERIT and
-- SET rewrites those options on the existing membership.
DO $$
DECLARE
  drifted text;
BEGIN
  SELECT string_agg(r.rolname, ', ' ORDER BY r.rolname)
    INTO drifted
    FROM pg_catalog.pg_roles AS r
    JOIN (VALUES
      ('domain_usage', false),
      ('customer_rw', true),
      ('admin_rw', true),
      ('ingress_rw', true),
      ('jobs_rw', true),
      ('signer_ro', true),
      ('bridge_rw', true),
      ('bridge_reverse', true),
      ('mirror_fn_owner', false),
      ('admin_fn_owner', false),
      ('shadow_ro', true),
      ('ops_ro', true),
      ('ops_break_glass', false),
      ('etl_loader', true),
      ('verify_ro', true),
      ('backup_ro', true),
      ('erasure_orchestrator', true)
    ) AS m (rolname, login) ON m.rolname = r.rolname
   WHERE r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication
      OR r.rolbypassrls OR r.rolinherit OR r.rolcanlogin <> m.login
      OR EXISTS (
        SELECT FROM pg_catalog.pg_auth_members AS a
          JOIN pg_catalog.pg_roles AS g ON g.oid = a.roleid
         WHERE a.member = r.oid
           AND (g.rolname <> 'domain_usage' OR a.admin_option
                OR a.set_option OR NOT a.inherit_option)
      );
  IF drifted IS NOT NULL THEN
    RAISE EXCEPTION 'roles.sql: existing roles differ from the manifest: %', drifted
      USING HINT = 'Run the role diff and resolve the drift; this file adopts an existing role only when it already matches the manifest.';
  END IF;
END
$$;

GRANT domain_usage TO customer_rw WITH INHERIT TRUE, SET FALSE;
GRANT domain_usage TO admin_rw WITH INHERIT TRUE, SET FALSE;
GRANT domain_usage TO ingress_rw WITH INHERIT TRUE, SET FALSE;
GRANT domain_usage TO jobs_rw WITH INHERIT TRUE, SET FALSE;
GRANT domain_usage TO signer_ro WITH INHERIT TRUE, SET FALSE;
GRANT domain_usage TO bridge_rw WITH INHERIT TRUE, SET FALSE;
GRANT domain_usage TO bridge_reverse WITH INHERIT TRUE, SET FALSE;
GRANT domain_usage TO mirror_fn_owner WITH INHERIT TRUE, SET FALSE;
GRANT domain_usage TO admin_fn_owner WITH INHERIT TRUE, SET FALSE;
GRANT domain_usage TO shadow_ro WITH INHERIT TRUE, SET FALSE;
GRANT domain_usage TO ops_ro WITH INHERIT TRUE, SET FALSE;
GRANT domain_usage TO ops_break_glass WITH INHERIT TRUE, SET FALSE;
GRANT domain_usage TO etl_loader WITH INHERIT TRUE, SET FALSE;
GRANT domain_usage TO verify_ro WITH INHERIT TRUE, SET FALSE;
GRANT domain_usage TO backup_ro WITH INHERIT TRUE, SET FALSE;
GRANT domain_usage TO erasure_orchestrator WITH INHERIT TRUE, SET FALSE;

CREATE SCHEMA IF NOT EXISTS app_config;
CREATE SCHEMA IF NOT EXISTS content;
CREATE SCHEMA IF NOT EXISTS engagement;
CREATE SCHEMA IF NOT EXISTS spend;
CREATE SCHEMA IF NOT EXISTS identity;
CREATE SCHEMA IF NOT EXISTS catalog;
CREATE SCHEMA IF NOT EXISTS rewards;
CREATE SCHEMA IF NOT EXISTS money_core;

GRANT USAGE ON SCHEMA app_config, content, engagement, spend, identity, catalog, rewards, money_core TO domain_usage;

-- BEGIN BRIDGE_RW GRANTS
CREATE SCHEMA IF NOT EXISTS raw;
CREATE SCHEMA IF NOT EXISTS sync;

GRANT USAGE ON SCHEMA raw, sync TO bridge_rw;

DO $$
BEGIN
  IF to_regclass('raw.docs') IS NOT NULL THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON raw.docs TO bridge_rw;
  END IF;
  IF to_regclass('sync.checkpoint') IS NOT NULL THEN
    GRANT SELECT, INSERT, UPDATE ON sync.checkpoint TO bridge_rw;
  END IF;
  IF to_regclass('sync.checkpoint_history') IS NOT NULL THEN
    GRANT SELECT, INSERT ON sync.checkpoint_history TO bridge_rw;
  END IF;
  IF to_regclass('sync.delete_log') IS NOT NULL THEN
    GRANT INSERT ON sync.delete_log TO bridge_rw;
  END IF;
  IF to_regclass('sync.erasure_ledger') IS NOT NULL THEN
    GRANT SELECT, INSERT ON sync.erasure_ledger TO bridge_rw;
  END IF;
  IF to_regclass('sync.image_rebuilds') IS NOT NULL THEN
    GRANT INSERT ON sync.image_rebuilds TO bridge_rw;
  END IF;
  IF to_regclass('sync.money_conversion_anomalies') IS NOT NULL THEN
    GRANT SELECT, INSERT, UPDATE ON sync.money_conversion_anomalies TO bridge_rw;
  END IF;
  IF to_regclass('sync.stream_counts') IS NOT NULL THEN
    GRANT SELECT, INSERT, UPDATE ON sync.stream_counts TO bridge_rw;
  END IF;
  IF to_regclass('sync.unmapped_events') IS NOT NULL THEN
    GRANT SELECT, INSERT ON sync.unmapped_events TO bridge_rw;
  END IF;
  IF to_regclass('sync.checkpoint_history_seq_seq') IS NOT NULL THEN
    GRANT USAGE ON SEQUENCE sync.checkpoint_history_seq_seq TO bridge_rw;
  END IF;
  IF to_regclass('sync.unmapped_events_seq_seq') IS NOT NULL THEN
    GRANT USAGE ON SEQUENCE sync.unmapped_events_seq_seq TO bridge_rw;
  END IF;
  IF to_regprocedure('pg_catalog.pg_current_wal_insert_lsn()') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION pg_catalog.pg_current_wal_insert_lsn() TO bridge_rw;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regclass('identity.siwenonces') IS NOT NULL THEN
    GRANT SELECT (id, "__v", address, "createdAt", nonce, "updatedAt", _ttl_expires_at, _null_present, _extra_ejson, _extra_bson, _extra, _src_ts, _image_source), INSERT (id, "__v", address, "createdAt", nonce, "updatedAt", _ttl_expires_at, _null_present, _extra_ejson, _extra_bson, _extra, _src_ts, _image_source), UPDATE ("__v", address, "createdAt", nonce, "updatedAt", _ttl_expires_at, _null_present, _extra_ejson, _extra_bson, _extra, _src_ts, _image_source) ON identity.siwenonces TO bridge_rw;
  END IF;
  IF to_regclass('identity.siwenonces') IS NOT NULL THEN
    GRANT DELETE ON identity.siwenonces TO bridge_rw;
  END IF;
  IF to_regclass('money_core.usermycashbacks') IS NOT NULL THEN
    GRANT SELECT (id, "__v", address, balance_state, banned, "bannedNote", binded, "buyerId", "buyerToken", city, "createdAt", "creditScoreType__t", "creditScoreType", "creditScoreType_neg_zero", "dateOfBirth", email, "emailVerified", "facebookIdentity", "firstName", flags_ejson, flags, flags_state, gender, "instagramIdentity", "isReSeller", "lastName", "lineIdentity", metadata_ejson, metadata, metadata_state, "metadata__firstTimeBonusAmount", note, "phoneNumber", "phoneNumberVerified", "pictureProfile", "publisherId_ejson", "publisherId", "publisherId_state", rating__t, rating, rating_neg_zero, "twitterIdentity", "updatedAt", "withdrawalPassword", "zipCode", _null_present, _extra_ejson, _extra_bson, _extra, _src_ts, _image_source), INSERT (id, "__v", address, balance_state, banned, "bannedNote", binded, "buyerId", "buyerToken", city, "createdAt", "creditScoreType__t", "creditScoreType", "creditScoreType_neg_zero", "dateOfBirth", email, "emailVerified", "facebookIdentity", "firstName", flags_ejson, flags, flags_state, gender, "instagramIdentity", "isReSeller", "lastName", "lineIdentity", metadata_ejson, metadata, metadata_state, "metadata__firstTimeBonusAmount", note, "phoneNumber", "phoneNumberVerified", "pictureProfile", "publisherId_ejson", "publisherId", "publisherId_state", rating__t, rating, rating_neg_zero, "twitterIdentity", "updatedAt", "withdrawalPassword", "zipCode", _null_present, _extra_ejson, _extra_bson, _extra, _src_ts, _image_source), UPDATE ("__v", address, balance_state, banned, "bannedNote", binded, "buyerId", "buyerToken", city, "createdAt", "creditScoreType__t", "creditScoreType", "creditScoreType_neg_zero", "dateOfBirth", email, "emailVerified", "facebookIdentity", "firstName", flags_ejson, flags, flags_state, gender, "instagramIdentity", "isReSeller", "lastName", "lineIdentity", metadata_ejson, metadata, metadata_state, "metadata__firstTimeBonusAmount", note, "phoneNumber", "phoneNumberVerified", "pictureProfile", "publisherId_ejson", "publisherId", "publisherId_state", rating__t, rating, rating_neg_zero, "twitterIdentity", "updatedAt", "withdrawalPassword", "zipCode", _null_present, _extra_ejson, _extra_bson, _extra, _src_ts, _image_source) ON money_core.usermycashbacks TO bridge_rw;
  END IF;
  IF to_regclass('money_core.usermycashbacks') IS NOT NULL THEN
    GRANT DELETE ON money_core.usermycashbacks TO bridge_rw;
  END IF;
  IF to_regclass('money_core.usermycashbacks__balance') IS NOT NULL THEN
    GRANT SELECT (parent_id), INSERT (parent_id, ordinal, _id, amount__t, amount, amount_neg_zero, "createdAt", currency, "lastUpdated", "updatedAt", _null_present, _extra_ejson, _extra_bson) ON money_core.usermycashbacks__balance TO bridge_rw;
  END IF;
  IF to_regclass('money_core.usermycashbacks__balance') IS NOT NULL THEN
    GRANT DELETE ON money_core.usermycashbacks__balance TO bridge_rw;
  END IF;
END
$$;
-- END BRIDGE_RW GRANTS

-- BEGIN ERASURE_ORCHESTRATOR GRANTS
-- I9 ledger + Postgres apply surface (plan §11.2; #3390). App roles lose
-- UPDATE/DELETE on erasure-governed tables at D1 final; this role keeps them.
GRANT USAGE ON SCHEMA raw, sync TO erasure_orchestrator;

DO $$
BEGIN
  IF to_regclass('sync.erasure_ledger') IS NOT NULL THEN
    GRANT SELECT, INSERT, UPDATE ON sync.erasure_ledger TO erasure_orchestrator;
  END IF;
  IF to_regclass('sync.erasure_ledger') IS NOT NULL THEN
    GRANT SELECT ON sync.erasure_ledger TO verify_ro;
  END IF;
  IF to_regclass('sync.delete_log') IS NOT NULL THEN
    GRANT SELECT ON sync.delete_log TO erasure_orchestrator;
  END IF;
  IF to_regclass('raw.docs') IS NOT NULL THEN
    GRANT SELECT, DELETE ON raw.docs TO erasure_orchestrator;
  END IF;
  IF to_regclass('identity.users') IS NOT NULL THEN
    GRANT SELECT, UPDATE ON identity.users TO erasure_orchestrator;
  END IF;
  IF to_regclass('identity."pdpa-consent"') IS NOT NULL THEN
    GRANT SELECT, DELETE ON identity."pdpa-consent" TO erasure_orchestrator;
  END IF;
END
$$;
-- END ERASURE_ORCHESTRATOR GRANTS

-- BEGIN ADMIN DEFINER GRANTS
-- Generated by src/cli/generate-admin-definers.ts from the owned-function
-- declarations (src/roles/definers.ts); do not edit by hand. admin_fn_owner
-- owns these functions once roles/admin-definer-owner.sql has run, and reads
-- exactly these columns. admin_rw executes the entry points and holds no
-- table or column privilege (W1 Gate-1 Q8). After the hand-off a
-- non-superuser applier's GRANT EXECUTE is refused (42501) and swallowed:
-- the grant made before the hand-off stands, and roles:diff still reports
-- one that is missing.
GRANT USAGE ON SCHEMA sync TO admin_fn_owner;

DO $$
BEGIN
  IF to_regclass('identity.useradmins') IS NOT NULL THEN
    GRANT SELECT ("id", "email", "username", "role", "session_version", "session_version__t", "session_version_neg_zero", "scope_state", "scope_ejson", "_null_present", "_extra_ejson", "_extra_bson") ON identity.useradmins TO admin_fn_owner;
  END IF;
  IF to_regclass('sync.checkpoint') IS NOT NULL THEN
    GRANT SELECT ("id", "state", "caught_up_at") ON sync.checkpoint TO admin_fn_owner;
  END IF;
  IF to_regclass('sync.forward_pause') IS NOT NULL THEN
    GRANT SELECT ("ns") ON sync.forward_pause TO admin_fn_owner;
  END IF;
  IF to_regclass('sync.ownership') IS NOT NULL THEN
    GRANT SELECT ("ns") ON sync.ownership TO admin_fn_owner;
  END IF;
  IF to_regclass('app_config.admin_regions') IS NOT NULL THEN
    GRANT SELECT ("id", "slug", "label", "countryCodes_state", "countryCodes_ejson", "_null_present", "_extra_ejson", "_extra_bson") ON app_config.admin_regions TO admin_fn_owner;
  END IF;
  IF to_regclass('identity.admin_roles') IS NOT NULL THEN
    GRANT SELECT ("id", "roleId", "system", "permissions_state", "permissions_ejson", "_null_present", "_extra_ejson", "_extra_bson") ON identity.admin_roles TO admin_fn_owner;
  END IF;
  IF to_regclass('app_config.countries') IS NOT NULL THEN
    GRANT SELECT ("id", "iso2", "name", "timezone", "locale_ids_ejson", "payout_rails_ejson", "fee_lane", "updated_at", "updated_by", "_null_present", "_extra_ejson", "_extra_bson") ON app_config.countries TO admin_fn_owner;
  END IF;
  IF to_regclass('app_config.market_home_layout') IS NOT NULL THEN
    GRANT SELECT ("id", "market", "_extra", "_extra_bson", "modules", "modules_state", "updated_at", "updated_by", "_extra_ejson") ON app_config.market_home_layout TO admin_fn_owner;
  END IF;
  IF to_regclass('app_config.auth_provider_availability') IS NOT NULL THEN
    GRANT SELECT ("id", "platform", "provider", "market", "enabled", "_extra", "_extra_ejson", "_extra_bson") ON app_config.auth_provider_availability TO admin_fn_owner;
  END IF;
  IF to_regclass('app_config.app_open_popup_sets') IS NOT NULL THEN
    GRANT SELECT ("id", "market", "popups_ejson", "popups_state", "_extra", "_extra_ejson", "_extra_bson", "key") ON app_config.app_open_popup_sets TO admin_fn_owner;
  END IF;
  IF to_regclass('app_config.floating_widget_sets') IS NOT NULL THEN
    GRANT SELECT ("id", "key", "widgets_state", "widgets_ejson", "_extra_ejson", "_extra_bson") ON app_config.floating_widget_sets TO admin_fn_owner;
  END IF;
  IF to_regclass('app_config.market_app_chrome') IS NOT NULL THEN
    GRANT SELECT ("id", "market", "slot", "destination", "badge", "updated_at", "updated_by", "_null_present", "_extra_ejson", "_extra_bson") ON app_config.market_app_chrome TO admin_fn_owner;
  END IF;
  IF to_regclass('app_config.flash_sale_campaigns') IS NOT NULL THEN
    GRANT SELECT ("id", "market", "title", "subtitle", "enabled", "starts_at", "ends_at", "createdAt", "updatedAt", "appearance_ejson", "appearance_state", "items_ejson", "items_state", "_extra_ejson", "_extra_bson") ON app_config.flash_sale_campaigns TO admin_fn_owner;
  END IF;
  IF to_regclass('app_config.landingrailconfigs') IS NOT NULL THEN
    GRANT SELECT ("id", "railId", "title", "emoji", "link", "cardVariant", "position", "position__t", "enabled", "brands_ejson", "brands_state", "brandsDesktop_ejson", "brandsDesktop_state", "brandsMobile_ejson", "brandsMobile_state", "_null_present", "_extra_ejson", "_extra_bson", "market", "_extra") ON app_config.landingrailconfigs TO admin_fn_owner;
  END IF;
  IF to_regclass('catalog.offers') IS NOT NULL THEN
    GRANT SELECT ("id", "__v", "affiliate_network_id", "all_product_types", "allows_deep_linking", "app_deeplink", "banner", "banner_asset_ejson", "banner_asset_state", "banner_mobile", "brand_id", "cashback_allowed", "categories", "categories_normalized", "commission_store", "commission_store__t", "commission_store_neg_zero", "commission_tracking", "commissions_ejson", "commissions_state", "competitor_rates_ejson", "competitor_rates_state", "confirm_days", "confirm_days__t", "confirm_days_neg_zero", "confirm_mode", "confirm_subtitle", "consecutive_mint_failures", "consecutive_mint_failures__t", "consecutive_mint_failures_neg_zero", "countries", "countries_iso_ejson", "countries_iso_state", "createdAt", "currency", "custom_terms", "datetime_created", "datetime_updated", "deeplink_store_id", "default_country", "description", "directory_page", "disabled", "extra_point", "extra_point__t", "extra_point_neg_zero", "extra_store", "extra_store_sort", "extra_store_sort__t", "extra_store_sort_neg_zero", "flow_type", "is_global", "is_platform", "is_require_approval", "is_require_approval__t", "is_require_approval_neg_zero", "logo", "logo_asset_ejson", "logo_asset_state", "logo_circle", "logo_desktop", "logo_mobile", "lookup_value", "manual_policy_reserved_by_offer_id", "manual_policy_reserved_by_offer_id__t", "manual_policy_reserved_by_offer_id_neg_zero", "marketplace_store_offer", "max_cap", "max_cap__t", "max_cap_neg_zero", "merchant_domains_ejson", "merchant_domains_state", "merchant_id", "merchant_id__t", "merchant_id_neg_zero", "mint_circuit_last_failure_at", "mint_circuit_updated_at", "note_to_user", "offer_display_tags_ejson", "offer_display_tags_state", "offer_id", "offer_id__t", "offer_id_neg_zero", "offer_name", "offer_name_display", "ops_alerted_at", "partner_availability", "partner_description", "partner_display_name", "partner_last_sync_error", "partner_last_sync_state", "partner_last_synced_at", "payment_terms", "payment_terms__t", "payment_terms_neg_zero", "policy_category_id", "preview_url", "product_type_ejson", "product_type_state", "provider_external_id", "provider_merchant_id", "provider_merchant_id__t", "provider_merchant_id_neg_zero", "provider_offer_id", "provider_offer_id__t", "provider_offer_id_neg_zero", "rejection_reason", "reviewed_at", "reviewed_by", "shop_now_url", "source", "special_commissions_ejson", "special_commissions_state", "status", "sync_mode", "tracking_days", "tracking_days__t", "tracking_days_neg_zero", "tracking_hop_class", "tracking_hop_error", "tracking_hop_host", "tracking_hop_probed_at", "tracking_hop_remap_next_offer_id", "tracking_hop_remap_next_offer_id__t", "tracking_hop_remap_next_offer_id_neg_zero", "tracking_hop_remap_previous_offer_id", "tracking_hop_remap_previous_offer_id__t", "tracking_hop_remap_previous_offer_id_neg_zero", "tracking_hop_status", "tracking_hop_status__t", "tracking_hop_status_neg_zero", "tracking_link", "tracking_liveness_applied_at", "tracking_liveness_applied_by_id", "tracking_liveness_applied_by_label", "tracking_liveness_applied_by_type", "tracking_liveness_skip_auto_hide", "tracking_liveness_unhide_override_reason", "tracking_mode", "tracking_period_mode", "tracking_relink_from_offer_id", "tracking_relink_from_offer_id__t", "tracking_relink_from_offer_id_neg_zero", "tracking_relink_to_offer_id", "tracking_relink_to_offer_id__t", "tracking_relink_to_offer_id_neg_zero", "tracking_relinked_at", "tracking_subtitle", "tracking_type", "type", "updatedAt", "upsize_all_product_types", "upsize_end_date", "upsize_end_time", "upsize_max_cap", "upsize_max_cap__t", "upsize_max_cap_neg_zero", "upsize_product_types_ejson", "upsize_product_types_state", "upsize_special_commission", "upsize_special_commission__t", "upsize_special_commission_neg_zero", "upsize_start_date", "upsize_start_time", "validation_terms", "validation_terms__t", "validation_terms_neg_zero", "_null_present", "_extra_ejson", "_extra_bson") ON catalog.offers TO admin_fn_owner;
  END IF;
  IF to_regprocedure('identity.admin_session_snapshot(text)') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION identity.admin_session_snapshot(text) TO admin_rw;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.countries__list()') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.countries__list() TO admin_rw;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.countries__registry()') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.countries__registry() TO admin_rw;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.countries__registered_codes()') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.countries__registered_codes() TO admin_rw;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.market_home_layout__read_market(text)') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.market_home_layout__read_market(text) TO admin_rw;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.auth_provider_availability__rows()') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.auth_provider_availability__rows() TO admin_rw;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.app_open_popup_sets__find_by_market(text)') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.app_open_popup_sets__find_by_market(text) TO admin_rw;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.app_open_popup_sets__find_by_key(text)') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.app_open_popup_sets__find_by_key(text) TO admin_rw;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.floating_widget_sets__find_by_key(text)') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.floating_widget_sets__find_by_key(text) TO admin_rw;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.market_app_chrome__admin_rows()') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.market_app_chrome__admin_rows() TO admin_rw;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.flash_sale_campaigns__admin_list_all()') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.flash_sale_campaigns__admin_list_all() TO admin_rw;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.flash_sale_campaigns__admin_list_market(text)') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.flash_sale_campaigns__admin_list_market(text) TO admin_rw;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.flash_sale_campaigns__admin_list_markets(text[])') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.flash_sale_campaigns__admin_list_markets(text[]) TO admin_rw;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.landingrailconfigs__find_all()') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.landingrailconfigs__find_all() TO admin_rw;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.landingrailconfigs__find_by_market(text)') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.landingrailconfigs__find_by_market(text) TO admin_rw;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('catalog.offers__by_ids(text[])') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION catalog.offers__by_ids(text[]) TO admin_rw;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('identity.admin_session_snapshot(text)') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION identity.admin_session_snapshot(text) TO admin_fn_owner;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('identity.admin_session__envelope_has_extras(bytea)') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION identity.admin_session__envelope_has_extras(bytea) TO admin_fn_owner;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.countries__list()') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.countries__list() TO admin_fn_owner;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.countries__registry()') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.countries__registry() TO admin_fn_owner;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.countries__registered_codes()') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.countries__registered_codes() TO admin_fn_owner;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.market_home_layout__read_market(text)') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.market_home_layout__read_market(text) TO admin_fn_owner;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.auth_provider_availability__rows()') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.auth_provider_availability__rows() TO admin_fn_owner;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.app_open_popup_sets__find_by_market(text)') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.app_open_popup_sets__find_by_market(text) TO admin_fn_owner;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.app_open_popup_sets__find_by_key(text)') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.app_open_popup_sets__find_by_key(text) TO admin_fn_owner;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.floating_widget_sets__find_by_key(text)') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.floating_widget_sets__find_by_key(text) TO admin_fn_owner;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.market_app_chrome__admin_rows()') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.market_app_chrome__admin_rows() TO admin_fn_owner;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.flash_sale_campaigns__admin_list_all()') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.flash_sale_campaigns__admin_list_all() TO admin_fn_owner;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.flash_sale_campaigns__admin_list_market(text)') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.flash_sale_campaigns__admin_list_market(text) TO admin_fn_owner;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.flash_sale_campaigns__admin_list_markets(text[])') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.flash_sale_campaigns__admin_list_markets(text[]) TO admin_fn_owner;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.landingrailconfigs__find_all()') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.landingrailconfigs__find_all() TO admin_fn_owner;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('app_config.landingrailconfigs__find_by_market(text)') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION app_config.landingrailconfigs__find_by_market(text) TO admin_fn_owner;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
  IF to_regprocedure('catalog.offers__by_ids(text[])') IS NOT NULL THEN
    BEGIN
      GRANT EXECUTE ON FUNCTION catalog.offers__by_ids(text[]) TO admin_fn_owner;
    EXCEPTION
      WHEN insufficient_privilege THEN
        NULL;
    END;
  END IF;
END
$$;
-- END ADMIN DEFINER GRANTS

COMMIT;
