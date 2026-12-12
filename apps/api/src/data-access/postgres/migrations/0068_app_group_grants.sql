-- App grants go through the app group (#6433: Findings 1 and 2 of the
-- production role check on 12 Dec 2026).
--
-- Finding 1: 0065 went through the migrate workflow, which connects as
-- neondb_owner. So neondb_owner owns admin_access_requests, the migrator's
-- default privileges never reached it, and its one app grant was made by hand
-- to gogocash_api_a. At the first rotation to gogocash_api_b, admin access
-- requests would stop working. This file gives the table to gogocash_migrator,
-- like every other table, grants it to gogocash_api_rw (read and write) and
-- gogocash_readonly (read only: its other grants on it are revoked), and
-- revokes the grants made to single logins.
--
-- Finding 2: the migrator's default privileges granted gogocash_api_rw
-- INSERT, UPDATE and DELETE on schema_migrations when the runner made it. The
-- app only reads it. This file revokes every write on that one table from the
-- app roles. The default privileges stay as they are: they cannot leave out
-- one table, and they act only when a table is made, which this one was.
--
-- Where none of the gogocash roles below exists (CI, a local database, the
-- preview branch before its role script), the file changes nothing and says
-- so in a NOTICE. Where any of them exists but one of the three core roles
-- (the migrator, the app group, the read-only role) does not, it stops.
-- Where the migrator owns no other table (the preview branch, whose tables
-- neondb_owner owns), the owner stays and only the grants change.
--
-- Apply it as neondb_owner: through the migrate workflow, or by hand WITHOUT
-- SET ROLE. It makes no object, so nothing gets the wrong owner, and only a
-- member of a table's owner can give the table away. Applied as
-- gogocash_migrator (the way 0067 was), it stops with 42501 before it changes
-- anything. It also stops with 42501 when its grants do not take, and with
-- P0001 when a check finds a grant it could not revoke. The runner shows only
-- that code: to read the message, run the file by hand between BEGIN and
-- ROLLBACK.

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '4s';

DO $app_group_grants$
DECLARE
  core_roles constant text[] := ARRAY[
    'gogocash_migrator', 'gogocash_api_rw', 'gogocash_readonly'];
  -- The logins of the app group. None may hold a grant of its own.
  app_logins constant text[] := ARRAY[
    'gogocash_api', 'gogocash_api_a', 'gogocash_api_b', 'gogocash_worker'];
  -- The roles that may read schema_migrations but never write it.
  app_roles constant text[] := ARRAY[
    'gogocash_api_rw', 'gogocash_api', 'gogocash_api_a', 'gogocash_api_b',
    'gogocash_worker', 'gogocash_readonly', 'gogocash_migrate_verify'];
  missing text[];
  owner_name text;
  role_name text;
  left_over text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles r
                  WHERE r.rolname = ANY (core_roles || app_roles)) THEN
    RAISE NOTICE '0068: no gogocash role exists here, so no grant changes';
    RETURN;
  END IF;
  SELECT array_agg(r ORDER BY r) INTO missing
    FROM unnest(core_roles) AS r
   WHERE to_regrole(r) IS NULL;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION '0068: % missing while other gogocash roles exist: look at the roles before applying this file',
      array_to_string(missing, ', ');
  END IF;

  IF to_regclass('admin_access_requests') IS NOT NULL THEN
    SELECT pg_get_userbyid(c.relowner) INTO owner_name
      FROM pg_class c
     WHERE c.oid = 'admin_access_requests'::regclass;
    IF owner_name <> 'gogocash_migrator' AND EXISTS (
         SELECT 1
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = current_schema()
            AND c.relkind IN ('r', 'p')
            AND c.relname <> 'admin_access_requests'
            AND c.relowner = 'gogocash_migrator'::regrole) THEN
      IF NOT (pg_has_role(current_user, owner_name, 'USAGE')
              AND pg_has_role(current_user, 'gogocash_migrator', 'SET')
              AND has_schema_privilege('gogocash_migrator', current_schema(),
                                       'CREATE')) THEN
        RAISE EXCEPTION USING
          ERRCODE = '42501',
          MESSAGE = format('0068: %s cannot move admin_access_requests from %s to gogocash_migrator: that takes a member of %s that can SET ROLE gogocash_migrator',
                           current_user, owner_name, owner_name),
          HINT = 'Apply this file as neondb_owner, without SET ROLE: it makes no object, so nothing gets the wrong owner.';
      END IF;
      ALTER TABLE admin_access_requests OWNER TO gogocash_migrator;
    END IF;

    GRANT SELECT, INSERT, UPDATE, DELETE ON admin_access_requests
      TO gogocash_api_rw;
    -- The read-only role reads it and does nothing else. A table REVOKE also
    -- takes back the same grants on single columns.
    REVOKE ALL ON admin_access_requests FROM gogocash_readonly;
    GRANT SELECT ON admin_access_requests TO gogocash_readonly;
    FOREACH role_name IN ARRAY app_logins LOOP
      IF to_regrole(role_name) IS NOT NULL THEN
        EXECUTE format('REVOKE ALL ON admin_access_requests FROM %I',
                       role_name);
      END IF;
    END LOOP;

    -- A GRANT by a role that is not the owner (or a member of it) only warns.
    IF NOT (has_table_privilege('gogocash_api_rw', 'admin_access_requests', 'SELECT')
            AND has_table_privilege('gogocash_api_rw', 'admin_access_requests', 'INSERT')
            AND has_table_privilege('gogocash_api_rw', 'admin_access_requests', 'UPDATE')
            AND has_table_privilege('gogocash_api_rw', 'admin_access_requests', 'DELETE')
            AND has_table_privilege('gogocash_readonly', 'admin_access_requests', 'SELECT')) THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = format('0068: the grants on admin_access_requests did not take: %s is not its owner or a member of the owner',
                         current_user),
        HINT = 'Apply this file as neondb_owner, without SET ROLE.';
    END IF;

    -- A REVOKE takes back only its own role's grants, so a grant another
    -- role made stays.
    SELECT string_agg(DISTINCT pg_get_userbyid(a.grantee), ', ') INTO left_over
      FROM (SELECT c.relacl AS acl
              FROM pg_class c
             WHERE c.oid = 'admin_access_requests'::regclass
            UNION ALL
            SELECT at.attacl
              FROM pg_attribute at
             WHERE at.attrelid = 'admin_access_requests'::regclass
               AND at.attacl IS NOT NULL) AS acls
      CROSS JOIN LATERAL aclexplode(acls.acl) AS a
     WHERE a.grantee IN (SELECT r.oid FROM pg_roles r
                          WHERE r.rolname = ANY (app_logins));
    IF left_over IS NOT NULL THEN
      RAISE EXCEPTION '0068: % still holds a grant of its own on admin_access_requests, made by a role other than the owner: revoke it as that role, then apply this file again',
        left_over;
    END IF;
    -- INSERT and UPDATE can be granted on one column, which
    -- has_table_privilege does not see; DELETE and TRUNCATE cannot.
    IF has_any_column_privilege('gogocash_readonly', 'admin_access_requests', 'INSERT')
       OR has_any_column_privilege('gogocash_readonly', 'admin_access_requests', 'UPDATE')
       OR has_table_privilege('gogocash_readonly', 'admin_access_requests', 'DELETE')
       OR has_table_privilege('gogocash_readonly', 'admin_access_requests', 'TRUNCATE') THEN
      RAISE EXCEPTION '0068: gogocash_readonly can still write admin_access_requests, through a grant a role other than the owner made or a role it belongs to: remove it, then apply this file again';
    END IF;
  END IF;

  IF to_regclass('schema_migrations') IS NOT NULL THEN
    FOREACH role_name IN ARRAY app_roles LOOP
      IF to_regrole(role_name) IS NOT NULL THEN
        EXECUTE format(
          'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON schema_migrations FROM %I',
          role_name);
      END IF;
    END LOOP;
    -- INSERT and UPDATE can be granted on one column, which
    -- has_table_privilege does not see; DELETE and TRUNCATE cannot.
    SELECT string_agg(r.rolname, ', ' ORDER BY r.rolname) INTO left_over
      FROM pg_roles r
     WHERE r.rolname = ANY (app_roles)
       AND (has_any_column_privilege(r.oid, 'schema_migrations', 'INSERT')
            OR has_any_column_privilege(r.oid, 'schema_migrations', 'UPDATE')
            OR has_table_privilege(r.oid, 'schema_migrations', 'DELETE')
            OR has_table_privilege(r.oid, 'schema_migrations', 'TRUNCATE'));
    IF left_over IS NOT NULL THEN
      RAISE EXCEPTION '0068: % can still write schema_migrations, through a grant this file could not revoke: revoke it as the role that made it, then apply this file again',
        left_over;
    END IF;
  END IF;
END
$app_group_grants$;
