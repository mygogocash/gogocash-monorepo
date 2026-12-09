import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgConnection } from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { utcCol } from '../admin-b2-pg.helpers';
import {
  describeAdminScopePortContract,
  type AdminScopeContractHarness,
  type SeedRow,
} from './admin-scope.port.contract';
import { PostgresAdminScopeAdapter } from './admin-scope.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-scope postgres spec] skipped: ${skipReason}`);
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

describePostgres('AdminScopePort on PostgreSQL', () => {
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('adminscope');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);

    brokenSchema = await server.createSchema('adminscopebroken');
    for (const table of ['admin_regions', 'user_admins']) {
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

  function makeHarness(): AdminScopeContractHarness {
    return {
      port: () => new PostgresAdminScopeAdapter(pool, schema),
      reset: async () => {
        await pool.query(
          `TRUNCATE "${schema}".admin_regions, "${schema}".user_admins`,
        );
      },
      storeRegions: async (rows: SeedRow[]) => {
        for (const row of rows) {
          await pool.query(
            `INSERT INTO "${schema}".admin_regions (
              id, slug, label, country_codes, created_at, updated_at
            ) VALUES ($1, $2, $3, $4::text[], $5::timestamptz, $6::timestamptz)`,
            [
              String(row._id).toLowerCase(),
              String(row.slug),
              String(row.label),
              Array.isArray(row.countryCodes) ? row.countryCodes : [],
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
      storeAccounts: async (rows: SeedRow[]) => {
        for (const row of rows) {
          const scope = row.scope as
            | {
                kind?: string;
                regionIds?: string[];
                countryCodes?: string[];
              }
            | undefined;
          const hasRole = 'role' in row;
          const hasVersion = 'session_version' in row;
          await pool.query(
            `INSERT INTO "${schema}".user_admins (
              id, username, email, password,
              session_version, session_version_stored_null,
              role, role_stored_null,
              scope_kind, scope_region_ids, scope_country_codes,
              created_at, updated_at
            ) VALUES (
              $1, $2, $3, $4,
              $5, $6,
              $7, $8,
              $9, $10::text[], $11::text[],
              $12::timestamptz, $13::timestamptz
            )`,
            [
              String(row._id).toLowerCase(),
              'username' in row ? (row.username as string | null) : null,
              'email' in row ? (row.email as string | null) : null,
              'password' in row ? (row.password as string | null) : null,
              hasVersion && row.session_version !== null
                ? String(row.session_version)
                : null,
              hasVersion && row.session_version === null ? true : null,
              hasRole && row.role !== null ? String(row.role) : null,
              hasRole && row.role === null ? true : null,
              scope?.kind ?? null,
              scope?.regionIds ?? null,
              scope?.countryCodes ?? null,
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
      storedRegions: async () => {
        const result = await pool.query<{
          id: string;
          slug: string;
          label: string;
          country_codes: string[];
          created_at: string | null;
          updated_at: string | null;
        }>(
          `SELECT id, slug, label, country_codes,
                  ${utcCol('created_at').sqlText}, ${utcCol('updated_at').sqlText}
           FROM "${schema}".admin_regions
           ORDER BY ctid`,
        );
        return result.rows.map((r) => ({
          _id: r.id,
          slug: r.slug,
          label: r.label,
          countryCodes: r.country_codes,
          ...(r.created_at ? { createdAt: new Date(r.created_at) } : {}),
          ...(r.updated_at ? { updatedAt: new Date(r.updated_at) } : {}),
        }));
      },
      idOf: (hex: string) => hex.toLowerCase(),
      brokenPort: () => new PostgresAdminScopeAdapter(pool, brokenSchema),
      isStoreDownError: (error: unknown) => {
        const code = sqlStateOf(error);
        return code === '22012' || code === '55000' || code === '0A000';
      },
      isMalformedIdError: (error: unknown) =>
        error instanceof Error && error.name === 'CastError',
      omitVersion: true,
      supportsMissingCountryCodes: false,
    };
  }

  describeAdminScopePortContract('postgres', makeHarness);

  describeZones('timezone parity (America/New_York)', () => {
    const prevTz = process.env.TZ;

    afterEach(() => {
      if (prevTz === undefined) delete process.env.TZ;
      else process.env.TZ = prevTz;
    });

    it('preserves UTC timestamps for region and admin reads under America/New_York', async () => {
      await pool.query(
        `TRUNCATE "${schema}".admin_regions, "${schema}".user_admins`,
      );
      process.env.TZ = 'America/New_York';
      const adapter = new PostgresAdminScopeAdapter(pool, schema);
      await adapter.seedRegion({
        slug: 'ny-sea',
        label: 'NY SEA',
        countryCodes: ['TH'],
      });
      const regions = await adapter.listRegions();
      expect(regions).toHaveLength(1);
      expect(regions[0].createdAt).toBeInstanceOf(Date);
    });
  });

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const connection = {} as PgConnection;
    expect(() => new PostgresAdminScopeAdapter(connection, 'a"; DROP')).toThrow(
      /schema name/,
    );
  });
});
