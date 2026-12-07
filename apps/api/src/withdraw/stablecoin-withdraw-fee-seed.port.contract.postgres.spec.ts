import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeStablecoinWithdrawFeeSeedPortContract,
  type StablecoinWithdrawFeeSeedContractHarness,
} from './stablecoin-withdraw-fee-seed.port.contract';
import { PostgresStablecoinWithdrawFeeSeedAdapter } from './stablecoin-withdraw-fee-seed.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[stablecoin-withdraw-fee-seed postgres spec] skipped: ${skipReason}`,
  );
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function toHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  return String(value);
}

function createHarness(
  getPool: () => Pool,
  getSchema: () => string,
  getBrokenSchema: () => string,
): StablecoinWithdrawFeeSeedContractHarness {
  return {
    supportsStringId: false,
    port: () =>
      new PostgresStablecoinWithdrawFeeSeedAdapter(getPool(), getSchema()),
    brokenPort: () =>
      new PostgresStablecoinWithdrawFeeSeedAdapter(
        getPool(),
        getBrokenSchema(),
      ),
    isStoreDownError: (error) => sqlStateOf(error) !== undefined,
    async reset() {
      await getPool().query(
        `TRUNCATE TABLE "${getSchema()}".fee_rates RESTART IDENTITY`,
      );
    },
    async store(rows) {
      for (const row of rows) {
        const extra: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(row)) {
          if (key !== '_id' && key !== 'withdraw_regions') {
            extra[key] = value;
          }
        }
        await getPool().query(
          `INSERT INTO "${getSchema()}".fee_rates (
             id, withdraw_regions, extra
           ) VALUES ($1, $2::jsonb, $3::jsonb)`,
          [
            row._id ? toHex(row._id) : new Types.ObjectId().toHexString(),
            row.withdraw_regions !== undefined
              ? JSON.stringify(row.withdraw_regions)
              : null,
            JSON.stringify(extra),
          ],
        );
      }
    },
    async stored() {
      const res = await getPool().query<{
        id: string;
        withdraw_regions: unknown;
        extra: Record<string, unknown> | null;
      }>(
        `SELECT id, withdraw_regions, extra
         FROM "${getSchema()}".fee_rates
         ORDER BY id COLLATE "C" ASC`,
      );
      return res.rows.map((row) => {
        const out: Record<string, unknown> = {
          _id: new Types.ObjectId(row.id),
        };
        if (row.withdraw_regions !== null) {
          out.withdraw_regions = row.withdraw_regions;
        }
        if (
          row.extra &&
          typeof row.extra === 'object' &&
          !Array.isArray(row.extra)
        ) {
          Object.assign(out, row.extra);
        }
        return out;
      });
    },
  };
}

async function createBrokenViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);
  await pool.query(
    `CREATE OR REPLACE VIEW "${brokenSchema}".fee_rates AS
     SELECT * FROM "${schema}".fee_rates WHERE 1 / 0 = 0
     WITH LOCAL CHECK OPTION`,
  );
}

describePostgres(
  'PostgresStablecoinWithdrawFeeSeedAdapter on PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('stablecoinfeeseed');
      brokenSchema = await server.createSchema('stablecoinfeeseedbroken');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, schema, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    describeStablecoinWithdrawFeeSeedPortContract('PostgreSQL 19', () =>
      createHarness(
        () => pool,
        () => schema,
        () => brokenSchema,
      ),
    );

    describeZones(`non-UTC TimeZone (${ZONE})`, () => {
      let zonedPool: Pool;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const current = await pool.query<{ name: string }>(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = current.rows[0].name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonedPool = server.newPool(4);
        const { rows } = await zonedPool.query<{ TimeZone: string }>(
          'SHOW TimeZone',
        );
        expect(rows[0]?.TimeZone).toBe(ZONE);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeStablecoinWithdrawFeeSeedPortContract(
        `PostgreSQL 19 (${ZONE})`,
        () =>
          createHarness(
            () => zonedPool,
            () => schema,
            () => brokenSchema,
          ),
      );
    });
  },
);
