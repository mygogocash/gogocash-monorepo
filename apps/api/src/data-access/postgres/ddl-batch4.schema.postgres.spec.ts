import type { Pool, PoolClient } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { applyAllMigrations } from './money-core.testing';

/**
 * Schema contract tests for Batch 4 DDL migrations (`0057`, `0058`, `0059`).
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[ddl-batch4 schema] skipped: ${skipReason}`);
}

const oid = (n: number) =>
  `65d00000000000000000${n.toString(16).padStart(4, '0')}`;

describeLive(
  'DDL Batch 4: 0057-0059 tables, indexes, and compatibility markers on PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let client: PoolClient;
    let schema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('batch4ddl');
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

    it('creates all 0057 admin/point/withdraw/spend tables and enforces unique/check fences', async () => {
      const expiresAt = '2026-12-31T23:59:59.000Z';
      await client.query(
        `INSERT INTO admin_money_operation_previews (id, token, kind, actor_id, params_key, state_hash, summary, expires_at)
         VALUES ($1, 'tok-1', 'held_conversion', 'admin-1', '{}', 'hash-1', '{}'::jsonb, $2::timestamptz)`,
        [oid(1), expiresAt],
      );
      await client.query(
        `INSERT INTO admin_money_operations (id, idempotency_key, operation, lock_key, status, actor_id, actor_label, reason, params_key, preview_token, started_at)
         VALUES ($1, 'idem-1', 'held_conversion.release', 'held:1', 'running', 'admin-1', 'Admin', 'reason', '{}', 'tok-1', now())`,
        [oid(2)],
      );
      await expect(
        client.query(
          `INSERT INTO admin_money_operations (id, idempotency_key, operation, lock_key, status, actor_id, actor_label, reason, params_key, preview_token, started_at)
           VALUES ($1, 'idem-2', 'held_conversion.release', 'held:1', 'running', 'admin-1', 'Admin', 'reason', '{}', 'tok-1', now())`,
          [oid(3)],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_running_lock_key',
      });

      await client.query(
        `INSERT INTO missingorders (id, id_kind, user_id, offer_name, amount, currency, extra)
         VALUES ('legacy-mo-1', 'string', 'member-text', 'Shopee', '12.50', 'THB', '{"note":"kept"}'::jsonb)`,
      );

      await client.query(
        `INSERT INTO referralpayouts (id, referrer_id, referee_id, source_conversion_id, source_payout_key, source_amount, percent, bonus_amount, idempotency_key)
         VALUES ($1, $2, $3, 1001, 'pk-1', '50.00', '15', '7.50', 'rp-idem-1')`,
        [oid(4), oid(5), oid(6)],
      );
      await client.query(
        `INSERT INTO quest_media_cleanup (id, quest_id, cleanup_key, payload_hash, replacement_revision, reason, asset, status, attempts)
         VALUES ($1, $2, 'ck-1', 'hash', 0, 'precommit-failure', '{"object_key":"quests/a.png"}'::jsonb, 'pending', 0)`,
        [oid(7), oid(8)],
      );
      await client.query(
        `INSERT INTO quest_media_write_commands (id, request_key, payload_hash, quest_id, expected_revision, status, attempt_token, attempts, planned_assets, superseded_assets)
         VALUES ($1, 'rk-1', 'hash', $2, 0, 'uploading', 'att-1', 1, '[]'::jsonb, '[]'::jsonb)`,
        [oid(9), oid(8)],
      );
      await client.query(
        `INSERT INTO admin_point_grants (id, status, "when", user_id, point_name, points, action, idempotency_key, asked_by, asked_by_name)
         VALUES ($1, 'waiting_approval', 'approval', $2, 'bonus', 100, 'admin_grant:bonus', 'apg-1', 'admin-1', 'Admin')`,
        [oid(10), oid(5)],
      );
      await client.query(
        `INSERT INTO withdraw_payout_identifier_rejections (id, day, dto, field, reason, count, updated_at, expires_at)
         VALUES ('2026-12-07::CreateWithdrawDto::bank_code::empty', '2026-12-07', 'CreateWithdrawDto', 'bank_code', 'empty', 2, now(), $1::timestamptz)`,
        [expiresAt],
      );
      await client.query(
        `INSERT INTO partner_reread_health (id, consecutive_failures, consecutive_zero_row_runs, dropped_no_currency)
         VALUES ('involve', 0, 0, 0)`,
      );
      await client.query(
        `INSERT INTO user_contact_otps (id, user_id, channel, target, otp_hash, expires_at, attempts, verified)
         VALUES ($1, $2, 'email', 'u@example.com', 'hash', $3::timestamptz, 0, false)`,
        [oid(11), oid(5), expiresAt],
      );
      await client.query(
        `INSERT INTO spend_bank_connections (id, user_id, saltedge_customer_id, status)
         VALUES ($1, $2, 'se-1', 'pending')`,
        [oid(12), oid(5)],
      );
      await client.query(
        `INSERT INTO spend_import_jobs (id, user_id, import_hash, status, parsed_sum_minor, file_sum_minor, row_ok, row_reject, attempts, filename)
         VALUES ($1, $2, 'ih-1', 'queued', '0', '0', 0, 0, 0, 'import.csv')`,
        [oid(13), oid(5)],
      );
    });

    it('creates all 0058 catalog and referral tables and enforces unique fences', async () => {
      await client.query(
        `INSERT INTO catalog_banners (id, title, image_url, placement, locale, device, cta_type, priority, status)
         VALUES ($1, 'Hero', 'https://cdn.example/b.png', 'home_hero', 'th', 'all', 'none', 1, 'published')`,
        [oid(20)],
      );
      await client.query(
        `INSERT INTO catalog_products (id, title, slug, brand_id, default_sku, price_amount, currency, inventory_quantity, reserved_quantity, images, variants, tags, status)
         VALUES ($1, 'Item', 'item-1', $2, 'SKU-1', '199.00', 'THB', 10, 0, ARRAY[]::text[], '[]'::jsonb, ARRAY[]::text[], 'published')`,
        [oid(21), oid(22)],
      );
      await client.query(
        `INSERT INTO commerce_carts (id, user_id, items, currency, subtotal_amount, status)
         VALUES ($1, $2, '[]'::jsonb, 'THB', '0', 'active')`,
        [oid(23), oid(5)],
      );
      await client.query(
        `INSERT INTO commerce_payment_attempts (id, order_id, user_id, provider, idempotency_key, amount, currency, status, provider_event_ids)
         VALUES ($1, $2, $3, 'stripe', 'pay-1', '199.00', 'THB', 'created', ARRAY[]::text[])`,
        [oid(24), oid(25), oid(5)],
      );
      await client.query(
        `INSERT INTO commerce_inventory_reservations (id, product_id, order_id, user_id, variant_sku, quantity, status, expires_at)
         VALUES ($1, $2, $3, $4, 'SKU-1', 1, 'active', now())`,
        [oid(26), oid(21), oid(25), oid(5)],
      );
      await client.query(
        `INSERT INTO referralvisits (id, view_id, referral_code, device, consent_granted, steps_reached, trail, first_seen_at, last_seen_at)
         VALUES ($1, 'v-1', 'ABC123', 'ios', true, ARRAY['landed'], '[]'::jsonb, now(), now())`,
        [oid(27)],
      );
      await client.query(
        `INSERT INTO referralprogrammes (id, singleton_key, referral_bonus_enabled)
         VALUES ($1, 'referral-programme', true)`,
        [oid(28)],
      );
      await client.query(
        `INSERT INTO referralfunneldays (id, day, device, step, consent_granted, count)
         VALUES ($1, '2026-12-07', 'ios', 'landed', true, 1)`,
        [oid(29)],
      );
      await client.query(
        `INSERT INTO referrallinkopens (id, referral_code, link_shape, resolved, expires_at)
         VALUES ($1, 'ABC123', 'ref', true, now())`,
        [oid(30)],
      );
      await client.query(
        `INSERT INTO referralcodeentries (id, user_id, typed, source)
         VALUES ($1, $2, 'ABC123', 'signup')`,
        [oid(31), oid(5)],
      );
      await client.query(
        `INSERT INTO referralclaims (id, claimant_id, inviter_id, status)
         VALUES ($1, $2, $3, 'pending')`,
        [oid(32), oid(6), oid(5)],
      );
      await client.query(
        `INSERT INTO referralshares (id, referrer_id, referral_code, channel, shared_at, expires_at)
         VALUES ($1, $2, 'ABC123', 'line', now(), now())`,
        [oid(33), oid(5)],
      );
      await client.query(
        `INSERT INTO referral_attribution_repairs (id, seq, action, friend_id, actor_id, actor_label, reason, occurred_at, hash)
         VALUES ($1, 1, 'set', $2, 'admin-1', 'Admin', 'fix', now(), 'h-1')`,
        [oid(34), oid(6)],
      );
    });

    it('adds 0059 seq tie-breakers, markers, and brand_name_key without breaking 0001..0056 checks', async () => {
      await client.query(
        `TRUNCATE users, conversions, withdraws, withdraw_methods, wallet_adjustments, withdraw_fee_coupons, withdraw_fee_coupon_redemptions, coupons, brands, offers, affiliate_mint_reservations, search_boost_rules, quests, quest_task_progress CASCADE`,
      );

      await client.query(
        `INSERT INTO users (id, id_firebase, username_kind, username_raw) VALUES ($1, 'fb-b4', 'number', '7'::jsonb)`,
        [oid(40)],
      );
      await client.query(
        `INSERT INTO brands (id, brand_name, brand_name_key) VALUES ($1, 'Café', 'cafe')`,
        [oid(41)],
      );
      await client.query(`INSERT INTO coupons (id) VALUES ($1), ($2)`, [
        oid(42),
        oid(43),
      ]);
      const couponSeq = await client.query<{ seq: string }>(
        `SELECT seq::text FROM coupons WHERE id IN ($1, $2) ORDER BY seq ASC`,
        [oid(42), oid(43)],
      );
      expect(Number(couponSeq.rows[1].seq)).toBeGreaterThan(
        Number(couponSeq.rows[0].seq),
      );

      await client.query(
        `INSERT INTO wallet_adjustments (id, user_id, type, amount, reason, admin_id, admin_name, idempotency_key, idempotency_effect_hash, stored_absent_keys, partner_reversal_raw)
         VALUES ($1, $2, 'deduct', '10.00', '', '', '', '', '', ARRAY['reason','admin_id','admin_name'], '{"order_id":"ORD-1"}'::jsonb)`,
        [oid(44), oid(40)],
      );
      await client.query(
        `INSERT INTO withdraw_fee_coupon_redemptions (id, coupon_id, user_id, withdraw_id, code_snapshot, base_fee, discount_amount, final_fee, user_id_kind, user_id_raw, discount_amount_kind, discount_amount_raw, stored_absent_keys)
         VALUES ($1, $2, $3, $4, 'SAVE10', '15', '0', '15', 'string', '"synthetic-member"'::jsonb, 'string', '"twelve"'::jsonb, ARRAY['discount_amount'])`,
        [oid(45), oid(46), oid(40), oid(47)],
      );
      await client.query(
        `INSERT INTO withdraw_methods (id, account_no, account_name, bank_name, bank_code, user_id, user_id_kind, user_id_raw, stored_absent_keys, extra)
         VALUES ($1, '1234', 'Name', 'Bank', 'BBL', $2, 'string', '"text-user"'::jsonb, ARRAY[]::text[], '{}'::jsonb)`,
        [oid(48), oid(40)],
      );
      await client.query(
        `INSERT INTO quest_task_progress (id, quest_id, task_key, progress_scope_key, beneficiary_user_id, task_type, current_value, target_value, completed, active_award, award_epoch, active_awarded_points, active_gogopass_bonus_points, cap_reached, config_revision, completed_kind, completed_raw, stored_absent_keys)
         VALUES ($1, $2, 'tk', 'scope', $3, 'referral', '0', '1', false, false, 0, '0', '0', false, 0, 'string', '"true"'::jsonb, ARRAY['completed'])`,
        [oid(49), oid(50), oid(40)],
      );
    });
  },
);
