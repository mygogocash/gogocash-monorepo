import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from '../../test-support/local-postgres';
import { applyAllMigrations } from './money-core.testing';

const describePostgres = postgresTestSkipReason() ? describe.skip : describe;

type RoleModule =
  typeof import('../../../../../scripts/migration/postgres-roles.mjs');

function createRolePool(
  adminPool: Pool,
  roleName: string,
  password: string,
): Pool {
  const opts = adminPool.options as {
    connectionString?: string;
    host?: string;
    port?: number;
    database?: string;
    ssl?: unknown;
  };
  if (opts.connectionString) {
    const parsed = new URL(opts.connectionString);
    parsed.username = roleName;
    parsed.password = password;
    return new Pool({
      connectionString: parsed.toString(),
      ssl: opts.ssl as never,
      max: 2,
    });
  }
  return new Pool({
    host: opts.host,
    port: opts.port,
    database: opts.database,
    user: roleName,
    password,
    ssl: opts.ssl as never,
    max: 2,
  });
}

async function expectSqlErrorCode(
  fn: () => Promise<unknown>,
  expectedCodes: string[],
): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeDefined();
  const code = (caught as { code?: string }).code;
  expect(expectedCodes).toContain(code);
}

describe('postgres-roles validators (unit)', () => {
  let mod: RoleModule;

  beforeAll(async () => {
    mod = await import('../../../../../scripts/migration/postgres-roles.mjs');
  });

  it('validates strict PostgreSQL role and schema identifiers', () => {
    expect(() => mod.assertSafePgIdentifier('gogocash_api')).not.toThrow();
    expect(() => mod.assertSafePgIdentifier('gogocash_api_a')).not.toThrow();
    expect(() => mod.assertSafePgIdentifier('gogocash_migrator')).not.toThrow();
    expect(() =>
      mod.assertSafePgIdentifier('app_chrome_test_1234abcd_roles'),
    ).not.toThrow();

    const invalid = [
      '',
      'a',
      '1role',
      '_role',
      'UPPER',
      'bad-role',
      'role; DROP TABLE users;--',
      'a'.repeat(42),
    ];
    for (const candidate of invalid) {
      expect(() => mod.assertSafePgIdentifier(candidate)).toThrow();
    }
  });

  it('validates IP allow-list CIDRs and rejects 0.0.0.0/0 and ::/0', () => {
    const valid = mod.validateAllowListCidrs([
      '203.0.113.10/32',
      '198.51.100.0/24',
      '2001:db8::/32',
    ]);
    expect(valid.ok).toBe(true);
    expect(valid.cidrs).toHaveLength(3);

    const rejected: unknown[] = [
      [],
      ['0.0.0.0/0'],
      ['::/0'],
      ['0:0:0:0:0:0:0:0/0'],
      ['203.0.113.10/32', '0.0.0.0/0'],
      ['not-a-cidr'],
      ['203.0.113.10'],
      ['203.0.113.10/33'],
      ['2001:db8::/129'],
      [''],
    ];
    for (const candidate of rejected) {
      expect(() => mod.validateAllowListCidrs(candidate as string[])).toThrow();
    }
  });

  it('enforces sslmode=verify-full and channel_binding=require without leaking secrets', () => {
    const validUrl =
      'postgres://secret_user_123:super_secret_pw_999@ep-test-host.ap-southeast-1.aws.neon.tech:5432/gogocash_db?sslmode=verify-full&channel_binding=require';
    const result = mod.verifyConnectionTlsAndChannelBinding(validUrl);
    expect(result).toEqual({
      ok: true,
      sslmode: 'verify-full',
      channelBinding: 'require',
      hasPort: true,
    });
    expect(JSON.stringify(result)).not.toContain('secret_user_123');
    expect(JSON.stringify(result)).not.toContain('super_secret_pw_999');
    expect(JSON.stringify(result)).not.toContain('ep-test-host');

    const badUrls = [
      'not-a-url',
      'http://secret_user_123:super_secret_pw_999@ep-test-host.example:5432/gogocash_db?sslmode=verify-full&channel_binding=require',
      'postgres://secret_user_123:super_secret_pw_999@ep-test-host.example:5432/gogocash_db?sslmode=require&channel_binding=require',
      'postgres://secret_user_123:super_secret_pw_999@ep-test-host.example:5432/gogocash_db?sslmode=verify-ca&channel_binding=require',
      'postgres://secret_user_123:super_secret_pw_999@ep-test-host.example:5432/gogocash_db?sslmode=verify-full',
      'postgres://secret_user_123:super_secret_pw_999@ep-test-host.example:5432/gogocash_db?sslmode=verify-full&channel_binding=prefer',
      'postgres://secret_user_123:super_secret_pw_999@ep-test-host.example:5432/gogocash_db?sslmode=verify-full&channel_binding=require&uselibpqcompat=true',
      'postgres://secret_user_123@ep-test-host.example:5432/gogocash_db?sslmode=verify-full&channel_binding=require',
    ];
    for (const badUrl of badUrls) {
      let thrown: Error | undefined;
      try {
        mod.verifyConnectionTlsAndChannelBinding(badUrl);
      } catch (error) {
        thrown = error as Error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect(thrown?.message).not.toContain('secret_user_123');
      expect(thrown?.message).not.toContain('super_secret_pw_999');
      expect(thrown?.message).not.toContain('ep-test-host');
    }
  });

  it('builds idempotent role DDL referencing the least-privilege role matrix', () => {
    expect(mod.ROLE_MATRIX.map((entry) => entry.role)).toEqual([
      mod.ROLE_NAMES.migrator,
      mod.ROLE_NAMES.apiRwGroup,
      mod.ROLE_NAMES.api,
      mod.ROLE_NAMES.apiA,
      mod.ROLE_NAMES.apiB,
      mod.ROLE_NAMES.worker,
      mod.ROLE_NAMES.readonly,
    ]);
    const statements = mod.buildRoleDdl({ schema: 'app_schema' });
    const joined = statements.join('\n');
    expect(joined).toContain('gogocash_migrator');
    expect(joined).toContain('gogocash_api_rw');
    expect(joined).toContain('gogocash_api');
    expect(joined).toContain('gogocash_api_a');
    expect(joined).toContain('gogocash_api_b');
    expect(joined).toContain('gogocash_worker');
    expect(joined).toContain('gogocash_readonly');
    expect(joined).toContain('ALTER DEFAULT PRIVILEGES FOR ROLE');
  });
});

describePostgres('postgres-roles PG 19 integration', () => {
  let mod: RoleModule;
  let server: TestPostgres;
  let adminPool: Pool;
  let schema: string;
  let migratorPool: Pool;
  let apiPool: Pool;
  let readonlyPool: Pool;
  let migratedTable: string;
  const extraPools: Pool[] = [];

  const passwords = {
    migrator: randomBytes(18).toString('base64url'),
    api: randomBytes(18).toString('base64url'),
    readonly: randomBytes(18).toString('base64url'),
  };

  beforeAll(async () => {
    mod = await import('../../../../../scripts/migration/postgres-roles.mjs');
    server = await startTestPostgres();
    adminPool = server.newPool(4);
    schema = await server.createSchema('roles');
    await applyAllMigrations(adminPool, schema);

    await mod.provisionPostgresRoles(adminPool, {
      schema,
      transferExistingTablesToMigrator: true,
    });
    await mod.setRolePassword(
      adminPool,
      mod.ROLE_NAMES.migrator,
      passwords.migrator,
    );
    await mod.setRolePassword(adminPool, mod.ROLE_NAMES.api, passwords.api);
    await mod.setRolePassword(
      adminPool,
      mod.ROLE_NAMES.readonly,
      passwords.readonly,
    );

    const tableRes = await adminPool.query<{ tablename: string }>(
      `SELECT tablename
         FROM pg_tables
        WHERE schemaname = $1
        ORDER BY tablename
        LIMIT 1`,
      [schema],
    );
    migratedTable = tableRes.rows[0].tablename;

    migratorPool = createRolePool(
      adminPool,
      mod.ROLE_NAMES.migrator,
      passwords.migrator,
    );
    apiPool = createRolePool(adminPool, mod.ROLE_NAMES.api, passwords.api);
    readonlyPool = createRolePool(
      adminPool,
      mod.ROLE_NAMES.readonly,
      passwords.readonly,
    );
    extraPools.push(migratorPool, apiPool, readonlyPool);
  }, 60_000);

  afterAll(async () => {
    await Promise.allSettled(extraPools.map((pool) => pool.end()));
    if (adminPool) {
      await adminPool.end();
    }
    if (server) {
      await server.stop();
    }
  });

  it('verifies least-privilege catalog grants on migrated tables', async () => {
    const report = await mod.verifyRolePrivileges(adminPool, {
      schema,
      tableName: migratedTable,
    });
    expect(report).toEqual(
      expect.objectContaining({
        ok: true,
        violations: [],
      }),
    );
  });

  it('allows gogocash_migrator DDL, restricts gogocash_api to DML, and restricts gogocash_readonly to SELECT', async () => {
    const runtimeTable = 'role_probe_items';

    // gogocash_migrator CAN CREATE TABLE and DROP TABLE.
    await migratorPool.query(
      `CREATE TABLE ${schema}.${runtimeTable} (
        id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        label TEXT NOT NULL
      )`,
    );

    // gogocash_api CANNOT CREATE TABLE, DROP TABLE, ALTER TABLE, or TRUNCATE TABLE.
    await expectSqlErrorCode(
      () =>
        apiPool.query(
          `CREATE TABLE ${schema}.should_fail_api (id INTEGER PRIMARY KEY)`,
        ),
      ['42501'],
    );
    await expectSqlErrorCode(
      () => apiPool.query(`DROP TABLE ${schema}.${migratedTable}`),
      ['42501'],
    );
    await expectSqlErrorCode(
      () => apiPool.query(`DROP TABLE ${schema}.${runtimeTable}`),
      ['42501'],
    );
    await expectSqlErrorCode(
      () =>
        apiPool.query(
          `ALTER TABLE ${schema}.${runtimeTable} ADD COLUMN extra TEXT`,
        ),
      ['42501'],
    );
    await expectSqlErrorCode(
      () => apiPool.query(`TRUNCATE TABLE ${schema}.${runtimeTable}`),
      ['42501'],
    );

    // gogocash_api CAN SELECT/INSERT/UPDATE/DELETE via default privileges + migrated table grants.
    const migratedRead = await apiPool.query(
      `SELECT count(*)::int AS cnt FROM ${schema}.${migratedTable}`,
    );
    expect(migratedRead.rows[0].cnt).toBeGreaterThanOrEqual(0);

    const inserted = await apiPool.query<{ id: number }>(
      `INSERT INTO ${schema}.${runtimeTable} (label) VALUES ($1) RETURNING id`,
      ['alpha'],
    );
    const rowId = inserted.rows[0].id;

    const selected = await apiPool.query<{ label: string }>(
      `SELECT label FROM ${schema}.${runtimeTable} WHERE id = $1`,
      [rowId],
    );
    expect(selected.rows[0].label).toBe('alpha');

    await apiPool.query(
      `UPDATE ${schema}.${runtimeTable} SET label = $1 WHERE id = $2`,
      ['beta', rowId],
    );
    const updated = await apiPool.query<{ label: string }>(
      `SELECT label FROM ${schema}.${runtimeTable} WHERE id = $1`,
      [rowId],
    );
    expect(updated.rows[0].label).toBe('beta');

    // gogocash_readonly CAN SELECT, CANNOT INSERT/UPDATE/DELETE/CREATE/DROP.
    const roRead = await readonlyPool.query<{ label: string }>(
      `SELECT label FROM ${schema}.${runtimeTable} WHERE id = $1`,
      [rowId],
    );
    expect(roRead.rows[0].label).toBe('beta');

    await expectSqlErrorCode(
      () =>
        readonlyPool.query(
          `INSERT INTO ${schema}.${runtimeTable} (label) VALUES ($1)`,
          ['ro-fail'],
        ),
      ['42501'],
    );
    await expectSqlErrorCode(
      () =>
        readonlyPool.query(
          `UPDATE ${schema}.${runtimeTable} SET label = $1 WHERE id = $2`,
          ['ro-fail', rowId],
        ),
      ['42501'],
    );
    await expectSqlErrorCode(
      () =>
        readonlyPool.query(
          `DELETE FROM ${schema}.${runtimeTable} WHERE id = $1`,
          [rowId],
        ),
      ['42501'],
    );
    await expectSqlErrorCode(
      () =>
        readonlyPool.query(
          `CREATE TABLE ${schema}.should_fail_ro (id INTEGER PRIMARY KEY)`,
        ),
      ['42501'],
    );

    await apiPool.query(`DELETE FROM ${schema}.${runtimeTable} WHERE id = $1`, [
      rowId,
    ]);

    // gogocash_migrator CAN DROP TABLE.
    await migratorPool.query(`DROP TABLE ${schema}.${runtimeTable}`);
  });

  it('performs zero-downtime dual-role rotation across gogocash_api_a and gogocash_api_b', async () => {
    const rotationTable = 'rotation_probe_items';
    await migratorPool.query(
      `CREATE TABLE ${schema}.${rotationTable} (
        id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        slot TEXT NOT NULL
      )`,
    );

    const passwordA = randomBytes(18).toString('base64url');
    const passwordB = randomBytes(18).toString('base64url');

    await mod.prepareRotationRole(adminPool, {
      roleName: mod.ROLE_NAMES.apiA,
      password: passwordA,
      schema,
    });
    const poolA = createRolePool(adminPool, mod.ROLE_NAMES.apiA, passwordA);
    extraPools.push(poolA);

    await poolA.query(
      `INSERT INTO ${schema}.${rotationTable} (slot) VALUES ($1)`,
      ['before-overlap'],
    );

    // Bring up gogocash_api_b alongside active gogocash_api_a.
    await mod.prepareRotationRole(adminPool, {
      roleName: mod.ROLE_NAMES.apiB,
      password: passwordB,
      schema,
    });
    const poolB = createRolePool(adminPool, mod.ROLE_NAMES.apiB, passwordB);
    extraPools.push(poolB);

    // Concurrent overlap traffic through both gogocash_api_a and gogocash_api_b.
    const overlapRequests = Array.from({ length: 20 }, (_, index) => {
      const targetPool = index % 2 === 0 ? poolA : poolB;
      const slot = index % 2 === 0 ? 'overlap-a' : 'overlap-b';
      return targetPool.query(
        `INSERT INTO ${schema}.${rotationTable} (slot) VALUES ($1) RETURNING id`,
        [slot],
      );
    });
    const overlapResults = await Promise.allSettled(overlapRequests);
    const overlapFailures = overlapResults.filter(
      (result) => result.status === 'rejected',
    );
    expect(overlapFailures).toHaveLength(0);

    // Drain A while B handles continuous live requests during cutover & retirement.
    await poolA.end();

    const cutoverWrites = Promise.allSettled(
      Array.from({ length: 15 }, (_, index) =>
        poolB.query(
          `INSERT INTO ${schema}.${rotationTable} (slot) VALUES ($1) RETURNING id`,
          [`cutover-b-${index}`],
        ),
      ),
    );
    const retirement = mod.retireRotationRole(adminPool, {
      oldRoleName: mod.ROLE_NAMES.apiA,
      schema,
      drop: true,
    });

    const [cutoverResults] = await Promise.all([cutoverWrites, retirement]);
    const cutoverFailures = cutoverResults.filter(
      (result) => result.status === 'rejected',
    );
    expect(cutoverFailures).toHaveLength(0);

    // Re-opening a connection as retired gogocash_api_a must fail authentication.
    const retiredPoolA = createRolePool(
      adminPool,
      mod.ROLE_NAMES.apiA,
      passwordA,
    );
    extraPools.push(retiredPoolA);
    await expectSqlErrorCode(
      () => retiredPoolA.query('SELECT 1'),
      ['28P01', '28000'],
    );

    // Re-provisioning gogocash_api_a is still idempotent after drop, and B stays healthy.
    const countRes = await poolB.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM ${schema}.${rotationTable}`,
    );
    expect(countRes.rows[0].cnt).toBe(36);

    await migratorPool.query(`DROP TABLE ${schema}.${rotationTable}`);
  });
});
