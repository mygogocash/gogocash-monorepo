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
  console.warn(`[ddl-batch2-notification schema] skipped: ${skipReason}`);
}

const TABLES = [
  'expo_push_receipts',
  'notification_skip_counts',
  'campaign_inbox_cursors',
  'campaign_inbox_items',
  'campaign_outbox',
  'campaign_recipients',
] as const;

const oid = (n: number) =>
  `65a00000000000000000${n.toString(16).padStart(4, '0')}`;
const UTC_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

describeLive(
  'DDL Batch 2: notification & campaign tables on PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let client: PoolClient;
    let schema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool(2);
      schema = await server.createSchema('ddlnotif');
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

    it('creates all 6 notification & campaign tables with expected unique indexes', async () => {
      const { rows } = await client.query<{ table_name: string }>(
        `SELECT tablename AS table_name
         FROM pg_tables
        WHERE schemaname = $1 AND tablename = ANY($2::text[])
        ORDER BY tablename`,
        [schema, [...TABLES]],
      );
      expect(rows.map((r) => r.table_name)).toEqual([...TABLES].sort());

      const idxRes = await client.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND tablename = ANY($2::text[])`,
        [schema, [...TABLES]],
      );
      const names = new Set(idxRes.rows.map((r) => r.indexname));
      expect(names.has('uniq_expo_push_receipt_id')).toBe(true);
      expect(names.has('notification_skip_count_unique_v1')).toBe(true);
      expect(names.has('uniq_campaign_inbox_cursor_user')).toBe(true);
      expect(names.has('uniq_campaign_inbox_item')).toBe(true);
      expect(names.has('uniq_campaign_outbox_idempotency_key')).toBe(true);
      expect(names.has('uniq_campaign_recipient')).toBe(true);
    });

    it('enforces ObjectId, status, and unique fences on expo_push_receipts and notification_skip_counts', async () => {
      await expect(
        client.query(
          `INSERT INTO expo_push_receipts (id, receipt_id, device_id, status, attempts, available_at)
         VALUES ($1, $2, $3, 'pending', 0, $4::timestamptz)`,
          [oid(1), 'rcpt-1', oid(10), '2026-12-01T00:00:00.000Z'],
        ),
      ).resolves.toBeDefined();

      await expect(
        client.query(
          `INSERT INTO expo_push_receipts (id, receipt_id, device_id, status, attempts, available_at)
         VALUES ($1, $2, $3, 'pending', 0, $4::timestamptz)`,
          [oid(2), 'rcpt-1', oid(10), '2026-12-01T00:00:00.000Z'],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_expo_push_receipt_id',
      });

      await expect(
        client.query(
          `INSERT INTO expo_push_receipts (id, receipt_id, device_id, status, attempts, available_at)
         VALUES ($1, $2, $3, 'bogus', 0, $4::timestamptz)`,
          [oid(3), 'rcpt-2', oid(10), '2026-12-01T00:00:00.000Z'],
        ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'expo_push_receipts_status_check',
      });

      await client.query(
        `INSERT INTO notification_skip_counts (id, day, event_key, channel, reason, count)
       VALUES ($1, '2026-12-01', 'withdraw_paid', 'email', 'opted_out', 3)`,
        [oid(4)],
      );
      await expect(
        client.query(
          `INSERT INTO notification_skip_counts (id, day, event_key, channel, reason, count)
         VALUES ($1, '2026-12-01', 'withdraw_paid', 'email', 'opted_out', 1)`,
          [oid(5)],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'notification_skip_count_unique_v1',
      });
    });

    it('enforces campaign_outbox, campaign_recipients, campaign_inbox_items, and UTC timestamps across timezones', async () => {
      const campId = oid(20);
      const userId = oid(21);
      const instant = '2026-11-29T18:15:30.123Z';

      await client.query(
        `INSERT INTO campaign_outbox
         (id, campaign_id, send_token, batch_number, idempotency_key, status, attempts, available_at, dispatched)
       VALUES ($1, $2, 'tok-1', 1, 'k-1', 'retryable', 0, $3::timestamptz, 0)`,
        [oid(30), campId, instant],
      );
      await expect(
        client.query(
          `INSERT INTO campaign_outbox
           (id, campaign_id, send_token, batch_number, idempotency_key, status, attempts, available_at)
         VALUES ($1, $2, 'tok-1', 1, 'k-1', 'retryable', 0, $3::timestamptz)`,
          [oid(31), campId, instant],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_campaign_outbox_idempotency_key',
      });

      await client.query(
        `INSERT INTO campaign_recipients (id, campaign_id, user_id, send_token, claimed_at, dispatch_status)
       VALUES ($1, $2, $3, 'tok-1', $4::timestamptz, 'in_app')`,
        [oid(32), campId, userId, instant],
      );
      await expect(
        client.query(
          `INSERT INTO campaign_recipients (id, campaign_id, user_id, send_token, claimed_at)
         VALUES ($1, $2, $3, 'tok-2', $4::timestamptz)`,
          [oid(33), campId, userId, instant],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_campaign_recipient',
      });

      await client.query(
        `INSERT INTO campaign_inbox_items (id, user_id, campaign_id, created_at)
       VALUES ($1, $2, $3, $4::timestamptz)`,
        [oid(34), userId, campId, instant],
      );
      await client.query(
        `INSERT INTO campaign_inbox_cursors (id, user_id, read_through_at)
       VALUES ($1, $2, $3::timestamptz)`,
        [oid(35), userId, instant],
      );

      for (const tz of SESSION_TIME_ZONES) {
        await client.query(`SET TIME ZONE '${tz}'`);
        const res = await client.query<{ at_utc: string }>(
          `SELECT to_char(read_through_at AT TIME ZONE 'UTC', '${UTC_FMT}') AS at_utc
           FROM campaign_inbox_cursors WHERE user_id = $1`,
          [userId],
        );
        expect(res.rows[0].at_utc).toBe(instant);
      }
    });
  },
);
