import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  pgRaw,
  pgSql,
  pgTable,
} from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeAuthProviderAvailabilityPortContract,
  type AuthProviderAvailabilityContractHarness,
} from './auth-provider-availability.port.contract';
import { PostgresAuthProviderAvailabilityAdapter } from './auth-provider-availability.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[auth-provider-availability postgres spec] skipped: ${skipReason}`,
  );
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function createBrokenPool(): Pool {
  const err = Object.assign(new Error('postgres connection refused'), {
    code: 'ECONNREFUSED',
  });
  const reject = () => Promise.reject(err);
  return {
    query: reject,
    connect: reject,
  } as unknown as Pool;
}

describePostgres(
  'PostgresAuthProviderAvailabilityAdapter on PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let brokenSchema: string;
    let pool: Pool;
    let adapter: PostgresAuthProviderAvailabilityAdapter;
    let txAdapter: PostgresTransactionAdapter;
    let broken: PostgresAuthProviderAvailabilityAdapter;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('authavail');
      brokenSchema = await server.createSchema('availbroken');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await pool.query(
        `CREATE VIEW "${brokenSchema}".auth_provider_availability AS
         SELECT
           NULL::text AS platform,
           NULL::text AS provider,
           NULL::text AS market,
           NULL::boolean AS enabled,
           NULL::timestamptz AS updated_at,
           NULL::text AS updated_by
         WHERE (1 / 0) = 0`,
      );
      adapter = new PostgresAuthProviderAvailabilityAdapter(pool, schema);
      txAdapter = new PostgresTransactionAdapter(pool);
      broken = new PostgresAuthProviderAvailabilityAdapter(
        createBrokenPool(),
        brokenSchema,
      );
    });

    afterAll(async () => {
      await server?.stop();
    });

    const harnessFor = (
      activePool: Pool,
      activeAdapter: PostgresAuthProviderAvailabilityAdapter,
      activeTx: PostgresTransactionAdapter | DirectPgTransactionAdapter,
    ): AuthProviderAvailabilityContractHarness => {
      const table = pgTable('auth_provider_availability', schema);
      return {
        nullableBaseMarket: true,
        port: () => activeAdapter,
        transactions: () => activeTx,
        brokenPort: () => broken,
        reset: async () => {
          await activePool.query(
            `DROP INDEX IF EXISTS "${schema}".legacy_platform_provider_fence`,
          );
          await activePool.query(
            `TRUNCATE TABLE "${schema}".auth_provider_availability`,
          );
        },
        stored: async () => {
          const result = await activePool.query<{
            platform: string;
            provider: string;
            market: string | null;
            enabled: boolean;
            updated_at: string;
            updated_by: string;
          }>(
            pgSql`SELECT platform, provider, market, enabled,
                ${pgRaw(`to_char(updated_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS updated_at`)},
                updated_by
              FROM ${table}`.compile(),
          );
          return result.rows.map((row) => ({
            platform: row.platform,
            provider: row.provider,
            market: row.market,
            enabled: row.enabled,
            updated_at: new Date(row.updated_at),
            updated_by: row.updated_by,
          }));
        },
        storeRaw: async (row) => {
          const updatedAt =
            row.updated_at instanceof Date
              ? row.updated_at.toISOString()
              : typeof row.updated_at === 'string'
                ? row.updated_at
                : new Date('2026-11-15T05:00:00.000Z').toISOString();
          await activePool.query(
            pgSql`INSERT INTO ${table} (
                id, platform, provider, market, enabled, updated_at, updated_by
              ) VALUES (
                ${new Types.ObjectId().toHexString()},
                ${row.platform},
                ${row.provider},
                ${row.market ?? null},
                ${row.enabled},
                ${updatedAt}::timestamptz,
                ${row.updated_by ?? 'seed'}
              )`.compile(),
          );
        },
        addLegacyCellFence: async () => {
          await activePool.query(
            `CREATE UNIQUE INDEX legacy_platform_provider_fence ON "${schema}".auth_provider_availability (platform, provider)`,
          );
        },
      };
    };

    describeAuthProviderAvailabilityPortContract(
      'PostgresAuthProviderAvailabilityAdapter (PostgresTransactionAdapter)',
      () => harnessFor(pool, adapter, txAdapter),
    );

    describeZones(
      `on DirectPgTransactionAdapter under database TimeZone=${ZONE}`,
      () => {
        let tzPool: Pool;
        let tzAdapter: PostgresAuthProviderAvailabilityAdapter;
        let tzTx: DirectPgTransactionAdapter;
        let database: string;
        const previousTz = process.env.TZ;

        beforeAll(async () => {
          const current = await pool.query<{ name: string }>(
            'SELECT quote_ident(current_database()) AS name',
          );
          database = current.rows[0].name;
          await pool.query(
            `ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`,
          );
          process.env.TZ = ZONE;
          tzPool = server.newPool(4);
          tzAdapter = new PostgresAuthProviderAvailabilityAdapter(
            tzPool,
            schema,
          );
          tzTx = new DirectPgTransactionAdapter(tzPool);
        });

        afterAll(async () => {
          if (previousTz === undefined) delete process.env.TZ;
          else process.env.TZ = previousTz;
          if (database) {
            await server
              .newPool(1)
              .query(`ALTER DATABASE ${database} RESET TimeZone`);
          }
        });

        describeAuthProviderAvailabilityPortContract(
          `PostgresAuthProviderAvailabilityAdapter (DirectPgTransactionAdapter, ${ZONE})`,
          () => harnessFor(tzPool, tzAdapter, tzTx),
        );
      },
    );

    it('broken view raises instead of returning empty on readRows', async () => {
      const viewAdapter = new PostgresAuthProviderAvailabilityAdapter(
        pool,
        brokenSchema,
      );
      await expect(viewAdapter.readRows()).rejects.toThrow();
    });
  },
);
