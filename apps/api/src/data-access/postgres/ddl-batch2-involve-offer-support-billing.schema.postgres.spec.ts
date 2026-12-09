import type { Pool, PoolClient } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { SESSION_TIME_ZONES } from 'src/test-support/session-time-zone';

import { applyAllMigrations } from './money-core.testing';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[ddl-batch2-involve-offer-support-billing schema] skipped: ${skipReason}`,
  );
}

const TABLES = [
  'rejection_reason_note_maps',
  'unmapped_rejection_notes',
  'involve_tracking_liveness_runs',
  'favorite_offers',
  'search_boost_rules',
  'coupon_activities',
  'support_member_notes',
  'support_saved_replies',
  'revenuecat_webhook_inbox',
] as const;

const oid = (n: number) =>
  `65d00000000000000000${n.toString(16).padStart(4, '0')}`;
const UTC_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

describeLive(
  'DDL Batch 2: involve, offer extras, support extras, & billing inbox on PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let client: PoolClient;
    let schema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool(2);
      schema = await server.createSchema('ddliosb');
      await applyAllMigrations(pool, schema);
    });

    beforeEach(async () => {
      client = await pool.connect();
      await client.query(`SELECT set_config('search_path', $1, false)`, [
        schema,
      ]);
      await client.query(`TRUNCATE ${TABLES.join(', ')}`);
    });

    afterEach(() => client?.release(true));
    afterAll(async () => server?.stop());

    it('creates all 9 tables plus gogopass_benefit_redemptions.gogopass_monthly_benefit_usage index', async () => {
      const { rows } = await client.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables
          WHERE schemaname = $1 AND tablename = ANY($2::text[])
          ORDER BY tablename`,
        [schema, [...TABLES]],
      );
      expect(rows.map((r) => r.tablename)).toEqual([...TABLES].sort());

      const usageIdx = await client.query<{
        indexname: string;
        indexdef: string;
      }>(
        `SELECT indexname, indexdef FROM pg_indexes
          WHERE schemaname = $1
            AND tablename = 'gogopass_benefit_redemptions'
            AND indexname = 'gogopass_monthly_benefit_usage'`,
        [schema],
      );
      expect(usageIdx.rows).toHaveLength(1);
      expect(usageIdx.rows[0].indexdef).toContain(
        '(user_id, benefit_key, period_start)',
      );
    });

    it('enforces revenuecat_webhook_inbox validation CHECKs, partial inflight lock, and UTC timestamps', async () => {
      const sha = 'a'.repeat(64);
      const leaseId = '6404abcd-0000-4000-8000-000000000001';
      const ts = '2026-12-03T10:20:30.456Z';

      await client.query(
        `INSERT INTO revenuecat_webhook_inbox
           (id, event_id, event_type, body_sha256, status, processing_lease_id, processing_started_at)
         VALUES ($1, 'rc-ev-1', 'INITIAL_PURCHASE', $2, 'processing', $3, $4::timestamptz)`,
        [oid(1), sha, leaseId, ts],
      );

      await expect(
        client.query(
          `INSERT INTO revenuecat_webhook_inbox
             (id, event_id, event_type, body_sha256, status)
           VALUES ($1, 'rc-ev-1', 'RENEWAL', $2, 'received')`,
          [oid(2), sha],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_revenuecat_webhook_event_id',
      });

      await expect(
        client.query(
          `INSERT INTO revenuecat_webhook_inbox
             (id, event_id, event_type, body_sha256, status)
           VALUES ($1, 'rc-ev-bad-sha', 'RENEWAL', 'not-a-sha', 'received')`,
          [oid(3)],
        ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'revenuecat_webhook_inbox_body_sha256_shape',
      });

      await expect(
        client.query(
          `INSERT INTO revenuecat_webhook_inbox
             (id, event_id, event_type, body_sha256, status, processing_lease_id)
           VALUES ($1, 'rc-ev-bad-uuid', 'RENEWAL', $2, 'processing', 'bad-uuid')`,
          [oid(4), sha],
        ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'revenuecat_webhook_inbox_lease_uuid',
      });

      await client.query(
        `INSERT INTO involve_tracking_liveness_runs
           (id, kind, status, total, completed, counts, actor_type, actor_id, actor_label, country_set)
         VALUES ($1, 'catalog_probe', 'running', 10, 2, '{}'::jsonb, 'system', 'cron', 'cron', '"all"'::jsonb)`,
        [oid(5)],
      );
      await expect(
        client.query(
          `INSERT INTO involve_tracking_liveness_runs
             (id, kind, status, total, completed, counts, actor_type, actor_id, actor_label, country_set)
           VALUES ($1, 'catalog_probe', 'queued', 0, 0, '{}'::jsonb, 'system', 'cron', 'cron', '"all"'::jsonb)`,
          [oid(6)],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'involve_tracking_liveness_kind_inflight_unique',
      });

      for (const tz of SESSION_TIME_ZONES) {
        await client.query(`SET TIME ZONE '${tz}'`);
        const res = await client.query<{ started_utc: string }>(
          `SELECT to_char(processing_started_at AT TIME ZONE 'UTC', '${UTC_FMT}') AS started_utc
             FROM revenuecat_webhook_inbox WHERE id = $1`,
          [oid(1)],
        );
        expect(res.rows[0].started_utc).toBe(ts);
      }
    });
  },
);
