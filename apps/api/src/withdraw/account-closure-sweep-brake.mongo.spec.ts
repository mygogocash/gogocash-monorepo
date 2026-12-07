import { Logger } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { MongoAdminActivityAdapter } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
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
 * #6758: the closure payout sweep of the daily deletion run under the master
 * brake, on a REAL replica set. The worker owns the run (CRON_ENABLED), and
 * the run reads WITHDRAWALS_ENABLED in its own process. The cron is the real
 * `UserService.purgeDueAccountDeletionsCron`, the sweep the real
 * `AccountClosurePayoutService.sweepCancelledDeletions`, and each reject the
 * real `WithdrawService.rejectAccountClosurePayoutOnCancel` on the real
 * schemas.
 *
 * - Brake set when the run starts: nothing read, nothing written, one line.
 * - Unset, or any value but the literal `false`: every payout is taken back,
 *   as today.
 * - Brake set between two members (after the first reject committed): the
 *   second is never tried and keeps its payout, status and reservation.
 * - Brake set inside a reject, after its writes and before its commit: the
 *   transaction is aborted and rolled back. No status, no MyCashback half,
 *   no coupon given back, no member-lock bump, no activity row.
 * - The member's own cancel (an API route) is not braked.
 *
 * The brake is set from the driver's command monitor at an exact command, so
 * each case names the point it lands on. Skipped unless QA_LOCAL_MONGO_URI
 * is a loopback replica set URI. Run it with `npm run test:mongo -w
 * gogocash-api -- src/withdraw/account-closure-sweep-brake.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Untyped on purpose: tsc stays fast and the cases assert plain values. */
type AnyModel = Model<any>;
type Sent = {
  name: string;
  collection: unknown;
  txn: string | null;
};
type RejectArgs = Parameters<
  WithdrawService['rejectAccountClosurePayoutOnCancel']
>;

const WRITES = new Set(['insert', 'update', 'delete', 'findAndModify']);
const ENV_NAMES = [
  'CRON_ENABLED',
  'SCHEDULER_LOCK_ENABLED',
  'WITHDRAWALS_ENABLED',
] as const;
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
  'closure payout sweep under the withdrawal brake (#6758)',
  () => {
    jest.setTimeout(60_000);
    const database = `closure_sweep_brake_${process.pid}_${Date.now()}`;
    const saved: Record<string, string | undefined> = {};
    let connection: Connection;
    let withdrawModel: AnyModel;
    let activityModel: AnyModel;
    let userModel: AnyModel;
    let couponModel: AnyModel;
    let couponRedemptionModel: AnyModel;
    let userService: UserService;
    /** Every command this connection sent, in order. */
    const sent: Sent[] = [];
    /** Every reject the sweep or a cancel asked for, in order. */
    const rejects: RejectArgs[] = [];
    /**
     * Sets WITHDRAWALS_ENABLED=false when the first command it matches
     * starts, then disarms. The command itself still runs.
     */
    let brakeOn: ((command: Sent) => boolean) | undefined;

    function transactionOf(event: {
      command?: Record<string, any>;
    }): string | null {
      // A retryable write outside a transaction carries a txnNumber too; only
      // a command inside a transaction says `autocommit: false`.
      if (event.command?.autocommit !== false) return null;
      return `${event.command.lsid?.id?.toString('hex')}:${String(
        event.command.txnNumber,
      )}`;
    }

    /** The commands of each transaction, in the order the transactions began. */
    function transactions(): Sent[][] {
      const byTxn = new Map<string, Sent[]>();
      for (const command of sent) {
        if (command.txn === null) continue;
        byTxn.set(command.txn, [...(byTxn.get(command.txn) ?? []), command]);
      }
      return [...byTxn.values()];
    }
    const describeCommand = (command: Sent) =>
      `${command.name} ${String(command.collection)}`;

    beforeAll(async () => {
      for (const name of ENV_NAMES) saved[name] = process.env[name];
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
        const command: Sent = {
          name: event.commandName,
          collection: event.command?.[event.commandName],
          txn: transactionOf(event),
        };
        sent.push(command);
        if (brakeOn?.(command)) {
          brakeOn = undefined;
          process.env.WITHDRAWALS_ENABLED = 'false';
        }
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
      const gogopass = connection.model(
        GoGoPassBenefitRedemption.name,
        GoGoPassBenefitRedemptionSchema,
      );
      couponRedemptionModel = connection.model(
        WithdrawFeeCouponRedemption.name,
        WithdrawFeeCouponRedemptionSchema,
      ) as AnyModel;
      couponModel = connection.model(
        WithdrawFeeCoupon.name,
        WithdrawFeeCouponSchema,
      ) as AnyModel;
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
        withdrawFeeCouponRedemptionModel: couponRedemptionModel,
        withdrawFeeCouponModel: couponModel,
      };
      const withdrawService = {
        rejectAccountClosurePayoutOnCancel: (...args: RejectArgs) => {
          rejects.push(args);
          return WithdrawService.prototype.rejectAccountClosurePayoutOnCancel.apply(
            withdrawFields as never,
            args,
          );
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
      await Promise.all(
        Object.values(connection.models).map((model) => model.deleteMany({})),
      );
      delete process.env.CRON_ENABLED;
      delete process.env.SCHEDULER_LOCK_ENABLED;
      delete process.env.WITHDRAWALS_ENABLED;
      brakeOn = undefined;
      rejects.length = 0;
      sent.length = 0;
    });

    afterEach(() => {
      jest.useRealTimers();
      jest.restoreAllMocks();
    });

    afterAll(async () => {
      for (const name of ENV_NAMES) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
      }
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
    });

    /**
     * A member with an unsent closure payout that used a fee coupon (its
     * redemption still reserved), and a MyCashback half. Their deletion was
     * cancelled unless `deletionPending`.
     */
    async function file(
      options: { deletionPending?: boolean } = {},
    ): Promise<{ member: string; payout: Types.ObjectId }> {
      const member = new Types.ObjectId();
      const payout = new Types.ObjectId();
      const coupon = new Types.ObjectId();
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
      await withdrawModel.collection.insertMany([
        {
          _id: payout,
          user_id: member,
          idempotency_key: ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
          method: 'bank_transfer',
          status: 'pending',
          currency: 'THB',
          amount_net: 1234.56,
          amount_total: 1234.56,
          withdraw_fee_final: 0,
          coupon_id: coupon,
          account_closure_payout: true,
        },
        {
          user_id: member,
          parent_withdraw_id: payout,
          mycashback_voided_at: null,
          method: 'bank_transfer',
          status: 'pending',
          currency: 'THB',
          amount_total: 100,
        },
      ]);
      await couponModel.collection.insertOne({
        _id: coupon,
        code: `BRAKE${String(member).slice(-6).toUpperCase()}`,
        quantity_used: 1,
      });
      await couponRedemptionModel.collection.insertOne({
        coupon_id: coupon,
        user_id: member,
        withdraw_id: payout,
        code_snapshot: 'BRAKE',
        discount_amount: 20,
        fee_before: 20,
        fee_after: 0,
      });
      return { member: member.toHexString(), payout };
    }

    /** The member's payout rows (parent first), lock counter and reservation. */
    async function stateOf(member: string) {
      const id = new Types.ObjectId(member);
      const rows = await withdrawModel.collection
        .find({ user_id: id })
        .sort({ parent_withdraw_id: 1 })
        .toArray();
      const [user] = await userModel.collection.find({ _id: id }).toArray();
      const [parent] = rows;
      const coupon = await couponModel.collection.findOne({
        _id: parent?.coupon_id,
      });
      return {
        statuses: rows.map((row) => row.status),
        reason: parent?.rejection_reason,
        lockSeq: user?.withdraw_lock_seq,
        couponReserved:
          (await couponRedemptionModel.collection.countDocuments({
            withdraw_id: parent?._id,
          })) === 1,
        couponUsed: coupon?.quantity_used,
      };
    }

    const UNTOUCHED = {
      statuses: ['pending', 'pending'],
      reason: undefined,
      lockSeq: 0,
      couponReserved: true,
      couponUsed: 1,
    };
    const REJECTED = {
      statuses: ['rejected', 'rejected'],
      reason: ACCOUNT_CLOSURE_PAYOUT_CANCELLED_REASON,
      lockSeq: 1,
      couponReserved: false,
      couponUsed: 0,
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

    it('brake set when the run starts: the sweep reads nothing, writes nothing, rejects nothing, and logs one line naming the brake', async () => {
      const one = await file();
      const two = await file();
      process.env.WITHDRAWALS_ENABLED = 'false';
      sent.length = 0;
      const logs = logSpies();

      await expect(
        userService.purgeDueAccountDeletionsCron(),
      ).resolves.toBeUndefined();
      const during = [...sent];

      // No transaction began and nothing touched a payout. The erasure step
      // after the sweep still read the users due for erasure (none here).
      expect(during.filter((command) => command.txn !== null)).toEqual([]);
      expect(
        during.filter(
          (command) =>
            command.collection === 'withdraws' || WRITES.has(command.name),
        ),
      ).toEqual([]);
      expect(rejects).toEqual([]);
      expect(await stateOf(one.member)).toEqual(UNTOUCHED);
      expect(await stateOf(two.member)).toEqual(UNTOUCHED);
      expect(await activityModel.countDocuments({})).toBe(0);
      expect(lines(logs.warn)).toEqual([
        'account_closure_payout sweep skipped WITHDRAWALS_ENABLED=false',
      ]);
      expect(lines(logs.error)).toEqual([]);
    });

    it.each([undefined, '', 'true', 'FALSE', ' false', '0'])(
      'WITHDRAWALS_ENABLED=%j: the sweep takes every payout back, as today',
      async (raw) => {
        const one = await file();
        const two = await file();
        if (raw === undefined) delete process.env.WITHDRAWALS_ENABLED;
        else process.env.WITHDRAWALS_ENABLED = raw;
        const logs = logSpies();

        await userService.purgeDueAccountDeletionsCron();

        expect(rejects.map(([, source]) => source)).toEqual([
          'daily_sweep',
          'daily_sweep',
        ]);
        expect(await stateOf(one.member)).toEqual(REJECTED);
        expect(await stateOf(two.member)).toEqual(REJECTED);
        expect(lines(logs.warn)).toEqual([]);
        expect(lines(logs.log)).toContain(
          'account_closure_payout sweep found=2 rejected=2 kept=0 failed=0',
        );
      },
    );

    it('brake set between two members (as the first reject commits): the second member is never tried and keeps its payout and reservation', async () => {
      const one = await file();
      const two = await file();
      const payoutOf = new Map([
        [one.member, one.payout],
        [two.member, two.payout],
      ]);
      // The first reject's commit is on its way when the brake is set, so it
      // lands; the sweep reads the brake before the next member.
      brakeOn = (command) => command.name === 'commitTransaction';
      const logs = logSpies();

      await userService.purgeDueAccountDeletionsCron();

      expect(rejects).toHaveLength(1);
      const [[first]] = rejects;
      const second = first === one.member ? two.member : one.member;
      expect(await stateOf(first)).toEqual(REJECTED);
      expect(await stateOf(second)).toEqual(UNTOUCHED);
      // The first payout's two activity rows (coupon restored, status
      // changed); none for the second.
      const activityOf = (member: string) =>
        activityModel.countDocuments({
          entity_id: String(payoutOf.get(member)),
        });
      expect(await activityOf(first)).toBe(2);
      expect(await activityOf(second)).toBe(0);
      expect(transactions()).toHaveLength(1);
      expect(lines(logs.warn)).toEqual([
        'account_closure_payout sweep stopped WITHDRAWALS_ENABLED=false found=2 rejected=1 kept=0 failed=0',
      ]);
      expect(lines(logs.error)).toEqual([]);
    });

    it('brake set inside a reject, after its writes and before its commit: the transaction is aborted and rolled back, and the sweep ends', async () => {
      const one = await file();
      const two = await file();
      // The reject's last write is its activity row; the brake is set as it
      // is sent, so every write of the reject is already in the transaction.
      brakeOn = (command) =>
        command.name === 'insert' &&
        command.collection === 'admin_activity_events' &&
        command.txn !== null;
      const logs = logSpies();

      await userService.purgeDueAccountDeletionsCron();

      expect(rejects).toHaveLength(1);
      expect(await stateOf(one.member)).toEqual(UNTOUCHED);
      expect(await stateOf(two.member)).toEqual(UNTOUCHED);
      expect(await activityModel.countDocuments({})).toBe(0);
      // What the one transaction sent: every write of the reject (member
      // lock, status, half, coupon release, activity rows), then an abort,
      // never a commit.
      const [txn, ...others] = transactions();
      expect(others).toEqual([]);
      const writes = txn.filter((command) => WRITES.has(command.name));
      expect(writes.map(describeCommand)).toEqual(
        expect.arrayContaining([
          'findAndModify users',
          'findAndModify withdraws',
          'update withdraws',
          'findAndModify withdraw_fee_coupon_redemptions',
          'update withdraw_fee_coupons',
          'insert admin_activity_events',
        ]),
      );
      const ends = sent.filter((command) =>
        ['commitTransaction', 'abortTransaction'].includes(command.name),
      );
      expect(ends.map((command) => command.name)).toEqual(['abortTransaction']);
      expect(lines(logs.warn)).toEqual([
        'account_closure_payout sweep stopped WITHDRAWALS_ENABLED=false found=2 rejected=0 kept=0 failed=0',
      ]);
      expect(lines(logs.error)).toEqual([]);

      // Control: with the brake lifted, the next run takes both back.
      delete process.env.WITHDRAWALS_ENABLED;
      await userService.purgeDueAccountDeletionsCron();
      expect(await stateOf(one.member)).toEqual(REJECTED);
      expect(await stateOf(two.member)).toEqual(REJECTED);
    });

    it("the member's own cancel (an API route) is not braked: it takes the payout back as today", async () => {
      const own = await file({ deletionPending: true });
      process.env.WITHDRAWALS_ENABLED = 'false';

      await expect(
        userService.cancelAccountDeletion(own.member),
      ).resolves.toEqual({ cancelled: true });

      expect(rejects).toEqual([[own.member]]);
      expect(await stateOf(own.member)).toEqual(REJECTED);
    });

    it('under the pinned post-2026-12-01 clock (#6937), a pending deletion is untouched until due and hits erasure once due', async () => {
      const swept = await file();
      const pending = await file({ deletionPending: true });
      const logs = logSpies();

      await expect(
        userService.purgeDueAccountDeletionsCron(),
      ).resolves.toBeUndefined();

      expect(rejects).toEqual([[swept.member, 'daily_sweep']]);
      expect(await stateOf(swept.member)).toEqual(REJECTED);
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
  },
);
