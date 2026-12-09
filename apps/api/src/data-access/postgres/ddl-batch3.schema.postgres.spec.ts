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
  console.warn(`[ddl-batch3 schema] skipped: ${skipReason}`);
}

const NEW_TABLES = [
  'admin_refresh_chains',
  'admin_tokens',
  'admin_invite_states',
  'credit_score_configs',
  'credit_score_audits',
  'member_merges',
  'subscription_plans',
  'subscriptions',
  'shop_links',
  'affiliate_product_imports',
  'quest_reconciliation_cursors',
  'conversion_merchant_order_claims',
  'spend_wallets',
  'spend_categories',
  'spend_txs',
  'commerce_orders',
  'social_rewards',
] as const;

const oid = (n: number) =>
  `65f00000000000000000${n.toString(16).padStart(4, '0')}`;
const UTC_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

describeLive(
  'DDL Batch 3: 0053-0055 tables, indexes, and compatibility markers on PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let client: PoolClient;
    let schema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool(2);
      schema = await server.createSchema('ddlbatch3');
      await applyAllMigrations(pool, schema);
    });

    beforeEach(async () => {
      client = await pool.connect();
      await client.query(`SELECT set_config('search_path', $1, false)`, [
        schema,
      ]);
      await client.query(`TRUNCATE ${NEW_TABLES.join(', ')}`);
    });

    afterEach(() => client?.release(true));
    afterAll(async () => server?.stop());

    it('creates all 17 new tables from 0053 and 0054 plus new 0055 helper indexes', async () => {
      const { rows } = await client.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables
          WHERE schemaname = $1 AND tablename = ANY($2::text[])
          ORDER BY tablename`,
        [schema, [...NEW_TABLES]],
      );
      expect(rows.map((r) => r.tablename)).toEqual([...NEW_TABLES].sort());

      const idxRes = await client.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes
          WHERE schemaname = $1
            AND indexname = ANY($2::text[])`,
        [
          schema,
          [
            'user_retired_password_uids_v1',
            'users_email_lower_idx',
            'notification_deliveries_provider_message_id_idx',
            'uniq_admin_refresh_chains_chain_id',
            'uniq_admin_tokens_token_hash',
            'uniq_admin_invite_states_email',
            'uniq_member_merges_merge_id',
            'shop_link_key_unique_v1',
            'shop_link_involve_shop_unique_v1',
            'affiliate_product_import_external_identity_unique',
            'uniq_spend_wallet_user_name',
            'uniq_spend_category_user_name_type',
            'uniq_spend_tx_user_fingerprint',
            'uniq_commerce_orders_order_number',
            'uniq_social_reward_legacy_payout_key',
          ],
        ],
      );
      expect(idxRes.rows).toHaveLength(15);
    });

    it('enforces constraints, unique fences, and UTC timestamps on 0053 tables', async () => {
      const adminId = oid(1);
      const userId = oid(2);
      const planId = oid(3);
      const offerId = oid(4);
      const ts = '2026-12-07T10:11:12.345Z';

      await client.query(
        `INSERT INTO admin_refresh_chains (id, admin_id, chain_id, session_channel, current_jti, expires_at)
         VALUES ($1, $2, 'chain-1', 'web', 'jti-1', $3::timestamptz)`,
        [oid(10), adminId, ts],
      );
      await expect(
        client.query(
          `INSERT INTO admin_refresh_chains (id, admin_id, chain_id, session_channel, current_jti, expires_at)
           VALUES ($1, $2, 'chain-1', 'web', 'jti-2', $3::timestamptz)`,
          [oid(11), adminId, ts],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_admin_refresh_chains_chain_id',
      });

      await client.query(
        `INSERT INTO admin_tokens (id, email, token_hash, purpose, expires_at)
         VALUES ($1, 'ops@gogocash.co', 'hash-1', 'invite', $2::timestamptz)`,
        [oid(12), ts],
      );
      await expect(
        client.query(
          `INSERT INTO admin_tokens (id, email, token_hash, purpose, expires_at)
           VALUES ($1, 'ops@gogocash.co', 'hash-bad', 'other', $2::timestamptz)`,
          [oid(13), ts],
        ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'admin_tokens_purpose_check',
      });

      await client.query(
        `INSERT INTO admin_invite_states (id, email, active_token_hash)
         VALUES ($1, 'ops@gogocash.co', 'hash-1')`,
        [oid(14)],
      );
      await client.query(
        `INSERT INTO credit_score_configs (id, tiers, weights, max_score)
         VALUES ($1, '[]'::jsonb, '{}'::jsonb, '1000')`,
        [oid(15)],
      );
      await client.query(
        `INSERT INTO credit_score_audits
           (id, user_id, previous_score, new_score, previous_tier, new_tier, change_type, reason)
         VALUES ($1, $2, '100', '250', 'bronze', 'silver', 'calculated', 'recompute')`,
        [oid(16), userId],
      );
      await client.query(
        `INSERT INTO member_merges
           (id, merge_id, status, kept_user_id, closed_user_id, merged_by_id, merged_by_label, reason, started_at, moved)
         VALUES ($1, 'merge-1', 'done', $2, $3, 'adm-1', 'Admin', 'dup', $4::timestamptz, '{}'::jsonb)`,
        [oid(17), userId, oid(5), ts],
      );
      await client.query(
        `INSERT INTO subscription_plans (id, name, price, currency, billing_cycle)
         VALUES ($1, 'Pro', '99', 'THB', 'monthly')`,
        [planId],
      );
      await client.query(
        `INSERT INTO subscriptions (id, user_id, user_id_kind, plan_id, plan_id_kind, status, current_period_start, current_period_end)
         VALUES ($1, 'UPPER-USER', 'string', $2, 'objectid', 'active', $3::timestamptz, $3::timestamptz)`,
        [oid(18), planId, ts],
      );
      await client.query(
        `INSERT INTO shop_links (id, shop_name, marketplace, country, shop_url, shop_key, offer_id, offer_id_kind, cashback_rate, source, enabled)
         VALUES ($1, 'Zebra', 'shopee', 'TH', 'https://shopee.co.th/zebra', 'shopee.co.th/zebra', $2, 'objectid', '5.5', 'admin', true)`,
        [oid(19), offerId],
      );
      await client.query(
        `INSERT INTO affiliate_product_imports (id, brand_id, integration_id, external_product_id, partner_title, partner_availability, status, partner_last_synced_at, partner_last_sync_state)
         VALUES ($1, $2, $3, 'sku-1', 'Item 1', 'available', 'pending_review', $4::timestamptz, 'succeeded')`,
        [oid(20), oid(6), offerId, ts],
      );

      for (const tz of SESSION_TIME_ZONES) {
        await client.query(`SET TIME ZONE '${tz}'`);
        const res = await client.query<{ exp_utc: string }>(
          `SELECT to_char(expires_at AT TIME ZONE 'UTC', '${UTC_FMT}') AS exp_utc
             FROM admin_refresh_chains WHERE chain_id = 'chain-1'`,
        );
        expect(res.rows[0].exp_utc).toBe(ts);
      }
    });

    it('supports quest_reconciliation_cursors, conversion_merchant_order_claims, and all 5 PDPA gather tables (incl. __proto__ extra)', async () => {
      const userId = oid(30);
      const ts = '2026-12-07T08:09:10.123Z';
      const protoExtra = '{"__proto__":{"polluted":true},"legacyKey":1}';

      await client.query(
        `INSERT INTO quest_reconciliation_cursors (id, owner_token, lease_expires_at, account_high_water_id)
         VALUES ('quest-task-v2:outbox-reconciliation:v1', 'lease-1', $1::timestamptz, $2)`,
        [ts, oid(31)],
      );
      await client.query(
        `INSERT INTO conversion_merchant_order_claims
           (id, canonical_identity, merchant_id, source, provider_account, provider_conversion_id, created_at)
         VALUES ('merchant-order:v1:abc', 'involve:default:123', 1001, 'involve', 'default', '123', $1::timestamptz)`,
        [ts],
      );
      await client.query(
        `INSERT INTO spend_wallets (id, user_id, user_id_kind, name, kind, extra)
         VALUES ($1, $2, 'objectid', 'Cash', 'cash', $3::jsonb)`,
        [oid(32), userId, protoExtra],
      );
      await client.query(
        `INSERT INTO spend_categories (id, user_id, user_id_kind, name, "type", extra)
         VALUES ($1, $2, 'objectid', 'Food', 'expense', $3::jsonb)`,
        [oid(33), userId, protoExtra],
      );
      await client.query(
        `INSERT INTO spend_txs (id, user_id, user_id_kind, wallet_id, category_id, "type", amount_minor, occurred_on, source, fingerprint, extra)
         VALUES ($1, $2, 'objectid', $3, $4, 'expense', '500', '2026-12-07', 'manual', 'fp-1', $5::jsonb)`,
        [oid(34), userId, oid(32), oid(33), protoExtra],
      );
      await client.query(
        `INSERT INTO commerce_orders (id, order_number, user_id, currency, subtotal_amount, total_amount, status, payment_status, extra)
         VALUES ($1, 'ORD-1', $2, 'THB', '100', '100', 'paid', 'paid', $3::jsonb)`,
        [oid(35), userId, protoExtra],
      );
      await client.query(
        `INSERT INTO social_rewards (id, user_id, user_id_kind, quest_id, reward_status, legacy_payout_key, extra)
         VALUES ($1, $2, 'objectid', $3, true, 'key-1', $4::jsonb)`,
        [oid(36), userId, oid(37), protoExtra],
      );

      const res = await client.query<{ extra_text: string }>(
        `SELECT extra::text AS extra_text FROM spend_wallets WHERE id = $1`,
        [oid(32)],
      );
      expect(res.rows[0].extra_text).toContain('"__proto__"');
    });

    it('unblocks 0055 marker columns and nullable ledger fields on existing tables', async () => {
      await client.query(
        `TRUNCATE users, conversions, withdraws, points, offers, brands, favorite_offers, search_boost_rules, notification_deliveries, ops_alert_deliveries, pdpa_consents CASCADE`,
      );

      const u1 = oid(40);
      const u2 = oid(41);
      await client.query(
        `INSERT INTO users (id, id_firebase, disabled_text, session_version_text, merged_into_user_id_raw, stored_null_keys, version)
         VALUES ($1, 'fb-1', 'true', '4', '"not-an-id"'::jsonb, ARRAY['email'], 0),
                ($2, 'fb-2', 'false', '0', '1'::jsonb, ARRAY[]::text[], 1)`,
        [u1, u2],
      );
      const seqRes = await client.query<{ seq: string }>(
        `SELECT seq::text FROM users WHERE id IN ($1, $2) ORDER BY seq ASC`,
        [u1, u2],
      );
      expect(seqRes.rows.map((r) => Number(r.seq))).toHaveLength(2);
      expect(Number(seqRes.rows[1].seq)).toBeGreaterThan(
        Number(seqRes.rows[0].seq),
      );

      // notification_deliveries accepts bare email row without user_id/event_key/idempotency_key/status and tracks provider_outcome_is_null
      await client.query(
        `INSERT INTO notification_deliveries (id, channel, provider_message_id, provider_outcome_is_null)
         VALUES ($1, 'email', 'em-ledger-1', true)`,
        [oid(42)],
      );
      // search_boost_rules accepts legacy row omitting treatment/keywords/boost_weight/is_active and 'pin' via treatment_text
      await client.query(
        `INSERT INTO search_boost_rules (id, offer_id, treatment_text)
         VALUES ($1, 'offer-1', 'pin')`,
        [oid(43)],
      );
      // pdpa_consents accepts omitted method
      await client.query(
        `INSERT INTO pdpa_consents (id, consent_id, user_id, purposes, extra)
         VALUES ($1, 'cid-2', $2, '[]'::jsonb, '{}'::jsonb)`,
        [oid(44), u1],
      );
      // favorite_offers tracks offer_id_present and non-ObjectId offer_id_raw
      await client.query(
        `INSERT INTO favorite_offers (id, offer_id_present, offer_id_kind, offer_id_raw, user_id)
         VALUES ($1, false, 'null', 'null'::jsonb, $2)`,
        [oid(45), u1],
      );
      // ops_alert_deliveries tracks provider_outcome_is_null
      await client.query(
        `INSERT INTO ops_alert_deliveries (event_key, recipient, channel, status, provider_message_id, provider_outcome_is_null, created_at, updated_at)
         VALUES ('ev', 'ops@gogo', 'email', 'sent', 'em-ops-1', true, now(), now())`,
      );
    });

    it('unblocks 0056 markers on deeplinks, coupons, tracking_taps, brands, offers, users, and score tables', async () => {
      await client.query(
        `TRUNCATE deeplinks, coupons, tracking_taps, brands, offers, users, quest_provisional_score_leases, quest_user_score_projections CASCADE`,
      );

      await client.query(
        `INSERT INTO deeplinks (id, share, extra, version) VALUES ($1, '{"channel":"line","count":2}'::jsonb, '{"legacy":"kept"}'::jsonb, 0)`,
        [oid(50)],
      );
      await client.query(
        `INSERT INTO coupons (id, offer_id_kind, offer_id_raw, extra, version) VALUES ($1, 'string', '"not-an-id"'::jsonb, '{"legacy_note":"kept"}'::jsonb, 0)`,
        [oid(51)],
      );
      await client.query(
        `INSERT INTO tracking_taps (id, client_platform_kind, client_platform_raw, client_version_kind, client_version_raw, extra)
         VALUES ($1, 'string', '"desktop"'::jsonb, 'string', '"1.x"'::jsonb, '{}'::jsonb)`,
        [oid(52)],
      );
      await client.query(
        `INSERT INTO brands (id, countries_kind, countries_raw, logo_asset_raw, logo_circle_asset_raw, banner_asset_raw)
         VALUES ($1, 'string', '"TH"'::jsonb, '"logo.png"'::jsonb, '"circle.png"'::jsonb, '"banner.png"'::jsonb)`,
        [oid(53)],
      );
      await client.query(
        `INSERT INTO offers (id, countries_kind, offer_id_kind, max_cap_kind, max_cap_raw, commission_store_kind, commission_store_raw, upsize_max_cap_kind, upsize_max_cap_raw)
         VALUES ($1, 'null', 'string', 'string', '"100 THB"'::jsonb, 'string', '"5%"'::jsonb, 'string', '"200 THB"'::jsonb)`,
        [oid(54)],
      );
      await client.query(
        `INSERT INTO users (id, id_firebase, mycashback_linked_ids_kind, mycashback_linked_ids_raw, deletion_scheduled_for_kind, deletion_scheduled_for_text, disabled_kind)
         VALUES ($1, 'fb-56', 'string', '"mcb-1"'::jsonb, 'string', '2026-12-31', 'string')`,
        [oid(55)],
      );
      await client.query(
        `INSERT INTO quest_provisional_score_leases (id, expires_at_stored, last_completed_at_stored, version)
         VALUES ($1, false, false, 0)`,
        [oid(56)],
      );
      await client.query(
        `INSERT INTO quest_user_score_projections (id, conversion_points, threshold_bonus_points, referral_points, social_points, source_high_water, point_source_high_water, version)
         VALUES ($1, 0, 0, 0, 0, 'hw-1', 'phw-1', 0)`,
        [oid(57)],
      );
      await client.query(
        `INSERT INTO mission_orders (id, offer_name, extra) VALUES ($1, 'Shopee', '{"legacy":"kept"}'::jsonb)`,
        [oid(58)],
      );
    });
  },
);
