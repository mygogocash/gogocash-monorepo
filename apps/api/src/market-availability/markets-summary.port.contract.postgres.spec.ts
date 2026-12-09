import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeMarketsSummaryPortContract,
  type MarketsSummaryContractHarness,
} from './markets-summary.port.contract';
import { PostgresMarketsSummaryAdapter } from './markets-summary.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[markets-summary postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function createHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): MarketsSummaryContractHarness {
  let seq = 0;

  return {
    port: () => new PostgresMarketsSummaryAdapter(pool, schema),
    brokenPort: () => new PostgresMarketsSummaryAdapter(pool, brokenSchema),
    async reset() {
      await pool.query(
        `TRUNCATE TABLE "${schema}".withdraws, "${schema}".users
         RESTART IDENTITY CASCADE`,
      );
      seq = 0;
    },
    async storeUser(row) {
      seq += 1;
      await pool.query(
        `INSERT INTO "${schema}".users (
           id, id_firebase, market, disabled, created_at
         ) VALUES ($1, $2, $3, $4, $5)`,
        [
          new Types.ObjectId().toHexString(),
          typeof row.id_firebase === 'string'
            ? row.id_firebase
            : `firebase-${seq}`,
          row.market === undefined ? null : (row.market as string | null),
          row.disabled === undefined ? null : (row.disabled as boolean | null),
          row.createdAt ?? null,
        ],
      );
    },
    async storeWithdraw(row) {
      seq += 1;
      const parentWithdrawId =
        row.parent_withdraw_id instanceof Types.ObjectId
          ? row.parent_withdraw_id.toHexString()
          : typeof row.parent_withdraw_id === 'string'
            ? row.parent_withdraw_id
            : null;
      await pool.query(
        `INSERT INTO "${schema}".withdraws (
           id, amount_total, amount_net, percent_fee, status, method,
           user_id, conversion_id, currency, market, parent_withdraw_id
         ) VALUES ($1, 0, 0, 0, $2, 'bank', $3, $4::bigint[], 'THB', $5, $6)`,
        [
          new Types.ObjectId().toHexString(),
          typeof row.status === 'string' ? row.status : 'unset',
          new Types.ObjectId().toHexString(),
          [],
          row.market === undefined ? null : (row.market as string | null),
          parentWithdrawId,
        ],
      );
    },
    parentId: () => new Types.ObjectId().toHexString(),
  };
}

async function createBrokenViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);
  for (const table of ['users', 'withdraws']) {
    await pool.query(
      `CREATE OR REPLACE VIEW "${brokenSchema}".${table} AS
       SELECT * FROM "${schema}".${table} WHERE 1 / 0 = 0
       WITH LOCAL CHECK OPTION`,
    );
  }
}

describePostgres('PostgresMarketsSummaryAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('marketssummary');
    brokenSchema = await server.createSchema('marketssummarybroken');
    pool = server.newPool(2);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeMarketsSummaryPortContract('PostgreSQL 19', () =>
    createHarness(pool, schema, brokenSchema),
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
      zonedPool = server.newPool(2);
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

    describeMarketsSummaryPortContract(`PostgreSQL 19 (${ZONE})`, () =>
      createHarness(zonedPool, schema, brokenSchema),
    );
  });
});
