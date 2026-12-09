import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { utcCol } from '../admin-b2-pg.helpers';
import {
  describeAdminRolesPortContract,
  type AdminRolesContractHarness,
  type SeedAccount,
  type SeedRole,
} from './admin-roles.port.contract';
import { PostgresAdminRolesAdapter } from './admin-roles.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-roles postgres spec] skipped: ${skipReason}`);
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

describePostgres('AdminRolesPort on PostgreSQL', () => {
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('adminroles');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);

    brokenSchema = await server.createSchema('adminrolesbroken');
    for (const table of ['admin_roles', 'user_admins']) {
      await pool.query(`
        CREATE VIEW "${brokenSchema}".${table} AS
        SELECT * FROM "${schema}".${table} WHERE (1 / 0) = 1 OFFSET 0
      `);
    }
  }, 60_000);

  afterAll(async () => {
    if (pool) await pool.end();
    if (server) await server.stop();
  });

  function makeHarness(): AdminRolesContractHarness {
    return {
      port: () => new PostgresAdminRolesAdapter(pool, schema),
      transactions: () => new DirectPgTransactionAdapter(pool),
      reset: async () => {
        await pool.query(
          `TRUNCATE "${schema}".admin_roles, "${schema}".user_admins`,
        );
      },
      storeRoles: async (rows: SeedRole[]) => {
        for (const row of rows) {
          await pool.query(
            `INSERT INTO "${schema}".admin_roles (
              id, role_id, label, description, system, permissions, created_at, updated_at
            ) VALUES ($1, $2, $3, $4, $5, $6::text[], $7::timestamptz, $8::timestamptz)`,
            [
              String(row._id).toLowerCase(),
              String(row.roleId),
              String(row.label),
              String(row.description ?? ''),
              Boolean(row.system),
              Array.isArray(row.permissions) ? row.permissions : [],
              row.createdAt instanceof Date
                ? row.createdAt.toISOString()
                : null,
              row.updatedAt instanceof Date
                ? row.updatedAt.toISOString()
                : null,
            ],
          );
        }
      },
      storeAccounts: async (rows: SeedAccount[]) => {
        for (const row of rows) {
          const hasRole = 'role' in row;
          const role = hasRole && row.role !== null ? String(row.role) : null;
          const roleStoredNull = hasRole && row.role === null ? true : null;
          await pool.query(
            `INSERT INTO "${schema}".user_admins (
              id, username, email, role, role_stored_null
            ) VALUES ($1, $2, $3, $4, $5)`,
            [
              String(row._id).toLowerCase(),
              'username' in row ? (row.username as string | null) : null,
              'email' in row ? (row.email as string | null) : null,
              role,
              roleStoredNull,
            ],
          );
        }
      },
      storedRoles: async () => {
        const result = await pool.query<{
          id: string;
          role_id: string;
          label: string;
          description: string;
          system: boolean;
          permissions: string[];
          created_at: string | null;
          updated_at: string | null;
        }>(
          `SELECT id, role_id, label, description, system, permissions,
                  ${utcCol('created_at').sqlText}, ${utcCol('updated_at').sqlText}
           FROM "${schema}".admin_roles
           ORDER BY id COLLATE "C"`,
        );
        return result.rows.map((r) => ({
          _id: r.id,
          roleId: r.role_id,
          label: r.label,
          description: r.description,
          system: r.system,
          permissions: r.permissions,
          ...(r.created_at ? { createdAt: new Date(r.created_at) } : {}),
          ...(r.updated_at ? { updatedAt: new Date(r.updated_at) } : {}),
        }));
      },
      idOf: (hex: string) => hex.toLowerCase(),
      brokenPort: () => new PostgresAdminRolesAdapter(pool, brokenSchema),
      isStoreDownError: (error: unknown) => {
        const code = sqlStateOf(error);
        return code === '22012' || code === '55000' || code === '0A000';
      },
      omitVersion: true,
    };
  }

  describeAdminRolesPortContract('postgres', makeHarness);

  describeZones('timezone parity (America/New_York)', () => {
    const prevTz = process.env.TZ;

    afterEach(() => {
      if (prevTz === undefined) delete process.env.TZ;
      else process.env.TZ = prevTz;
    });

    it('preserves UTC timestamps for role reads under America/New_York', async () => {
      await pool.query(`TRUNCATE "${schema}".admin_roles`);
      process.env.TZ = 'America/New_York';
      const adapter = new PostgresAdminRolesAdapter(pool, schema);
      const txAdapter = new DirectPgTransactionAdapter(pool);
      await txAdapter.run((tx) =>
        adapter.insertCustomRole(
          {
            roleId: 'ny_role',
            label: 'NY Role',
            description: 'TZ parity',
            permissions: ['offers:edit'],
          },
          tx,
        ),
      );

      const found = (await adapter.findCustomRole('ny_role')) as Record<
        string,
        unknown
      > | null;
      expect(found?.createdAt).toBeInstanceOf(Date);
      expect(found?.updatedAt).toBeInstanceOf(Date);
    });
  });

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const connection = {} as PgConnection;
    expect(() => new PostgresAdminRolesAdapter(connection, 'a"; DROP')).toThrow(
      /schema name/,
    );
  });
});
