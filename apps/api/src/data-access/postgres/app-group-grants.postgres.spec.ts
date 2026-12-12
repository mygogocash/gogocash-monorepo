import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type pg from 'pg';

import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { MIGRATIONS_DIR } from './apply-migration';
import { runMigrations, type MigrationRunnerError } from './migration-runner';

/**
 * 0068_app_group_grants.sql on a real PostgreSQL 19 (#6433, Findings 1 and 2
 * of the 12 Dec production role check).
 *
 * Each schema is built the way production got its state: the migrator applied
 * the files under production's default privileges, the migrate workflow
 * applied 0065 and 0066 as neondb_owner, 0067 was applied by hand as the
 * migrator, and the API login of the day was granted admin_access_requests by
 * hand. The file then runs through the real runner, as the role named in each
 * test.
 *
 * Local server only: the spec creates the gogocash roles, and roles belong to
 * the whole server, so a shared server must never get them. Under
 * `npm run test:pg` a skip is a failure.
 */
const skipReason = postgresTestSkipReason();
const external = skipReason === null && externalPostgresConfigured();
if (process.env.GOGOCASH_TEST_PG === '1' && (skipReason !== null || external)) {
  throw new Error(
    skipReason ??
      'this spec runs on the local server, not on POSTGRES_TEST_URL',
  );
}
const describeLocal =
  skipReason === null && !external ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[app-group-grants spec] skipped: ${skipReason}`);
}

const FILE = '0068_app_group_grants.sql';

/** Read with plain fs, not with the code under test. */
const REAL_FILES = fs
  .readdirSync(MIGRATIONS_DIR)
  .filter((name) => name.endsWith('.sql'))
  .sort();

/** Every table privilege on PostgreSQL 19, as `grantsOn` lists them. */
const MIGRATOR_ALL =
  'DELETE INSERT MAINTAIN REFERENCES SELECT TRIGGER TRUNCATE UPDATE';

/** The app roles that may read the record but never write it. */
const APP_ROLES = [
  'gogocash_api_rw',
  'gogocash_api',
  'gogocash_api_a',
  'gogocash_api_b',
  'gogocash_worker',
  'gogocash_readonly',
  'gogocash_migrate_verify',
];

const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

/** A temp folder with copies of the real files up to and including `last`. */
function folderThrough(last: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-group-grants-spec-'));
  tempDirs.push(dir);
  for (const name of REAL_FILES) {
    if (name.slice(0, 4) > last) continue;
    fs.copyFileSync(path.join(MIGRATIONS_DIR, name), path.join(dir, name));
  }
  return dir;
}

describeLocal('0068_app_group_grants.sql on PostgreSQL', () => {
  jest.setTimeout(180_000);
  let server: TestPostgres;
  /** The server's superuser: builds the state and looks at it. */
  let inspect: pg.Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    inspect = server.newPool(3);
  });

  afterAll(async () => {
    await server?.stop();
  });

  /**
   * A pool whose connection acts as `role` for the whole run, the way
   * `SET LOCAL ROLE` did when 0067 was applied by hand. The connection is
   * closed on release, so the role never reaches another borrower.
   */
  function poolAs(role: string): never {
    return {
      connect: async () => {
        const client = await inspect.connect();
        try {
          await client.query(`SET ROLE ${role}`);
        } catch (error) {
          client.release(true);
          throw error;
        }
        const release = client.release.bind(client);
        client.release = () => release(true);
        return client;
      },
    } as never;
  }

  /**
   * Runs `sql` as `role` in `schema`, in one transaction: committed, or
   * rolled back when `keep` is false. Returns 'ok' or the SQLSTATE.
   */
  async function runAs(
    role: string,
    schema: string,
    sql: string,
    keep = true,
  ): Promise<string> {
    const client = await inspect.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL ROLE ${role}`);
      await client.query(`SELECT set_config('search_path', $1, true)`, [
        schema,
      ]);
      await client.query(sql);
      await client.query(keep ? 'COMMIT' : 'ROLLBACK');
      return 'ok';
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      return (error as { code?: string }).code ?? 'no code';
    } finally {
      client.release();
    }
  }

  /**
   * Runs `sql` as `role` in `schema` and rolls back. Returns the SQLSTATE,
   * message and hint of its error, or null when it succeeds. The runner and
   * this helper's pool both show only the SQLSTATE, so the error is caught on
   * the server and read back as data. The text is the file's own; this spec
   * runs on the local server only.
   */
  async function failureAs(
    role: string,
    schema: string,
    sql: string,
  ): Promise<{ code: string; message: string; hint: string } | null> {
    if (sql.includes('$spec_sql$')) {
      throw new Error('the SQL holds the quote the probe wraps it in');
    }
    const client = await inspect.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL ROLE ${role}`);
      await client.query(`SELECT set_config('search_path', $1, true)`, [
        schema,
      ]);
      await client.query(`DO $probe$
DECLARE
  failed_code text;
  failed_message text;
  failed_hint text;
BEGIN
  EXECUTE $spec_sql$${sql}$spec_sql$;
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS failed_code = RETURNED_SQLSTATE,
                          failed_message = MESSAGE_TEXT,
                          failed_hint = PG_EXCEPTION_HINT;
  PERFORM set_config('spec.failed_code', failed_code, true),
          set_config('spec.failed_message', failed_message, true),
          set_config('spec.failed_hint', failed_hint, true);
END
$probe$`);
      const result = await client.query<{
        code: string | null;
        message: string | null;
        hint: string | null;
      }>(
        `SELECT nullif(current_setting('spec.failed_code', true), '') AS code,
                current_setting('spec.failed_message', true) AS message,
                current_setting('spec.failed_hint', true) AS hint`,
      );
      const row = result.rows[0];
      return row.code === null
        ? null
        : { code: row.code, message: row.message ?? '', hint: row.hint ?? '' };
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  }

  async function grantSetup(schema: string, sql: string): Promise<void> {
    await expect(runAs('neondb_owner', schema, sql)).resolves.toBe('ok');
  }

  /** Each grant on `relation` but the owner's own: `grantee: privileges by grantor`. */
  async function grantsOn(schema: string, relation: string): Promise<string[]> {
    const result = await inspect.query<{ line: string }>(
      `SELECT format('%s: %s by %s',
                     CASE WHEN a.grantee = 0 THEN 'PUBLIC'
                          ELSE pg_get_userbyid(a.grantee) END,
                     string_agg(a.privilege_type, ' '
                                ORDER BY a.privilege_type),
                     pg_get_userbyid(a.grantor)) AS line
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         CROSS JOIN LATERAL aclexplode(c.relacl) AS a
        WHERE n.nspname = $1 AND c.relname = $2
          AND a.grantee <> c.relowner
        GROUP BY a.grantee, a.grantor
        ORDER BY 1`,
      [schema, relation],
    );
    return result.rows.map((row) => row.line);
  }

  async function columnGrantsOn(
    schema: string,
    relation: string,
  ): Promise<number> {
    const result = await inspect.query<{ count: string }>(
      `SELECT count(*) AS count
         FROM pg_attribute at
         JOIN pg_class c ON c.oid = at.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = $2 AND at.attacl IS NOT NULL`,
      [schema, relation],
    );
    return Number(result.rows[0].count);
  }

  async function ownerOf(schema: string, relation: string): Promise<string> {
    const result = await inspect.query<{ owner: string }>(
      `SELECT pg_get_userbyid(c.relowner) AS owner
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = $2`,
      [schema, relation],
    );
    return result.rows[0].owner;
  }

  /**
   * Everything 0068 must leave alone: the owner and grants of every other
   * relation, their column grants, the schema's default privileges, and the
   * roles with their memberships.
   */
  async function everythingElse(schema: string): Promise<string> {
    const relations = await inspect.query(
      `SELECT c.relname, c.relkind, pg_get_userbyid(c.relowner) AS owner,
              c.relacl::text AS acl,
              (SELECT string_agg(format('%s=%s', at.attname, at.attacl), ';'
                                 ORDER BY at.attnum)
                 FROM pg_attribute at
                WHERE at.attrelid = c.oid AND at.attacl IS NOT NULL) AS columns
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1
          AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
          AND c.relname NOT IN ('admin_access_requests', 'schema_migrations')
        ORDER BY c.relname`,
      [schema],
    );
    const defaults = await inspect.query(
      `SELECT pg_get_userbyid(d.defaclrole) AS role, d.defaclobjtype,
              d.defaclacl::text AS acl
         FROM pg_default_acl d
         JOIN pg_namespace n ON n.oid = d.defaclnamespace
        WHERE n.nspname = $1
        ORDER BY 1, 2`,
      [schema],
    );
    const roles = await inspect.query(
      `SELECT r.rolname, r.rolcanlogin, r.rolinherit, r.rolcreaterole,
              r.rolcreatedb, r.rolsuper,
              (SELECT string_agg(format('%s:%s%s%s', pg_get_userbyid(m.roleid),
                                        m.admin_option, m.inherit_option,
                                        m.set_option), ','
                                 ORDER BY pg_get_userbyid(m.roleid))
                 FROM pg_auth_members m WHERE m.member = r.oid) AS member_of
         FROM pg_roles r
        WHERE r.rolname LIKE 'gogocash\\_%' OR r.rolname = 'neondb_owner'
        ORDER BY r.rolname`,
    );
    return JSON.stringify([relations.rows, defaults.rows, roles.rows]);
  }

  async function recorded(schema: string): Promise<boolean> {
    const result = await inspect.query<{ count: string }>(
      `SELECT count(*) AS count FROM "${schema}".schema_migrations
        WHERE name = $1`,
      [FILE],
    );
    return result.rows[0].count === '1';
  }

  /** What the API's logins can do with the two tables, as SQLSTATEs. */
  async function appAccess(schema: string): Promise<Record<string, string>> {
    const insertRequest = `INSERT INTO admin_access_requests (id, email, purpose)
                           VALUES ('spec-request', 'member@example.com', 'spec')`;
    const writeRecord = `INSERT INTO schema_migrations (name, sha256)
                         VALUES ('9999_spec_probe.sql', 'none')`;
    return {
      apiAWritesRequests: await runAs(
        'gogocash_api_a',
        schema,
        insertRequest,
        false,
      ),
      apiBWritesRequests: await runAs(
        'gogocash_api_b',
        schema,
        insertRequest,
        false,
      ),
      readonlyReadsRequests: await runAs(
        'gogocash_readonly',
        schema,
        'SELECT count(*) FROM admin_access_requests',
        false,
      ),
      apiAWritesRecord: await runAs(
        'gogocash_api_a',
        schema,
        writeRecord,
        false,
      ),
      apiAReadsRecord: await runAs(
        'gogocash_api_a',
        schema,
        'SELECT count(*) FROM schema_migrations',
        false,
      ),
    };
  }

  async function newSchema(label: string): Promise<string> {
    const schema = await server.createSchema(label);
    await inspect.query(
      `GRANT USAGE, CREATE ON SCHEMA "${schema}"
         TO gogocash_migrator, neondb_owner`,
    );
    await inspect.query(
      `GRANT USAGE ON SCHEMA "${schema}"
         TO gogocash_api_rw, gogocash_readonly, gogocash_migrate_verify,
            spec_grantor`,
    );
    return schema;
  }

  /**
   * Production on 12 Dec: the migrator owns every table but
   * admin_access_requests, and its default privileges granted each table it
   * made, schema_migrations included, to the app group (read and write) and
   * the read-only role (read). Finding 1: neondb_owner made
   * admin_access_requests (0065 went through the migrate workflow), so the
   * default privileges never reached it, and its only app grant went to one
   * login by hand. Finding 2: the app group can write schema_migrations.
   */
  async function productionSchema(label: string): Promise<string> {
    const schema = await newSchema(label);
    for (const grant of [
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO gogocash_api_rw',
      'GRANT USAGE, SELECT ON SEQUENCES TO gogocash_api_rw',
      'GRANT SELECT ON TABLES TO gogocash_readonly',
      'GRANT SELECT ON SEQUENCES TO gogocash_readonly',
    ]) {
      await inspect.query(
        `ALTER DEFAULT PRIVILEGES FOR ROLE gogocash_migrator
           IN SCHEMA "${schema}" ${grant}`,
      );
    }
    for (const [role, last] of [
      ['gogocash_migrator', '0064'],
      ['neondb_owner', '0066'],
      ['gogocash_migrator', '0067'],
    ]) {
      await runMigrations(poolAs(role), schema, {
        apply: true,
        dir: folderThrough(last),
      });
    }
    await grantSetup(
      schema,
      'GRANT SELECT, INSERT, UPDATE, DELETE ON admin_access_requests TO gogocash_api_a',
    );
    await grantSetup(
      schema,
      'GRANT SELECT ON schema_migrations TO gogocash_migrate_verify',
    );
    return schema;
  }

  /**
   * The preview branch's layout: the migrate workflow applied every file as
   * neondb_owner, so neondb_owner owns every table and the migrator owns
   * none. The preview role script grants the migrator every privilege on
   * them, without the grant option. The same two findings are set up on it.
   */
  async function previewSchema(label: string): Promise<string> {
    const schema = await newSchema(label);
    await runMigrations(poolAs('neondb_owner'), schema, {
      apply: true,
      dir: folderThrough('0067'),
    });
    await grantSetup(
      schema,
      `GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA "${schema}" TO gogocash_migrator`,
    );
    await grantSetup(
      schema,
      'GRANT SELECT, INSERT, UPDATE, DELETE ON admin_access_requests TO gogocash_api_a',
    );
    await grantSetup(
      schema,
      'GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON schema_migrations TO gogocash_api_rw',
    );
    await grantSetup(
      schema,
      'GRANT SELECT, INSERT ON schema_migrations TO gogocash_migrate_verify',
    );
    return schema;
  }

  describe('where the gogocash roles do not exist (CI, a local database, preview before its role script)', () => {
    it('applies and changes no grant', async () => {
      const schema = await server.createSchema('noroles');
      const report = await runMigrations(server.newPool(1), schema, {
        apply: true,
      });

      expect(report.appliedNow).toContain(FILE);
      expect(await recorded(schema)).toBe(true);
      expect(await grantsOn(schema, 'admin_access_requests')).toEqual([]);
      expect(await grantsOn(schema, 'schema_migrations')).toEqual([]);
    });

    it('stops when only some of them exist, and records nothing', async () => {
      const schema = await server.createSchema('someroles');
      await inspect.query('CREATE ROLE gogocash_api_rw NOLOGIN');
      try {
        const failure = await runMigrations(server.newPool(1), schema, {
          apply: true,
        }).catch((error: unknown) => error);

        expect(failure).toMatchObject({ reason: 'failed' });
        const message = (failure as MigrationRunnerError).message;
        expect(message).toContain(FILE);
        expect(message).toContain('P0001');
        expect(await recorded(schema)).toBe(false);
        expect(await grantsOn(schema, 'admin_access_requests')).toEqual([]);
      } finally {
        await inspect.query('DROP ROLE gogocash_api_rw');
      }
    });

    it.each([
      ['gogocash_api_a', 'onlyapia'],
      ['gogocash_migrate_verify', 'onlyverify'],
    ] as const)(
      'stops when only %s exists, without the core roles, and records nothing',
      async (role, label) => {
        const schema = await server.createSchema(label);
        await inspect.query(`CREATE ROLE ${role} LOGIN`);
        try {
          const failure = await runMigrations(server.newPool(1), schema, {
            apply: true,
          }).catch((error: unknown) => error);

          expect(failure).toMatchObject({ reason: 'failed' });
          const message = (failure as MigrationRunnerError).message;
          expect(message).toContain(FILE);
          expect(message).toContain('P0001');
          expect(await recorded(schema)).toBe(false);
        } finally {
          await inspect.query(`DROP ROLE ${role}`);
        }
      },
    );
  });

  describe("where production's roles exist", () => {
    beforeAll(async () => {
      // neondb_owner as Neon makes it: no superuser, CREATEROLE and CREATEDB,
      // and of the gogocash roles only the migrator's privileges (INHERIT and
      // SET). Its ADMIN on the other roles gives no table privilege, so it is
      // left out.
      for (const statement of [
        'CREATE ROLE neondb_owner LOGIN NOSUPERUSER CREATEROLE CREATEDB',
        'CREATE ROLE gogocash_migrator LOGIN',
        'CREATE ROLE gogocash_api_rw NOLOGIN',
        'CREATE ROLE gogocash_api LOGIN IN ROLE gogocash_api_rw',
        'CREATE ROLE gogocash_api_a LOGIN IN ROLE gogocash_api_rw',
        'CREATE ROLE gogocash_api_b LOGIN IN ROLE gogocash_api_rw',
        'CREATE ROLE gogocash_worker LOGIN IN ROLE gogocash_api_rw',
        'CREATE ROLE gogocash_readonly LOGIN',
        'CREATE ROLE gogocash_migrate_verify LOGIN CONNECTION LIMIT 2',
        'GRANT gogocash_migrator TO neondb_owner WITH INHERIT TRUE, SET TRUE',
        // A role that is neither the owner nor an app role, to make grants
        // the owner cannot take back.
        'CREATE ROLE spec_grantor NOLOGIN',
      ]) {
        await inspect.query(statement);
      }
    });

    it('as neondb_owner (the migrate workflow), moves admin_access_requests to the migrator and gives every app grant through the group', async () => {
      const schema = await productionSchema('workflow');
      // Both findings are there before the file runs.
      expect(await ownerOf(schema, 'admin_access_requests')).toBe(
        'neondb_owner',
      );
      expect(await grantsOn(schema, 'admin_access_requests')).toEqual([
        'gogocash_api_a: DELETE INSERT SELECT UPDATE by neondb_owner',
      ]);
      expect(await grantsOn(schema, 'schema_migrations')).toEqual([
        'gogocash_api_rw: DELETE INSERT SELECT UPDATE by gogocash_migrator',
        'gogocash_migrate_verify: SELECT by gogocash_migrator',
        'gogocash_readonly: SELECT by gogocash_migrator',
      ]);
      expect(await appAccess(schema)).toEqual({
        apiAWritesRequests: 'ok',
        apiBWritesRequests: '42501',
        readonlyReadsRequests: '42501',
        apiAWritesRecord: 'ok',
        apiAReadsRecord: 'ok',
      });
      const before = await everythingElse(schema);

      const report = await runMigrations(poolAs('neondb_owner'), schema, {
        apply: true,
      });

      expect(report.appliedNow).toEqual([FILE]);
      expect(await ownerOf(schema, 'admin_access_requests')).toBe(
        'gogocash_migrator',
      );
      expect(await grantsOn(schema, 'admin_access_requests')).toEqual([
        'gogocash_api_rw: DELETE INSERT SELECT UPDATE by gogocash_migrator',
        'gogocash_readonly: SELECT by gogocash_migrator',
      ]);
      expect(await columnGrantsOn(schema, 'admin_access_requests')).toBe(0);
      expect(await grantsOn(schema, 'schema_migrations')).toEqual([
        'gogocash_api_rw: SELECT by gogocash_migrator',
        'gogocash_migrate_verify: SELECT by gogocash_migrator',
        'gogocash_readonly: SELECT by gogocash_migrator',
      ]);
      // The rotation's other login works, and no login writes the record.
      expect(await appAccess(schema)).toEqual({
        apiAWritesRequests: 'ok',
        apiBWritesRequests: 'ok',
        readonlyReadsRequests: 'ok',
        apiAWritesRecord: '42501',
        apiAReadsRecord: 'ok',
      });
      expect(await everythingElse(schema)).toBe(before);
    });

    it('applied again over its own end state, changes nothing', async () => {
      const schema = await productionSchema('again');
      await runMigrations(poolAs('neondb_owner'), schema, { apply: true });
      const requests = await grantsOn(schema, 'admin_access_requests');
      const record = await grantsOn(schema, 'schema_migrations');
      const before = await everythingElse(schema);
      await inspect.query(
        `DELETE FROM "${schema}".schema_migrations WHERE name = $1`,
        [FILE],
      );

      const report = await runMigrations(poolAs('neondb_owner'), schema, {
        apply: true,
      });

      expect(report.appliedNow).toEqual([FILE]);
      expect(await ownerOf(schema, 'admin_access_requests')).toBe(
        'gogocash_migrator',
      );
      expect(await grantsOn(schema, 'admin_access_requests')).toEqual(requests);
      expect(await grantsOn(schema, 'schema_migrations')).toEqual(record);
      expect(await everythingElse(schema)).toBe(before);
    });

    it('as the migrator (how 0067 was applied), stops with 42501 before changing anything, because it cannot take a table it does not own', async () => {
      const schema = await productionSchema('migrator');
      const requests = await grantsOn(schema, 'admin_access_requests');
      const record = await grantsOn(schema, 'schema_migrations');
      const before = await everythingElse(schema);

      const failure = await runMigrations(poolAs('gogocash_migrator'), schema, {
        apply: true,
      }).catch((error: unknown) => error);

      expect(failure).toMatchObject({ reason: 'failed' });
      const message = (failure as MigrationRunnerError).message;
      expect(message).toContain(FILE);
      expect(message).toContain('42501');
      expect(await recorded(schema)).toBe(false);
      expect(await ownerOf(schema, 'admin_access_requests')).toBe(
        'neondb_owner',
      );
      expect(await grantsOn(schema, 'admin_access_requests')).toEqual(requests);
      expect(await grantsOn(schema, 'schema_migrations')).toEqual(record);
      expect(await everythingElse(schema)).toBe(before);
    });

    it('applied by hand as the migrator, stops at its own ownership check, whose hint names the role to apply it as', async () => {
      const schema = await productionSchema('byhand');
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, FILE), 'utf8');

      // PostgreSQL's own check on ALTER TABLE ... OWNER TO also gives 42501,
      // and the runner shows only the SQLSTATE. Only the file's own message
      // and hint tell a by-hand apply what to do.
      expect(await failureAs('gogocash_migrator', schema, sql)).toEqual({
        code: '42501',
        message:
          '0068: gogocash_migrator cannot move admin_access_requests from neondb_owner to gogocash_migrator: that takes a member of neondb_owner that can SET ROLE gogocash_migrator',
        hint: 'Apply this file as neondb_owner, without SET ROLE: it makes no object, so nothing gets the wrong owner.',
      });
    });

    it('takes back every other grant the read-only role holds on admin_access_requests, on one column too', async () => {
      const schema = await productionSchema('rowrites');
      await grantSetup(
        schema,
        'GRANT INSERT, DELETE, TRUNCATE ON admin_access_requests TO gogocash_readonly',
      );
      await grantSetup(
        schema,
        'GRANT UPDATE (purpose) ON admin_access_requests TO gogocash_readonly',
      );
      expect(await columnGrantsOn(schema, 'admin_access_requests')).toBe(1);

      const report = await runMigrations(poolAs('neondb_owner'), schema, {
        apply: true,
      });

      expect(report.appliedNow).toEqual([FILE]);
      expect(await grantsOn(schema, 'admin_access_requests')).toEqual([
        'gogocash_api_rw: DELETE INSERT SELECT UPDATE by gogocash_migrator',
        'gogocash_readonly: SELECT by gogocash_migrator',
      ]);
      expect(await columnGrantsOn(schema, 'admin_access_requests')).toBe(0);
    });

    it.each([
      ['INSERT', ' (email)', 'roinsert'],
      ['UPDATE', ' (purpose)', 'roupdate'],
      ['DELETE', '', 'rodelete'],
      ['TRUNCATE', '', 'rotruncate'],
    ] as const)(
      'stops when the read-only role can still %s admin_access_requests through a grant that a role other than the owner made, and changes nothing',
      async (privilege, columns, label) => {
        const schema = await productionSchema(label);
        await grantSetup(
          schema,
          `GRANT ${privilege} ON admin_access_requests TO spec_grantor WITH GRANT OPTION`,
        );
        await expect(
          runAs(
            'spec_grantor',
            schema,
            `GRANT ${privilege}${columns} ON admin_access_requests TO gogocash_readonly`,
          ),
        ).resolves.toBe('ok');
        const requests = await grantsOn(schema, 'admin_access_requests');

        const failure = await runMigrations(poolAs('neondb_owner'), schema, {
          apply: true,
        }).catch((error: unknown) => error);

        expect(failure).toMatchObject({ reason: 'failed' });
        const message = (failure as MigrationRunnerError).message;
        expect(message).toContain(FILE);
        expect(message).toContain('P0001');
        expect(await recorded(schema)).toBe(false);
        expect(await ownerOf(schema, 'admin_access_requests')).toBe(
          'neondb_owner',
        );
        expect(await grantsOn(schema, 'admin_access_requests')).toEqual(
          requests,
        );
      },
    );

    it('stops when a login keeps a grant on admin_access_requests that a role other than the owner made, and changes nothing', async () => {
      const schema = await productionSchema('othergrantor');
      await grantSetup(
        schema,
        'GRANT SELECT ON admin_access_requests TO spec_grantor WITH GRANT OPTION',
      );
      await expect(
        runAs(
          'spec_grantor',
          schema,
          'GRANT SELECT ON admin_access_requests TO gogocash_api_b',
        ),
      ).resolves.toBe('ok');
      const requests = await grantsOn(schema, 'admin_access_requests');

      const failure = await runMigrations(poolAs('neondb_owner'), schema, {
        apply: true,
      }).catch((error: unknown) => error);

      expect(failure).toMatchObject({ reason: 'failed' });
      const message = (failure as MigrationRunnerError).message;
      expect(message).toContain(FILE);
      expect(message).toContain('P0001');
      expect(await recorded(schema)).toBe(false);
      expect(await ownerOf(schema, 'admin_access_requests')).toBe(
        'neondb_owner',
      );
      expect(await grantsOn(schema, 'admin_access_requests')).toEqual(requests);
    });

    it('stops when an app role can still write schema_migrations through a grant that a role other than the owner made, and changes nothing', async () => {
      const schema = await productionSchema('otherrecord');
      await expect(
        runAs(
          'gogocash_migrator',
          schema,
          'GRANT INSERT ON schema_migrations TO spec_grantor WITH GRANT OPTION',
        ),
      ).resolves.toBe('ok');
      await expect(
        runAs(
          'spec_grantor',
          schema,
          'GRANT INSERT ON schema_migrations TO gogocash_worker',
        ),
      ).resolves.toBe('ok');
      const record = await grantsOn(schema, 'schema_migrations');

      const failure = await runMigrations(poolAs('neondb_owner'), schema, {
        apply: true,
      }).catch((error: unknown) => error);

      expect(failure).toMatchObject({ reason: 'failed' });
      const message = (failure as MigrationRunnerError).message;
      expect(message).toContain(FILE);
      expect(message).toContain('P0001');
      expect(await recorded(schema)).toBe(false);
      expect(await ownerOf(schema, 'admin_access_requests')).toBe(
        'neondb_owner',
      );
      expect(await grantsOn(schema, 'schema_migrations')).toEqual(record);
    });

    it.each([
      ['INSERT', 'name', 'gogocash_worker'],
      ['UPDATE', 'sha256', 'gogocash_api_b'],
    ] as const)(
      'stops when an app role can still %s one column of schema_migrations through a grant that a role other than the owner made, and changes nothing',
      async (privilege, column, login) => {
        const schema = await productionSchema(
          `othercol${privilege.toLowerCase()}`,
        );
        await expect(
          runAs(
            'gogocash_migrator',
            schema,
            `GRANT ${privilege} ON schema_migrations TO spec_grantor WITH GRANT OPTION`,
          ),
        ).resolves.toBe('ok');
        await expect(
          runAs(
            'spec_grantor',
            schema,
            `GRANT ${privilege} (${column}) ON schema_migrations TO ${login}`,
          ),
        ).resolves.toBe('ok');
        const record = await grantsOn(schema, 'schema_migrations');
        expect(await columnGrantsOn(schema, 'schema_migrations')).toBe(1);

        const failure = await runMigrations(poolAs('neondb_owner'), schema, {
          apply: true,
        }).catch((error: unknown) => error);

        expect(failure).toMatchObject({ reason: 'failed' });
        const message = (failure as MigrationRunnerError).message;
        expect(message).toContain(FILE);
        expect(message).toContain('P0001');
        expect(await recorded(schema)).toBe(false);
        expect(await ownerOf(schema, 'admin_access_requests')).toBe(
          'neondb_owner',
        );
        expect(await grantsOn(schema, 'schema_migrations')).toEqual(record);
        expect(await columnGrantsOn(schema, 'schema_migrations')).toBe(1);
      },
    );

    it("on the preview branch's layout (the migrator owns no table), keeps the owner and fixes only the grants", async () => {
      const schema = await previewSchema('preview');
      const before = await everythingElse(schema);

      const report = await runMigrations(poolAs('neondb_owner'), schema, {
        apply: true,
      });

      expect(report.appliedNow).toEqual([FILE]);
      expect(await ownerOf(schema, 'admin_access_requests')).toBe(
        'neondb_owner',
      );
      expect(await grantsOn(schema, 'admin_access_requests')).toEqual([
        'gogocash_api_rw: DELETE INSERT SELECT UPDATE by neondb_owner',
        `gogocash_migrator: ${MIGRATOR_ALL} by neondb_owner`,
        'gogocash_readonly: SELECT by neondb_owner',
      ]);
      expect(await grantsOn(schema, 'schema_migrations')).toEqual([
        'gogocash_api_rw: SELECT by neondb_owner',
        'gogocash_migrate_verify: SELECT by neondb_owner',
        `gogocash_migrator: ${MIGRATOR_ALL} by neondb_owner`,
      ]);
      expect(await everythingElse(schema)).toBe(before);
    });

    it("on the preview branch's layout, applied as the migrator, stops with 42501 because its grants only warn", async () => {
      const schema = await previewSchema('previewmigrator');
      const requests = await grantsOn(schema, 'admin_access_requests');

      const failure = await runMigrations(poolAs('gogocash_migrator'), schema, {
        apply: true,
      }).catch((error: unknown) => error);

      expect(failure).toMatchObject({ reason: 'failed' });
      const message = (failure as MigrationRunnerError).message;
      expect(message).toContain(FILE);
      expect(message).toContain('42501');
      expect(await recorded(schema)).toBe(false);
      expect(await grantsOn(schema, 'admin_access_requests')).toEqual(requests);
    });

    it('leaves every app role with no write on schema_migrations', async () => {
      const schema = await productionSchema('nowrite');
      await runMigrations(poolAs('neondb_owner'), schema, { apply: true });

      const result = await inspect.query<{ rolname: string }>(
        `SELECT r.rolname
           FROM pg_roles r
          WHERE r.rolname = ANY ($1::text[])
            AND (has_any_column_privilege(r.oid, $2, 'INSERT')
              OR has_any_column_privilege(r.oid, $2, 'UPDATE')
              OR has_table_privilege(r.oid, $2, 'DELETE')
              OR has_table_privilege(r.oid, $2, 'TRUNCATE'))`,
        [APP_ROLES, `"${schema}".schema_migrations`],
      );
      expect(result.rows).toEqual([]);
    });
  });
});
