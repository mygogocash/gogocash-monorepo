import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PostgresWithdrawStoreAdapter } from './withdraw-store.postgres.adapter';
import {
  WITHDRAW_METHOD_DUPLICATE_CODE,
  type WithdrawStorePort,
} from './withdraw-store.port';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[withdraw-store postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const oidHex = (n: number): string => `6405${n.toString(16).padStart(20, '0')}`;

async function createBrokenViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  for (const name of [
    'fee_rates',
    'users',
    'user_mycashback_links',
    'user_mycashbacks',
    'memberships',
    'gogopass_benefit_redemptions',
    'withdraw_fee_coupons',
    'withdraw_fee_coupon_redemptions',
    'withdraws',
    'wallet_adjustments',
    'withdraw_methods',
    'conversions',
    'offers',
    'quests',
    'legacy_reward_manifests',
    'payout_records',
    'reward_key_refusals',
    'reward_key_releases',
    'admin_activity_events',
  ]) {
    await pool.query(
      `CREATE OR REPLACE VIEW "${brokenSchema}"."${name}" AS
         SELECT * FROM "${schema}"."${name}" WHERE 1 = 0`,
    );
  }
}

function describeWithdrawStoreContract(
  label: string,
  getPool: () => Pool,
  getSchema: () => string,
  getBrokenSchema: () => string,
) {
  describe(`WithdrawStorePort PG19 contract (${label})`, () => {
    let store: WithdrawStorePort;
    let brokenStore: WithdrawStorePort;

    beforeEach(async () => {
      const pool = getPool();
      const schema = getSchema();
      store = new PostgresWithdrawStoreAdapter(pool, schema);
      brokenStore = new PostgresWithdrawStoreAdapter(pool, getBrokenSchema());
      await pool.query(
        `TRUNCATE TABLE
           "${schema}".admin_activity_events,
           "${schema}".reward_key_releases,
           "${schema}".reward_key_refusals,
           "${schema}".payout_records,
           "${schema}".legacy_reward_manifests,
           "${schema}".quests,
           "${schema}".offers,
           "${schema}".conversions,
           "${schema}".withdraw_methods,
           "${schema}".wallet_adjustments,
           "${schema}".withdraw_fee_coupon_redemptions,
           "${schema}".withdraw_fee_coupons,
           "${schema}".gogopass_benefit_redemptions,
           "${schema}".memberships,
           "${schema}".withdraws,
           "${schema}".user_mycashback_links,
           "${schema}".user_mycashbacks,
           "${schema}".fee_rates,
           "${schema}".users
         RESTART IDENTITY CASCADE`,
      );
    });

    async function insertUser(
      n: number,
      opts: {
        email?: string;
        market?: string;
        walletFrozen?: boolean;
        disabled?: boolean;
        anonymizedAt?: string | null;
        deletionRequestedAt?: string | null;
        mergedIntoUserId?: string | null;
        address?: string;
        mcbLinks?: string[];
      } = {},
    ): Promise<string> {
      const pool = getPool();
      const schema = getSchema();
      const id = oidHex(n);
      await pool.query(
        `INSERT INTO "${schema}".users (
           id, id_firebase, email, market, wallet_frozen, disabled,
           anonymized_at, deletion_requested_at, merged_into_user_id, address,
           withdraw_lock_seq
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz, $9, $10, 0)`,
        [
          id,
          `fb-${id}`,
          opts.email ?? `member-${n}@example.com`,
          opts.market ?? 'TH',
          opts.walletFrozen ?? false,
          opts.disabled ?? false,
          opts.anonymizedAt ?? null,
          opts.deletionRequestedAt ?? null,
          opts.mergedIntoUserId ?? null,
          opts.address ?? null,
        ],
      );
      if (opts.mcbLinks?.length) {
        for (let idx = 0; idx < opts.mcbLinks.length; idx++) {
          await pool.query(
            `INSERT INTO "${schema}".user_mycashback_links (user_id, array_index, mycashback_id)
             VALUES ($1, $2, $3)`,
            [id, idx, opts.mcbLinks[idx]],
          );
        }
      }
      return id;
    }

    it('reads fee_rates and user projections/links and refuses merged accounts', async () => {
      const pool = getPool();
      const schema = getSchema();
      await pool.query(
        `INSERT INTO "${schema}".fee_rates (
           id, system, system_stored, system_kind,
           store, store_kind,
           minimum_withdraw, minimum_withdraw_thb, minimum_withdraw_usd,
           fee_withdraw_thb, fee_withdraw_usd,
           max_cap, max_cap_stored, max_cap_kind
         ) VALUES ($1, 10, true, 'number', 0, 'number', 100, 100, 3, 15, 1, 500, true, 'number')`,
        [oidHex(99)],
      );
      const mcbId = oidHex(50);
      await pool.query(
        `INSERT INTO "${schema}".user_mycashbacks (
           id, email, phone_number, first_name, last_name, balance_stored, banned_stored
         ) VALUES ($1, 'mcb@example.com', '0800000000', 'Mcb', 'User', false, false)`,
        [mcbId],
      );
      const userId = await insertUser(1, { mcbLinks: [mcbId] });
      const mergedId = await insertUser(2, { mergedIntoUserId: userId });

      const fee = await store.findFeeRate();
      expect(fee?.system).toBe(10);
      expect(fee?.fee_withdraw_thb).toBe(15);
      expect(fee?.max_cap).toBe(500);

      const userMarket = await store.findUserById(userId, 'market');
      expect(userMarket?.market).toBe('TH');
      const userFull = await store.findUserById(userId, 'full');
      expect(
        (
          (userFull?.mycashback_linked_ids as Types.ObjectId[] | undefined) ??
          []
        ).map(String),
      ).toEqual([mcbId]);

      const mcb = await store.findUserMyCashbackById(mcbId);
      expect(mcb?.email).toBe('mcb@example.com');

      await expect(store.refuseIfMemberMerged(userId)).resolves.toBeUndefined();
      await expect(store.refuseIfMemberMerged(mergedId)).rejects.toThrow(
        ConflictException,
      );
      expect(await brokenStore.findFeeRate()).toBeNull();
    });

    it('enforces GoGoPass eligibility and slot uniqueness in UTC under any host timezone', async () => {
      const pool = getPool();
      const schema = getSchema();
      const userId = await insertUser(10);
      const membershipId = oidHex(101);
      const now = new Date('2026-08-15T12:00:00.000Z');
      const periodStart = new Date('2026-08-01T00:00:00.000Z');
      const periodEnd = new Date('2026-09-01T00:00:00.000Z');
      const tierId = oidHex(109);
      await pool.query(
        `INSERT INTO "${schema}".memberships (
           id, user_id, tier_id, source, provider_entitlement_id, provider_product_id,
           provider_environment, status, start_date, end_date, last_verified_at
         ) VALUES ($1, $2, $3, 'revenuecat', 'gogopass', 'gogopass_monthly_thb',
                   'production', 'active', $4::timestamptz, $5::timestamptz, $4::timestamptz)`,
        [
          membershipId,
          userId,
          tierId,
          '2026-08-01T00:00:00.000Z',
          '2026-09-01T00:00:00.000Z',
        ],
      );

      const foundMembership = await store.findQualifyingGoGoPassMembership(
        userId,
        now,
        {
          status: 'active',
          source: 'revenuecat',
          tier_id: tierId,
          provider_entitlement_id: 'gogopass',
          provider_environment: 'production',
          provider_product_id: { $in: ['gogopass_monthly_thb'] },
        },
      );
      expect(String(foundMembership?._id)).toBe(membershipId);

      const withdrawId = oidHex(201);
      await store.runSerializedWithdraw(userId, async (tx) => {
        await store.createGoGoPassBenefitRedemption(
          {
            user_id: userId,
            membership_id: membershipId,
            withdraw_id: withdrawId,
            benefit_key: 'withdraw_fee_waiver',
            period_start: periodStart,
            period_end: periodEnd,
            slot: 1,
            base_fee: 15,
            discount_amount: 15,
            final_fee: 0,
            policy_version: 'v1',
          },
          tx,
        );
      });

      const slots = await store.findGoGoPassBenefitRedemptionSlots(
        userId,
        'withdraw_fee_waiver',
        periodStart,
      );
      expect(slots).toEqual([1]);

      await expect(
        store.runSerializedWithdraw(userId, async (tx) => {
          await store.createGoGoPassBenefitRedemption(
            {
              user_id: userId,
              membership_id: membershipId,
              withdraw_id: oidHex(202),
              benefit_key: 'withdraw_fee_waiver',
              period_start: periodStart,
              period_end: periodEnd,
              slot: 1,
              base_fee: 15,
              discount_amount: 15,
              final_fee: 0,
              policy_version: 'v1',
            },
            tx,
          );
        }),
      ).rejects.toBeInstanceOf(DuplicateKeyError);
    });

    it('consumes coupons atomically, creates/promotes withdrawals, and settles or rolls back with audit rows', async () => {
      const pool = getPool();
      const schema = getSchema();
      const mainUserId = await insertUser(20);
      const mergedUserId = await insertUser(21, {
        mergedIntoUserId: mainUserId,
      });
      const couponId = oidHex(301);
      await pool.query(
        `INSERT INTO "${schema}".withdraw_fee_coupons (
           id, code, name, discount_mode, discount_value, currency,
           start_at, end_at, quantity, quantity_used, usage_per_user, disabled
         ) VALUES ($1, 'FREEFEE', 'Free Fee', 'fixed', 15, 'THB',
                   '2026-01-01T00:00:00.000Z'::timestamptz,
                   '2099-01-01T00:00:00.000Z'::timestamptz, 1, 0, 1, false)`,
        [couponId],
      );

      // Merged key lookup walks merged_into_user_id from closed -> kept account (mergedKeyOwners)
      const mergedWid = oidHex(401);
      await pool.query(
        `INSERT INTO "${schema}".withdraws (
           id, amount_total, amount_net, percent_fee, status, method, user_id,
           conversion_id, currency, idempotency_key, withdraw_mode
         ) VALUES ($1, 100, 100, 0, 'approved', 'bank_transfer', $2, ARRAY[1]::bigint[], 'THB', 'key-merged-1', 'auto')`,
        [mergedWid, mainUserId],
      );
      const foundMerged = await store.findSpentWithdrawCommand(
        mergedUserId,
        'key-merged-1',
      );
      expect(String(foundMerged?._id)).toBe(mergedWid);

      // Merged account refuses serialization without modifying lock seq
      await expect(
        store.runSerializedWithdraw(mergedUserId, async () => undefined),
      ).rejects.toThrow(ConflictException);

      const coupon = await store.findWithdrawFeeCouponByCode('FREEFEE');
      expect(String(coupon?._id)).toBe(couponId);

      // Serialized create + coupon consume + duplicate open withdraw partial unique index
      const created = await store.runSerializedWithdraw(
        mainUserId,
        async (tx, lockedUser) => {
          expect(lockedUser.withdraw_lock_seq).toBe(1);
          const ok = await store.consumeWithdrawFeeCoupon(couponId, false, tx);
          expect(ok).toBe(true);
          const secondOk = await store.consumeWithdrawFeeCoupon(
            couponId,
            false,
            tx,
          );
          expect(secondOk).toBe(false);

          const rec = await store.createWithdrawRecord(
            {
              user_id: new Types.ObjectId(mainUserId),
              market: 'TH',
              status: 'pending',
              method: 'bank_transfer',
              withdraw_mode: 'manual',
              currency: 'THB',
              chain: 'polygon',
              address: '0x1111111111111111111111111111111111111111',
              amount_total: 200,
              amount_net: 200,
              percent_fee: 0,
              conversion_id: [101],
              coupon_id: couponId,
              idempotency_key: 'withdraw-manual-1',
              idempotency_effect_hash: 'hash-1',
            },
            tx,
          );
          await store.createWithdrawFeeCouponRedemption(
            {
              coupon_id: couponId,
              user_id: mainUserId,
              withdraw_id: rec._id,
              code_snapshot: 'FREEFEE',
              base_fee: 15,
              discount_amount: 15,
              final_fee: 0,
            },
            tx,
          );
          await store.stampMyCashbackCompanionAmount(rec._id, 50, tx);
          return rec;
        },
      );
      expect(String(created.status)).toBe('pending');
      expect(
        await store.countWithdrawFeeCouponRedemptions(couponId, mainUserId),
      ).toBe(1);

      // Duplicate open manual withdrawal for the same user violates partial index -> DuplicateKeyError
      await expect(
        store.runSerializedWithdraw(mainUserId, async (tx) => {
          await store.createWithdrawRecord(
            {
              user_id: new Types.ObjectId(mainUserId),
              market: 'TH',
              status: 'pending',
              method: 'bank_transfer',
              withdraw_mode: 'manual',
              currency: 'THB',
              amount_total: 50,
              amount_net: 50,
              percent_fee: 0,
              conversion_id: [102],
              idempotency_key: 'withdraw-manual-2',
            },
            tx,
          );
        }),
      ).rejects.toBeInstanceOf(DuplicateKeyError);

      // Duplicate tx_hash blocks casMarkWithdrawPaid with 409, valid hash pays & audits
      await pool.query(
        `INSERT INTO "${schema}".withdraws (
           id, amount_total, amount_net, percent_fee, status, method, user_id,
           conversion_id, currency, tx_hash
         ) VALUES ($1, 10, 10, 0, 'paid', 'on_chain', $2, ARRAY[2]::bigint[], 'USD', '0xdup')`,
        [oidHex(402), mainUserId],
      );

      await expect(
        store.runSerializedWithdraw(mainUserId, async (tx) => {
          return store.casMarkWithdrawPaid(
            {
              withdrawId: created._id,
              userId: new Types.ObjectId(mainUserId),
              chain: 'polygon',
              currency: 'THB',
              amountNet: 200,
              address: '0x1111111111111111111111111111111111111111',
              set: {
                status: 'paid',
                tx_hash: '0xdup',
                paid_at: new Date(),
                paid_by: 'admin-1',
              },
            },
            tx,
          );
        }),
      ).rejects.toThrow(HttpException);

      const paid = await store.runSerializedWithdraw(mainUserId, async (tx) => {
        const res = await store.casMarkWithdrawPaid(
          {
            withdrawId: created._id,
            userId: new Types.ObjectId(mainUserId),
            chain: 'polygon',
            currency: 'THB',
            amountNet: 200,
            address: '0x1111111111111111111111111111111111111111',
            set: {
              status: 'paid',
              tx_hash: '0xfresh',
              paid_at: new Date(),
              paid_by: 'admin-1',
            },
          },
          tx,
        );
        await store.recordAdminActivityInTx(
          {
            actor_type: 'admin',
            actor_id: 'admin-1',
            actor_label: 'Admin One',
            action: 'withdraw.paid',
            entity_type: 'withdraw',
            entity_id: String(created._id),
            summary: 'Marked withdrawal paid',
          },
          tx,
        );
        return res;
      });
      expect(paid?.status).toBe('paid');

      const auditRows = await pool.query<{ action: string }>(
        `SELECT action FROM "${schema}".admin_activity_events WHERE entity_id = $1`,
        [String(created._id)],
      );
      expect(auditRows.rows.map((r) => r.action)).toEqual(['withdraw.paid']);
    });

    it('creates methods (rejecting duplicates), fixes returns/held withdrawals atomically, and queries history/ledger', async () => {
      const pool = getPool();
      const schema = getSchema();
      const userId = await insertUser(30);
      const offerId = oidHex(501);
      await pool.query(
        `INSERT INTO "${schema}".offers (id, offer_id, max_cap, logo)
         VALUES ($1, 501, 100, 'https://cdn.example.com/logo.png')`,
        [offerId],
      );
      await pool.query(
        `INSERT INTO "${schema}".conversions (
           id, conversion_id, offer_id, offer_name, merchant_id, conversion_status,
           datetime_conversion, currency, sale_amount, payout, user_id, source, aff_sub1
         ) VALUES ($1, 7001, 501, 'Shop', 1, 'approved',
                   '2026-08-10T00:00:00.000Z'::timestamptz, 'THB', 500, 120, $2, 'involve', $3)`,
        [oidHex(601), userId, `user_id:${userId}`],
      );

      const m1 = (await store.createWithdrawMethod({
        userId,
        account_no: '1234567890',
        account_name: 'Old Name',
        bank_name: 'KBANK',
        bank_code: '004',
        is_default: true,
      })) as { _id: Types.ObjectId };

      await expect(
        store.createWithdrawMethod({
          userId,
          account_no: '1234567890',
          account_name: 'Dup Name',
          bank_name: 'KBANK',
          bank_code: '004',
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: WITHDRAW_METHOD_DUPLICATE_CODE,
        }),
      });

      const heldId = oidHex(701);
      const retId = oidHex(702);
      await pool.query(
        `INSERT INTO "${schema}".withdraws (
           id, amount_total, amount_net, percent_fee, status, method, user_id,
           conversion_id, currency, account_number, account_name, bank_name,
           payout_correction_fields
         ) VALUES
         ($1, 100, 100, 0, 'awaiting_payout_details', 'bank_transfer', $3, ARRAY[1]::bigint[], 'THB',
          '1234567890', 'Old Name', 'KBANK', ARRAY['account_number']::text[]),
         ($2, 50, 50, 0, 'returned', 'bank_transfer', $3, ARRAY[2]::bigint[], 'THB',
          '1234567890', 'Old Name', 'KBANK', ARRAY['account_number']::text[])`,
        [heldId, retId, userId],
      );

      const fixOutcome = await store.correctPayoutDetailsInTx({
        userId,
        accountNumber: '9999999999',
        accountName: 'New Name',
        bankName: 'SCB',
        bankCode: '014',
        methodId: String(m1._id),
      });
      expect(fixOutcome).toEqual({
        updatedIds: [heldId],
        returnedFixedIds: [retId],
        methodUpdated: true,
      });

      const heldAfter = await store.findWithdrawById(heldId);
      expect(heldAfter?.status).toBe('pending');
      expect(heldAfter?.account_number).toBe('9999999999');

      const ledger = await store.aggregateUserConversionsForLedger({
        userId,
        feeSystemPercent: 10,
        feeMaxCap: null,
        maxCapEnforceFrom: null,
        adminPaidOnlyFrom: null,
        paidOnlyFrom: null,
      });
      expect(ledger).toHaveLength(1);
      // 120 * (1 - 10/100) = 108, capped by offer.max_cap = 100 -> 100
      expect(ledger[0].payoutNew).toBeCloseTo(100, 6);

      const page = await store.findWithdrawHistoryPage({
        userId,
        skip: 0,
        limit: 10,
      });
      expect(page.total).toBe(2);
      expect(page.pending).toBe(1);
    });

    it('pays legacy rank quests and commits/replays/refuses admin reward grants safely', async () => {
      const pool = getPool();
      const schema = getSchema();
      const memberId = await insertUser(40, { email: 'winner@example.com' });
      const frozenId = await insertUser(41, {
        email: 'frozen@example.com',
        walletFrozen: true,
      });
      const releasedId = await insertUser(42, { email: 'rel@example.com' });

      await pool.query(
        `INSERT INTO "${schema}".reward_key_releases (
           id, idempotency_key, user_id, refusal_code, asked_by_id, asked_by,
           released_by_id, released_by, reason, released_at
         ) VALUES ($1, 'key-released', $2, 'WALLET_FROZEN', 'a1', 'A1', 'a2', 'A2', 'ok', now())`,
        [oidHex(801), releasedId],
      );

      const expected = {
        effectHash: 'eff-hash-1',
        providerConversionId: 'admin-reward:key-1',
        userId: memberId,
        rewardType: 'Giveaway bonus',
        rewardAmount: 25,
        rewardCurrency: 'THB',
        actorId: 'admin-actor-1',
      };
      const baseConversionData = {
        conversion_id: 90001,
        provider_conversion_id: expected.providerConversionId,
        provider_account: 'admin-reward',
        offer_id: 0,
        offer_name: 'reward_conversion_quest',
        merchant_id: 0,
        aff_sub2: '',
        aff_sub3: '',
        aff_sub4: '',
        aff_sub5: '',
        adv_sub1: expected.rewardType,
        adv_sub2: expected.rewardType,
        adv_sub3: '',
        adv_sub4: '',
        adv_sub5: '',
        conversion_status: 'approved',
        datetime_conversion: new Date('2026-08-15T12:00:00.000Z'),
        affiliate_remarks: '',
        base_payout: 0,
        bonus_payout: 0,
        aff_sub1: `user_id:${memberId}`,
        user_id: new Types.ObjectId(memberId),
        currency: 'THB',
        payout: 25,
        sale_amount: 0,
        source: 'involve',
        quest_synthetic_reward: true,
        reward_idempotency_key: 'reward-conv-key-1',
        reward_idempotency_effect_hash: expected.effectHash,
        reward_idempotency_actor_id: 'admin-actor-1',
      };

      const actor = {
        id: 'admin-actor-1',
        label: 'Admin One',
        email: 'admin@example.com',
      };

      const granted = await store.writeConversionRewardAsConversion({
        idempotencyKey: 'reward-conv-key-1',
        userId: memberId,
        data: baseConversionData,
        expected,
        actor,
        command: {
          rewardType: expected.rewardType,
          rewardAmount: 25,
          rewardCurrency: 'THB',
        },
        idempotencyEffectHash: expected.effectHash,
        payload: {
          reward_type: expected.rewardType,
          reward_amount: 25,
          reward_currency: 'THB',
          user: memberId,
        } as never,
      });
      expect(granted.conversion_status).toBe('approved');

      // Idempotent replay answers the same conversion without creating another row
      const replayed = await store.writeConversionRewardAsConversion({
        idempotencyKey: 'reward-conv-key-1',
        userId: memberId,
        data: baseConversionData,
        expected,
        actor,
        command: {
          rewardType: expected.rewardType,
          rewardAmount: 25,
          rewardCurrency: 'THB',
        },
        idempotencyEffectHash: expected.effectHash,
        payload: {
          reward_type: expected.rewardType,
          reward_amount: 25,
          reward_currency: 'THB',
          user: memberId,
        } as never,
      });
      expect(String(replayed._id)).toBe(String(granted._id));

      // Conflicting effect hash is refused
      await expect(
        store.writeConversionRewardAsConversion({
          idempotencyKey: 'reward-conv-key-1',
          userId: memberId,
          data: baseConversionData,
          expected: { ...expected, effectHash: 'different-hash' },
          actor,
          command: {
            rewardType: expected.rewardType,
            rewardAmount: 25,
            rewardCurrency: 'THB',
          },
          idempotencyEffectHash: 'different-hash',
          payload: {
            reward_type: expected.rewardType,
            reward_amount: 25,
            reward_currency: 'THB',
            user: memberId,
          } as never,
        }),
      ).rejects.toThrow(ConflictException);

      // Frozen member is refused
      await expect(
        store.writeConversionRewardAsConversion({
          idempotencyKey: 'reward-conv-frozen',
          userId: frozenId,
          data: {
            ...baseConversionData,
            user_id: new Types.ObjectId(frozenId),
          },
          expected: { ...expected, userId: frozenId },
          actor,
          command: {
            rewardType: expected.rewardType,
            rewardAmount: 25,
            rewardCurrency: 'THB',
          },
          idempotencyEffectHash: expected.effectHash,
          payload: {
            reward_type: expected.rewardType,
            reward_amount: 25,
            reward_currency: 'THB',
            user: frozenId,
          } as never,
        }),
      ).rejects.toThrow(ForbiddenException);

      // Released key is refused
      await expect(
        store.writeConversionRewardAsConversion({
          idempotencyKey: 'key-released',
          userId: releasedId,
          data: {
            ...baseConversionData,
            user_id: new Types.ObjectId(releasedId),
          },
          expected: { ...expected, userId: releasedId },
          actor,
          command: {
            rewardType: expected.rewardType,
            rewardAmount: 25,
            rewardCurrency: 'THB',
          },
          idempotencyEffectHash: expected.effectHash,
          payload: {
            reward_type: expected.rewardType,
            reward_amount: 25,
            reward_currency: 'THB',
            user: releasedId,
          } as never,
        }),
      ).rejects.toThrow(ConflictException);

      // WalletAdjustment reward record + payout_record + replay
      const adj = await store.grantRewardRecord({
        payload: {
          reward_type: 'Giveaway',
          reward_amount: 50,
          reward_currency: 'THB',
          user: memberId,
          reward_kind: 'giveaway',
          reason: 'Monthly draw winner',
        } as never,
        userId: memberId,
        idempotencyKey: 'reward-rec-key-1',
        actor,
        expected: {
          ...expected,
          rewardAmount: 50,
          providerConversionId: 'admin-reward:rec-1',
        },
        command: { rewardAmount: 50, rewardCurrency: 'THB' },
        fields: { reward_kind: 'giveaway', reason: 'Monthly draw winner' },
        notForOrder: false,
        amount: 50,
      });
      expect(adj.record).toBe('wallet_adjustment');
      expect(adj.amount).toBe(50);

      const adjReplay = await store.grantRewardRecord({
        payload: {
          reward_type: 'Giveaway',
          reward_amount: 50,
          reward_currency: 'THB',
          user: memberId,
          reward_kind: 'giveaway',
          reason: 'Monthly draw winner',
        } as never,
        userId: memberId,
        idempotencyKey: 'reward-rec-key-1',
        actor,
        expected: {
          ...expected,
          rewardAmount: 50,
          providerConversionId: 'admin-reward:rec-1',
        },
        command: { rewardAmount: 50, rewardCurrency: 'THB' },
        fields: { reward_kind: 'giveaway', reason: 'Monthly draw winner' },
        notForOrder: false,
        amount: 50,
      });
      expect(String(adjReplay._id)).toBe(String(adj._id));

      // replaceQuestRewardList fails closed until a DDL migration provisions reward_lists
      await expect(
        store.replaceQuestRewardList([
          { rank: 1, reward: 100, currency: 'THB' },
        ]),
      ).rejects.toThrow(ServiceUnavailableException);
    });

    /*
     * #9096 (the founder on the ticket): the import keeps a merge pointer
     * that is not an object id in merged_into_user_id_raw only. The merged
     * refusal reads that column, so every member lock must count it too: a
     * closed account gets the merged 409 and nothing is written.
     */
    describe('a member whose merge pointer was kept raw (#9096)', () => {
      async function insertRawMergedUser(n: number): Promise<string> {
        const id = await insertUser(n);
        await getPool().query(
          `UPDATE "${getSchema()}".users
           SET merged_into_user_id_raw = '"closed by support"'::jsonb
           WHERE id = $1`,
          [id],
        );
        await expect(store.refuseIfMemberMerged(id)).rejects.toThrow(
          ConflictException,
        );
        return id;
      }

      async function lockSeq(id: string): Promise<number | null> {
        const { rows } = await getPool().query<{ seq: number | null }>(
          `SELECT withdraw_lock_seq::int AS seq FROM "${getSchema()}".users
           WHERE id = $1`,
          [id],
        );
        return rows[0]?.seq ?? null;
      }

      const merged = {
        status: 409,
        response: { code: 'MEMBER_ACCOUNT_MERGED' },
      };
      const actor = {
        id: 'admin-actor-1',
        label: 'Admin One',
        email: 'admin@example.com',
      };

      it('refuses the withdraw lock', async () => {
        const closedId = await insertRawMergedUser(60);
        const work = jest.fn(async () => 'paid');

        await expect(
          store.runSerializedWithdraw(closedId, work),
        ).rejects.toMatchObject(merged);
        expect(work).not.toHaveBeenCalled();
        expect(await lockSeq(closedId)).toBe(0);
      });

      it('refuses an admin reward written as a conversion', async () => {
        const closedId = await insertRawMergedUser(61);
        const expected = {
          effectHash: 'eff-hash-raw-merged-conv',
          providerConversionId: 'admin-reward:raw-merged-conv',
          userId: closedId,
          rewardType: 'Giveaway bonus',
          rewardAmount: 25,
          rewardCurrency: 'THB',
          actorId: actor.id,
        };

        await expect(
          store.writeConversionRewardAsConversion({
            idempotencyKey: 'reward-conv-raw-merged',
            userId: closedId,
            data: {
              conversion_id: 90061,
              provider_conversion_id: expected.providerConversionId,
              provider_account: 'admin-reward',
              offer_id: 0,
              offer_name: 'reward_conversion_quest',
              merchant_id: 0,
              adv_sub1: expected.rewardType,
              adv_sub2: expected.rewardType,
              conversion_status: 'approved',
              datetime_conversion: new Date('2026-08-15T12:00:00.000Z'),
              aff_sub1: `user_id:${closedId}`,
              user_id: new Types.ObjectId(closedId),
              currency: 'THB',
              payout: 25,
              sale_amount: 0,
              source: 'involve',
              quest_synthetic_reward: true,
              reward_idempotency_key: 'reward-conv-raw-merged',
              reward_idempotency_effect_hash: expected.effectHash,
              reward_idempotency_actor_id: actor.id,
            },
            expected,
            actor,
            command: {
              rewardType: expected.rewardType,
              rewardAmount: 25,
              rewardCurrency: 'THB',
            },
            idempotencyEffectHash: expected.effectHash,
            payload: {
              reward_type: expected.rewardType,
              reward_amount: 25,
              reward_currency: 'THB',
              user: closedId,
            } as never,
          }),
        ).rejects.toMatchObject(merged);
        const conversions = await getPool().query<{ c: number }>(
          `SELECT COUNT(*)::int AS c FROM "${getSchema()}".conversions
           WHERE reward_idempotency_key = 'reward-conv-raw-merged'`,
        );
        expect(conversions.rows[0]?.c).toBe(0);
        expect(await lockSeq(closedId)).toBe(0);
      });

      it('refuses an admin reward record', async () => {
        const closedId = await insertRawMergedUser(62);

        await expect(
          store.grantRewardRecord({
            payload: {
              reward_type: 'Giveaway',
              reward_amount: 50,
              reward_currency: 'THB',
              user: closedId,
              reward_kind: 'giveaway',
              reason: 'Monthly draw winner',
            } as never,
            userId: closedId,
            idempotencyKey: 'reward-rec-raw-merged',
            actor,
            expected: {
              effectHash: 'eff-hash-raw-merged',
              providerConversionId: 'admin-reward:raw-merged',
              userId: closedId,
              rewardType: 'Giveaway',
              rewardAmount: 50,
              rewardCurrency: 'THB',
              actorId: actor.id,
            },
            command: { rewardAmount: 50, rewardCurrency: 'THB' },
            fields: { reward_kind: 'giveaway', reason: 'Monthly draw winner' },
            notForOrder: false,
            amount: 50,
          }),
        ).rejects.toMatchObject(merged);
        const adjustments = await getPool().query<{ c: number }>(
          `SELECT COUNT(*)::int AS c FROM "${getSchema()}".wallet_adjustments
           WHERE user_id = $1`,
          [closedId],
        );
        expect(adjustments.rows[0]?.c).toBe(0);
        expect(await lockSeq(closedId)).toBe(0);
      });

      // A spent key replays before every refusal, merged included: the
      // retry of a credit that paid, whose answer was lost, must never read
      // "nothing was changed" (#5384's order). Here the credit paid before
      // the lock read the raw pointer, as before this change.
      it('replays a reward record paid before its pointer was read, and refuses any other send', async () => {
        const memberId = await insertUser(63);
        const grant = (amount: number) =>
          store.grantRewardRecord({
            payload: {
              reward_type: 'Giveaway',
              reward_amount: amount,
              reward_currency: 'THB',
              user: memberId,
              reward_kind: 'giveaway',
              reason: 'Monthly draw winner',
            } as never,
            userId: memberId,
            idempotencyKey: 'reward-rec-raw-replay',
            actor,
            expected: {
              effectHash: 'eff-hash-raw-replay',
              providerConversionId: 'admin-reward:raw-replay',
              userId: memberId,
              rewardType: 'Giveaway',
              rewardAmount: amount,
              rewardCurrency: 'THB',
              actorId: actor.id,
            },
            command: { rewardAmount: amount, rewardCurrency: 'THB' },
            fields: { reward_kind: 'giveaway', reason: 'Monthly draw winner' },
            notForOrder: false,
            amount,
          });

        const paid = await grant(50);
        expect(paid.record).toBe('wallet_adjustment');
        await getPool().query(
          `UPDATE "${getSchema()}".users
           SET merged_into_user_id_raw = '"closed by support"'::jsonb
           WHERE id = $1`,
          [memberId],
        );
        const seq = await lockSeq(memberId);

        const replayed = await grant(50);
        expect(String(replayed._id)).toBe(String(paid._id));
        expect(replayed.record).toBe('wallet_adjustment');
        await expect(grant(60)).rejects.toMatchObject(merged);

        const adjustments = await getPool().query<{ c: number }>(
          `SELECT COUNT(*)::int AS c FROM "${getSchema()}".wallet_adjustments
           WHERE user_id = $1`,
          [memberId],
        );
        expect(adjustments.rows[0]?.c).toBe(1);
        expect(await lockSeq(memberId)).toBe(seq);
      });

      /*
       * CodeRabbit on #9169: a JSON null in merged_into_user_id_raw is a
       * stored null, not a pointer, as refuseIfMemberMerged decodes it and
       * the point store counts it (HOLDS_MERGE_POINTER). Each member lock
       * takes that member like any other, never a false "wallet is frozen"
       * or "not found".
       */
      async function insertJsonNullPointerUser(n: number): Promise<string> {
        const id = await insertUser(n);
        await getPool().query(
          `UPDATE "${getSchema()}".users
           SET merged_into_user_id_raw = 'null'::jsonb
           WHERE id = $1`,
          [id],
        );
        await expect(store.refuseIfMemberMerged(id)).resolves.toBeUndefined();
        return id;
      }

      it('locks a withdraw for a member whose raw pointer is a JSON null', async () => {
        const memberId = await insertJsonNullPointerUser(64);
        const work = jest.fn(async () => 'paid');

        await expect(store.runSerializedWithdraw(memberId, work)).resolves.toBe(
          'paid',
        );
        expect(work).toHaveBeenCalledTimes(1);
        expect(await lockSeq(memberId)).toBe(1);
      });

      it('writes an admin reward as a conversion for a member whose raw pointer is a JSON null', async () => {
        const memberId = await insertJsonNullPointerUser(65);
        const expected = {
          effectHash: 'eff-hash-json-null-conv',
          providerConversionId: 'admin-reward:json-null-conv',
          userId: memberId,
          rewardType: 'Giveaway bonus',
          rewardAmount: 25,
          rewardCurrency: 'THB',
          actorId: actor.id,
        };

        const granted = await store.writeConversionRewardAsConversion({
          idempotencyKey: 'reward-conv-json-null',
          userId: memberId,
          data: {
            conversion_id: 90065,
            provider_conversion_id: expected.providerConversionId,
            provider_account: 'admin-reward',
            offer_id: 0,
            offer_name: 'reward_conversion_quest',
            merchant_id: 0,
            adv_sub1: expected.rewardType,
            adv_sub2: expected.rewardType,
            conversion_status: 'approved',
            datetime_conversion: new Date('2026-08-15T12:00:00.000Z'),
            aff_sub1: `user_id:${memberId}`,
            user_id: new Types.ObjectId(memberId),
            currency: 'THB',
            payout: 25,
            sale_amount: 0,
            source: 'involve',
            quest_synthetic_reward: true,
            reward_idempotency_key: 'reward-conv-json-null',
            reward_idempotency_effect_hash: expected.effectHash,
            reward_idempotency_actor_id: actor.id,
          },
          expected,
          actor,
          command: {
            rewardType: expected.rewardType,
            rewardAmount: 25,
            rewardCurrency: 'THB',
          },
          idempotencyEffectHash: expected.effectHash,
          payload: {
            reward_type: expected.rewardType,
            reward_amount: 25,
            reward_currency: 'THB',
            user: memberId,
          } as never,
        });
        expect(granted.conversion_status).toBe('approved');
        const conversions = await getPool().query<{ c: number }>(
          `SELECT COUNT(*)::int AS c FROM "${getSchema()}".conversions
           WHERE reward_idempotency_key = 'reward-conv-json-null'`,
        );
        expect(conversions.rows[0]?.c).toBe(1);
        expect(await lockSeq(memberId)).toBe(1);
      });

      it('pays an admin reward record for a member whose raw pointer is a JSON null', async () => {
        const memberId = await insertJsonNullPointerUser(66);

        const paid = await store.grantRewardRecord({
          payload: {
            reward_type: 'Giveaway',
            reward_amount: 50,
            reward_currency: 'THB',
            user: memberId,
            reward_kind: 'giveaway',
            reason: 'Monthly draw winner',
          } as never,
          userId: memberId,
          idempotencyKey: 'reward-rec-json-null',
          actor,
          expected: {
            effectHash: 'eff-hash-json-null',
            providerConversionId: 'admin-reward:json-null',
            userId: memberId,
            rewardType: 'Giveaway',
            rewardAmount: 50,
            rewardCurrency: 'THB',
            actorId: actor.id,
          },
          command: { rewardAmount: 50, rewardCurrency: 'THB' },
          fields: { reward_kind: 'giveaway', reason: 'Monthly draw winner' },
          notForOrder: false,
          amount: 50,
        });
        expect(paid.record).toBe('wallet_adjustment');
        const adjustments = await getPool().query<{ c: number }>(
          `SELECT COUNT(*)::int AS c FROM "${getSchema()}".wallet_adjustments
           WHERE user_id = $1`,
          [memberId],
        );
        expect(adjustments.rows[0]?.c).toBe(1);
        expect(await lockSeq(memberId)).toBe(1);
      });
    });

    it('rejects bad object id cleanly on direct lookups', async () => {
      await expect(
        store.findUserById('not-an-id', 'market'),
      ).resolves.toBeNull();
      expect(new HttpException({ message: 'unused' }, 400)).toBeInstanceOf(
        HttpException,
      );
      expect(new BadRequestException('ok')).toBeInstanceOf(BadRequestException);
    });

    it('rejects disallowed withdraw_methods patch keys, skips undefined values, and escapes LIKE wildcards in history search', async () => {
      const userId = await insertUser(99, { market: 'TH' });

      const method = (await store.createWithdrawMethod({
        userId,
        account_no: '9876543210',
        account_name: 'Alice Initial',
        bank_name: 'SCB',
        bank_code: '014',
        is_default: true,
      })) as { _id: Types.ObjectId };

      // Skips undefined (bank_code must stay '014', not become 'undefined')
      const updated = (await store.updateWithdrawMethodByIdAndOwner(
        String(method._id),
        userId,
        {
          account_name: 'Alice Updated',
          bank_code: undefined,
        },
      )) as { account_name?: string; bank_code?: string } | null;
      expect(updated?.account_name).toBe('Alice Updated');
      expect(updated?.bank_code).toBe('014');

      // Refuses un-allowlisted column keys before touching DB
      await expect(
        store.updateWithdrawMethodByIdAndOwner(String(method._id), userId, {
          'account_no = 1; --': 'evil',
        }),
      ).rejects.toThrow(BadRequestException);

      // Escapes %, _, and \ as literal substrings in findWithdrawHistoryPage
      await store.createWithdrawRecord(
        {
          user_id: new Types.ObjectId(userId),
          market: 'TH',
          status: 'approved',
          method: 'bank_transfer',
          withdraw_mode: 'manual',
          currency: 'THB',
          amount_total: 100,
          amount_net: 90,
          percent_fee: 10,
          conversion_id: [101],
          bank_name: 'Normal Bank',
          account_name: 'Regular Person',
          account_number: '1112223333',
        },
        undefined,
      );
      await store.createWithdrawRecord(
        {
          user_id: new Types.ObjectId(userId),
          market: 'TH',
          status: 'pending',
          method: 'bank_transfer',
          withdraw_mode: 'manual',
          currency: 'THB',
          amount_total: 100,
          amount_net: 90,
          percent_fee: 10,
          conversion_id: [102],
          bank_name: '100%_Literal\\Bank',
          account_name: 'Literal Owner',
          account_number: '4445556666',
        },
        undefined,
      );

      const pctMatch = await store.findWithdrawHistoryPage({
        userId,
        search: '100%_',
        skip: 0,
        limit: 10,
      });
      expect(pctMatch.total).toBe(1);
      expect(pctMatch.data[0]?.bank_name).toBe('100%_Literal\\Bank');

      const slashMatch = await store.findWithdrawHistoryPage({
        userId,
        search: '\\Bank',
        skip: 0,
        limit: 10,
      });
      expect(slashMatch.total).toBe(1);
      expect(slashMatch.data[0]?.bank_name).toBe('100%_Literal\\Bank');
    });

    it('hasBlockingAccountClosurePayout scopes companion checks by parent_withdraw_id and blocks non-string statuses (#3113 Call 4)', async () => {
      const pool = getPool();
      const schema = getSchema();
      const userId = await insertUser(101, { market: 'TH' });
      const releasedParentId = oidHex(10101);
      const unrelatedParentId = oidHex(10102);

      // Seed a rejected closure parent plus unrelated/voided/released companions.
      // A NULL status_kind is a plain string status, as the app's own writes store it.
      await pool.query(
        `INSERT INTO "${schema}".withdraws
          (id, user_id, user_id_kind, market, status, status_kind, method, currency, amount_total, amount_net, percent_fee, idempotency_key, conversion_id)
         VALUES
          ($1, $2, 'objectid', 'TH', 'rejected', NULL, 'bank_transfer', 'THB', 100, 100, 0, 'account-closure:v1', '{}'::bigint[])`,
        [releasedParentId, userId],
      );
      await pool.query(
        `INSERT INTO "${schema}".withdraws
          (id, user_id, user_id_kind, parent_withdraw_id, parent_withdraw_id_kind, mycashback_voided_at, market, status, status_kind, method, currency, amount_total, amount_net, percent_fee, conversion_id)
         VALUES
          ($1, $2, 'objectid', $3, 'objectid', NULL, 'TH', 'paid', NULL, 'bank_transfer', 'THB', 50, 50, 0, '{}'::bigint[]),
          ($4, $2, 'objectid', $5, 'objectid', NOW(), 'TH', 'pending', NULL, 'bank_transfer', 'THB', 50, 50, 0, '{}'::bigint[]),
          ($6, $2, 'objectid', $5, 'objectid', NULL, 'TH', 'rejected', NULL, 'bank_transfer', 'THB', 50, 50, 0, '{}'::bigint[])`,
        [
          oidHex(10103),
          userId,
          unrelatedParentId,
          oidHex(10104),
          releasedParentId,
          oidHex(10105),
        ],
      );

      await expect(
        store.hasBlockingAccountClosurePayout(
          userId,
          'account-closure:v1',
          undefined,
        ),
      ).resolves.toBe(false);

      // Adding a matching live paid companion on the closure parent blocks re-filing.
      await pool.query(
        `INSERT INTO "${schema}".withdraws
          (id, user_id, user_id_kind, parent_withdraw_id, parent_withdraw_id_kind, mycashback_voided_at, market, status, status_kind, method, currency, amount_total, amount_net, percent_fee, conversion_id)
         VALUES
          ($1, $2, 'objectid', $3, 'objectid', NULL, 'TH', 'paid', NULL, 'bank_transfer', 'THB', 50, 50, 0, '{}'::bigint[])`,
        [oidHex(10106), userId, releasedParentId],
      );
      await expect(
        store.hasBlockingAccountClosurePayout(
          userId,
          'account-closure:v1',
          undefined,
        ),
      ).resolves.toBe(true);

      // Non-string raw status ['returned'] on a closure row also fails closed.
      const userId2 = await insertUser(102, { market: 'TH' });
      await pool.query(
        `INSERT INTO "${schema}".withdraws
          (id, user_id, user_id_kind, market, status, status_kind, status_raw, method, currency, amount_total, amount_net, percent_fee, idempotency_key, conversion_id)
         VALUES
          ($1, $2, 'objectid', 'TH', '', 'raw', '["returned"]'::jsonb, 'bank_transfer', 'THB', 100, 100, 0, 'account-closure:v1', '{}'::bigint[])`,
        [oidHex(10201), userId2],
      );
      await expect(
        store.hasBlockingAccountClosurePayout(
          userId2,
          'account-closure:v1',
          undefined,
        ),
      ).resolves.toBe(true);
    });

    // #3113 founder decision 1C (11 Dec 2026): no limit on closure payout
    // attempts. https://github.com/mygogocash/gogocash-monorepo/issues/3113#issuecomment-7620313302
    it('hasBlockingAccountClosurePayout does not block after 10 released closure payouts: no attempt limit (#3113 founder decision 1C)', async () => {
      const pool = getPool();
      const schema = getSchema();
      const userId = await insertUser(103, { market: 'TH' });
      for (let i = 0; i < 10; i += 1) {
        await pool.query(
          `INSERT INTO "${schema}".withdraws
            (id, user_id, user_id_kind, market, status, status_kind, method, currency, amount_total, amount_net, percent_fee, idempotency_key, conversion_id)
           VALUES
            ($1, $2, 'objectid', 'TH', $3, NULL, 'bank_transfer', 'THB', 100, 100, 0, $4, '{}'::bigint[])`,
          [
            oidHex(10301 + i),
            userId,
            i % 2 === 0 ? 'rejected' : 'returned',
            i === 0 ? 'account-closure:v1' : `account-closure:v1:${i + 1}`,
          ],
        );
      }

      await expect(
        store.hasBlockingAccountClosurePayout(
          userId,
          'account-closure:v1',
          undefined,
        ),
      ).resolves.toBe(false);
    });
  });
}

describePostgres('PostgresWithdrawStoreAdapter', () => {
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('wstore');
    brokenSchema = await server.createSchema('wstorebroken');
    pool = server.newPool(6);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeWithdrawStoreContract(
    'PostgreSQL 19 (UTC)',
    () => pool,
    () => schema,
    () => brokenSchema,
  );

  describeZones(`TimeZone ${ZONE}`, () => {
    let zonePool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query<{ name: string }>(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = current.rows[0].name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonePool = server.newPool(6);
      const { rows } = await zonePool.query<{ TimeZone: string }>(
        'SHOW TimeZone',
      );
      expect(rows[0]?.TimeZone).toBe(ZONE);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeWithdrawStoreContract(
      `PostgreSQL 19 (${ZONE})`,
      () => zonePool,
      () => schema,
      () => brokenSchema,
    );
  });
});
