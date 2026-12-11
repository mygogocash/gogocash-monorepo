import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { PostgresSchedulerLockAdapter } from 'src/common/scheduler-lock/scheduler-lock.postgres.adapter';
import { runWithWriteFence } from 'src/common/scheduler-lock/scheduler-fence';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  findClosurePayoutsOfCancelledDeletions,
  type AccountClosurePayoutCancelSource,
} from './account-closure-payout-cancel';
import { PostgresAccountClosurePayoutAdapter } from './account-closure-payout.postgres.adapter';
import { AccountClosurePayoutService } from './account-closure-payout.service';
import { PostgresWithdrawStoreAdapter } from './withdraw-store.postgres.adapter';
import {
  assertAllRecordedStepsReplayed,
  assertPgConfiguredIfRequired,
  bootPgOfferSchema,
  describePgOfferRecorded,
  readRecordedStepJson,
  replacePgFeeCouponRedemptions,
  replacePgFeeCoupons,
  replacePgGoGoPassRedemptions,
  replacePgSchedulerLocks,
  replacePgUsers,
  replacePgWithdraws,
  truncatePgTables,
  type PgRow,
} from './testing/withdraw.recorded.postgres.kit';

assertPgConfiguredIfRequired();

const SUITE = 'account-closure-payout-cancel';

const NOW = new Date('2026-12-06T05:00:00.000Z');
const STORED = new Date('2026-11-20T03:00:00.000Z');
const VOIDED = new Date('2026-11-21T03:00:00.000Z');
const ASKED_AGAIN = new Date('2026-12-05T03:00:00.000Z');
const ERASED = new Date('2026-12-04T03:00:00.000Z');

const fixedId = (group: number, n: number) =>
  new Types.ObjectId(
    `64052b${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`,
  );

const memberId = (n: number) => fixedId(1, n);
const payoutId = (n: number) => fixedId(2, n);
const halfId = (n: number) => fixedId(3, n);
const KEY = 'account-closure:v1';
const COUPON = fixedId(4, 1);
const COUPON_REDEMPTION = fixedId(4, 2);
const GOGOPASS_REDEMPTION = fixedId(4, 3);
const MEMBERSHIP = fixedId(4, 4);
const member = (n: number) => memberId(n).toHexString();

const LOCK_KEY = 'recorded-closure-sweep';
const HELD = {
  lockKey: LOCK_KEY,
  ownerToken: 'owner-20b-a',
  counter: 3,
  incarnation: 'incarnation-20b-a',
  callTimeoutMs: 5_000,
} as const;

function memberRow(n: number, over: PgRow = {}): PgRow {
  return {
    _id: memberId(n),
    market: 'TH',
    withdraw_lock_seq: 0,
    deletion_requested_at: null,
    deletion_scheduled_for: null,
    createdAt: STORED,
    updatedAt: STORED,
    ...over,
  };
}

function payoutRow(
  n: number,
  owner: number,
  status: string,
  over: PgRow = {},
): PgRow {
  return {
    _id: payoutId(n),
    user_id: memberId(owner),
    idempotency_key: KEY,
    method: 'bank_transfer',
    status,
    currency: 'THB',
    amount_net: 1234.56,
    amount_total: 1234.56,
    withdraw_fee_final: 0,
    account_closure_payout: true,
    createdAt: STORED,
    updatedAt: STORED,
    ...over,
  };
}

function halfRow(
  n: number,
  parent: number,
  owner: number,
  status: string,
  over: PgRow = {},
): PgRow {
  return {
    _id: halfId(n),
    user_id: memberId(owner),
    parent_withdraw_id: payoutId(parent),
    mycashback_voided_at: null,
    method: 'bank_transfer',
    status,
    currency: 'THB',
    amount_total: 100,
    createdAt: STORED,
    updatedAt: STORED,
    ...over,
  };
}

function lockRow(over: PgRow = {}): PgRow {
  return {
    _id: LOCK_KEY,
    owner_token: HELD.ownerToken,
    counter: HELD.counter,
    incarnation: HELD.incarnation,
    expires_at: new Date('2026-12-06T06:00:00.000Z'),
    fenced_writes: 0,
    ...over,
  };
}

type Seed = {
  users?: PgRow[];
  withdraws?: PgRow[];
  couponRedemptions?: PgRow[];
  coupons?: PgRow[];
  gogopass?: PgRow[];
  locks?: PgRow[];
};

describePgOfferRecorded(
  'account closure payout cancel against real PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(90_000);
    const schema = 'public';
    const replayed = new Set<string>();
    let pool: Pool;
    let stop: (() => Promise<void>) | undefined;
    let savedBrake: string | undefined;

    beforeAll(async () => {
      savedBrake = process.env.WITHDRAWALS_ENABLED;
      const booted = await bootPgOfferSchema(schema);
      pool = booted.pool;
      stop = async () => {
        await booted.server.stop();
      };
    });

    afterAll(async () => {
      jest.useRealTimers();
      if (savedBrake === undefined) delete process.env.WITHDRAWALS_ENABLED;
      else process.env.WITHDRAWALS_ENABLED = savedBrake;
      await stop?.();
      assertAllRecordedStepsReplayed(SUITE, replayed);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    function freezeDate(): void {
      jest.useFakeTimers({
        now: NOW,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
    }

    async function seed(rows: Seed): Promise<void> {
      freezeDate();
      delete process.env.WITHDRAWALS_ENABLED;
      await truncatePgTables(pool, schema, ['admin_activity_events']);
      await replacePgUsers(pool, schema, rows.users ?? []);
      await replacePgWithdraws(pool, schema, rows.withdraws ?? []);
      await replacePgFeeCouponRedemptions(
        pool,
        schema,
        rows.couponRedemptions ?? [],
      );
      await replacePgFeeCoupons(pool, schema, rows.coupons ?? []);
      await replacePgGoGoPassRedemptions(pool, schema, rows.gogopass ?? []);
      await replacePgSchedulerLocks(pool, schema, rows.locks ?? []);
    }

    function storeAdapter() {
      return new PostgresWithdrawStoreAdapter(pool, schema);
    }

    function closureAdapter() {
      return new PostgresAccountClosurePayoutAdapter(pool, schema);
    }

    function locksAdapter() {
      return new PostgresSchedulerLockAdapter(pool, schema);
    }

    function sweepService(): AccountClosurePayoutService {
      const store = storeAdapter();
      const withdrawService = {
        rejectAccountClosurePayoutOnCancel: (
          userId: string,
          source: AccountClosurePayoutCancelSource = 'cancel',
        ) => store.rejectAccountClosurePayoutOnCancel(userId, source),
      };
      const activity = new AdminActivityService(
        new PostgresAdminActivityAdapter(pool, schema),
      );
      return new AccountClosurePayoutService(
        closureAdapter(),
        withdrawService as never,
        {} as never,
        activity as never,
      );
    }

    async function caught(
      run: () => Promise<unknown>,
    ): Promise<Record<string, unknown>> {
      try {
        return { returned: await run() };
      } catch (error) {
        const err = error instanceof Error ? error : new Error('unknown');
        return {
          threw: err.name,
          code: (err as { code?: unknown }).code ?? null,
          message: err.message,
        };
      }
    }

    async function rejectCall(
      userId: string,
      source: AccountClosurePayoutCancelSource = 'cancel',
      options: {
        fence?: ReturnType<PostgresSchedulerLockAdapter['heldFence']>;
        store?: PostgresWithdrawStoreAdapter;
      } = {},
    ): Promise<Record<string, unknown>> {
      const target = options.store ?? storeAdapter();
      const run = () =>
        target.rejectAccountClosurePayoutOnCancel(userId, source);
      return caught(() =>
        options.fence ? runWithWriteFence(options.fence, run) : run(),
      );
    }

    async function verifyStep(
      stepName: string,
      run: () => Promise<unknown>,
    ): Promise<void> {
      replayed.add(stepName);
      const recorded = readRecordedStepJson<{
        output: Record<string, unknown>;
        effects?: {
          activity?: Array<{ op: string; row: PgRow }>;
        };
      }>(SUITE, stepName);
      const actual = await run();
      expect(actual).toEqual(recorded.output);

      if (recorded.effects?.activity && recorded.effects.activity.length > 0) {
        const rows = await pool.query<{
          actor_type: string;
          actor_id: string | null;
          action: string;
          entity_type: string;
          entity_id: string | null;
          summary: string;
          metadata: Record<string, unknown> | null;
        }>(
          `SELECT actor_type, actor_id, action, entity_type, entity_id, summary, metadata
           FROM "${schema}".admin_activity_events
           ORDER BY occurred_at ASC, id ASC`,
        );
        const inserted = recorded.effects.activity.filter(
          (a) => a.op === 'inserted',
        );
        expect(rows.rows.length).toBeGreaterThanOrEqual(inserted.length);
        for (const item of inserted) {
          if (item.row.action === 'withdraw.status_changed') {
            const expectedEntity =
              typeof item.row.entity_id === 'string'
                ? item.row.entity_id
                : (item.row.entity_id as { $oid?: string })?.$oid;
            const match = rows.rows.find(
              (r) =>
                r.action === 'withdraw.status_changed' &&
                r.entity_id === expectedEntity,
            );
            expect(match).toBeDefined();
            expect(match?.summary).toBe(item.row.summary);
            expect(match?.metadata).toEqual(item.row.metadata);
          }
        }
      }
    }

    it('01-pending-payout-and-its-live-half-are-rejected-in-one-transaction', async () => {
      await seed({
        users: [memberRow(1), memberRow(2)],
        withdraws: [
          payoutRow(2, 2, 'pending'),
          payoutRow(1, 1, 'pending'),
          halfRow(1, 1, 1, 'pending'),
          halfRow(2, 1, 1, 'pending', { mycashback_voided_at: VOIDED }),
          halfRow(3, 1, 1, 'rejected'),
          payoutRow(3, 1, 'pending', {
            idempotency_key: 'withdraw:ordinary-20b',
            account_closure_payout: false,
          }),
        ],
      });
      await verifyStep(
        '01-pending-payout-and-its-live-half-are-rejected-in-one-transaction',
        () => rejectCall(member(1)),
      );
    });

    it('02-payout-awaiting-payout-details-with-no-half-is-rejected', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'awaiting_payout_details')],
      });
      await verifyStep(
        '02-payout-awaiting-payout-details-with-no-half-is-rejected',
        () => rejectCall(member(1)),
      );
    });

    it('03-fee-coupon-and-gogopass-slot-are-given-back-in-the-same-transaction', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending', { coupon_id: COUPON })],
        couponRedemptions: [
          {
            _id: COUPON_REDEMPTION,
            withdraw_id: payoutId(1),
            coupon_id: COUPON,
            user_id: memberId(1),
            code_snapshot: 'CLOSE20B',
            createdAt: STORED,
            updatedAt: STORED,
          },
        ],
        coupons: [
          {
            _id: COUPON,
            code: 'CLOSE20B',
            quantity: 10,
            quantity_used: 2,
            createdAt: STORED,
            updatedAt: STORED,
          },
        ],
        gogopass: [
          {
            _id: GOGOPASS_REDEMPTION,
            user_id: memberId(1),
            membership_id: MEMBERSHIP,
            withdraw_id: payoutId(1),
            benefit_key: 'free_withdrawal',
            period_start: new Date('2026-11-01T00:00:00.000Z'),
            period_end: new Date('2026-12-01T00:00:00.000Z'),
            slot: 1,
            discount_amount: 15,
            createdAt: STORED,
            updatedAt: STORED,
          },
        ],
      });
      await verifyStep(
        '03-fee-coupon-and-gogopass-slot-are-given-back-in-the-same-transaction',
        () => rejectCall(member(1)),
      );
    });

    it('11-status-stored-in-capitals-is-read-as-pending-and-matched-as-stored', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'Pending '), halfRow(1, 1, 1, 'Pending ')],
      });
      await verifyStep(
        '11-status-stored-in-capitals-is-read-as-pending-and-matched-as-stored',
        () => rejectCall(member(1)),
      );
    });

    it('04-second-cancel-after-a-reject-writes-nothing', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending'), halfRow(1, 1, 1, 'pending')],
      });
      await storeAdapter().rejectAccountClosurePayoutOnCancel(
        member(1),
        'cancel',
      );
      await truncatePgTables(pool, schema, ['admin_activity_events']);
      await verifyStep('04-second-cancel-after-a-reject-writes-nothing', () =>
        rejectCall(member(1)),
      );
    });

    it('05-returned-payout-is-already-released', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'returned')],
      });
      await verifyStep('05-returned-payout-is-already-released', () =>
        rejectCall(member(1)),
      );
    });

    it('06-approved-payout-is-left', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'approved'), halfRow(1, 1, 1, 'approved')],
      });
      await verifyStep('06-approved-payout-is-left', () =>
        rejectCall(member(1)),
      );
    });

    it('07-paid-payout-is-left', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'paid')],
      });
      await verifyStep('07-paid-payout-is-left', () => rejectCall(member(1)));
    });

    it('08-member-with-no-closure-payout-is-absent', async () => {
      await seed({
        users: [memberRow(1), memberRow(2)],
        withdraws: [
          payoutRow(2, 2, 'pending'),
          payoutRow(3, 1, 'pending', {
            idempotency_key: 'withdraw:ordinary-20b',
            account_closure_payout: false,
          }),
        ],
      });
      await verifyStep('08-member-with-no-closure-payout-is-absent', () =>
        rejectCall(member(1)),
      );
    });

    it('09-member-who-asked-to-delete-again-keeps-the-payout', async () => {
      await seed({
        users: [
          memberRow(1, {
            deletion_requested_at: ASKED_AGAIN,
            deletion_scheduled_for: new Date('2026-12-31T03:00:00.000Z'),
          }),
        ],
        withdraws: [payoutRow(1, 1, 'pending')],
      });
      await verifyStep(
        '09-member-who-asked-to-delete-again-keeps-the-payout',
        () => rejectCall(member(1)),
      );
    });

    it('10-erased-member-keeps-the-payout', async () => {
      await seed({
        users: [memberRow(1, { anonymized_at: ERASED })],
        withdraws: [payoutRow(1, 1, 'pending')],
      });
      await verifyStep('10-erased-member-keeps-the-payout', () =>
        rejectCall(member(1)),
      );
    });

    it('12-half-in-another-reserved-status-refuses-the-whole-reject', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending'), halfRow(1, 1, 1, 'approved')],
      });
      await verifyStep(
        '12-half-in-another-reserved-status-refuses-the-whole-reject',
        () => rejectCall(member(1)),
      );
    });

    it('13-half-stored-in-another-spelling-is-not-matched-and-refuses-the-reject', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'Pending'), halfRow(1, 1, 1, 'pending')],
      });
      await verifyStep(
        '13-half-stored-in-another-spelling-is-not-matched-and-refuses-the-reject',
        () => rejectCall(member(1)),
      );
    });

    it('14-accountant-approving-between-the-read-and-the-write-is-retried-and-left', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending')],
      });
      let raced = false;
      const store = storeAdapter();
      const innerClosure = closureAdapter();
      const origRead =
        innerClosure.closurePayoutsInTransaction.bind(innerClosure);
      (store as unknown as { closureAdapter: unknown }).closureAdapter =
        new Proxy(innerClosure, {
          get(target, prop, receiver) {
            if (prop === 'closurePayoutsInTransaction') {
              return async (
                tx: TransactionToken,
                ownerId: Types.ObjectId,
                key: string,
              ) => {
                const found = await origRead(tx, ownerId, key);
                if (!raced) {
                  raced = true;
                  await pool.query(
                    `UPDATE "${schema}".withdraws SET status = 'approved' WHERE id = $1`,
                    [payoutId(1).toHexString()],
                  );
                }
                return found;
              };
            }
            const val: unknown = Reflect.get(target, prop, receiver);
            return typeof val === 'function' ? val.bind(target) : val;
          },
        });
      await verifyStep(
        '14-accountant-approving-between-the-read-and-the-write-is-retried-and-left',
        async () => {
          const out = await rejectCall(member(1), 'cancel', { store });
          expect(raced).toBe(true);
          return out;
        },
      );
    });

    it('20-coupon-whose-inventory-cannot-be-restored-aborts-the-reject', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending', { coupon_id: COUPON })],
        couponRedemptions: [
          {
            _id: COUPON_REDEMPTION,
            withdraw_id: payoutId(1),
            coupon_id: COUPON,
            user_id: memberId(1),
            code_snapshot: 'CLOSE20B',
            createdAt: STORED,
            updatedAt: STORED,
          },
        ],
        coupons: [
          {
            _id: COUPON,
            code: 'CLOSE20B',
            quantity: 10,
            quantity_used: 0,
            createdAt: STORED,
            updatedAt: STORED,
          },
        ],
      });
      await verifyStep(
        '20-coupon-whose-inventory-cannot-be-restored-aborts-the-reject',
        () => rejectCall(member(1)),
      );
    });

    it('21-member-id-that-is-not-an-id-throws-before-any-command', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending')],
      });
      await verifyStep(
        '21-member-id-that-is-not-an-id-throws-before-any-command',
        () => rejectCall('not-a-member-id'),
      );
    });

    it('15-daily-sweep-reject-names-its-source', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending'), halfRow(1, 1, 1, 'pending')],
      });
      await verifyStep('15-daily-sweep-reject-names-its-source', () =>
        rejectCall(member(1), 'daily_sweep'),
      );
    });

    it('16-daily-sweep-reject-with-the-brake-set-aborts-and-writes-nothing', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending'), halfRow(1, 1, 1, 'pending')],
      });
      process.env.WITHDRAWALS_ENABLED = 'false';
      await verifyStep(
        '16-daily-sweep-reject-with-the-brake-set-aborts-and-writes-nothing',
        () => rejectCall(member(1), 'daily_sweep'),
      );
    });

    it('17-member-cancel-with-the-brake-set-still-rejects', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending')],
      });
      process.env.WITHDRAWALS_ENABLED = 'false';
      await verifyStep(
        '17-member-cancel-with-the-brake-set-still-rejects',
        () => rejectCall(member(1), 'cancel'),
      );
    });

    it('18-daily-sweep-reject-under-a-held-fence-writes-the-fence-first', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending')],
        locks: [lockRow()],
      });
      await verifyStep(
        '18-daily-sweep-reject-under-a-held-fence-writes-the-fence-first',
        () =>
          rejectCall(member(1), 'daily_sweep', {
            fence: locksAdapter().heldFence(HELD),
          }),
      );
    });

    it('19-daily-sweep-reject-under-a-lost-fence-writes-nothing', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending')],
        locks: [
          lockRow({
            owner_token: 'owner-20b-b',
            counter: HELD.counter + 1,
            incarnation: 'incarnation-20b-b',
          }),
        ],
      });
      await verifyStep(
        '19-daily-sweep-reject-under-a-lost-fence-writes-nothing',
        () =>
          rejectCall(member(1), 'daily_sweep', {
            fence: locksAdapter().heldFence(HELD),
          }),
      );
    });

    it('30-sweep-read-finds-the-unsent-payouts-of-cancelled-deletions', async () => {
      await seed({
        users: [
          memberRow(1),
          memberRow(2),
          memberRow(3, { deletion_requested_at: ASKED_AGAIN }),
          memberRow(4, { anonymized_at: ERASED }),
          memberRow(5),
          memberRow(6),
          memberRow(7),
          memberRow(8),
        ],
        withdraws: [
          payoutRow(1, 1, 'pending'),
          payoutRow(2, 2, 'awaiting_payout_details'),
          payoutRow(3, 3, 'pending'),
          payoutRow(4, 4, 'pending'),
          payoutRow(5, 5, 'approved'),
          payoutRow(6, 6, 'rejected'),
          payoutRow(7, 7, 'pending', {
            idempotency_key: 'withdraw:ordinary-20b',
            account_closure_payout: false,
          }),
          payoutRow(8, 8, 'pending', { user_id: member(8) }),
          payoutRow(9, 9, 'pending'),
        ],
      });
      await verifyStep(
        '30-sweep-read-finds-the-unsent-payouts-of-cancelled-deletions',
        () =>
          caught(() =>
            findClosurePayoutsOfCancelledDeletions(closureAdapter()),
          ),
      );
    });

    it('31-sweep-read-with-no-unsent-payout-reads-no-member', async () => {
      await seed({
        users: [memberRow(1), memberRow(2)],
        withdraws: [payoutRow(1, 1, 'approved'), payoutRow(2, 2, 'rejected')],
      });
      await verifyStep(
        '31-sweep-read-with-no-unsent-payout-reads-no-member',
        () =>
          caught(() =>
            findClosurePayoutsOfCancelledDeletions(closureAdapter()),
          ),
      );
    });

    it('32-sweep-read-skips-a-member-id-stored-as-text', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending', { user_id: member(1) })],
      });
      await verifyStep('32-sweep-read-skips-a-member-id-stored-as-text', () =>
        caught(() => findClosurePayoutsOfCancelledDeletions(closureAdapter())),
      );
    });

    it('33-sweep-read-then-reject-each-then-read-again-finds-nothing', async () => {
      await seed({
        users: [memberRow(1), memberRow(2)],
        withdraws: [
          payoutRow(1, 1, 'pending'),
          halfRow(1, 1, 1, 'pending'),
          payoutRow(2, 2, 'awaiting_payout_details'),
        ],
      });
      await verifyStep(
        '33-sweep-read-then-reject-each-then-read-again-finds-nothing',
        async () => {
          const first = (await caught(() =>
            findClosurePayoutsOfCancelledDeletions(closureAdapter()),
          )) as { returned?: string[] };
          const rejected: unknown[] = [];
          for (const userId of first.returned ?? []) {
            rejected.push(await rejectCall(userId, 'daily_sweep'));
          }
          const again = await caught(() =>
            findClosurePayoutsOfCancelledDeletions(closureAdapter()),
          );
          return { first, rejected, again };
        },
      );
    });

    it('40-service-sweep-rejects-each-found-payout-and-counts-a-refused-one-as-failed', async () => {
      await seed({
        users: [memberRow(1), memberRow(2)],
        withdraws: [
          payoutRow(1, 1, 'pending'),
          payoutRow(2, 2, 'pending'),
          halfRow(2, 2, 2, 'approved'),
        ],
      });
      await verifyStep(
        '40-service-sweep-rejects-each-found-payout-and-counts-a-refused-one-as-failed',
        () => caught(() => sweepService().sweepCancelledDeletions()),
      );
    });

    it('41-service-sweep-with-the-brake-set-reads-nothing', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending')],
      });
      process.env.WITHDRAWALS_ENABLED = 'false';
      await verifyStep(
        '41-service-sweep-with-the-brake-set-reads-nothing',
        () => caught(() => sweepService().sweepCancelledDeletions()),
      );
    });

    it('42-service-sweep-under-a-lost-fence-stops-at-the-first-reject', async () => {
      await seed({
        users: [memberRow(1), memberRow(2)],
        withdraws: [payoutRow(1, 1, 'pending'), payoutRow(2, 2, 'pending')],
        locks: [
          lockRow({
            owner_token: 'owner-20b-b',
            counter: HELD.counter + 1,
            incarnation: 'incarnation-20b-b',
          }),
        ],
      });
      await verifyStep(
        '42-service-sweep-under-a-lost-fence-stops-at-the-first-reject',
        () =>
          caught(() =>
            runWithWriteFence(locksAdapter().heldFence(HELD), () =>
              sweepService().sweepCancelledDeletions(),
            ),
          ),
      );
    });
  },
);
