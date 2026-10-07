-- Default privileges for objects etl_loader creates (D4-P / D4, #3022).
--
-- Apply as the provider default role (`postgres`) after etl-load-open.sql
-- and before migration-loader load. postgres is a member of etl_loader
-- with ADMIN TRUE, SET FALSE (PostgreSQL 16+ creator grant), so it cannot
-- SET ROLE etl_loader. FOR ROLE etl_loader names the creating role
-- without becoming it. Superuser and a CREATEROLE creator that holds the
-- membership can both run this.
--
-- Tables created during the load then carry SELECT for verify_ro without
-- a standing GRANT in roles.sql. Schemas etl_loader creates (raw__*)
-- carry USAGE for verify_ro. These defaults stay after etl-load-close.sql;
-- REASSIGN OWNED does not drop them. Close also GRANT SELECT ON ALL
-- TABLES so a later compare still reads after ownership moves to postgres.

BEGIN;

ALTER DEFAULT PRIVILEGES FOR ROLE etl_loader GRANT SELECT ON TABLES TO verify_ro;
ALTER DEFAULT PRIVILEGES FOR ROLE etl_loader GRANT USAGE ON SCHEMAS TO verify_ro;

COMMIT;
