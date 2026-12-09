import type { Pool, PoolClient } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { applyAllMigrations } from './money-core.testing';

/**
 * Schema contract tests for Batch 5 DDL migration (`0060_final_compat_markers.sql`).
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[ddl-batch5 schema] skipped: ${skipReason}`);
}

const oid = (n: number) =>
  `65e00000000000000000${n.toString(16).padStart(4, '0')}`;

describeLive(
  'DDL Batch 5: 0060 compatibility markers and nullable relaxations on PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let client: PoolClient;
    let schema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('batch5ddl');
      pool = server.newPool(1);
      await applyAllMigrations(pool, schema);
      client = await pool.connect();
      await client.query(`SELECT set_config('search_path', $1, false)`, [
        schema,
      ]);
      await client.query(
        `SELECT set_config('TimeZone', 'America/New_York', false)`,
      );
    });

    afterAll(async () => {
      client?.release();
      await pool?.end().catch(() => undefined);
      await server?.stop();
    });

    it('unblocks ops_alert_deliveries and notification_deliveries for ResendWebhookPort', async () => {
      await client.query(
        `TRUNCATE ops_alert_deliveries, notification_deliveries CASCADE`,
      );

      const protoExtra = '{"__proto__":{"kept":true},"tag":"ops"}';
      await client.query(
        `INSERT INTO ops_alert_deliveries (
           event_key, channel, idempotency_key, provider_message_id,
           object_id_hex, stored_absent_keys, stored_null_keys, extra,
           created_at, updated_at
         ) VALUES ($1, 'email', 'withdrawal.paid:email:1', 'em-ops-null-1', $2, ARRAY['recipient','status'], ARRAY['provider_outcome'], $3::jsonb, $4::timestamptz, $4::timestamptz)`,
        ['withdrawal.paid', oid(1), protoExtra, '2026-11-07T01:00:00.000Z'],
      );

      const res = await client.query<{
        status: string | null;
        recipient: string | null;
        object_id_hex: string;
        stored_absent_keys: string[];
        extra_text: string;
      }>(
        `SELECT status, recipient, object_id_hex, stored_absent_keys, extra::text AS extra_text
         FROM ops_alert_deliveries WHERE object_id_hex = $1`,
        [oid(1)],
      );
      expect(res.rows).toEqual([
        {
          status: null,
          recipient: null,
          object_id_hex: oid(1),
          stored_absent_keys: ['recipient', 'status'],
          extra_text: expect.stringContaining('"__proto__"'),
        },
      ]);

      await expect(
        client.query(
          `INSERT INTO ops_alert_deliveries (event_key, channel, status, created_at, updated_at)
           VALUES ('ev', 'email', 'bogus', now(), now())`,
        ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'ops_alert_deliveries_status_known',
      });

      await expect(
        client.query(
          `INSERT INTO ops_alert_deliveries (event_key, recipient, channel, created_at, updated_at)
           VALUES ('ev', '', 'email', now(), now())`,
        ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'ops_alert_deliveries_recipient_present',
      });

      await expect(
        client.query(
          `INSERT INTO ops_alert_deliveries (event_key, channel, object_id_hex, created_at, updated_at)
           VALUES ('ev', 'email', 'not-hex', now(), now())`,
        ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'ops_alert_deliveries_object_id_hex',
      });

      await client.query(
        `INSERT INTO notification_deliveries (id, channel, provider_message_id, stored_absent_keys, stored_null_keys, extra)
         VALUES ($1, 'email', 'em-notif-1', ARRAY['status'], ARRAY['vars'], $2::jsonb)`,
        [oid(2), '{"__proto__":{"kept":true}}'],
      );
      await expect(
        client.query(
          `INSERT INTO notification_deliveries (id, channel, extra)
           VALUES ($1, 'email', '[]'::jsonb)`,
          [oid(3)],
        ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'notification_deliveries_extra_object',
      });

      const idxRes = await client.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes
         WHERE schemaname = $1 AND tablename = 'ops_alert_deliveries'
           AND indexname = 'ops_alert_deliveries_provider_message_id_idx'`,
        [schema],
      );
      expect(idxRes.rows).toHaveLength(1);
    });

    it('unblocks terms_acceptances, terms_decisions, points, user_mycashbacks, and gogosense_user_settings for PdpaGatherPort', async () => {
      await client.query(
        `TRUNCATE terms_acceptances, terms_decisions, points, user_mycashbacks, gogosense_user_settings CASCADE`,
      );

      const member = oid(10);
      await client.query(
        `INSERT INTO terms_acceptances (id, user_id, user_id_kind, stored_absent_keys, stored_null_keys, extra)
         VALUES ($1, $2, 'objectid', ARRAY['version','content_sha256','accepted_at','source'], ARRAY[]::text[], $3::jsonb),
                ($4, $2, 'string', ARRAY['version','content_sha256','accepted_at','source'], NULL, '{"label":"str"}'::jsonb)`,
        [oid(11), member, '{"__proto__":{"kept":true},"label":"oid"}', oid(12)],
      );

      await client.query(
        `INSERT INTO terms_decisions (id, user_id, user_id_kind, stored_absent_keys, stored_null_keys, extra)
         VALUES ($1, $2, 'objectid', ARRAY['version','content_sha256','decision','decided_at','source'], ARRAY[]::text[], $3::jsonb),
                ($4, $2, 'string', ARRAY['version','content_sha256','decision','decided_at','source'], NULL, '{"label":"str"}'::jsonb)`,
        [oid(13), member, '{"__proto__":{"kept":true},"label":"oid"}', oid(14)],
      );

      await expect(
        client.query(
          `INSERT INTO terms_acceptances (id, user_id, user_id_kind) VALUES ($1, $2, 'number')`,
          [oid(15), member],
        ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'terms_acceptances_user_id_kind_check',
      });

      await expect(
        client.query(
          `INSERT INTO terms_decisions (id, user_id, decision) VALUES ($1, $2, 'later')`,
          [oid(16), member],
        ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'terms_decisions_decision_check',
      });

      await client.query(
        `INSERT INTO points (id, user_id, user_id_kind, point, type, action, stored_absent_keys, extra)
         VALUES ($1, $2, 'objectid', 0, 'pdpa', 'pdpa', ARRAY['point','type','action'], '{"label":"pt"}'::jsonb)`,
        [oid(20), member],
      );

      await client.query(
        `INSERT INTO user_mycashbacks (id, balance_stored, banned_stored, stored_absent_keys, extra)
         VALUES ($1, false, false, ARRAY['buyerId'], '{"label":"mcb"}'::jsonb)`,
        [oid(21)],
      );

      await client.query(
        `INSERT INTO gogosense_user_settings (
           id, user_id, user_id_kind,
           enabled_present, usage_stats_enabled_present,
           notification_listener_enabled_present, screenshot_recovery_enabled_present,
           background_prompts_enabled_present, stored_absent_keys, extra
         ) VALUES ($1, $2, 'string', false, false, false, false, false, ARRAY['enabled'], '{"label":"gs"}'::jsonb)`,
        [oid(22), member],
      );

      const gs = await client.query<{ stored_absent_keys: string[] }>(
        `SELECT stored_absent_keys FROM gogosense_user_settings WHERE id = $1`,
        [oid(22)],
      );
      expect(gs.rows).toEqual([{ stored_absent_keys: ['enabled'] }]);

      await client.query(`TRUNCATE missingorders CASCADE`);
      await client.query(
        `INSERT INTO missingorders (id, id_kind, stored_absent_keys, stored_null_keys)
         VALUES ('mo-absent-1', 'string', ARRAY['offer_id'], ARRAY[]::text[]),
                ('mo-null-1', 'string', ARRAY[]::text[], ARRAY['offer_id'])`,
      );
      const mo = await client.query<{
        id: string;
        stored_absent_keys: string[];
        stored_null_keys: string[];
      }>(
        `SELECT id, stored_absent_keys, stored_null_keys FROM missingorders ORDER BY id ASC`,
      );
      expect(mo.rows).toEqual([
        {
          id: 'mo-absent-1',
          stored_absent_keys: ['offer_id'],
          stored_null_keys: [],
        },
        {
          id: 'mo-null-1',
          stored_absent_keys: [],
          stored_null_keys: ['offer_id'],
        },
      ]);

      await client.query(`TRUNCATE quest_conversion_score_states CASCADE`);
      await client.query(
        `INSERT INTO quest_conversion_score_states (
           id, quest_id, conversion_id, user_id, projection_version, status,
           score_active_kind, score_active_raw,
           source_payload_hash_kind, source_payload_hash_raw,
           stored_absent_keys, stored_null_keys, extra
         ) VALUES (
           $1, $2, $3, $4, 2, 'pending',
           'string', '"true"'::jsonb,
           'number', '7'::jsonb,
           ARRAY['status'], ARRAY[]::text[], '{"label":"score"}'::jsonb
         )`,
        [oid(30), oid(31), oid(32), oid(33)],
      );
      await expect(
        client.query(
          `INSERT INTO quest_conversion_score_states (id, quest_id, conversion_id, status, extra)
           VALUES ($1, $2, $3, 'pending', '[]'::jsonb)`,
          [oid(34), oid(31), oid(35)],
        ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'quest_score_states_extra_object',
      });
    });
  },
);
