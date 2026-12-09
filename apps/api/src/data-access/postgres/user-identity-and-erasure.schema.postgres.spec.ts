import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[user-identity-and-erasure schema] skipped: ${skipReason}`);
}

describeLive(
  '0045 user identity, claim OTP, task activity, export claim, and notification/push tables on PostgreSQL',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let pool: Pool;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('identityerasure0045');
      pool = server.newPool(2);
      await applyAllMigrations(pool, schema);
    });

    afterAll(async () => {
      await pool?.end();
      await server?.stop();
    });

    it('enforces partial uniqueness on user_identities and mycashback_claim_otps', async () => {
      await pool.query(
        `INSERT INTO "${schema}".user_identities (id, user_id, provider, external_user_id, released)
       VALUES
         ('64e000000000000000000001', '64e000000000000000000010', 'line', 'ext-1', true),
         ('64e000000000000000000002', '64e000000000000000000011', 'line', 'ext-1', false)`,
      );
      await expect(
        pool.query(
          `INSERT INTO "${schema}".user_identities (id, user_id, provider, external_user_id, released)
         VALUES ('64e000000000000000000003', '64e000000000000000000012', 'line', 'ext-1', false)`,
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_user_identity',
      });

      await pool.query(
        `INSERT INTO "${schema}".mycashback_claim_otps (id, user_id, channel, target, otp_hash, expires_at, attempts, verified, linked_mycashback_ids, conflicted_mycashback_ids)
       VALUES
         ('64e000000000000000000004', '64e000000000000000000010', 'email', 'a@b.co', 'consumed', now(), 1, false, ARRAY[]::text[], ARRAY[]::text[]),
         ('64e000000000000000000005', '64e000000000000000000011', 'email', 'a@b.co', 'hash1', now(), 0, false, ARRAY[]::text[], ARRAY[]::text[])`,
      );
      await expect(
        pool.query(
          `INSERT INTO "${schema}".mycashback_claim_otps (id, user_id, channel, target, otp_hash, expires_at, attempts, verified, linked_mycashback_ids, conflicted_mycashback_ids)
         VALUES ('64e000000000000000000006', '64e000000000000000000012', 'email', 'a@b.co', 'hash2', now(), 0, false, ARRAY[]::text[], ARRAY[]::text[])`,
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_live_mycashback_claim_contact',
      });
    });

    it('supports quest_task_activities, data_export_claims, and notification/push tables including America/New_York timestamps', async () => {
      const client = await pool.connect();
      try {
        await client.query(`SET TIME ZONE 'America/New_York'`);
        const stamp = '2026-12-07T14:15:16.789Z';
        await client.query(
          `INSERT INTO "${schema}".data_export_claims (id, claimed_at, token)
         VALUES ('pdpa:export:user1', $1::timestamptz, 'tok-1')`,
          [stamp],
        );
        const read = await client.query<{ ts: string }>(
          `SELECT to_char(claimed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ts
           FROM "${schema}".data_export_claims WHERE id = 'pdpa:export:user1'`,
        );
        expect(read.rows[0]?.ts).toBe(stamp);
      } finally {
        client.release();
      }

      await pool.query(
        `INSERT INTO "${schema}".quest_task_activities (id, quest_id, task_key, event_type, actor_key, actor_kind, day_bucket, dedupe_key, occurrences, last_occurred_at, occurred_at)
       VALUES ('64e000000000000000000020', '64e000000000000000000021', 't1', 'view', 'u1', 'user', '2026-12-07', 'k1', 1, now(), now())`,
      );

      await pool.query(
        `INSERT INTO "${schema}".notification_deliveries (id, user_id, event_key, channel, idempotency_key, status)
       VALUES
         ('64e000000000000000000030', '64e000000000000000000010', 'ev1', 'email', '', 'sent'),
         ('64e000000000000000000031', '64e000000000000000000010', 'ev2', 'email', '', 'sent')`,
      );
      await pool.query(
        `INSERT INTO "${schema}".push_devices (id, user_id, transport, token, platform, locale, last_seen_at)
       VALUES
         ('64e000000000000000000032', '64e000000000000000000010', 'expo', '', 'ios', 'en', now()),
         ('64e000000000000000000033', '64e000000000000000000010', 'expo', '', 'android', 'th', now())`,
      );
      await pool.query(
        `INSERT INTO "${schema}".notification_preferences (id, user_id, email_enabled, line_enabled, push_enabled)
       VALUES ('64e000000000000000000034', '64e000000000000000000010', true, false, true)`,
      );
      await pool.query(
        `INSERT INTO "${schema}".push_outbox (id, user_id, device_id, transport, idempotency_key, payload, locale, status, attempts, available_at)
       VALUES ('64e000000000000000000035', '64e000000000000000000010', '64e000000000000000000032', 'expo', 'push-1', '{"title":"hi"}'::jsonb, 'en', 'pending', 1, now())`,
      );
    });
  },
);
