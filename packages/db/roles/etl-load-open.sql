-- Load-window CREATE for etl_loader (D4-P / D4, #3022).
--
-- Standing roles.sql gives etl_loader only USAGE via domain_usage. The
-- loader (apps/migration-loader/src/target.ts) CREATE SCHEMAs, functions
-- and tables, so a load as etl_loader needs CREATE for the window of the
-- load only. This file is that open.
--
-- Apply as the provider default role (`postgres`) after roles.sql and
-- before etl-load-defaults.sql. Pair with etl-load-close.sql after
-- verify. Safe to apply again. No passwords. No table DML.
--
-- Privilege model (founder decision): scoped CREATE for etl_loader, not a
-- dedicated DDL-owner role. GRANT CREATE ON SCHEMA covers objects in the
-- eight D1 schemas plus raw and sync. GRANT CREATE ON DATABASE (named
-- via current_database(), never a hostname) covers CREATE SCHEMA for
-- raw__* namespaces and CREATE EXTENSION of trusted extensions the
-- loader still issues. Production uses the same files: the gap is in
-- this shared roles.sql, not preview-only.
--
-- Schema GRANTs commit first. GRANT CREATE ON DATABASE runs in its own
-- statement afterwards so a catalog engine that cannot grant it inside
-- the first transaction still keeps the schema CREATE grants.
--
-- D1 schemas already have USAGE via domain_usage. raw and sync do not:
-- CREATE TABLE schema.table needs USAGE as well as CREATE. Identity
-- probes can pass while sync.money_conversion_anomalies is still 42501.

BEGIN;

GRANT CREATE ON SCHEMA app_config, content, engagement, spend, identity, catalog, rewards, money_core, raw, sync TO etl_loader;

GRANT USAGE ON SCHEMA raw, sync TO etl_loader, verify_ro;

COMMIT;

DO $$
BEGIN
  EXECUTE format(
    'GRANT CREATE ON DATABASE %I TO etl_loader',
    current_database()
  );
EXCEPTION
  WHEN OTHERS THEN
    -- PGlite 0.3.16 cannot GRANT CREATE ON DATABASE (tuple concurrently
    -- deleted). Postgres 18.6 (pg18-proof, D4-P dress rehearsal) must
    -- succeed; any other error fails closed.
    IF SQLERRM LIKE '%tuple concurrently%' THEN
      RAISE NOTICE 'etl-load-open: GRANT CREATE ON DATABASE skipped (%)', SQLERRM;
    ELSE
      RAISE;
    END IF;
END
$$;

DO $$
BEGIN
  IF current_setting('server_version_num')::integer >= 180000
     AND NOT has_database_privilege('etl_loader', current_database(), 'CREATE') THEN
    RAISE EXCEPTION 'etl-load-open: etl_loader lacks CREATE on the current database';
  END IF;
  IF NOT has_schema_privilege('etl_loader', 'sync', 'USAGE')
     OR NOT has_schema_privilege('etl_loader', 'sync', 'CREATE') THEN
    RAISE EXCEPTION 'etl-load-open: etl_loader lacks USAGE, CREATE on sync';
  END IF;
END
$$;
