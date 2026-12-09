import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { pgSql, pgTable, toPgExecutor } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { describeQuestBrandPopularityPortContract } from './quest-brand-popularity.port.contract';
import { QuestBrandPopularityPostgresAdapter } from './quest-brand-popularity.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[quest-brand-popularity postgres spec] skipped: ${skipReason}`);
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

describePostgres('QuestBrandPopularityPostgresAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let nextConversionId = 10_000;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await pool.query(`
      CREATE VIEW "${brokenSchema}".conversions AS
      SELECT 0::bigint AS merchant_id, (1 / 0)::text AS conversion_status
      WHERE (1 / 0) = 0;
    `);
  });

  afterAll(async () => {
    await server?.stop();
  });

  async function storeConversions(
    rows: Array<Record<string, unknown>>,
  ): Promise<void> {
    const db = toPgExecutor(pool);
    const table = pgTable('conversions', schema);
    const nowIso = new Date('2026-11-25T05:00:00.000Z').toISOString();
    for (const row of rows) {
      nextConversionId += 1;
      await db.execute(pgSql`
        INSERT INTO ${table} (
          id,
          conversion_id,
          offer_id,
          offer_name,
          merchant_id,
          conversion_status,
          datetime_conversion,
          currency,
          sale_amount,
          payout
        ) VALUES (
          ${new Types.ObjectId().toHexString()},
          ${String(nextConversionId)}::bigint,
          ${String(row.offer_id ?? 7)}::bigint,
          ${'Shop'},
          ${String(row.merchant_id)}::bigint,
          ${String(row.conversion_status)},
          ${nowIso}::timestamptz,
          ${'THB'},
          ${'100'}::numeric,
          ${'10'}::numeric
        )
      `);
    }
  }

  describeQuestBrandPopularityPortContract('PostgreSQL', () => ({
    port: () => new QuestBrandPopularityPostgresAdapter(pool, schema),
    brokenPort: () =>
      new QuestBrandPopularityPostgresAdapter(pool, brokenSchema),
    reset: async () => {
      await toPgExecutor(pool).execute(
        pgSql`TRUNCATE TABLE ${pgTable('conversions', schema)}`,
      );
    },
    storeConversions,
    capabilities: {
      requiredConversionMerchantId: true,
      requiredConversionStatus: true,
    },
  }));

  describeZones('session timezone invariance under America/New_York', () => {
    it('produces identical rankings under America/New_York', async () => {
      await toPgExecutor(pool).execute(
        pgSql`TRUNCATE TABLE ${pgTable('conversions', schema)}`,
      );
      await storeConversions([
        { merchant_id: 201, conversion_status: 'approved' },
        { merchant_id: 201, conversion_status: 'paid' },
        { merchant_id: 202, conversion_status: 'approved' },
      ]);

      const rows = await withSessionTimeZone('America/New_York', async () => {
        const tzPool = server.newPool(1);
        try {
          return await new QuestBrandPopularityPostgresAdapter(
            tzPool,
            schema,
          ).mostConvertingMerchants(25);
        } finally {
          await tzPool.end();
        }
      });
      expect(rows).toEqual([
        { _id: 201, conversions: 2 },
        { _id: 202, conversions: 1 },
      ]);
    });
  });
});
