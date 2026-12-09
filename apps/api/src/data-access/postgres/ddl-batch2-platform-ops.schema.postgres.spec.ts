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
  console.warn(`[ddl-batch2-platform-ops schema] skipped: ${skipReason}`);
}

const TABLES = [
  'analytics_outbox',
  'posthog_person_deletions',
  'resend_webhook_events',
  'fx_rate_snapshots',
  'fx_source_health',
  'media_original_archive',
  'scheduler_locks',
  'market_availability',
  'member_sign_in_events',
  'auth_provider_availability',
  'saved_items',
  'rewarded_ad_permits',
  'play_integrity_challenges',
  'play_integrity_verdicts',
  'problem_report_records',
  'problem_report_settings',
  'legacy_reward_manifests',
  'legacy_reward_resolution_commands',
  'tracking_tap_drop_counts',
] as const;

const oid = (n: number) =>
  `65e00000000000000000${n.toString(16).padStart(4, '0')}`;
const UTC_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

describeLive(
  'DDL Batch 2: platform, ops, config & compliance tables on PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let client: PoolClient;
    let schema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool(2);
      schema = await server.createSchema('ddlops');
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

    it('creates all 19 platform/ops/config tables', async () => {
      const { rows } = await client.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables
        WHERE schemaname = $1 AND tablename = ANY($2::text[])
        ORDER BY tablename`,
        [schema, [...TABLES]],
      );
      expect(rows.map((r) => r.tablename)).toEqual([...TABLES].sort());
    });

    it('supports string business-key _ids and NULLS NOT DISTINCT auth_provider_availability', async () => {
      const ts = '2026-12-04T07:08:09.123Z';
      await client.query(
        `INSERT INTO fx_rate_snapshots (id, rates, fetched_at, source, bot_day, bot_day_is_null)
       VALUES ('USD', '{"THB":34.5}'::jsonb, $1::timestamptz, 'bot', null, true)`,
        [ts],
      );
      await client.query(
        `INSERT INTO fx_source_health (id, failing_since, last_failed_at, refused_pairs)
       VALUES ('fallback-fx-refused:VND', $1::timestamptz, $1::timestamptz, ARRAY['USD:VND'])`,
        [ts],
      );
      await client.query(
        `INSERT INTO scheduler_locks (id, owner_token, counter, expires_at, incarnation)
       VALUES ('legacy-scheduler:v1', 'owner-a', 1, $1::timestamptz, 'inc-1')`,
        [ts],
      );
      await client.query(
        `INSERT INTO problem_report_settings (id, email, updated_by)
       VALUES ('singleton', 'ops@example.invalid', 'admin-1')`,
      );
      await client.query(
        `INSERT INTO tracking_tap_drop_counts (id, count, updated_at)
       VALUES ('2026-12-04', 7, $1::timestamptz)`,
        [ts],
      );

      await client.query(
        `INSERT INTO auth_provider_availability (id, platform, provider, market, enabled, updated_at, updated_by)
       VALUES ($1, 'ios', 'line', null, true, $2::timestamptz, 'admin-1')`,
        [oid(1), ts],
      );
      await expect(
        client.query(
          `INSERT INTO auth_provider_availability (id, platform, provider, market, enabled, updated_at, updated_by)
         VALUES ($1, 'ios', 'line', null, false, $2::timestamptz, 'admin-1')`,
          [oid(2), ts],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_platform_provider_market',
      });

      for (const tz of SESSION_TIME_ZONES) {
        await client.query(`SET TIME ZONE '${tz}'`);
        const res = await client.query<{ fetched_utc: string }>(
          `SELECT to_char(fetched_at AT TIME ZONE 'UTC', '${UTC_FMT}') AS fetched_utc
           FROM fx_rate_snapshots WHERE id = 'USD'`,
        );
        expect(res.rows[0].fetched_utc).toBe(ts);
      }
    });

    it('enforces rewarded_ad_permits partial unique fences and saved_items / play_integrity checks', async () => {
      const userId = oid(10);
      const ts = '2026-12-04T08:00:00.000Z';

      await client.query(
        `INSERT INTO rewarded_ad_permits
         (id, permit_id, user_id, placement_id, status, day_key, expires_at, reward_points)
       VALUES ($1, 'p-1', $2, 'daily_bonus', 'issued', '2026-12-04', $3::timestamptz, '10.5')`,
        [oid(11), userId, ts],
      );
      await expect(
        client.query(
          `INSERT INTO rewarded_ad_permits
           (id, permit_id, user_id, placement_id, status, day_key, expires_at)
         VALUES ($1, 'p-2', $2, 'daily_bonus', 'issued', '2026-12-04', $3::timestamptz)`,
          [oid(12), userId, ts],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_rewarded_ad_issued_permit_per_user',
      });

      await client.query(
        `INSERT INTO saved_items (id, user_id, kind, ref) VALUES ($1, $2, 'shop', '2422275')`,
        [oid(13), userId],
      );
      await expect(
        client.query(
          `INSERT INTO saved_items (id, user_id, kind, ref) VALUES ($1, $2, 'shop', '2422275')`,
          [oid(14), userId],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_saved_item_user_kind_ref_v1',
      });

      await client.query(
        `INSERT INTO play_integrity_challenges (id, nonce_hash, user_id, action, status, expires_at)
       VALUES ($1, 'nh-1', $2, 'withdraw.bank_transfer', 'issued', $3::timestamptz)`,
        [oid(15), userId, ts],
      );
      await expect(
        client.query(
          `INSERT INTO play_integrity_challenges (id, nonce_hash, user_id, action, status, expires_at)
         VALUES ($1, 'nh-1', $2, 'withdraw.bank_transfer', 'issued', $3::timestamptz)`,
          [oid(16), userId, ts],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_play_integrity_challenge_nonce_hash',
      });
    });
  },
);
