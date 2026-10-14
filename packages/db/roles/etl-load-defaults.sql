-- Default privileges for objects etl_loader creates (D4-P / D4, #3022).
--
-- Apply as the provider default role (`postgres`) after etl-load-open.sql
-- and before migration-loader load. postgres is a member of etl_loader
-- with ADMIN TRUE, INHERIT FALSE, SET FALSE (PostgreSQL 16+ creator grant).
-- ALTER DEFAULT PRIVILEGES FOR ROLE needs the privileges of etl_loader
-- (INHERIT), which that membership lacks on PlanetScale, where the provider
-- default role is a non-superuser CREATEROLE role. So this file grants the
-- applier INHERIT on etl_loader inside the transaction (never ADMIN, which
-- it cannot grant back to itself: 0LP01) and revokes that grant before
-- COMMIT: the applier's membership ends as it began (W1 S4a security
-- review I3). A superuser runs it the same way.
--
-- Tables created during the load then carry SELECT for verify_ro without
-- a standing GRANT in roles.sql. Schemas etl_loader creates (raw__*)
-- carry USAGE for verify_ro. These defaults stay after etl-load-close.sql;
-- REASSIGN OWNED does not drop them. Close also GRANT SELECT ON ALL
-- TABLES so a later compare still reads after ownership moves to postgres.

BEGIN;

GRANT etl_loader TO CURRENT_USER WITH INHERIT TRUE, SET FALSE;
ALTER DEFAULT PRIVILEGES FOR ROLE etl_loader GRANT SELECT ON TABLES TO verify_ro;
ALTER DEFAULT PRIVILEGES FOR ROLE etl_loader GRANT USAGE ON SCHEMAS TO verify_ro;
REVOKE etl_loader FROM CURRENT_USER;

COMMIT;
