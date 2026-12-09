import { Logger } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { MongoAdminActivityAdapter } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { registerSchedulerLockHolder } from 'src/common/legacy-cron-gate';
import {
  type WriteFence,
  captureSchedulerFence,
  registerSchedulerFenceSource,
} from 'src/common/scheduler-lock/scheduler-fence';
import {
  SchedulerLock,
  SchedulerLockSchema,
} from 'src/common/scheduler-lock/scheduler-lock.schema';
import { SCHEDULER_LOCK_KEY } from 'src/common/scheduler-lock/scheduler-lock.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { schedulerLockTakeover } from 'src/test-support/scheduler-lock-takeover';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { UserService } from 'src/user/user.service';

import { MongoAccountClosurePayoutAdapter } from './account-closure-payout.mongo.adapter';
import { ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY } from './account-closure-payout';
import { ACCOUNT_CLOSURE_PAYOUT_CANCELLED_REASON } from './account-closure-payout-cancel';
import { AccountClosurePayoutService } from './account-closure-payout.service';
import {
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from './schemas/gogopass-benefit-redemption.schema';
import {
  WithdrawFeeCouponRedemption,
  WithdrawFeeCouponRedemptionSchema,
} from './schemas/withdraw-fee-coupon-redemption.schema';
import {
  WithdrawFeeCoupon,
  WithdrawFeeCouponSchema,
} from './schemas/withdraw-fee-coupon.schema';
import { Withdraw, WithdrawSchema } from './schemas/withdraw.schema';
import { WithdrawService } from './withdraw.service';

/**
 * #6358 Part 2, D (row 13): the closure payout sweep of the daily deletion
 * run, under the scheduler write fence, on a REAL replica set. The cron is
 * the real `UserService.purgeDueAccountDeletionsCron`, the sweep the real
 * `AccountClosurePayoutService.sweepCancelledDeletions`, and each reject the
 * real `WithdrawService.rejectAccountClosurePayoutOnCancel` on the real
 * schemas; only the services the run never reaches here are left out.
 *
 * - After a takeover, the sweep's next reject is refused before the member
 *   lock: no status change, no member-lock bump, no activity row, and the
 *   sweep ends there.
 * - While the run holds the lock, the sweep rejects as it does today, and
 *   each reject's first write is the fence check.
 * - The fence is the one captured when the run started: lost and taken back
 *   mid-run (the counter rose twice), the rest of the run is refused.
 * - The member's own cancel carries no fence, held or not.
 * - With SCHEDULER_LOCK_ENABLED not exactly `1`, nothing reads or writes
 *   `scheduler_locks` (command monitor).
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set URI. Run it
 * with `npm run test:mongo -w gogocash-api --
 * src/withdraw/account-closure-sweep-takeover.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Untyped on purpose: tsc stays fast and the cases assert plain values. */
type AnyModel = Model<any>;
type Sent = { name: string; collection: string; txn: string | null };
type RejectArgs = Parameters<
  WithdrawService['rejectAccountClosurePayoutOnCancel']
>;

const WRITES = new Set(['insert', 'update', 'delete', 'findAndModify']);
const DAY_MS = 86_400_000;
/**
 * Clock pinned past 2026-12-01T03:00Z (#6937) so the spec is independent of the
 * real wall clock. Only `Date` is faked so Mongoose and the MongoDB driver keep
 * real timers, microtasks, and `hrtime`.
 */
const PINNED_NOW = new Date('2026-12-15T03:00:00.000Z');

function pinClock(now: Date = PINNED_NOW): void {
  jest.useFakeTimers({
    now,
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

describeLocalMongo(
  'closure payout sweep under the scheduler write fence (#6358 Part 2 D)',
  () => {
    jest.setTimeout(60_000);
    const database = `closure_sweep_fence_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let withdrawModel: AnyModel;
    let activityModel: AnyModel;
    let userModel: AnyModel;
    let lockModel: Model<SchedulerLock>;
    let takeover: ReturnType<typeof schedulerLockTakeover>;
    let userService: UserService;
    /** Every command this connection sent to a collection, in order. */
    const sent: Sent[] = [];
    /** Every reject the sweep or a cancel asked for, in order. */
    const rejects: RejectArgs[] = [];
    /** Runs before each reject: a takeover lands here. */
    let beforeReject: ((call: number) => Promise<void>) | undefined;
    /** Runs after a reject committed, before the sweep moves on. */
    let afterReject: ((call: number) => Promise<void>) | undefined;
    const savedEnv = {
      cron: process.env.CRON_ENABLED,
      lock: process.env.SCHEDULER_LOCK_ENABLED,
    };

    const lockCommands = () =>
      sent.filter((command) => command.collection === 'scheduler_locks');
    /** The commands of each transaction, in the order the transactions began. */
    function transactions(): Sent[][] {
      const byTxn = new Map<string, Sent[]>();
      for (const command of sent) {
        if (command.txn === null) continue;
        byTxn.set(command.txn, [...(byTxn.get(command.txn) ?? []), command]);
      }
      return [...byTxn.values()];
    }
    const isWrite = (command: Sent) => WRITES.has(command.name);
    const lockRecord = () =>
      lockModel
        .findById(SCHEDULER_LOCK_KEY)
        .lean<SchedulerLock & { fenced_writes?: number }>();

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      const hello = await connection.db.admin().command({ hello: 1 });
      if (connection.db.databaseName !== database || !hello.setName) {
        throw new Error(
          'This suite needs a loopback replica set and its own database.',
        );
      }
      connection.getClient().on('commandStarted', (event) => {
        const collection = event.command?.[event.commandName];
        if (typeof collection !== 'string') return;
        // A retryable write outside a transaction carries a txnNumber too;
        // only a command inside a transaction says `autocommit: false`.
        const inTransaction = event.command.autocommit === false;
        sent.push({
          name: event.commandName,
          collection,
          txn: inTransaction
            ? `${event.command.lsid?.id?.toString('hex')}:${String(
                event.command.txnNumber,
              )}`
            : null,
        });
      });
      withdrawModel = connection.model(
        Withdraw.name,
        WithdrawSchema,
      ) as AnyModel;
      activityModel = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      ) as AnyModel;
      userModel = connection.model(User.name, UserSchema) as AnyModel;
      lockModel = connection.model<SchedulerLock>(
        SchedulerLock.name,
        SchedulerLockSchema,
      );
      const gogopass = connection.model(
        GoGoPassBenefitRedemption.name,
        GoGoPassBenefitRedemptionSchema,
      );
      const couponRedemptions = connection.model(
        WithdrawFeeCouponRedemption.name,
        WithdrawFeeCouponRedemptionSchema,
      );
      const coupons = connection.model(
        WithdrawFeeCoupon.name,
        WithdrawFeeCouponSchema,
      );
      for (const model of Object.values(connection.models)) {
        await connection.createCollection(model.collection.collectionName);
      }
      await Promise.allSettled(
        Object.values(connection.models).map((model) => model.init()),
      );

      // The fields `rejectAccountClosurePayoutOnCancel` reads off the
      // service; the method itself is the real one.
      const withdrawFields = {
        // #6405 Part 20b: the cancel reads and writes through the port, in
        // one TransactionPort run; the saved methods are never read.
        accountClosurePayouts: new MongoAccountClosurePayoutAdapter(
          userModel as never,
          withdrawModel as never,
          {} as never,
        ),
        transactions: new MongoTransactionAdapter(connection),
        adminActivity: new AdminActivityService(
          new MongoAdminActivityAdapter(activityModel as never),
        ),
        gogopassBenefitRedemptionModel: gogopass,
        withdrawFeeCouponRedemptionModel: couponRedemptions,
        withdrawFeeCouponModel: coupons,
      };
      const withdrawService = {
        rejectAccountClosurePayoutOnCancel: async (...args: RejectArgs) => {
          rejects.push(args);
          const call = rejects.length;
          await beforeReject?.(call);
          const outcome =
            await WithdrawService.prototype.rejectAccountClosurePayoutOnCancel.apply(
              withdrawFields as never,
              args,
            );
          await afterReject?.(call);
          return outcome;
        },
      };
      // The required services the run reaches only for an account due for
      // erasure; there is none here.
      const unreached = {} as never;
      userService = new UserService(
        userModel as never,
        unreached,
        unreached,
        unreached,
        unreached,
        unreached,
      );
      const closurePayouts = new AccountClosurePayoutService(
        withdrawFields.accountClosurePayouts,
        withdrawService as never,
        unreached,
        userService,
      );
      // Boot: hands the cancel and the sweep to UserService.
      closurePayouts.onModuleInit();
    });

    beforeEach(async () => {
      pinClock();
      await Promise.all([
        withdrawModel.deleteMany({}),
        activityModel.deleteMany({}),
        userModel.deleteMany({}),
        lockModel.deleteMany({}),
      ]);
      delete process.env.CRON_ENABLED;
      process.env.SCHEDULER_LOCK_ENABLED = '1';
      takeover = schedulerLockTakeover(lockModel);
      beforeReject = undefined;
      afterReject = undefined;
      rejects.length = 0;
      sent.length = 0;
    });

    afterEach(async () => {
      jest.useRealTimers();
      await takeover.stopAll();
      registerSchedulerFenceSource(null);
      registerSchedulerLockHolder(null);
      jest.restoreAllMocks();
    });

    afterAll(async () => {
      for (const [key, value] of [
        ['CRON_ENABLED', savedEnv.cron],
        ['SCHEDULER_LOCK_ENABLED', savedEnv.lock],
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
    });

    /**
     * A member with an unsent closure payout (and a MyCashback half when
     * `withHalf`). Their deletion was cancelled unless `deletionPending`.
     */
    async function file(
      options: { withHalf?: boolean; deletionPending?: boolean } = {},
    ): Promise<{ member: string; payout: Types.ObjectId }> {
      const member = new Types.ObjectId();
      const payout = new Types.ObjectId();
      await userModel.collection.insertOne({
        _id: member,
        market: 'TH',
        withdraw_lock_seq: 0,
        anonymized_at: null,
        deletion_requested_at: options.deletionPending
          ? new Date(PINNED_NOW.getTime() - 29 * DAY_MS)
          : null,
        deletion_scheduled_for: options.deletionPending
          ? new Date(PINNED_NOW.getTime() + DAY_MS)
          : null,
      });
      await withdrawModel.collection.insertOne({
        _id: payout,
        user_id: member,
        idempotency_key: ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
        method: 'bank_transfer',
        status: 'pending',
        currency: 'THB',
        amount_net: 1234.56,
        amount_total: 1234.56,
        withdraw_fee_final: 0,
        account_closure_payout: true,
      });
      if (options.withHalf) {
        await withdrawModel.collection.insertOne({
          user_id: member,
          parent_withdraw_id: payout,
          mycashback_voided_at: null,
          method: 'bank_transfer',
          status: 'pending',
          currency: 'THB',
          amount_total: 100,
        });
      }
      return { member: member.toHexString(), payout };
    }

    /** The member's payout rows (parent first) and lock counter. */
    async function stateOf(member: string) {
      const id = new Types.ObjectId(member);
      const rows = await withdrawModel.collection
        .find({ user_id: id })
        .sort({ parent_withdraw_id: 1 })
        .toArray();
      const [user] = await userModel.collection.find({ _id: id }).toArray();
      return {
        statuses: rows.map((row) => row.status),
        reason: rows[0]?.rejection_reason,
        lockSeq: user?.withdraw_lock_seq,
      };
    }

    const UNTOUCHED = {
      statuses: ['pending'],
      reason: undefined,
      lockSeq: 0,
    };
    const REJECTED = {
      statuses: ['rejected'],
      reason: ACCOUNT_CLOSURE_PAYOUT_CANCELLED_REASON,
      lockSeq: 1,
    };

    function logSpies() {
      return {
        warn: jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined),
        error: jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined),
        log: jest
          .spyOn(Logger.prototype, 'log')
          .mockImplementation(() => undefined),
      };
    }
    const lines = (spy: jest.SpyInstance) =>
      spy.mock.calls.map((call) => String(call[0]));

    it('a takeover before the next reject: refused before the member lock, nothing commits, the sweep ends', async () => {
      await takeover.hold();
      const one = await file({ withHalf: true });
      const two = await file();
      sent.length = 0;
      let b: Awaited<ReturnType<typeof takeover.takeOver>> | undefined;
      // The run captured its fence when the cron started; another process
      // takes the lock over before the sweep's first reject.
      beforeReject = async (call) => {
        if (call === 1) b = await takeover.takeOver();
      };
      const logs = logSpies();

      await expect(
        userService.purgeDueAccountDeletionsCron(),
      ).resolves.toBeUndefined();

      // The sweep ended at the refusal: the second member was never tried.
      expect(rejects).toHaveLength(1);
      expect(rejects[0][1]).toBe('daily_sweep');
      expect(await stateOf(one.member)).toEqual({
        ...UNTOUCHED,
        statuses: ['pending', 'pending'],
      });
      expect(await stateOf(two.member)).toEqual(UNTOUCHED);
      expect(await activityModel.countDocuments({})).toBe(0);
      expect(await lockRecord()).toMatchObject({
        owner_token: b!.ownerToken,
        counter: 2,
      });
      expect((await lockRecord())?.fenced_writes).toBeUndefined();
      // The refused transaction sent no write but its fence check (once, or
      // twice when a takeover lands after its snapshot and it retries): no
      // member lock, no payout write, no activity row was ever sent.
      expect([
        ...new Set(
          transactions()
            .flat()
            .filter(isWrite)
            .map((command) => `${command.name} ${command.collection}`),
        ),
      ]).toEqual(['update scheduler_locks']);
      expect(lines(logs.warn)).toEqual([
        'account_closure_payout sweep scheduler_fence_refused found=2 rejected=0 kept=0 failed=0',
      ]);
      expect(lines(logs.error)).toEqual([]);

      // Control: the same run with no fence rejects both, so the refusal
      // above came from the fence.
      delete process.env.SCHEDULER_LOCK_ENABLED;
      beforeReject = undefined;
      await userService.purgeDueAccountDeletionsCron();
      expect(await stateOf(one.member)).toEqual({
        ...REJECTED,
        statuses: ['rejected', 'rejected'],
      });
      expect(await stateOf(two.member)).toEqual(REJECTED);
    });

    it('a takeover that commits after the transaction took its snapshot: write conflict, a retry that checks the fence again and is refused, nothing committed', async () => {
      await takeover.hold();
      const real = captureSchedulerFence()!;
      expect(real).not.toBeNull();
      // The run's fence, with a takeover slipped into the first attempt:
      // the attempt reads the lock record in its session (its snapshot is
      // now taken), B takes the lock over and commits, then the real check
      // runs against a record that changed after the snapshot.
      const checks: string[] = [];
      const run: WriteFence = {
        async assertInSession(session) {
          if (checks.length === 0) {
            await lockModel
              .findById(SCHEDULER_LOCK_KEY)
              .session(session)
              .lean();
            await takeover.takeOver();
          }
          try {
            await real.assertInSession(session);
            checks.push(`reject ${rejects.length}: passed`);
          } catch (error) {
            const failure = error as Error & {
              code?: number;
              hasErrorLabel?: (label: string) => boolean;
            };
            checks.push(
              `reject ${rejects.length}: ${failure.name} ${String(
                failure.code ?? '',
              )} ${String(
                failure.hasErrorLabel?.('TransientTransactionError') ?? false,
              )}`,
            );
            throw error;
          }
        },
        assertHeld: () => real.assertHeld(),
      };
      registerSchedulerFenceSource(() => run);
      const one = await file({ withHalf: true });
      const two = await file();
      sent.length = 0;
      const logs = logSpies();

      await userService.purgeDueAccountDeletionsCron();

      // The first reject's attempt 1 conflicts (WriteConflict 112,
      // transient), withTransaction runs the work again, and attempt 2
      // checks the fence again and is refused.
      expect(checks).toEqual([
        'reject 1: MongoServerError 112 true',
        'reject 1: WriteFenceLostError  false',
      ]);
      expect(rejects).toHaveLength(1);
      expect(await stateOf(one.member)).toEqual({
        ...UNTOUCHED,
        statuses: ['pending', 'pending'],
      });
      expect(await stateOf(two.member)).toEqual(UNTOUCHED);
      expect(await activityModel.countDocuments({})).toBe(0);
      expect((await lockRecord())?.fenced_writes).toBeUndefined();
      // Two attempts, and neither sent a write but its fence check.
      const attempts = transactions().map((commands) =>
        commands
          .filter(isWrite)
          .map((command) => `${command.name} ${command.collection}`),
      );
      expect(attempts.length).toBeGreaterThanOrEqual(2);
      expect([...new Set(attempts.flat())]).toEqual(['update scheduler_locks']);
      expect(lines(logs.warn)).toEqual([
        'account_closure_payout sweep scheduler_fence_refused found=2 rejected=0 kept=0 failed=0',
      ]);
      expect(lines(logs.error)).toEqual([]);
    });

    it('while the run holds the lock, the sweep rejects as today, and the first write of each reject is the fence check', async () => {
      const a = await takeover.hold();
      const one = await file({ withHalf: true });
      const two = await file();
      sent.length = 0;

      await userService.purgeDueAccountDeletionsCron();

      expect(rejects.map(([, source]) => source)).toEqual([
        'daily_sweep',
        'daily_sweep',
      ]);
      expect(await stateOf(one.member)).toEqual({
        ...REJECTED,
        statuses: ['rejected', 'rejected'],
      });
      expect(await stateOf(two.member)).toEqual(REJECTED);
      const activity = await activityModel.collection.find({}).toArray();
      expect(activity.map((row) => row.metadata?.source)).toEqual([
        'daily_sweep',
        'daily_sweep',
      ]);
      expect(await lockRecord()).toMatchObject({
        owner_token: a.ownerToken,
        counter: 1,
        fenced_writes: 2,
      });
      const txns = transactions();
      expect(txns).toHaveLength(2);
      for (const commands of txns) {
        const writes = commands
          .filter(isWrite)
          .map((command) => `${command.name} ${command.collection}`);
        expect(writes[0]).toBe('update scheduler_locks');
        expect(writes.indexOf('findAndModify users')).toBeGreaterThan(0);
        expect(
          writes.filter((write) => write === 'update scheduler_locks'),
        ).toHaveLength(1);
      }
    });

    it('a fence captured when the run started stays refused after the lock was lost and taken back mid-run', async () => {
      const a = await takeover.hold();
      await file();
      await file();
      // After the first reject committed, before the sweep moves on: B takes
      // the lock, then A takes it back. Same owner token as at the start,
      // but the counter rose twice. A fence taken now would be counter 3's.
      afterReject = async (call) => {
        if (call !== 1) return;
        await takeover.takeOver();
        await takeover.expire();
        expect(await a.tryAcquire()).toBe(true);
        expect(a.fencingToken).toBe(3);
      };
      const logs = logSpies();

      await userService.purgeDueAccountDeletionsCron();

      expect(rejects).toHaveLength(2);
      const [[first], [second]] = rejects;
      expect(await stateOf(first)).toEqual(REJECTED);
      expect(await stateOf(second)).toEqual(UNTOUCHED);
      expect(await lockRecord()).toMatchObject({
        owner_token: a.ownerToken,
        counter: 3,
        fenced_writes: 1,
      });
      expect(lines(logs.warn)).toEqual([
        'account_closure_payout sweep scheduler_fence_refused found=2 rejected=1 kept=0 failed=0',
      ]);

      // The next run starts while A holds counter 3, so its fence is that
      // counter's, and the payout is taken back.
      afterReject = undefined;
      await userService.purgeDueAccountDeletionsCron();
      expect(await stateOf(second)).toEqual(REJECTED);
      expect((await lockRecord())?.fenced_writes).toBe(2);
    });

    it("the member's own cancel carries no fence: it rejects as today and sends nothing to scheduler_locks, held or not", async () => {
      await takeover.hold();
      const held = await file({ deletionPending: true, withHalf: true });
      const after = await file({ deletionPending: true });
      sent.length = 0;

      await expect(
        userService.cancelAccountDeletion(held.member),
      ).resolves.toEqual({ cancelled: true });
      expect(await stateOf(held.member)).toEqual({
        ...REJECTED,
        statuses: ['rejected', 'rejected'],
      });

      // This process no longer holds the lock: a fence would refuse here.
      await takeover.takeOver();
      sent.length = 0;
      await expect(
        userService.cancelAccountDeletion(after.member),
      ).resolves.toEqual({ cancelled: true });
      expect(await stateOf(after.member)).toEqual(REJECTED);

      expect(rejects).toEqual([[held.member], [after.member]]);
      const activity = await activityModel.collection.find({}).toArray();
      expect(activity.map((row) => row.metadata?.source)).toEqual([
        'cancel',
        'cancel',
      ]);
      expect(lockCommands()).toEqual([]);
      expect((await lockRecord())?.fenced_writes).toBeUndefined();
    });

    describe('SCHEDULER_LOCK_ENABLED unset or not 1', () => {
      it.each([undefined, '', '0', 'true', ' 1'])(
        'with the switch at %j the sweep and the cancel reject as today and nothing reads or writes scheduler_locks',
        async (value) => {
          if (value === undefined) delete process.env.SCHEDULER_LOCK_ENABLED;
          else process.env.SCHEDULER_LOCK_ENABLED = value;
          const source = jest.fn(() => null);
          const lockService = takeover.owner();
          await lockService.start();
          registerSchedulerFenceSource(source);
          const swept = await file({ withHalf: true });
          const cancelled = await file({ deletionPending: true });
          const logs = logSpies();
          sent.length = 0;

          await expect(
            userService.purgeDueAccountDeletionsCron(),
          ).resolves.toBeUndefined();
          expect(await stateOf(cancelled.member)).toEqual(UNTOUCHED);
          expect(lines(logs.error)).toEqual([]);

          await userService.cancelAccountDeletion(cancelled.member);

          expect(await stateOf(swept.member)).toEqual({
            ...REJECTED,
            statuses: ['rejected', 'rejected'],
          });
          expect(await stateOf(cancelled.member)).toEqual(REJECTED);
          expect(source).not.toHaveBeenCalled();
          expect(lockCommands()).toEqual([]);
          expect(await lockModel.countDocuments({})).toBe(0);
        },
      );

      it('under the pinned post-2026-12-01 clock (#6937), a pending deletion stays untouched until due and hits erasure once due', async () => {
        delete process.env.SCHEDULER_LOCK_ENABLED;
        const swept = await file({ withHalf: true });
        const pending = await file({ deletionPending: true });
        const logs = logSpies();

        await expect(
          userService.purgeDueAccountDeletionsCron(),
        ).resolves.toBeUndefined();

        expect(rejects).toEqual([[swept.member, 'daily_sweep']]);
        expect(await stateOf(swept.member)).toEqual({
          ...REJECTED,
          statuses: ['rejected', 'rejected'],
        });
        expect(await stateOf(pending.member)).toEqual(UNTOUCHED);
        expect(lines(logs.error)).toEqual([]);

        // Guard (#7296 review L1): advancing the clock to deletion_scheduled_for
        // enters erasure for the pending member against the unreached stub.
        jest.setSystemTime(new Date(PINNED_NOW.getTime() + DAY_MS));
        await expect(
          userService.purgeDueAccountDeletionsCron(),
        ).resolves.toBeUndefined();

        expect(rejects).toEqual([[swept.member, 'daily_sweep']]);
        expect(await stateOf(pending.member)).toEqual(UNTOUCHED);
        expect(lines(logs.error)).toContainEqual(
          expect.stringContaining(
            `quest_task_activities purge failed for user ${pending.member}`,
          ),
        );
      });
    });
  },
);
