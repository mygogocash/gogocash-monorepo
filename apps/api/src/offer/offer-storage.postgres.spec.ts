import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PostgresOfferStorageAdapter } from './offer-storage.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[offer-storage postgres spec] skipped: ${skipReason}`);
}

describePostgres('PostgresOfferStorageAdapter on real PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let pg: TestPostgres;
  let pool: Pool;

  beforeAll(async () => {
    pg = await startTestPostgres();
    pool = pg.newPool(2);
  });

  afterAll(async () => {
    await pool?.end();
    await pg?.stop();
  });

  it('normalizes absent/null/empty landing_rail_configs.market to TH and verifies uniq_railid_market & uniq_specific_page_banner_target_market', async () => {
    const schema = await pg.createSchema('offerstorage');
    await applyAllMigrations(pool, schema);

    await pool.query(
      `INSERT INTO "${schema}".landing_rail_configs (id, rail_id, market, market_kind) VALUES
        ('65a000000000000000000001', 'rail-absent', NULL, NULL),
        ('65a000000000000000000002', 'rail-null', NULL, 'null'),
        ('65a000000000000000000003', 'rail-empty', '', 'string'),
        ('65a000000000000000000004', 'rail-vn', 'VN', 'string')`,
    );

    const adapter = new PostgresOfferStorageAdapter(pool, schema);
    await expect(adapter.ensureLandingRailMarketIndex()).resolves.toEqual({
      dbName: 'postgres',
      droppedLegacyName: null,
    });
    await expect(
      adapter.ensureSpecificPageBannerMarketIndex(),
    ).resolves.toEqual({
      dbName: 'postgres',
      droppedNames: [],
    });

    const normalized = await pool.query<{
      rail_id: string;
      market: string | null;
      market_kind: string | null;
    }>(
      `SELECT rail_id, market, market_kind FROM "${schema}".landing_rail_configs ORDER BY id`,
    );
    expect(normalized.rows).toEqual([
      { rail_id: 'rail-absent', market: 'TH', market_kind: 'string' },
      { rail_id: 'rail-null', market: 'TH', market_kind: 'string' },
      { rail_id: 'rail-empty', market: 'TH', market_kind: 'string' },
      { rail_id: 'rail-vn', market: 'VN', market_kind: 'string' },
    ]);

    // Dropping either unique constraint causes startup verification to fail closed.
    await pool.query(
      `ALTER TABLE "${schema}".landing_rail_configs DROP CONSTRAINT uniq_railid_market`,
    );
    await expect(adapter.ensureLandingRailMarketIndex()).rejects.toThrow(
      'uniq_railid_market',
    );

    await pool.query(
      `ALTER TABLE "${schema}".specific_page_banners DROP CONSTRAINT uniq_specific_page_banner_target_market`,
    );
    await expect(adapter.ensureSpecificPageBannerMarketIndex()).rejects.toThrow(
      'uniq_specific_page_banner_target_market',
    );
  });
});
