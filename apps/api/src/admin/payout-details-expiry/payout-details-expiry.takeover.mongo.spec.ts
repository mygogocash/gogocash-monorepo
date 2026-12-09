import { Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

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
import { registerSchedulerLockHolder } from 'src/common/legacy-cron-gate';
import type { NotificationService } from 'src/notification/notification.service';
import type { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { schedulerLockTakeover } from 'src/test-support/scheduler-lock-takeover';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import {
  WithdrawFeeCoupon,
  WithdrawFeeCouponSchema,
} from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import {
  WithdrawFeeCouponRedemption,
  WithdrawFeeCouponRedemptionSchema,
} from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { MongoAdminActivityAdapter } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import { PayoutDetailsExpiryCron } from './payout-details-expiry.cron';
import { MongoPayoutDetailsExpiryAdapter } from './payout-details-expiry.mongo.adapter';
import { PayoutDetailsExpiryService } from './payout-details-expiry.service';

/**
 * #6358 Part 2, B: the payout details expiry under the scheduler write fence,
 * on a REAL replica set. The daily run captures its fence once; each ending's
 * transaction writes the fence check first. A run whose lock was taken over
 * ends that request with nothing committed and ends the sweep: no `blocked`
 * count and no ops alert. Only a real server shows the check conflicting with
 * the takeover (money-write skill, section 1, "A read is not a lock").
 *
 * The takeover lands between the capture and the ending: the spy on
 * `startSession` (called once per ending, in `expireOne`) takes the lock over
 * before the ending's transaction opens. One case lands it inside the
 * transaction instead, after its snapshot, so the check conflicts and the
 * driver's retry must check again.
 *
 * Skipped unless QA_LOCAL_MONGO_URI (or MONGO_URI) is a loopback URI; runs in
 * its own database, dropped in afterAll. Run it with
 * `npm run test:mongo -w gogocash-api --
 * src/admin/payout-details-expiry/payout-details-expiry.takeover.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const AWAITING = 'awaiting_payout_details';
const EXPIRED_CODE = 'payout_details_expired';
const ENV_NAMES = [
  'SCHEDULER_LOCK_ENABLED',
  'PAYOUT_DETAILS_EXPIRY_ENABLED',
  'CRON_ENABLED',
  'WITHDRAWALS_ENABLED',
] as const;

/** Untyped on purpose: the cases assert plain stored values. */
type AnyModel = Model<any>;
type Sent = {
  name: string;
  collection: unknown;
  startsTransaction: boolean;
  inTransaction: boolean;
};

const WRITES = new Set(['insert', 'update', 'delete', 'findAndModify']);

suite('payout details expiry under the write fence (#6358 Part 2 B)', () => {
  jest.setTimeout(60_000);

  const database = `payout_expiry_fence_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  const saved: Record<string, string | undefined> = {};
  let connection: Connection;
  let lockModel: Model<SchedulerLock>;
  let withdrawModel: AnyModel;
  let userModel: AnyModel;
  let activityModel: AnyModel;
  let takeover: ReturnType<typeof schedulerLockTakeover>;
  let notifications: { dispatch: jest.Mock };
  let opsAlerts: { dispatch: jest.Mock };
  let cron: PayoutDetailsExpiryCron;
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;
  /** Every command this connection sent, in order. */
  const sent: Sent[] = [];
  const lockCommands = () =>
    sent.filter((command) => command.collection === 'scheduler_locks');

  const record = () =>
    lockModel
      .findById(SCHEDULER_LOCK_KEY)
      .lean<SchedulerLock & { fenced_writes?: number }>();

  /** One member with a verified email, so none of the requests is held. */
  async function member(): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    await userModel.collection.insertOne({
      _id,
      email: 'member@example.com',
      email_verified: true,
    });
    return _id;
  }

  /**
   * A bank transfer past its deadline whose notice went out 15 days before it,
   * so the expiry guard passes, with one MyCashback half still awaiting.
   */
  async function dueRequest(
    userId: Types.ObjectId,
    hoursPastDeadline: number,
  ): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    const expiresAt = new Date(Date.now() - hoursPastDeadline * HOUR_MS);
    await withdrawModel.collection.insertMany([
      {
        _id,
        user_id: userId,
        status: AWAITING,
        method: 'bank_transfer',
        currency: 'THB',
        amount_total: 500,
        amount_net: 500,
        withdraw_fee_final: 10,
        payout_correction_requested_at: new Date(
          expiresAt.getTime() - 16 * DAY_MS,
        ),
        payout_correction_noticed_at: new Date(
          expiresAt.getTime() - 15 * DAY_MS,
        ),
        payout_correction_expires_at: expiresAt,
        createdAt: new Date(expiresAt.getTime() - 17 * DAY_MS),
      },
      {
        _id: new Types.ObjectId(),
        user_id: userId,
        parent_withdraw_id: _id,
        mycashback_voided_at: null,
        status: AWAITING,
        method: 'bank_transfer',
        currency: 'THB',
        amount_total: 100,
      },
    ]);
    return _id;
  }

  /** The request and its half, as stored now. */
  async function stored(id: Types.ObjectId) {
    const [parent, half] = await Promise.all([
      withdrawModel.collection.findOne({ _id: id }),
      withdrawModel.collection.findOne({ parent_withdraw_id: id }),
    ]);
    return {
      status: parent?.status,
      rejection_code: parent?.rejection_code ?? null,
      half: half?.status,
    };
  }

  const untouched = { status: AWAITING, rejection_code: null, half: AWAITING };
  const ended = {
    status: 'rejected',
    rejection_code: EXPIRED_CODE,
    half: 'rejected',
  };

  /**
   * Runs `before` each time an ending is about to open its transaction
   * (`expireOne` starts one session per request), then opens it as usual.
   */
  function beforeEachEnding(before: (ending: number) => Promise<void>) {
    const original = connection.startSession.bind(connection);
    let ending = 0;
    return jest
      .spyOn(connection, 'startSession')
      .mockImplementation(async (...args: Parameters<typeof original>) => {
        ending += 1;
        await before(ending);
        return original(...args);
      });
  }

  /** The log lines the run wrote at one level, joined for matching. */
  const logged = (spy: jest.SpyInstance) =>
    spy.mock.calls.map((call) => JSON.stringify(call[0])).join('\n');

  beforeAll(async () => {
    for (const name of ENV_NAMES) saved[name] = process.env[name];
    connection = await mongoose
      .createConnection(mongoUri, {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    const hello = await connection.db!.admin().command({ hello: 1 });
    if (connection.db!.databaseName !== database || !hello.setName) {
      throw new Error(
        'This suite needs a loopback replica set and its own database; use npm run test:mongo -w gogocash-api.',
      );
    }
    connection.getClient().on('commandStarted', (event) => {
      sent.push({
        name: event.commandName,
        collection: event.command?.[event.commandName],
        startsTransaction: event.command?.startTransaction === true,
        // A retryable write outside a transaction (a takeover's) carries a
        // txnNumber too; only a command inside a transaction says
        // `autocommit: false`.
        inTransaction: event.command?.autocommit === false,
      });
    });
    lockModel = connection.model<SchedulerLock>(
      SchedulerLock.name,
      SchedulerLockSchema,
    );
    withdrawModel = connection.model(Withdraw.name, WithdrawSchema);
    userModel = connection.model(User.name, UserSchema);
    activityModel = connection.model(
      AdminActivityEvent.name,
      AdminActivityEventSchema,
    );
    const goGoPassModel = connection.model(
      GoGoPassBenefitRedemption.name,
      GoGoPassBenefitRedemptionSchema,
    );
    const couponRedemptionModel = connection.model(
      WithdrawFeeCouponRedemption.name,
      WithdrawFeeCouponRedemptionSchema,
    );
    const couponModel = connection.model(
      WithdrawFeeCoupon.name,
      WithdrawFeeCouponSchema,
    );
    for (const model of Object.values(connection.models)) {
      await model.createCollection();
    }
    // #5199 L3: let every index build settle before a transaction runs.
    await Promise.all(
      Object.values(connection.models).map((model) => model.init()),
    );

    notifications = { dispatch: jest.fn() };
    opsAlerts = { dispatch: jest.fn() };
    const service = new PayoutDetailsExpiryService(
      new MongoPayoutDetailsExpiryAdapter(
        withdrawModel,
        goGoPassModel as AnyModel,
        couponRedemptionModel as AnyModel,
        couponModel as AnyModel,
        userModel,
        connection,
        new AdminActivityService(new MongoAdminActivityAdapter(activityModel)),
      ),
      notifications as unknown as NotificationService,
      opsAlerts as unknown as OpsAlertService,
    );
    cron = new PayoutDetailsExpiryCron(service);
  });

  afterAll(async () => {
    for (const name of ENV_NAMES) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
    await connection?.db?.dropDatabase();
    await connection?.close();
  });

  beforeEach(async () => {
    await Promise.all(
      Object.values(connection.models).map((model) => model.deleteMany({})),
    );
    delete process.env.CRON_ENABLED;
    delete process.env.WITHDRAWALS_ENABLED;
    process.env.PAYOUT_DETAILS_EXPIRY_ENABLED = '1';
    process.env.SCHEDULER_LOCK_ENABLED = '1';
    takeover = schedulerLockTakeover(lockModel);
    notifications.dispatch.mockReset().mockResolvedValue({ status: 'sent' });
    opsAlerts.dispatch.mockReset().mockResolvedValue({ status: 'sent' });
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    sent.length = 0;
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await takeover.stopAll();
    registerSchedulerFenceSource(null);
    registerSchedulerLockHolder(null);
  });

  it('refuses the ending after a takeover: nothing commits, the sweep ends, no blocked count and no alert', async () => {
    await takeover.hold();
    const userId = await member();
    const first = await dueRequest(userId, 2);
    const second = await dueRequest(userId, 1);
    // The run has captured its fence; it pauses past its expiry and another
    // process takes the lock before the first ending opens its transaction.
    const endings = beforeEachEnding(async (ending) => {
      if (ending === 1) await takeover.takeOver();
    });

    await expect(cron.run()).resolves.toBeUndefined();

    expect(await stored(first)).toEqual(untouched);
    expect(await stored(second)).toEqual(untouched);
    expect(await activityModel.countDocuments({})).toBe(0);
    // The sweep ended at the refusal: the second request was never tried.
    expect(endings).toHaveBeenCalledTimes(1);
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
    expect(notifications.dispatch).not.toHaveBeenCalled();
    expect(logged(error)).not.toMatch(/could not be ended|tick failed/);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'scheduler_fence_refused',
        expired: 0,
        blocked: 0,
      }),
    );
    const lock = await record();
    expect(lock).toMatchObject({ counter: 2 });
    expect(lock?.fenced_writes).toBeUndefined();
  });

  it('a takeover that commits after the transaction took its snapshot: write conflict, a retry that checks the fence again and is refused, nothing committed', async () => {
    await takeover.hold();
    const real = captureSchedulerFence()!;
    expect(real).not.toBeNull();
    let b: Awaited<ReturnType<typeof takeover.takeOver>> | undefined;
    // The run's fence, with a takeover slipped into the first ending's first
    // attempt: the attempt reads the lock record in its session (its snapshot
    // is now taken), B takes the lock over and commits, then the real check
    // runs against a record that changed after the snapshot.
    const checks: string[] = [];
    const run: WriteFence = {
      async assertInSession(session) {
        if (b === undefined) {
          await lockModel.findById(SCHEDULER_LOCK_KEY).session(session).lean();
          b = await takeover.takeOver();
        }
        try {
          await real.assertInSession(session);
          checks.push('passed');
        } catch (caught) {
          const failure = caught as Error & {
            code?: number;
            hasErrorLabel?: (label: string) => boolean;
          };
          checks.push(
            `${failure.name} ${String(failure.code ?? '')} ${String(
              failure.hasErrorLabel?.('TransientTransactionError') ?? false,
            )}`,
          );
          throw caught;
        }
      },
      assertHeld: () => real.assertHeld(),
    };
    registerSchedulerFenceSource(() => run);
    const userId = await member();
    const first = await dueRequest(userId, 2);
    const second = await dueRequest(userId, 1);
    const endings = jest.spyOn(connection, 'startSession');
    sent.length = 0;

    await expect(cron.run()).resolves.toBeUndefined();

    // Attempt 1 conflicts (WriteConflict 112, transient), withTransaction runs
    // the ending again, and attempt 2 checks the fence again and is refused. A
    // check made only on the first attempt would let attempt 2 end the request.
    expect(checks).toEqual([
      'MongoServerError 112 true',
      'WriteFenceLostError  false',
    ]);
    expect(await stored(first)).toEqual(untouched);
    expect(await stored(second)).toEqual(untouched);
    expect(await activityModel.countDocuments({})).toBe(0);
    // The sweep ended at the refusal: the second request was never tried.
    expect(endings).toHaveBeenCalledTimes(1);
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
    expect(notifications.dispatch).not.toHaveBeenCalled();
    expect(logged(error)).not.toMatch(/could not be ended|tick failed/);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'scheduler_fence_refused',
        expired: 0,
        blocked: 0,
      }),
    );
    const lock = await record();
    expect(lock).toMatchObject({ owner_token: b!.ownerToken, counter: 2 });
    expect(lock?.fenced_writes).toBeUndefined();
    // Both attempts sent no write but the fence check.
    expect(
      sent
        .filter((command) => command.inTransaction && WRITES.has(command.name))
        .map(({ name, collection }) => `${name} ${String(collection)}`),
    ).toEqual(['update scheduler_locks', 'update scheduler_locks']);
  });

  it('a fence captured before the lock was lost and taken back mid-run stays refused', async () => {
    const a = await takeover.hold();
    const userId = await member();
    const id = await dueRequest(userId, 1);
    beforeEachEnding(async () => {
      await takeover.takeOver();
      await takeover.expire();
      expect(await a.tryAcquire()).toBe(true);
      // This process holds the lock again, under a later counter.
      expect(a.fencingToken).toBe(3);
    });

    await cron.run();

    expect(await stored(id)).toEqual(untouched);
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
    expect(logged(warn)).toMatch(/scheduler_fence_refused/);
    expect((await record())?.fenced_writes).toBeUndefined();
  });

  it('while the run holds the lock, each ending commits as today, with the fence check as its first write', async () => {
    const a = await takeover.hold();
    const userId = await member();
    const first = await dueRequest(userId, 2);
    const second = await dueRequest(userId, 1);
    sent.length = 0;

    await cron.run();

    expect(await stored(first)).toEqual(ended);
    expect(await stored(second)).toEqual(ended);
    expect(
      await activityModel.countDocuments({
        action: 'withdraw.status_changed',
        actor_id: 'system:payout-details-expiry',
      }),
    ).toBe(2);
    expect(notifications.dispatch).toHaveBeenCalledTimes(2);
    expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
    expect(opsAlerts.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.withdrawal.payout_details_expired',
      }),
    );
    expect(logged(warn)).not.toMatch(/scheduler_fence_refused/);
    expect(await record()).toMatchObject({
      owner_token: a.ownerToken,
      counter: 1,
      fenced_writes: 2,
    });
    // The first command of each transaction attempt is the fence check. A
    // driver retry would add an attempt, so count kinds, not attempts.
    const firsts = sent
      .filter((command) => command.startsTransaction)
      .map(({ name, collection }) => `${name} ${String(collection)}`);
    expect(firsts.length).toBeGreaterThanOrEqual(2);
    expect([...new Set(firsts)]).toEqual(['update scheduler_locks']);
  });

  describe('SCHEDULER_LOCK_ENABLED unset or not 1', () => {
    it.each([undefined, '', '0', 'true', ' 1', 'yes'])(
      'with the switch at %j the ending commits as today and nothing reads or writes scheduler_locks',
      async (value) => {
        if (value === undefined) delete process.env.SCHEDULER_LOCK_ENABLED;
        else process.env.SCHEDULER_LOCK_ENABLED = value;
        // A lock service as the app boots it, and a fence source: neither may
        // be asked anything while the switch is off.
        const a = takeover.owner();
        await a.start();
        a.onApplicationBootstrap();
        const source = jest.fn(() => null);
        registerSchedulerFenceSource(source);
        const userId = await member();
        const id = await dueRequest(userId, 1);

        await cron.run();
        await a.onApplicationShutdown();

        expect(await stored(id)).toEqual(ended);
        expect(source).not.toHaveBeenCalled();
        expect(lockCommands()).toEqual([]);
        expect(logged(warn)).not.toMatch(/scheduler_fence_refused/);
      },
    );
  });
});
