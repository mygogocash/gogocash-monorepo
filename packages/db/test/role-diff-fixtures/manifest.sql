-- Fixture manifest for role-diff.spec.ts. It uses the constructs the real
-- packages/db/roles/roles.sql may use: idempotent DO blocks, IN ROLE, ALTER
-- ROLE convergence, GRANT ... WITH options, a predefined-role grant, and
-- privilege grants the role diff ignores.
-- A commented statement is not a statement: CREATE ROLE ghost_in_comment LOGIN;
/* Neither is a block comment, /* nested */ CREATE ROLE ghost_in_block; */

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'app_read') THEN
    CREATE ROLE app_read NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'app_write') THEN
    CREATE ROLE app_write WITH NOLOGIN IN ROLE app_read;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'customer_rw') THEN
    CREATE ROLE customer_rw LOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'verify_ro') THEN
    CREATE ROLE verify_ro LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ops_break_glass') THEN
    CREATE ROLE ops_break_glass NOLOGIN NOINHERIT;
  END IF;
END
$$;

ALTER ROLE customer_rw WITH LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 12;

GRANT app_write TO customer_rw WITH INHERIT TRUE;
GRANT app_read, pg_read_all_stats TO verify_ro;
GRANT app_write TO ops_break_glass WITH ADMIN OPTION;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA IF NOT EXISTS identity;
GRANT USAGE ON SCHEMA identity TO app_read;
COMMENT ON ROLE ops_break_glass IS 'CREATE ROLE in a string literal is not a statement; GRANT neither';
