-- SQL role manifest for the production database (#3024, gate G3).
--
-- Target: PlanetScale Postgres 18 (approved program Amendment A1; Neon is the
-- fallback). Role names follow the approved program §4 (least privilege) and
-- the zero-loss plan §2.3. The provider-created default `postgres` role is
-- break-glass only (A1.3, Roles row); no service connects as it, and it is the
-- role that applies this file.
--
-- Scope:
-- - Roles, group memberships and schema-level USAGE only. Table-level grants
--   wait for D1 final (#3026); until then no role can read or write a table.
-- - No passwords. Login roles are created with LOGIN and no PASSWORD.
--   Credentials are issued later through the secure credential workflow
--   (CLAUDE.md §8, docs/migration/g3-checklist.md), never in this file.
-- - Every role keeps the PostgreSQL defaults for the elevated attributes, so
--   none can create roles or databases, replicate, bypass row security or act
--   as a superuser. test/roles-manifest.spec.ts proves this on PGlite.
-- - USAGE without table privileges reads nothing, but it does let a role call
--   functions in the schema that PUBLIC may execute. D1 final must revoke
--   PUBLIC EXECUTE before any SECURITY DEFINER money function exists (§4).
-- - The schemas are the D1 draft schemas in ddl/domains.json (W1-W7). They are
--   created here with IF NOT EXISTS, as the D1 draft DDL does, so the grants
--   apply to an empty database. sync and raw are not D1 draft schemas yet, so
--   no role has USAGE on them. The applying role owns the schemas it creates.
-- - The reverse mirror's roles, bridge_reverse and mirror_fn_owner (zero-loss
--   plan §8.1, ADR-0002), get their sync and mirrored-table grants, and
--   bridge_rw its column grants per field-group ownership, from the sync
--   bridge's grant generator (apps/sync-bridge/src/flip/grants.ts); this file
--   only creates the roles. The generator first runs at the reverse-mirror
--   install, with every group Mongo-owned, before the enqueue functions and
--   the TRUNCATE guard are handed to mirror_fn_owner: from then on every
--   write to a mirrored table runs them as that role. Until V4's and V5's
--   sync tables exist, the install runs only the owner's part
--   (functionOwnerGrantStatements). It runs again at each flip and at
--   rollback step 5.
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
--   role lacks and re-asserting domain_usage's USAGE on the eight schemas.
--   Run the role diff after every apply.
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
-- shadow_ro        service      LOGIN    domain_usage  Live shadow of safe reads (approved program §4, P3-P9)
-- ops_ro           service      LOGIN    domain_usage  ops-run, read-only (approved program §4, script path)
-- ops_break_glass  break-glass  NOLOGIN  domain_usage  Time-boxed ops-run break-glass; LOGIN only during a ledgered break-glass
-- etl_loader       service      LOGIN    domain_usage  migration-loader: rehearsal 3, D4 seeding, re-seeds (zero-loss plan §2.3)
-- verify_ro        service      LOGIN    domain_usage  compare service (zero-loss plan §2.3, §7.4)
-- backup_ro        service      LOGIN    domain_usage  Nightly pg_dump (approved program §10); pg_backup_ro in the #3024 plan, renamed because PostgreSQL reserves the pg_ prefix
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
      ('shadow_ro', true),
      ('ops_ro', true),
      ('ops_break_glass', false),
      ('etl_loader', true),
      ('verify_ro', true),
      ('backup_ro', true)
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
GRANT domain_usage TO shadow_ro WITH INHERIT TRUE, SET FALSE;
GRANT domain_usage TO ops_ro WITH INHERIT TRUE, SET FALSE;
GRANT domain_usage TO ops_break_glass WITH INHERIT TRUE, SET FALSE;
GRANT domain_usage TO etl_loader WITH INHERIT TRUE, SET FALSE;
GRANT domain_usage TO verify_ro WITH INHERIT TRUE, SET FALSE;
GRANT domain_usage TO backup_ro WITH INHERIT TRUE, SET FALSE;

CREATE SCHEMA IF NOT EXISTS app_config;
CREATE SCHEMA IF NOT EXISTS content;
CREATE SCHEMA IF NOT EXISTS engagement;
CREATE SCHEMA IF NOT EXISTS spend;
CREATE SCHEMA IF NOT EXISTS identity;
CREATE SCHEMA IF NOT EXISTS catalog;
CREATE SCHEMA IF NOT EXISTS rewards;
CREATE SCHEMA IF NOT EXISTS money_core;

GRANT USAGE ON SCHEMA app_config, content, engagement, spend, identity, catalog, rewards, money_core TO domain_usage;

COMMIT;
