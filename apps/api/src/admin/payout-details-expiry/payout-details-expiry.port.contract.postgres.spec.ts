import { randomBytes } from 'node:crypto';

import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { PostgresSchedulerLockAdapter } from 'src/common/scheduler-lock/scheduler-lock.postgres.adapter';
import {
  WriteFenceLostError,
  runWithWriteFence,
} from 'src/common/scheduler-lock/scheduler-fence';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { WithdrawalsBrakeError } from 'src/withdraw/withdraw-gate';
import { PAYOUT_DETAILS_EXPIRED_REJECTION_CODE } from 'src/withdraw/withdraw-rejection-code';
import { AWAITING_PAYOUT_DETAILS } from 'src/withdraw/withdraw-status';

import {
  NOTICE_TOLERANCE_MS,
  PAYOUT_CORRECTION_WINDOW_MS,
} from './payout-details-expiry';
import { PayoutDetailsExpiryBlockedError } from './payout-details-expiry.port';
import { PostgresPayoutDetailsExpiryAdapter } from './payout-details-expiry.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[payout-details-expiry postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function hexId(): string {
  return randomBytes(12).toString('hex');
}

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  for (const table of [
    'withdraws',
    'users',
    'gogopass_benefit_redemptions',
    'withdraw_fee_coupon_redemptions',
    'withdraw_fee_coupons',
    'admin_activity_events',
  ]) {
    await pool.query(
      `CREATE OR REPLACE VIEW "${brokenSchema}".${table} AS SELECT 1 WHERE (1 / 0) = 0`,
    );
  }
}

describePostgres(
  'PostgresPayoutDetailsExpiryAdapter contract on PostgreSQL (Wave 3E-2c)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('payoutexpiry');
      brokenSchema = await server.createSchema('payoutexpirybroken');
      pool = server.newPool(8);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    beforeEach(async () => {
      await pool.query(
        `TRUNCATE "${schema}".withdraws, "${schema}".users, "${schema}".gogopass_benefit_redemptions, "${schema}".withdraw_fee_coupon_redemptions, "${schema}".withdraw_fee_coupons, "${schema}".admin_activity_events, "${schema}".scheduler_locks CASCADE`,
      );
    });

    async function seedUser(input: {
      id?: string;
      email?: string | null;
      emailVerified?: boolean | null;
    }): Promise<string> {
      const id = input.id ?? hexId();
      await pool.query(
        `INSERT INTO "${schema}".users (
          id, id_firebase, email, email_verified, market, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, 'TH', now(), now())`,
        [
          id,
          `fb-${id}`,
          input.email === undefined ? `${id}@example.com` : input.email,
          input.emailVerified === undefined ? true : input.emailVerified,
        ],
      );
      return id;
    }

    async function seedWithdraw(input: {
      id?: string;
      userId: string;
      status?: string;
      method?: string;
      amountTotal?: string;
      feeFinal?: string;
      couponId?: string | null;
      parentId?: string | null;
      voidedAt?: Date | null;
      requestedAt?: Date | null;
      expiresAt?: Date | null;
      noticedAt?: Date | null;
      remindedAt?: Date | null;
      createdAt?: Date;
    }): Promise<string> {
      const id = input.id ?? hexId();
      await pool.query(
        `INSERT INTO "${schema}".withdraws (
          id, user_id, amount_total, amount_net, percent_fee, status, method,
          conversion_id, currency, withdraw_fee_final, coupon_id,
          parent_withdraw_id, mycashback_voided_at,
          payout_correction_requested_at, payout_correction_expires_at,
          payout_correction_noticed_at, payout_correction_reminded_at,
          created_at, updated_at
        ) VALUES (
          $1, $2, $3, $3, 0, $4, $5,
          ARRAY[1]::bigint[], 'THB', $6, $7,
          $8, $9,
          $10, $11, $12, $13,
          $14, $14
        )`,
        [
          id,
          input.userId,
          input.amountTotal ?? '250.00',
          input.status ?? AWAITING_PAYOUT_DETAILS,
          input.method ?? 'bank_transfer',
          input.feeFinal ?? '10.00',
          input.couponId ?? null,
          input.parentId ?? null,
          input.voidedAt ?? null,
          input.requestedAt ?? null,
          input.expiresAt ?? null,
          input.noticedAt ?? null,
          input.remindedAt ?? null,
          input.createdAt ?? new Date('2026-11-01T00:00:00.000Z'),
        ],
      );
      return id;
    }

    it('rejects an invalid schema identifier', () => {
      expect(
        () => new PostgresPayoutDetailsExpiryAdapter(pool, 'bad-schema!'),
      ).toThrow(/schema/i);
    });

    function runCoreSuite(getPool: () => Pool) {
      it('queries awaiting groups, rows, counts, accounts, and live companions', async () => {
        const adapter = new PostgresPayoutDetailsExpiryAdapter(
          getPool(),
          schema,
        );
        const u1 = await seedUser({
          email: 'u1@test.local',
          emailVerified: true,
        });
        const u2 = await seedUser({
          email: 'u2@test.local',
          emailVerified: false,
        });

        const asked = new Date('2026-11-01T03:00:00.000Z');
        const noticed = new Date('2026-11-02T00:00:00.000Z');
        const expires = new Date(
          noticed.getTime() + PAYOUT_CORRECTION_WINDOW_MS - NOTICE_TOLERANCE_MS,
        );

        const w1 = await seedWithdraw({
          userId: u1,
          requestedAt: asked,
          noticedAt: noticed,
          expiresAt: expires,
          createdAt: new Date('2026-11-01T01:00:00.000Z'),
        });
        await seedWithdraw({
          userId: u2,
          createdAt: new Date('2026-11-01T02:00:00.000Z'),
        });
        // Companion (live) and companion (voided)
        await seedWithdraw({
          userId: u1,
          parentId: w1,
          amountTotal: '45.50',
        });
        await seedWithdraw({
          userId: u1,
          parentId: w1,
          amountTotal: '99.00',
          voidedAt: new Date('2026-11-03T00:00:00.000Z'),
        });

        const groups = await adapter.groupAwaitingByUser({
          status: AWAITING_PAYOUT_DETAILS,
          method: 'bank_transfer',
          parent_withdraw_id: null,
        });
        expect(groups).toHaveLength(2);

        const guardCount = await adapter.countAwaitingRows({
          status: AWAITING_PAYOUT_DETAILS,
          method: 'bank_transfer',
          parent_withdraw_id: null,
          payout_correction_noticed_at: { $ne: null },
          $expr: {
            $gte: [
              '$payout_correction_expires_at',
              {
                $add: [
                  '$payout_correction_noticed_at',
                  PAYOUT_CORRECTION_WINDOW_MS - NOTICE_TOLERANCE_MS,
                ],
              },
            ],
          },
        });
        expect(guardCount).toBe(1);

        const rows = await adapter.findAwaitingRows(
          {
            status: AWAITING_PAYOUT_DETAILS,
            method: 'bank_transfer',
            parent_withdraw_id: null,
            user_id: { $nin: [new Types.ObjectId(u2)], $ne: null },
          },
          { createdAt: 1 },
          10,
        );
        expect(rows).toHaveLength(1);
        expect(String(rows[0]!._id)).toBe(w1);
        expect(rows[0]!.amount_total).toBe(250);
        expect(rows[0]!.withdraw_fee_final).toBe(10);

        const accounts = await adapter.findAccountsByIds([
          new Types.ObjectId(u1),
          new Types.ObjectId(u2),
        ]);
        expect(accounts).toHaveLength(2);

        const companions = await adapter.findLiveCompanions([
          new Types.ObjectId(w1),
        ]);
        expect(companions).toHaveLength(1);
        expect(companions[0]!.amount_total).toBe(45.5);
      });

      it('enforces compare-and-set clock stamps, notices, reminders, and clears', async () => {
        const adapter = new PostgresPayoutDetailsExpiryAdapter(
          getPool(),
          schema,
        );
        const u1 = await seedUser({});
        const requestedAt = new Date('2026-11-01T05:00:00.000Z');
        const w1 = await seedWithdraw({ userId: u1, requestedAt });
        const oid = new Types.ObjectId(w1);
        const t1 = new Date('2026-11-17T00:00:00.000Z');
        const t2 = new Date('2026-11-18T00:00:00.000Z');
        const n1 = new Date('2026-11-02T00:00:00.000Z');
        const r1 = new Date('2026-11-13T00:00:00.000Z');

        // Wrong requestedAt fails CAS
        expect(
          await adapter.compareAndSetStampDeadline({
            id: oid,
            requestedAt: null,
            expiresAt: t1,
          }),
        ).toBe(false);

        expect(
          await adapter.compareAndSetStampDeadline({
            id: oid,
            requestedAt,
            expiresAt: t1,
          }),
        ).toBe(true);
        // Double-stamp rejected
        expect(
          await adapter.compareAndSetStampDeadline({
            id: oid,
            requestedAt,
            expiresAt: t2,
          }),
        ).toBe(false);

        // Restart before notice
        expect(
          await adapter.compareAndSetRestartDeadline({
            id: oid,
            previousExpiresAt: t1,
            requestedAt,
            restarted: t2,
          }),
        ).toBe(true);

        // Reminder requires noticed_at
        expect(
          await adapter.claimReminder({
            id: oid,
            expiresAt: t2,
            requestedAt,
            remindedAt: r1,
          }),
        ).toBe(false);

        await adapter.recordDeadlineNoticeSent({
          id: oid,
          expiresAt: t2,
          requestedAt,
          noticedAt: n1,
        });
        expect(
          await adapter.claimReminder({
            id: oid,
            expiresAt: t2,
            requestedAt,
            remindedAt: r1,
          }),
        ).toBe(true);
        expect(
          await adapter.claimReminder({
            id: oid,
            expiresAt: t2,
            requestedAt,
            remindedAt: r1,
          }),
        ).toBe(false);

        const primary = await adapter.readWithdrawPrimary(oid);
        expect(primary?.payout_correction_reminded_at?.toISOString()).toBe(
          r1.toISOString(),
        );

        expect(
          await adapter.clearRefusedNotice({
            id: oid,
            expiresAt: t2,
            noticedAt: n1,
            requestedAt,
          }),
        ).toBe(true);
        expect(
          await adapter.clearHeldClock({
            id: oid,
            expiresAt: t2,
            noticedAt: null,
            requestedAt,
          }),
        ).toBe(true);
        const cleared = await adapter.readWithdrawPrimary(oid);
        expect(cleared?.payout_correction_expires_at).toBeNull();
        expect(cleared?.payout_correction_noticed_at).toBeNull();
        expect(cleared?.payout_correction_reminded_at).toBeNull();
      });

      it('expires parent + companion, releases GoGoPass & fee coupon atomically, and serializes concurrent races', async () => {
        const adapter = new PostgresPayoutDetailsExpiryAdapter(
          getPool(),
          schema,
        );
        const u1 = await seedUser({});
        const membershipId = hexId();
        const couponId = hexId();
        const asked = new Date('2026-11-01T00:00:00.000Z');
        const expires = new Date('2026-11-17T00:00:00.000Z');

        await pool.query(
          `INSERT INTO "${schema}".withdraw_fee_coupons (
            id, code, name, currency, discount_mode, discount_value,
            quantity_used, usage_per_user, start_at, end_at
          ) VALUES ($1, 'SAVE10', 'Save 10', 'THB', 'fixed', 10, 1, 1, now() - interval '1 day', now() + interval '10 day')`,
          [couponId],
        );

        const parentId = await seedWithdraw({
          userId: u1,
          amountTotal: '300.00',
          couponId,
          requestedAt: asked,
          expiresAt: expires,
        });
        const companionId = await seedWithdraw({
          userId: u1,
          parentId,
          amountTotal: '25.50',
        });

        await pool.query(
          `INSERT INTO "${schema}".gogopass_benefit_redemptions (
            id, user_id, membership_id, withdraw_id, benefit_key,
            period_start, period_end, slot, base_fee, discount_amount, final_fee, policy_version
          ) VALUES ($1, $2, $3, $4, 'monthly_free_withdraw', now() - interval '1 day', now() + interval '20 day', 1, 15, 15, 0, 'v1')`,
          [hexId(), u1, membershipId, parentId],
        );
        await pool.query(
          `INSERT INTO "${schema}".withdraw_fee_coupon_redemptions (
            id, coupon_id, user_id, withdraw_id, code_snapshot, base_fee, discount_amount, final_fee
          ) VALUES ($1, $2, $3, $4, 'SAVE10', 10, 10, 0)`,
          [hexId(), couponId, u1, parentId],
        );

        const [first, second] = await Promise.all([
          adapter.expireOneInTransaction({
            id: new Types.ObjectId(parentId),
            requestedAt: asked,
            expiresAt: expires,
            actorId: 'system:expiry-1',
            rejectionReason: 'Expired reason',
            onFencePending: () => undefined,
            onFencePassed: () => undefined,
          }),
          adapter.expireOneInTransaction({
            id: new Types.ObjectId(parentId),
            requestedAt: asked,
            expiresAt: expires,
            actorId: 'system:expiry-2',
            rejectionReason: 'Expired reason',
            onFencePending: () => undefined,
            onFencePassed: () => undefined,
          }),
        ]);

        const results = [first, second];
        const expiredResults = results.filter((r) => r.kind === 'expired');
        const skippedResults = results.filter((r) => r.kind === 'skipped');
        expect(expiredResults).toHaveLength(1);
        expect(skippedResults).toHaveLength(1);
        expect(expiredResults[0]).toMatchObject({
          kind: 'expired',
          companionAmountTotal: 25.5,
        });

        const wdRows = await pool.query(
          `SELECT id, status, rejection_code FROM "${schema}".withdraws WHERE id = ANY($1) ORDER BY id`,
          [[parentId, companionId]],
        );
        for (const r of wdRows.rows as Array<{
          status: string;
          rejection_code: string;
        }>) {
          expect(r.status).toBe('rejected');
          expect(r.rejection_code).toBe(PAYOUT_DETAILS_EXPIRED_REJECTION_CODE);
        }

        const couponRow = await pool.query(
          `SELECT quantity_used FROM "${schema}".withdraw_fee_coupons WHERE id = $1`,
          [couponId],
        );
        expect(
          Number(
            (couponRow.rows[0] as { quantity_used: number }).quantity_used,
          ),
        ).toBe(0);

        const events = await pool.query(
          `SELECT action FROM "${schema}".admin_activity_events ORDER BY action`,
        );
        expect(
          (events.rows as Array<{ action: string }>).map((e) => e.action),
        ).toEqual([
          'withdraw.fee_coupon.restored',
          'withdraw.gogopass_benefit.released',
          'withdraw.status_changed',
        ]);
      });

      it('rolls back completely on companion_reserved, coupon inventory conflict, lost write fence, and withdrawal brake', async () => {
        const adapter = new PostgresPayoutDetailsExpiryAdapter(
          getPool(),
          schema,
        );
        const u1 = await seedUser({});
        const expires = new Date('2026-11-17T00:00:00.000Z');
        const wBlocked = await seedWithdraw({ userId: u1, expiresAt: expires });
        await seedWithdraw({
          userId: u1,
          parentId: wBlocked,
          status: 'approved',
        });

        await expect(
          adapter.expireOneInTransaction({
            id: new Types.ObjectId(wBlocked),
            requestedAt: null,
            expiresAt: expires,
            actorId: 'system:expiry',
            rejectionReason: 'Expired',
            onFencePending: () => undefined,
            onFencePassed: () => undefined,
          }),
        ).rejects.toBeInstanceOf(PayoutDetailsExpiryBlockedError);

        const afterBlocked = await adapter.readWithdrawPrimary(
          new Types.ObjectId(wBlocked),
        );
        expect(afterBlocked?.status).toBe(AWAITING_PAYOUT_DETAILS);

        // Write fence lost test with PostgresSchedulerLockAdapter
        const locks = new PostgresSchedulerLockAdapter(getPool(), schema);
        const heldSnap = await locks.createIfAbsent({
          lockKey: 'payout-details-expiry',
          ownerToken: 'owner-1',
          ttlMs: 30_000,
          callTimeoutMs: 5_000,
        });
        expect(heldSnap).not.toBe('duplicate');
        if (heldSnap === null || heldSnap === 'duplicate') {
          throw new Error('unexpected lock result');
        }
        const fence = locks.heldFence({
          lockKey: 'payout-details-expiry',
          ownerToken: 'owner-1',
          counter: heldSnap.counter,
          incarnation: heldSnap.incarnation!,
          callTimeoutMs: 5_000,
        });
        await locks.release({
          lockKey: 'payout-details-expiry',
          ownerToken: 'owner-1',
          callTimeoutMs: 5_000,
        });
        await locks.compareAndTake({
          lockKey: 'payout-details-expiry',
          ownerToken: 'owner-2',
          ttlMs: 30_000,
          callTimeoutMs: 5_000,
        });

        await expect(
          runWithWriteFence(fence, () =>
            adapter.expireOneInTransaction({
              id: new Types.ObjectId(wBlocked),
              requestedAt: null,
              expiresAt: expires,
              actorId: 'system:expiry',
              rejectionReason: 'Expired',
              onFencePending: () => undefined,
              onFencePassed: () => undefined,
            }),
          ),
        ).rejects.toBeInstanceOf(WriteFenceLostError);

        // Brake test
        const wBrake = await seedWithdraw({ userId: u1, expiresAt: expires });
        const prevBrake = process.env.WITHDRAWALS_ENABLED;
        process.env.WITHDRAWALS_ENABLED = 'false';
        try {
          await expect(
            adapter.expireOneInTransaction({
              id: new Types.ObjectId(wBrake),
              requestedAt: null,
              expiresAt: expires,
              actorId: 'system:expiry',
              rejectionReason: 'Expired',
              onFencePending: () => undefined,
              onFencePassed: () => undefined,
            }),
          ).rejects.toBeInstanceOf(WithdrawalsBrakeError);
        } finally {
          if (prevBrake === undefined) delete process.env.WITHDRAWALS_ENABLED;
          else process.env.WITHDRAWALS_ENABLED = prevBrake;
        }
        expect(
          (await adapter.readWithdrawPrimary(new Types.ObjectId(wBrake)))
            ?.status,
        ).toBe(AWAITING_PAYOUT_DETAILS);

        // Coupon conflict rollback
        const couponId = hexId();
        await pool.query(
          `INSERT INTO "${schema}".withdraw_fee_coupons (
            id, code, name, currency, discount_mode, discount_value,
            quantity_used, usage_per_user, start_at, end_at
          ) VALUES ($1, 'ZERO', 'Zero', 'THB', 'fixed', 10, 0, 1, now() - interval '1 day', now() + interval '10 day')`,
          [couponId],
        );
        const wCoupon = await seedWithdraw({
          userId: u1,
          couponId,
          expiresAt: expires,
        });
        await pool.query(
          `INSERT INTO "${schema}".withdraw_fee_coupon_redemptions (
            id, coupon_id, user_id, withdraw_id, code_snapshot, base_fee, discount_amount, final_fee
          ) VALUES ($1, $2, $3, $4, 'ZERO', 10, 10, 0)`,
          [hexId(), couponId, u1, wCoupon],
        );
        await expect(
          adapter.expireOneInTransaction({
            id: new Types.ObjectId(wCoupon),
            requestedAt: null,
            expiresAt: expires,
            actorId: 'system:expiry',
            rejectionReason: 'Expired',
            onFencePending: () => undefined,
            onFencePassed: () => undefined,
          }),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(
          (await adapter.readWithdrawPrimary(new Types.ObjectId(wCoupon)))
            ?.status,
        ).toBe(AWAITING_PAYOUT_DETAILS);
      });

      it('clears stale withdraws compat markers across deadline and expiry updates', async () => {
        const adapter = new PostgresPayoutDetailsExpiryAdapter(
          getPool(),
          schema,
        );
        const userHex = await seedUser({});
        const p = getPool();
        const requestedAt = new Date('2026-07-01T00:00:00.000Z');
        const expiresAt = new Date('2026-07-08T00:00:00.000Z');
        const wHex = await seedWithdraw({
          userId: userHex,
          requestedAt,
        });
        await p.query(
          `UPDATE "${schema}".withdraws
           SET status_kind = 'raw',
               status_raw = '"stale"',
               updated_at_kind = 'raw',
               updated_at_raw = '"stale"',
               stored_absent_keys = $2::text[],
               stored_null_keys = $3::text[],
               extra = $4::jsonb
           WHERE id = $1`,
          [
            wHex,
            [
              'payout_correction_expires_at',
              'status',
              'rejection_code',
              'rejection_reason',
              'updatedAt',
              'keep_abs',
            ],
            [
              'payout_correction_expires_at',
              'status',
              'rejection_code',
              'updated_at',
              'keep_null',
            ],
            JSON.stringify({
              __pg_raw: { status: 'stale', keep: 1 },
              __raw_fields: { rejection_code: 'stale', keep2: 2 },
              __absent_keys: ['status', 'keep_abs'],
              __null_keys: ['payout_correction_expires_at', 'keep_null'],
            }),
          ],
        );

        const oid = new Types.ObjectId(wHex);
        expect(
          await adapter.compareAndSetStampDeadline({
            id: oid,
            requestedAt,
            expiresAt,
          }),
        ).toBe(true);
        const expired = await adapter.expireOneInTransaction({
          id: oid,
          requestedAt,
          expiresAt,
          rejectionReason: 'Expired after 7 days',
          actorId: 'cron-expiry',
          onFencePending: () => undefined,
          onFencePassed: () => undefined,
        });
        expect(expired.kind).toBe('expired');

        const row = await p.query(
          `SELECT status, status_kind, status_raw, updated_at_kind, updated_at_raw,
                  stored_absent_keys, stored_null_keys, extra
           FROM ${schema}.withdraws WHERE id = $1`,
          [wHex],
        );
        expect(row.rows[0]).toMatchObject({
          status: 'rejected',
          status_kind: null,
          status_raw: null,
          updated_at_kind: null,
          updated_at_raw: null,
          stored_absent_keys: ['keep_abs'],
          stored_null_keys: ['keep_null'],
          extra: {
            __pg_raw: { keep: 1 },
            __raw_fields: { keep2: 2 },
            __absent_keys: ['keep_abs'],
            __null_keys: ['keep_null'],
          },
        });
      });

      it('surfaces errors from broken views instead of masking them', async () => {
        const broken = new PostgresPayoutDetailsExpiryAdapter(
          getPool(),
          brokenSchema,
        );
        await expect(broken.countAwaitingRows({})).rejects.toThrow();
      });
    }

    runCoreSuite(() => pool);

    describeZones(`with database TimeZone ${ZONE}`, () => {
      let zonedPool: Pool;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const current = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (current.rows[0] as { name: string }).name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonedPool = server.newPool(8);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      runCoreSuite(() => zonedPool);
    });
  },
);
