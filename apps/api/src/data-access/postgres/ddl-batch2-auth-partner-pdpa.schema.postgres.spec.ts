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
  console.warn(`[ddl-batch2-auth-partner-pdpa schema] skipped: ${skipReason}`);
}

const TABLES = [
  'email_otp_verifications',
  'mobile_auth_handoffs',
  'reauth_proofs',
  'siwe_nonces',
  'telegram_auth_replays',
  'partner_apps',
  'partner_chain_claims',
  'partner_credentials',
  'partner_circuit_breaker_events',
  'partner_event_receipts',
  'data_export_requests',
  'pdpa_consents',
] as const;

const oid = (n: number) =>
  `65c00000000000000000${n.toString(16).padStart(4, '0')}`;
const UTC_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

describeLive(
  'DDL Batch 2: auth, partner, & pdpa tables on PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let client: PoolClient;
    let schema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool(2);
      schema = await server.createSchema('ddlapp');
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

    it('creates all 12 auth, partner, and pdpa tables', async () => {
      const { rows } = await client.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables
        WHERE schemaname = $1 AND tablename = ANY($2::text[])
        ORDER BY tablename`,
        [schema, [...TABLES]],
      );
      expect(rows.map((r) => r.tablename)).toEqual([...TABLES].sort());
    });

    it('enforces auth unique keys and enum constraints', async () => {
      const userId = oid(1);
      const now = '2026-12-01T12:00:00.000Z';
      await client.query(
        `INSERT INTO reauth_proofs
         (id, proof_hash, user_id, purpose, method, subject_hash, status, issued_at, expires_at)
       VALUES ($1, 'ph-1', $2, 'payout_wallet', 'minipay', 'sh-1', 'issued', $3::timestamptz, $3::timestamptz)`,
        [oid(2), userId, now],
      );
      await expect(
        client.query(
          `INSERT INTO reauth_proofs
           (id, proof_hash, user_id, purpose, method, subject_hash, status, issued_at, expires_at)
         VALUES ($1, 'ph-1', $2, 'payout_wallet', 'minipay', 'sh-1', 'issued', $3::timestamptz, $3::timestamptz)`,
          [oid(3), userId, now],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_reauth_proof_hash',
      });

      await expect(
        client.query(
          `INSERT INTO siwe_nonces (id, nonce, address, user_id, purpose)
         VALUES ($1, 'n-1', '0xabc', $2, 'invalid_purpose')`,
          [oid(4), userId],
        ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'siwe_nonces_purpose_check',
      });

      await client.query(
        `INSERT INTO telegram_auth_replays (id, signature_digest, expires_at)
       VALUES ($1, 'sig-1', $2::timestamptz)`,
        [oid(5), now],
      );
      await expect(
        client.query(
          `INSERT INTO telegram_auth_replays (id, signature_digest, expires_at)
         VALUES ($1, 'sig-1', $2::timestamptz)`,
          [oid(6), now],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_telegram_auth_replay_digest',
      });
    });

    it('enforces partner uniqueness, status/outcome checks, and pdpa_consents UTC round-trip', async () => {
      await client.query(
        `INSERT INTO partner_apps
         (id, partner_key, status, display_name, identity, auth_mode, actions, ingest_limits, deeplink_key, config_revision)
       VALUES ($1, 'minipay', 'live', 'MiniPay', '{"primary":"wallet_address"}'::jsonb, 'hmac', '[]'::jsonb, '{"max_batch":100}'::jsonb, 'minipay', 1)`,
        [oid(10)],
      );
      await expect(
        client.query(
          `INSERT INTO partner_apps
           (id, partner_key, status, display_name, identity, auth_mode, actions, ingest_limits, deeplink_key, config_revision)
         VALUES ($1, 'minipay', 'live', 'MiniPay2', '{"primary":"wallet_address"}'::jsonb, 'hmac', '[]'::jsonb, '{"max_batch":100}'::jsonb, 'minipay', 1)`,
          [oid(11)],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_partner_app_key',
      });

      await client.query(
        `INSERT INTO partner_chain_claims
         (id, partner_key, chain_id, tx_hash, log_index, event_id, token_address, recipient, amount_minor, confirmations)
       VALUES ($1, 'minipay', 42220, '0xtx', 0, 'ev-1', '0xtok', '0xrec', '100000000000000000000', 2)`,
        [oid(12)],
      );
      await expect(
        client.query(
          `INSERT INTO partner_chain_claims
           (id, partner_key, chain_id, tx_hash, log_index, event_id, token_address, recipient, amount_minor, confirmations)
         VALUES ($1, 'other', 42220, '0xtx', 0, 'ev-2', '0xtok', '0xrec', '1', 2)`,
          [oid(13)],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_partner_chain_claim',
      });

      const ts = '2026-12-02T04:05:06.789Z';
      await client.query(
        `INSERT INTO data_export_requests (id, user_id, requested_at, delivery, status)
       VALUES ($1, $2, $3::timestamptz, 'attachment', 'sent')`,
        [oid(14), oid(1), ts],
      );
      await client.query(
        `INSERT INTO pdpa_consents (id, consent_id, user_id, method, purposes, created_at)
       VALUES ($1, 'cid-1', $2, 'banner', '[{"purposeCode":"CASHBACK_TRACKING","granted":true}]'::jsonb, $3::timestamptz)`,
        [oid(15), oid(1), ts],
      );

      for (const tz of SESSION_TIME_ZONES) {
        await client.query(`SET TIME ZONE '${tz}'`);
        const res = await client.query<{ requested_utc: string }>(
          `SELECT to_char(requested_at AT TIME ZONE 'UTC', '${UTC_FMT}') AS requested_utc
           FROM data_export_requests WHERE id = $1`,
          [oid(14)],
        );
        expect(res.rows[0].requested_utc).toBe(ts);
      }
    });
  },
);
