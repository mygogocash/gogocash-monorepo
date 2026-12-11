import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { Pool } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { MIGRATIONS_DIR, runMigrationSql } from './apply-migration';
import { applyAllMigrations } from './money-core.testing';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;

const EXPECTED_INDEXES = [
  'idx_conversions_user_created',
  'idx_conversions_status_created',
  'idx_conversions_aff_sub1_created',
  'idx_conversions_offer_source',
  'idx_withdraws_user_created',
  'idx_withdraws_status_created',
  'idx_withdraws_parent_withdraw_id',
  'idx_wallet_adjustments_user_created',
  'idx_points_user_created',
  'idx_offers_brand_disabled',
  'idx_offers_country_disabled',
  'idx_brands_active',
  'idx_user_mycashbacks_created_at_kind',
  'idx_users_created_at_kind',
  'idx_conversions_datetime_conversion',
  'idx_deeplinks_created_at',
] as const;

describeLive('0061_performance_indexes.sql (PG19)', () => {
  let pg: TestPostgres;
  let pool: Pool;
  let schema: string;

  beforeAll(async () => {
    pg = await startTestPostgres();
    pool = pg.newPool(2);
    schema = await pg.createSchema('perfindexes0061');
    await applyAllMigrations(pool, schema);
  });

  afterAll(async () => {
    await pool?.end();
    await pg?.stop();
  });

  it('creates all 16 hot-path indexes and is idempotent on re-run', async () => {
    const before = await pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND indexname = ANY($2::text[]) ORDER BY indexname`,
      [schema, [...EXPECTED_INDEXES]],
    );
    expect(before.rows.map((r) => r.indexname)).toEqual(
      [...EXPECTED_INDEXES].sort(),
    );

    const client = await pool.connect();
    try {
      for (const file of [
        '0061_performance_indexes.sql',
        '0066_dashboard_performance_indexes.sql',
      ]) {
        const sql = readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
        await runMigrationSql(client, sql, schema);
      }
    } finally {
      client.release();
    }

    const after = await pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND indexname = ANY($2::text[]) ORDER BY indexname`,
      [schema, [...EXPECTED_INDEXES]],
    );
    expect(after.rows.map((r) => r.indexname)).toEqual(
      [...EXPECTED_INDEXES].sort(),
    );
  });

  it('uses the new indexes in PG19 query plans when seqscan is disabled', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('search_path', $1, true)`, [
        schema,
      ]);
      await client.query('SET LOCAL enable_seqscan = off');

      const queries = [
        {
          sql: `EXPLAIN (FORMAT JSON) SELECT id FROM conversions WHERE user_id = '65a000000000000000000001' ORDER BY created_at DESC LIMIT 20`,
          expectedIndex: 'idx_conversions_user_created',
        },
        {
          sql: `EXPLAIN (FORMAT JSON) SELECT id FROM withdraws WHERE status = 'pending' ORDER BY created_at DESC LIMIT 20`,
          expectedIndex: 'idx_withdraws_status_created',
        },
        {
          sql: `EXPLAIN (FORMAT JSON) SELECT id FROM wallet_adjustments WHERE user_id = '65a000000000000000000001' ORDER BY created_at DESC LIMIT 20`,
          expectedIndex: 'idx_wallet_adjustments_user_created',
        },
        {
          sql: `EXPLAIN (FORMAT JSON) SELECT id FROM points WHERE user_id = '65a000000000000000000001' ORDER BY created_at DESC LIMIT 20`,
          expectedIndex: 'idx_points_user_created',
        },
        {
          sql: `EXPLAIN (FORMAT JSON) SELECT id FROM offers WHERE brand_id = '65a000000000000000000002' AND disabled = false`,
          expectedIndex: 'idx_offers_brand_disabled',
        },
        {
          sql: `EXPLAIN (FORMAT JSON) SELECT COUNT(*)::int FROM user_mycashbacks WHERE created_at IS NOT NULL AND created_at_kind IS DISTINCT FROM 'text' AND created_at >= '2026-11-01T00:00:00Z'::timestamptz AND created_at <= '2026-12-01T00:00:00Z'::timestamptz`,
          expectedIndex: 'idx_user_mycashbacks_created_at_kind',
        },
        {
          sql: `EXPLAIN (FORMAT JSON) SELECT COUNT(*)::int FROM users WHERE created_at IS NOT NULL AND created_at_kind IS DISTINCT FROM 'text' AND created_at >= '2026-11-01T00:00:00Z'::timestamptz`,
          expectedIndex: 'idx_users_created_at_kind',
        },
        {
          sql: `EXPLAIN (FORMAT JSON) SELECT id FROM conversions WHERE datetime_conversion IS NOT NULL AND datetime_conversion >= '2026-11-01T00:00:00Z'::timestamptz`,
          expectedIndex: 'idx_conversions_datetime_conversion',
        },
        {
          sql: `EXPLAIN (FORMAT JSON) SELECT id FROM deeplinks WHERE created_at IS NOT NULL AND created_at >= '2026-11-01T00:00:00Z'::timestamptz`,
          expectedIndex: 'idx_deeplinks_created_at',
        },
      ];

      for (const { sql, expectedIndex } of queries) {
        const res = await client.query<{ 'QUERY PLAN': unknown }>(sql);
        const planText = JSON.stringify(res.rows[0]?.['QUERY PLAN']);
        expect(planText).toContain(expectedIndex);
      }
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });
});
