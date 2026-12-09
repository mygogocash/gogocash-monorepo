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
  describeMarketAvailabilityPortContract,
  type MarketAvailabilityContractHarness,
} from './market-availability.port.contract';
import { PostgresMarketAvailabilityAdapter } from './market-availability.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[market-availability postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const FEE_RATE_COLUMNS = new Set([
  'system',
  'store',
  'minimum_withdraw',
  'minimum_withdraw_thb',
  'minimum_withdraw_usd',
  'fee_withdraw_thb',
  'fee_withdraw_usd',
  'max_cap',
  'withdraw_regions',
  'global_max_cap_mode',
  'global_max_cap_percent',
  'global_max_cap_amount',
  'global_max_cap_currency',
  'global_withdraw_fee',
  'global_minimum_withdraw',
  'global_withdraw_currency',
  'withdraw_processing_days_min',
  'withdraw_processing_days_max',
  'referral_bonus_percent',
  'createdAt',
  'updatedAt',
]);

function createHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): MarketAvailabilityContractHarness {
  let legalCounter = 0;

  return {
    port: () => new PostgresMarketAvailabilityAdapter(pool, schema),
    brokenPort: () => new PostgresMarketAvailabilityAdapter(pool, brokenSchema),
    async reset() {
      await pool.query(
        `TRUNCATE TABLE "${schema}".market_availability, "${schema}".fee_rates, "${schema}".legal_documents
         RESTART IDENTITY`,
      );
      legalCounter = 0;
    },
    async stored() {
      const res = await pool.query<{
        market: string;
        launched: boolean | null;
        withdrawals_enabled: boolean | null;
        hold_reason: string | null;
        updated_at: Date;
        updated_by: string;
      }>(
        `SELECT market, launched, withdrawals_enabled, hold_reason,
                updated_at, updated_by
         FROM "${schema}".market_availability
         ORDER BY market COLLATE "C" ASC`,
      );
      return res.rows.map((row) => {
        const out: Record<string, unknown> = { market: row.market };
        if (row.launched !== null) out.launched = row.launched;
        if (row.withdrawals_enabled !== null) {
          out.withdrawals_enabled = row.withdrawals_enabled;
        }
        if (row.hold_reason !== null) out.hold_reason = row.hold_reason;
        out.updated_at = row.updated_at;
        out.updated_by = row.updated_by;
        return out;
      });
    },
    async storeRaw(row) {
      await pool.query(
        `INSERT INTO "${schema}".market_availability (
           id, market, launched, withdrawals_enabled, hold_reason,
           updated_at, updated_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          new Types.ObjectId().toHexString(),
          row.market,
          row.launched ?? null,
          row.withdrawals_enabled ?? null,
          row.hold_reason ?? null,
          row.updated_at,
          row.updated_by,
        ],
      );
    },
    async storeFeeRate(row) {
      const extra: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(row)) {
        if (key !== '_id' && !FEE_RATE_COLUMNS.has(key)) {
          extra[key] = value;
        }
      }
      await pool.query(
        `INSERT INTO "${schema}".fee_rates (
           id, withdraw_regions, extra
         ) VALUES ($1, $2::jsonb, $3::jsonb)`,
        [
          new Types.ObjectId().toHexString(),
          row.withdraw_regions !== undefined
            ? JSON.stringify(row.withdraw_regions)
            : null,
          JSON.stringify(extra),
        ],
      );
    },
    async storeLegalDocument(row) {
      legalCounter += 1;
      const slug =
        typeof row.slug === 'string' ? row.slug : `legal-doc-${legalCounter}`;
      const type =
        row.type === 'terms'
          ? 'terms_of_service'
          : row.type === 'privacy'
            ? 'privacy_notice'
            : typeof row.type === 'string'
              ? row.type
              : 'general';
      const market =
        row.market === undefined ? null : (row.market as string | null);
      await pool.query(
        `INSERT INTO "${schema}".legal_documents (
           id, slug, type, market, revision
         ) VALUES ($1, $2, $3, $4, 1)`,
        [new Types.ObjectId().toHexString(), slug, type, market],
      );
    },
  };
}

async function createBrokenViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);
  for (const table of ['market_availability', 'fee_rates', 'legal_documents']) {
    await pool.query(
      `CREATE OR REPLACE VIEW "${brokenSchema}".${table} AS
       SELECT * FROM "${schema}".${table} WHERE 1 / 0 = 0
       WITH LOCAL CHECK OPTION`,
    );
  }
}

describePostgres('PostgresMarketAvailabilityAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('marketavailability');
    brokenSchema = await server.createSchema('marketavailabilitybroken');
    pool = server.newPool(2);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeMarketAvailabilityPortContract('PostgreSQL 19', () =>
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

    describeMarketAvailabilityPortContract(`PostgreSQL 19 (${ZONE})`, () =>
      createHarness(zonedPool, schema, brokenSchema),
    );
  });
});
