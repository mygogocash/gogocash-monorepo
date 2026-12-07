import type { Pool } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { applyMigrationFile } from '../apply-migration';
import { PG_EXPIRY_RULES, type PgExpiryRule } from './expiry-sweep.rules';
import { PostgresExpirySweepService } from './postgres-expiry-sweep.service';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[postgres expiry sweep spec] skipped: ${skipReason}`);
}

const MIGRATIONS = [
  '0005_core_users.sql',
  '0012_partner_order_notices.sql',
  '0022_tracking_taps.sql',
  '0029_affiliate_mint_reservations.sql',
  '0038_gogosense.sql',
] as const;

const NOW = new Date('2026-12-07T12:00:00.000Z');
const BEFORE_NOW = new Date('2026-12-07T11:00:00.000Z');
const AFTER_NOW = new Date('2026-12-07T13:00:00.000Z');
const USER_ID = '65a100000000000000000001';

const hexId = (n: number): string =>
  `65a10000000000000000${String(n).padStart(4, '0')}`;

async function selectIds(
  pool: Pool,
  schema: string,
  table: string,
  orderBy = 'id',
): Promise<string[]> {
  const res = await pool.query<{ id: string }>(
    `SELECT id::text AS id FROM "${schema}"."${table}" ORDER BY ${orderBy}`,
  );
  return res.rows.map((r) => r.id);
}

describePostgres('PostgresExpirySweepService on PostgreSQL 19 (#6421)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let pool: Pool;
  const service = new PostgresExpirySweepService();

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('expirysweep');
    pool = server.newPool(4);
    for (const file of MIGRATIONS) {
      await applyMigrationFile(pool, file, schema);
    }
  });

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    await pool.query(
      `TRUNCATE
         "${schema}".partner_order_notices,
         "${schema}".tracking_taps,
         "${schema}".affiliate_mint_reservations,
         "${schema}".gogosense_detection_events,
         "${schema}".gogosense_activation_events,
         "${schema}".gogosense_screenshot_jobs
       RESTART IDENTITY`,
    );
  });

  it('sweeps only expired rows across all 6 TTL tables and retains durable/unexpired rows', async () => {
    const noticeCutoff = new Date(NOW.getTime() - 365 * 24 * 60 * 60 * 1000);
    const noticeExpiredEarlier = new Date(noticeCutoff.getTime() - 1000);
    const noticeKeepOneSecond = new Date(noticeCutoff.getTime() + 1000);

    // 1. partner_order_notices (365-day TTL on received_at)
    await pool.query(
      `INSERT INTO "${schema}".partner_order_notices (received_at, partner, outcome, reason)
       VALUES ($1::timestamptz, 'involve', 'recorded', 'expired_older'),
              ($2::timestamptz, 'involve', 'recorded', 'expired_exact'),
              ($3::timestamptz, 'involve', 'recorded', 'keep_fresh')`,
      [
        noticeExpiredEarlier.toISOString(),
        noticeCutoff.toISOString(),
        noticeKeepOneSecond.toISOString(),
      ],
    );

    // 2. tracking_taps (expires_at <= now, NULL retained)
    await pool.query(
      `INSERT INTO "${schema}".tracking_taps (id, expires_at)
       VALUES ($1, $4::timestamptz),
              ($2, $5::timestamptz),
              ($3, NULL)`,
      [
        hexId(1),
        hexId(2),
        hexId(3),
        BEFORE_NOW.toISOString(),
        AFTER_NOW.toISOString(),
      ],
    );

    // 3. affiliate_mint_reservations (only 4 safe statuses expire; provider_started/succeeded/null stay)
    await pool.query(
      `INSERT INTO "${schema}".affiliate_mint_reservations (id, status, expires_at)
       VALUES ('res-expired-reserved', 'reserved', $1::timestamptz),
              ('res-expired-committed', 'committed', $1::timestamptz),
              ('res-expired-pre-fail', 'pre_mint_failed', $1::timestamptz),
              ('res-expired-rejected', 'provider_rejected', $1::timestamptz),
              ('res-keep-started', 'provider_started', $1::timestamptz),
              ('res-keep-succeeded', 'provider_succeeded', $1::timestamptz),
              ('res-keep-null-status', NULL, $1::timestamptz),
              ('res-keep-future', 'reserved', $2::timestamptz),
              ('res-keep-null-exp', 'reserved', NULL)`,
      [BEFORE_NOW.toISOString(), AFTER_NOW.toISOString()],
    );

    // 4. gogosense_detection_events (expires_at <= now, NULL retained)
    await pool.query(
      `INSERT INTO "${schema}".gogosense_detection_events
         (id, user_id, detection_method, recommended_action, expires_at)
       VALUES ($1, $4, 'usage_stats', 'activate', $5::timestamptz),
              ($2, $4, 'usage_stats', 'activate', $6::timestamptz),
              ($3, $4, 'usage_stats', 'activate', NULL)`,
      [
        hexId(11),
        hexId(12),
        hexId(13),
        USER_ID,
        BEFORE_NOW.toISOString(),
        AFTER_NOW.toISOString(),
      ],
    );

    // 5. gogosense_activation_events (only source='shop_detail_manual' AND expires_at_kind='date' AND expires_at <= now)
    await pool.query(
      `INSERT INTO "${schema}".gogosense_activation_events
         (id, user_id, user_id_kind, source, expires_at_kind, expires_at, expires_at_text)
       VALUES ($1, $7, 'objectid', 'shop_detail_manual', 'date', $8::timestamptz, NULL),
              ($2, $7, 'objectid', 'shop_detail_manual', 'date', $9::timestamptz, NULL),
              ($3, $7, 'objectid', 'gototrack_detection', 'date', $8::timestamptz, NULL),
              ($4, $7, 'objectid', 'shop_detail_manual', 'text', NULL, 'not-a-date'),
              ($5, $7, 'objectid', 'shop_detail_manual', NULL, NULL, NULL),
              ($6, $7, 'objectid', NULL, 'date', $8::timestamptz, NULL)`,
      [
        hexId(21),
        hexId(22),
        hexId(23),
        hexId(24),
        hexId(25),
        hexId(26),
        USER_ID,
        BEFORE_NOW.toISOString(),
        AFTER_NOW.toISOString(),
      ],
    );

    // 6. gogosense_screenshot_jobs (expires_at <= now)
    await pool.query(
      `INSERT INTO "${schema}".gogosense_screenshot_jobs (id, user_id, expires_at)
       VALUES ($1, $3, $4::timestamptz),
              ($2, $3, $5::timestamptz)`,
      [
        hexId(31),
        hexId(32),
        USER_ID,
        BEFORE_NOW.toISOString(),
        AFTER_NOW.toISOString(),
      ],
    );

    const summary = await service.sweepAll(pool, NOW, { schema });

    expect(summary.failedRules).toBe(0);
    expect(summary.totalDeleted).toBe(10);
    expect(summary.results).toEqual([
      {
        key: 'partner_order_notices',
        table: 'partner_order_notices',
        deleted: 2,
        batches: 1,
        truncated: false,
      },
      {
        key: 'tracking_taps',
        table: 'tracking_taps',
        deleted: 1,
        batches: 1,
        truncated: false,
      },
      {
        key: 'affiliate_mint_reservations',
        table: 'affiliate_mint_reservations',
        deleted: 4,
        batches: 1,
        truncated: false,
      },
      {
        key: 'gogosense_detection_events',
        table: 'gogosense_detection_events',
        deleted: 1,
        batches: 1,
        truncated: false,
      },
      {
        key: 'gogosense_activation_events',
        table: 'gogosense_activation_events',
        deleted: 1,
        batches: 1,
        truncated: false,
      },
      {
        key: 'gogosense_screenshot_jobs',
        table: 'gogosense_screenshot_jobs',
        deleted: 1,
        batches: 1,
        truncated: false,
      },
    ]);

    expect(await selectIds(pool, schema, 'partner_order_notices')).toEqual([
      '3',
    ]);
    expect(await selectIds(pool, schema, 'tracking_taps')).toEqual([
      hexId(2),
      hexId(3),
    ]);
    expect(
      await selectIds(pool, schema, 'affiliate_mint_reservations'),
    ).toEqual([
      'res-keep-future',
      'res-keep-null-exp',
      'res-keep-null-status',
      'res-keep-started',
      'res-keep-succeeded',
    ]);
    expect(await selectIds(pool, schema, 'gogosense_detection_events')).toEqual(
      [hexId(12), hexId(13)],
    );
    expect(
      await selectIds(pool, schema, 'gogosense_activation_events'),
    ).toEqual([hexId(22), hexId(23), hexId(24), hexId(25), hexId(26)]);
    expect(await selectIds(pool, schema, 'gogosense_screenshot_jobs')).toEqual([
      hexId(32),
    ]);
  });

  it('bounds deletions per run with batchSize + maxBatchesPerTable and drains remainder cleanly', async () => {
    for (let i = 1; i <= 7; i += 1) {
      await pool.query(
        `INSERT INTO "${schema}".tracking_taps (id, expires_at) VALUES ($1, $2::timestamptz)`,
        [hexId(i), BEFORE_NOW.toISOString()],
      );
    }
    const trackingRule = PG_EXPIRY_RULES.find(
      (r) => r.key === 'tracking_taps',
    )!;

    const first = await service.sweepRule(pool, trackingRule, NOW, {
      schema,
      batchSize: 3,
      maxBatchesPerTable: 2,
    });
    expect(first).toEqual({
      key: 'tracking_taps',
      table: 'tracking_taps',
      deleted: 6,
      batches: 2,
      truncated: true,
    });
    expect(await selectIds(pool, schema, 'tracking_taps')).toHaveLength(1);

    const second = await service.sweepRule(pool, trackingRule, NOW, {
      schema,
      batchSize: 3,
      maxBatchesPerTable: 2,
    });
    expect(second).toEqual({
      key: 'tracking_taps',
      table: 'tracking_taps',
      deleted: 1,
      batches: 1,
      truncated: false,
    });
    expect(await selectIds(pool, schema, 'tracking_taps')).toEqual([]);
  });

  it('isolates a failing table rule against real PostgreSQL and sweeps valid rules', async () => {
    await pool.query(
      `INSERT INTO "${schema}".tracking_taps (id, expires_at) VALUES ($1, $2::timestamptz)`,
      [hexId(40), BEFORE_NOW.toISOString()],
    );

    const missingRule: PgExpiryRule = {
      key: 'nonexistent_table',
      table: 'nonexistent_table',
      column: 'expires_at',
      retentionSeconds: 0,
      replacesMongoTtl: 'none',
    };
    const trackingRule = PG_EXPIRY_RULES.find(
      (r) => r.key === 'tracking_taps',
    )!;

    const summary = await service.sweepAll(pool, NOW, {
      schema,
      rules: [missingRule, trackingRule],
    });

    expect(summary.failedRules).toBe(1);
    expect(summary.totalDeleted).toBe(1);
    expect(summary.results[0]).toMatchObject({
      key: 'nonexistent_table',
      table: 'nonexistent_table',
      deleted: 0,
      batches: 0,
      truncated: false,
      error: expect.any(String),
    });
    expect(summary.results[1]).toEqual({
      key: 'tracking_taps',
      table: 'tracking_taps',
      deleted: 1,
      batches: 1,
      truncated: false,
    });
    expect(await selectIds(pool, schema, 'tracking_taps')).toEqual([]);
  });
});
