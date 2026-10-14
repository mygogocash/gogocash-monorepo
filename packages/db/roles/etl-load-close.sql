-- Close the etl_loader load window (D4-P / D4, #3022).
--
-- Apply as the provider default role (`postgres`) after
-- migration-loader verify, then re-apply roles.sql. REASSIGN OWNED
-- returns tables, functions, indexes and raw__* schemas to the applying
-- role so the existence-guarded column GRANTs in roles.sql can run
-- (object owner only). REVOKE CREATE ends the window.
--
-- The provider default role is NOSUPERUSER. REASSIGN OWNED requires the
-- privileges of both roles, and the creator membership is ADMIN TRUE,
-- INHERIT FALSE, SET FALSE. So this file grants the applier INHERIT and SET
-- on etl_loader for the reassignment (never ADMIN, which a non-superuser
-- CREATEROLE role cannot grant back to itself: 0LP01), then revokes that
-- grant inside the same transaction, so the applier's membership ends as it
-- began before roles.sql's drift check runs (W1 S4a security review I3).
--
-- GRANT SELECT ON ALL TABLES (and USAGE on those schemas, including
-- raw__*) re-asserts verify_ro read after ownership moves.
--
-- REVOKE CREATE ON DATABASE runs after that transaction commits, matching
-- etl-load-open.sql. Postgres 18.6 must actually lose the privilege.

BEGIN;

GRANT etl_loader TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
REASSIGN OWNED BY etl_loader TO CURRENT_USER;
REVOKE etl_loader FROM CURRENT_USER;

REVOKE CREATE ON SCHEMA app_config, content, engagement, spend, identity, catalog, rewards, money_core, raw, sync FROM etl_loader;
REVOKE USAGE ON SCHEMA raw, sync FROM etl_loader;

DO $$
DECLARE
  n text;
BEGIN
  FOR n IN
    SELECT nspname
      FROM pg_catalog.pg_namespace
     WHERE nspname IN (
             'app_config', 'content', 'engagement', 'spend', 'identity',
             'catalog', 'rewards', 'money_core', 'raw', 'sync'
           )
        OR nspname LIKE 'raw__%'
     ORDER BY 1
  LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO verify_ro', n);
    EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA %I TO verify_ro', n);
  END LOOP;
END
$$;

COMMIT;

DO $$
BEGIN
  EXECUTE format(
    'REVOKE CREATE ON DATABASE %I FROM etl_loader',
    current_database()
  );
EXCEPTION
  WHEN OTHERS THEN
    IF SQLERRM LIKE '%tuple concurrently%' THEN
      RAISE NOTICE 'etl-load-close: REVOKE CREATE ON DATABASE skipped (%)', SQLERRM;
    ELSE
      RAISE;
    END IF;
END
$$;

DO $$
BEGIN
  IF current_setting('server_version_num')::integer >= 180000
     AND has_database_privilege('etl_loader', current_database(), 'CREATE') THEN
    RAISE EXCEPTION 'etl-load-close: etl_loader still has CREATE on the current database';
  END IF;
END
$$;
