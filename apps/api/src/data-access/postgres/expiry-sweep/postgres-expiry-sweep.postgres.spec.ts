import type { Pool } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { applyAllMigrations } from '../money-core.testing';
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
    await applyAllMigrations(pool, schema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    const tablesSql = PG_EXPIRY_RULES.map(
      (r) => `"${schema}"."${r.table}"`,
    ).join(', ');
    await pool.query(`TRUNCATE ${tablesSql} RESTART IDENTITY`);
  });

  it('sweeps only expired rows across every TTL table and retains durable/unexpired rows', async () => {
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

    // 7. admin_activity_events (read rows with expire_at <= now deleted; NULL mutation rows & future rows kept)
    await pool.query(
      `INSERT INTO "${schema}".admin_activity_events
         (id, occurred_at, actor_type, action, entity_type, summary, expire_at)
       VALUES ($1, $4::timestamptz, 'admin', 'read', 'user', 'expired read', $4::timestamptz),
              ($2, $4::timestamptz, 'admin', 'read', 'user', 'future read', $5::timestamptz),
              ($3, $4::timestamptz, 'admin', 'write', 'user', 'mutation kept', NULL)`,
      [
        hexId(41),
        hexId(42),
        hexId(43),
        BEFORE_NOW.toISOString(),
        AFTER_NOW.toISOString(),
      ],
    );

    // 8. admin_money_operation_previews
    await pool.query(
      `INSERT INTO "${schema}".admin_money_operation_previews
         (id, token, kind, actor_id, params_key, state_hash, summary, expires_at)
       VALUES ($1, 'tok-1', 'held_conversion', 'actor-1', 'p-1', 'h-1', '{}'::jsonb, $3::timestamptz),
              ($2, 'tok-2', 'held_conversion', 'actor-1', 'p-2', 'h-2', '{}'::jsonb, $4::timestamptz)`,
      [hexId(51), hexId(52), BEFORE_NOW.toISOString(), AFTER_NOW.toISOString()],
    );

    // 9. admin_tokens
    await pool.query(
      `INSERT INTO "${schema}".admin_tokens (id, email, token_hash, purpose, expires_at)
       VALUES ($1, 'a@example.com', 'hash-1', 'invite', $3::timestamptz),
              ($2, 'b@example.com', 'hash-2', 'invite', $4::timestamptz)`,
      [hexId(61), hexId(62), BEFORE_NOW.toISOString(), AFTER_NOW.toISOString()],
    );

    // 10. admin_refresh_chains
    await pool.query(
      `INSERT INTO "${schema}".admin_refresh_chains
         (id, admin_id, chain_id, session_channel, current_jti, expires_at)
       VALUES ($1, $3, 'c-1', 'web', 'j-1', $4::timestamptz),
              ($2, $3, 'c-2', 'web', 'j-2', $5::timestamptz)`,
      [
        hexId(71),
        hexId(72),
        USER_ID,
        BEFORE_NOW.toISOString(),
        AFTER_NOW.toISOString(),
      ],
    );

    // 11. admin_login_failures
    await pool.query(
      `INSERT INTO "${schema}".admin_login_failures (id, account, failures, expires_at)
       VALUES ('lock-exp', 'a@example.com', 5, $1::timestamptz),
              ('lock-keep', 'a@example.com', 5, $2::timestamptz)`,
      [BEFORE_NOW.toISOString(), AFTER_NOW.toISOString()],
    );

    // 12. email_otp_verifications
    await pool.query(
      `INSERT INTO "${schema}".email_otp_verifications
         (id, email, otp_hash, expires_at, attempts, failed_total, verified)
       VALUES ($1, 'a@example.com', 'h1', $3::timestamptz, 0, 0, false),
              ($2, 'b@example.com', 'h2', $4::timestamptz, 0, 0, false)`,
      [hexId(81), hexId(82), BEFORE_NOW.toISOString(), AFTER_NOW.toISOString()],
    );

    // 13. mobile_auth_handoffs (2 * 60s TTL on created_at; NULL kept)
    const handoffExpired = new Date(NOW.getTime() - 3 * 60 * 1000);
    const handoffFresh = new Date(NOW.getTime() - 30 * 1000);
    await pool.query(
      `INSERT INTO "${schema}".mobile_auth_handoffs
         (id, code_hash, state_hash, code_challenge, user_id, session, created_at)
       VALUES ($1, 'ch1', 'sh1', 'cc1', $4, '{}'::jsonb, $5::timestamptz),
              ($2, 'ch2', 'sh2', 'cc2', $4, '{}'::jsonb, $6::timestamptz),
              ($3, 'ch3', 'sh3', 'cc3', $4, '{}'::jsonb, NULL)`,
      [
        hexId(91),
        hexId(92),
        hexId(93),
        USER_ID,
        handoffExpired.toISOString(),
        handoffFresh.toISOString(),
      ],
    );

    // 14. reauth_proofs
    await pool.query(
      `INSERT INTO "${schema}".reauth_proofs
         (id, proof_hash, user_id, purpose, method, subject_hash, status, issued_at, expires_at)
       VALUES ($1, 'ph1', $3, 'phone_change', 'email_code', 'sub1', 'issued', $4::timestamptz, $4::timestamptz),
              ($2, 'ph2', $3, 'phone_change', 'email_code', 'sub2', 'issued', $4::timestamptz, $5::timestamptz)`,
      [
        hexId(101),
        hexId(102),
        USER_ID,
        BEFORE_NOW.toISOString(),
        AFTER_NOW.toISOString(),
      ],
    );

    // 15. siwe_nonces (5 * 60s TTL on created_at; NULL kept)
    const siweExpired = new Date(NOW.getTime() - 6 * 60 * 1000);
    const siweFresh = new Date(NOW.getTime() - 60 * 1000);
    await pool.query(
      `INSERT INTO "${schema}".siwe_nonces (id, nonce, address, created_at)
       VALUES ($1, 'n1', '0x1', $4::timestamptz),
              ($2, 'n2', '0x2', $5::timestamptz),
              ($3, 'n3', '0x3', NULL)`,
      [
        hexId(111),
        hexId(112),
        hexId(113),
        siweExpired.toISOString(),
        siweFresh.toISOString(),
      ],
    );

    // 16. telegram_auth_replays
    await pool.query(
      `INSERT INTO "${schema}".telegram_auth_replays (id, signature_digest, expires_at)
       VALUES ($1, 'sd1', $3::timestamptz),
              ($2, 'sd2', $4::timestamptz)`,
      [
        hexId(121),
        hexId(122),
        BEFORE_NOW.toISOString(),
        AFTER_NOW.toISOString(),
      ],
    );

    // 17. resend_webhook_events (35d TTL on created_at; NULL kept)
    const resendExpired = new Date(NOW.getTime() - 36 * 24 * 60 * 60 * 1000);
    const resendFresh = new Date(NOW.getTime() - 10 * 24 * 60 * 60 * 1000);
    await pool.query(
      `INSERT INTO "${schema}".resend_webhook_events
         (id, webhook_id, event_type, occurred_at, outcome, created_at)
       VALUES ($1, 'w1', 'email.delivered', $4::timestamptz, 'notification', $4::timestamptz),
              ($2, 'w2', 'email.delivered', $5::timestamptz, 'notification', $5::timestamptz),
              ($3, 'w3', 'email.delivered', $5::timestamptz, 'notification', NULL)`,
      [
        hexId(131),
        hexId(132),
        hexId(133),
        resendExpired.toISOString(),
        resendFresh.toISOString(),
      ],
    );

    // 18. involve_tracking_liveness_runs (30d TTL on finished_at; NULL kept)
    const livenessExpired = new Date(NOW.getTime() - 31 * 24 * 60 * 60 * 1000);
    const livenessFresh = new Date(NOW.getTime() - 5 * 24 * 60 * 60 * 1000);
    await pool.query(
      `INSERT INTO "${schema}".involve_tracking_liveness_runs
         (id, kind, status, total, completed, counts, actor_type, actor_id, actor_label, country_set, finished_at)
       VALUES ($1, 'catalog_probe', 'succeeded', 1, 1, '{}'::jsonb, 'system', 'sys', 'sys', '"TH"'::jsonb, $4::timestamptz),
              ($2, 'catalog_probe', 'succeeded', 1, 1, '{}'::jsonb, 'system', 'sys', 'sys', '"TH"'::jsonb, $5::timestamptz),
              ($3, 'catalog_probe', 'running', 1, 0, '{}'::jsonb, 'system', 'sys', 'sys', '"TH"'::jsonb, NULL)`,
      [
        hexId(141),
        hexId(142),
        hexId(143),
        livenessExpired.toISOString(),
        livenessFresh.toISOString(),
      ],
    );

    // 19. member_sign_in_events
    await pool.query(
      `INSERT INTO "${schema}".member_sign_in_events
         (id, user_id, at, action, auth_method, ip, ip_trusted, expires_at)
       VALUES ($1, $3, $4::timestamptz, 'sign_in', 'line', '127.0.0.1', true, $4::timestamptz),
              ($2, $3, $4::timestamptz, 'sign_in', 'line', '127.0.0.1', true, $5::timestamptz)`,
      [
        hexId(151),
        hexId(152),
        USER_ID,
        BEFORE_NOW.toISOString(),
        AFTER_NOW.toISOString(),
      ],
    );

    // 20. play_integrity_challenges
    await pool.query(
      `INSERT INTO "${schema}".play_integrity_challenges
         (id, nonce_hash, user_id, action, status, expires_at)
       VALUES ($1, 'nh1', $3, 'withdraw', 'issued', $4::timestamptz),
              ($2, 'nh2', $3, 'withdraw', 'issued', $5::timestamptz)`,
      [
        hexId(161),
        hexId(162),
        USER_ID,
        BEFORE_NOW.toISOString(),
        AFTER_NOW.toISOString(),
      ],
    );

    // 21. play_integrity_verdicts
    await pool.query(
      `INSERT INTO "${schema}".play_integrity_verdicts
         (id, user_id, action, mode, outcome, blocked, reasons, risk_signals, signals, expires_at)
       VALUES ($1, $3, 'withdraw', 'enforce', 'pass', false, '{}', '{}', '{}'::jsonb, $4::timestamptz),
              ($2, $3, 'withdraw', 'enforce', 'pass', false, '{}', '{}', '{}'::jsonb, $5::timestamptz)`,
      [
        hexId(171),
        hexId(172),
        USER_ID,
        BEFORE_NOW.toISOString(),
        AFTER_NOW.toISOString(),
      ],
    );

    // 22. referrallinkopens
    await pool.query(
      `INSERT INTO "${schema}".referrallinkopens
         (id, referral_code, link_shape, resolved, expires_at)
       VALUES ($1, 'CODE1', 'ref', true, $3::timestamptz),
              ($2, 'CODE2', 'ref', true, $4::timestamptz)`,
      [
        hexId(181),
        hexId(182),
        BEFORE_NOW.toISOString(),
        AFTER_NOW.toISOString(),
      ],
    );

    // 23. referralshares
    await pool.query(
      `INSERT INTO "${schema}".referralshares
         (id, referrer_id, referral_code, channel, shared_at, expires_at)
       VALUES ($1, $3, 'CODE1', 'copy', $4::timestamptz, $4::timestamptz),
              ($2, $3, 'CODE2', 'copy', $4::timestamptz, $5::timestamptz)`,
      [
        hexId(191),
        hexId(192),
        USER_ID,
        BEFORE_NOW.toISOString(),
        AFTER_NOW.toISOString(),
      ],
    );

    // 24. referralvisits (expires_at <= now deleted; NULL & future retained)
    await pool.query(
      `INSERT INTO "${schema}".referralvisits
         (id, view_id, referral_code, device, consent_granted, steps_reached, trail, first_seen_at, last_seen_at, expires_at)
       VALUES ($1, 'v1', 'CODE1', 'ios', true, '{}', '[]'::jsonb, $4::timestamptz, $4::timestamptz, $4::timestamptz),
              ($2, 'v2', 'CODE2', 'ios', true, '{}', '[]'::jsonb, $4::timestamptz, $4::timestamptz, $5::timestamptz),
              ($3, 'v3', 'CODE3', 'ios', true, '{}', '[]'::jsonb, $4::timestamptz, $4::timestamptz, NULL)`,
      [
        hexId(201),
        hexId(202),
        hexId(203),
        BEFORE_NOW.toISOString(),
        AFTER_NOW.toISOString(),
      ],
    );

    // 25. withdraw_payout_identifier_rejections
    await pool.query(
      `INSERT INTO "${schema}".withdraw_payout_identifier_rejections
         (id, day, dto, field, reason, count, updated_at, expires_at)
       VALUES ('hist-exp', '2026-12-01', 'CreateWithdrawMethod', 'bank_code', 'invalid', 1, $1::timestamptz, $1::timestamptz),
              ('hist-keep', '2026-12-07', 'CreateWithdrawMethod', 'bank_code', 'invalid', 1, $1::timestamptz, $2::timestamptz)`,
      [BEFORE_NOW.toISOString(), AFTER_NOW.toISOString()],
    );

    // 26. user_contact_otps
    await pool.query(
      `INSERT INTO "${schema}".user_contact_otps
         (id, user_id, channel, target, otp_hash, expires_at, attempts, verified)
       VALUES ($1, $3, 'email', 'a@example.com', 'oh1', $4::timestamptz, 0, false),
              ($2, $3, 'email', 'b@example.com', 'oh2', $5::timestamptz, 0, false)`,
      [
        hexId(211),
        hexId(212),
        USER_ID,
        BEFORE_NOW.toISOString(),
        AFTER_NOW.toISOString(),
      ],
    );

    // 27. rate_limit_hits (0064)
    await pool.query(
      `INSERT INTO "${schema}".rate_limit_hits (id, hits, expires_at)
       VALUES ($1, ARRAY[1]::bigint[], $3::timestamptz),
              ($2, ARRAY[2]::bigint[], $4::timestamptz)`,
      [
        hexId(221),
        hexId(222),
        BEFORE_NOW.toISOString(),
        AFTER_NOW.toISOString(),
      ],
    );

    const summary = await service.sweepAll(pool, NOW, { schema });

    expect(summary.failedRules).toBe(0);
    expect(summary.results).toHaveLength(PG_EXPIRY_RULES.length);
    for (const rule of PG_EXPIRY_RULES) {
      const result = summary.results.find((r) => r.key === rule.key);
      expect(result).toBeDefined();
      expect(result!.deleted).toBeGreaterThanOrEqual(1);
    }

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
    expect(await selectIds(pool, schema, 'admin_activity_events')).toEqual([
      hexId(42),
      hexId(43),
    ]);
    expect(
      await selectIds(pool, schema, 'admin_money_operation_previews'),
    ).toEqual([hexId(52)]);
    expect(await selectIds(pool, schema, 'admin_tokens')).toEqual([hexId(62)]);
    expect(await selectIds(pool, schema, 'admin_refresh_chains')).toEqual([
      hexId(72),
    ]);
    expect(await selectIds(pool, schema, 'admin_login_failures')).toEqual([
      'lock-keep',
    ]);
    expect(await selectIds(pool, schema, 'email_otp_verifications')).toEqual([
      hexId(82),
    ]);
    expect(await selectIds(pool, schema, 'mobile_auth_handoffs')).toEqual([
      hexId(92),
      hexId(93),
    ]);
    expect(await selectIds(pool, schema, 'reauth_proofs')).toEqual([
      hexId(102),
    ]);
    expect(await selectIds(pool, schema, 'siwe_nonces')).toEqual([
      hexId(112),
      hexId(113),
    ]);
    expect(await selectIds(pool, schema, 'telegram_auth_replays')).toEqual([
      hexId(122),
    ]);
    expect(await selectIds(pool, schema, 'resend_webhook_events')).toEqual([
      hexId(132),
      hexId(133),
    ]);
    expect(
      await selectIds(pool, schema, 'involve_tracking_liveness_runs'),
    ).toEqual([hexId(142), hexId(143)]);
    expect(await selectIds(pool, schema, 'member_sign_in_events')).toEqual([
      hexId(152),
    ]);
    expect(await selectIds(pool, schema, 'play_integrity_challenges')).toEqual([
      hexId(162),
    ]);
    expect(await selectIds(pool, schema, 'play_integrity_verdicts')).toEqual([
      hexId(172),
    ]);
    expect(await selectIds(pool, schema, 'referrallinkopens')).toEqual([
      hexId(182),
    ]);
    expect(await selectIds(pool, schema, 'referralshares')).toEqual([
      hexId(192),
    ]);
    expect(await selectIds(pool, schema, 'referralvisits')).toEqual([
      hexId(202),
      hexId(203),
    ]);
    expect(
      await selectIds(pool, schema, 'withdraw_payout_identifier_rejections'),
    ).toEqual(['hist-keep']);
    expect(await selectIds(pool, schema, 'user_contact_otps')).toEqual([
      hexId(212),
    ]);
    expect(await selectIds(pool, schema, 'rate_limit_hits')).toEqual([
      hexId(222),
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
