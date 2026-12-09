import { Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import type { NotificationService } from 'src/notification/notification.service';
import type { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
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
 * #6758: the payout-details expiry under the master brake, on a REAL replica
 * set. The worker owns the job (CRON_ENABLED) and reads WITHDRAWALS_ENABLED
 * in its own process: when the tick starts (as before), before every row of
 * every pass, and as the last step of each ending's transaction.
 *
 * - Brake set when the tick starts: nothing read or written, the same line.
 * - Unset, or any value but the literal `false`: every due request ends, as
 *   today.
 * - Brake set between two rows, in each pass (stamp, retry, remind, expire,
 *   held-clock clear): the first row finishes, the second is left exactly as
 *   it was stored, and the tick logs the brake with its counts.
 * - Brake set inside an ending, after its writes and before its commit: the
 *   transaction is aborted and rolled back (no status, no MyCashback half, no
 *   coupon given back, no activity row), never counted or alerted as blocked.
 *
 * The brake is set from the driver's command monitor at an exact command, so
 * each case names the point it lands on. Skipped unless QA_LOCAL_MONGO_URI
 * (or MONGO_URI) is a loopback replica set URI; runs in its own database,
 * dropped in afterAll. Run it with `npm run test:mongo -w gogocash-api --
 * src/admin/payout-details-expiry/payout-details-expiry.brake.mongo.spec.ts`.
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
const WRITES = new Set(['insert', 'update', 'delete', 'findAndModify']);

/** Untyped on purpose: the cases assert plain stored values. */
type AnyModel = Model<any>;
type Sent = { name: string; collection: unknown; txn: string | null };
type Pass = 'stamp' | 'retry' | 'remind' | 'expire' | 'clear';

suite('payout details expiry under the withdrawal brake (#6758)', () => {
  jest.setTimeout(60_000);

  const database = `payout_expiry_brake_${process.pid}_${Date.now()}`;
  const saved: Record<string, string | undefined> = {};
  let connection: Connection;
  let withdrawModel: AnyModel;
  let userModel: AnyModel;
  let activityModel: AnyModel;
  let couponModel: AnyModel;
  let couponRedemptionModel: AnyModel;
  let notifications: { dispatch: jest.Mock };
  let opsAlerts: { dispatch: jest.Mock };
  let cron: PayoutDetailsExpiryCron;
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;
  /** Every command this connection sent, in order. */
  const sent: Sent[] = [];
  /**
   * Sets WITHDRAWALS_ENABLED=false when the first command it matches starts,
   * then disarms. The command itself still runs.
   */
  let brakeOn: ((command: Sent) => boolean) | undefined;

  const firstWithdrawUpdate = (command: Sent) =>
    command.name === 'update' && command.collection === 'withdraws';

  /** The commands of each transaction, in the order the transactions began. */
  function transactions(): Sent[][] {
    const byTxn = new Map<string, Sent[]>();
    for (const command of sent) {
      if (command.txn === null) continue;
      byTxn.set(command.txn, [...(byTxn.get(command.txn) ?? []), command]);
    }
    return [...byTxn.values()];
  }

  /** The log lines the run wrote at one level, joined for matching. */
  const logged = (spy: jest.SpyInstance) =>
    spy.mock.calls.map((call) => JSON.stringify(call[0])).join('\n');

  async function member(verified = true): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    await userModel.collection.insertOne({
      _id,
      email: 'member@example.com',
      email_verified: verified,
    });
    return _id;
  }

  /**
   * Two bank transfers of one member, in the state only `pass` acts on, the
   * first older than the second so every pass reaches it first. The expire
   * case also gets a MyCashback half each, and a fee coupon on the first.
   */
  async function seed(pass: Pass): Promise<{
    first: Types.ObjectId;
    second: Types.ObjectId;
  }> {
    const now = Date.now();
    const userId = await member(pass !== 'clear');
    const ids = [new Types.ObjectId(), new Types.ObjectId()];
    const rows = ids.map((_id, index) => {
      const row: Record<string, unknown> = {
        _id,
        user_id: userId,
        status: AWAITING,
        method: 'bank_transfer',
        currency: 'THB',
        amount_total: 500,
        amount_net: 500,
        withdraw_fee_final: 10,
        payout_correction_requested_at: new Date(now - 20 * DAY_MS),
        createdAt: new Date(now - (30 - index) * DAY_MS),
      };
      // Deadlines an hour apart: the passes read in deadline order.
      if (pass === 'retry' || pass === 'clear') {
        row.payout_correction_expires_at = new Date(
          now + 5 * DAY_MS + index * HOUR_MS,
        );
      }
      if (pass === 'remind') {
        const expiresAt = new Date(now + 2 * DAY_MS + index * HOUR_MS);
        row.payout_correction_expires_at = expiresAt;
        row.payout_correction_noticed_at = new Date(
          expiresAt.getTime() - 15 * DAY_MS,
        );
      }
      if (pass === 'expire') {
        const expiresAt = new Date(now - (2 - index) * HOUR_MS);
        row.payout_correction_expires_at = expiresAt;
        row.payout_correction_noticed_at = new Date(
          expiresAt.getTime() - 15 * DAY_MS,
        );
      }
      return row;
    });
    if (pass === 'expire') {
      const coupon = new Types.ObjectId();
      rows[0].coupon_id = coupon;
      await couponModel.collection.insertOne({
        _id: coupon,
        code: `BRAKE${String(coupon).slice(-6).toUpperCase()}`,
        quantity_used: 1,
      });
      await couponRedemptionModel.collection.insertOne({
        coupon_id: coupon,
        user_id: userId,
        withdraw_id: ids[0],
        code_snapshot: 'BRAKE',
        discount_amount: 10,
        fee_before: 10,
        fee_after: 0,
      });
      for (const parent of ids) {
        rows.push({
          _id: new Types.ObjectId(),
          user_id: userId,
          parent_withdraw_id: parent,
          mycashback_voided_at: null,
          status: AWAITING,
          method: 'bank_transfer',
          currency: 'THB',
          amount_total: 100,
        });
      }
    }
    await withdrawModel.collection.insertMany(rows);
    return { first: ids[0], second: ids[1] };
  }

  /** A request and its MyCashback halves, exactly as stored. */
  async function stored(id: Types.ObjectId) {
    const [request, halves] = await Promise.all([
      withdrawModel.collection.findOne({ _id: id }),
      withdrawModel.collection
        .find({ parent_withdraw_id: id })
        .sort({ _id: 1 })
        .toArray(),
    ]);
    return { request, halves };
  }

  beforeAll(async () => {
    for (const name of ENV_NAMES) saved[name] = process.env[name];
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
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
      const command: Sent = {
        name: event.commandName,
        collection: event.command?.[event.commandName],
        // A retryable write outside a transaction carries a txnNumber too;
        // only a command inside a transaction says `autocommit: false`.
        txn:
          event.command?.autocommit === false
            ? `${event.command.lsid?.id?.toString('hex')}:${String(
                event.command.txnNumber,
              )}`
            : null,
      };
      sent.push(command);
      if (brakeOn?.(command)) {
        brakeOn = undefined;
        process.env.WITHDRAWALS_ENABLED = 'false';
      }
    });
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
    couponRedemptionModel = connection.model(
      WithdrawFeeCouponRedemption.name,
      WithdrawFeeCouponRedemptionSchema,
    );
    couponModel = connection.model(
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
        couponRedemptionModel,
        couponModel,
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
    delete process.env.SCHEDULER_LOCK_ENABLED;
    delete process.env.WITHDRAWALS_ENABLED;
    process.env.PAYOUT_DETAILS_EXPIRY_ENABLED = '1';
    brakeOn = undefined;
    notifications.dispatch.mockReset().mockResolvedValue({ status: 'sent' });
    opsAlerts.dispatch.mockReset().mockResolvedValue({ status: 'sent' });
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    sent.length = 0;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('brake set when the tick starts: nothing is read or written, and the tick logs the same one line as before', async () => {
    const { first, second } = await seed('expire');
    const before = [await stored(first), await stored(second)];
    process.env.WITHDRAWALS_ENABLED = 'false';
    sent.length = 0;

    await expect(cron.run()).resolves.toBeUndefined();
    const during = [...sent];

    expect(during).toEqual([]);
    expect([await stored(first), await stored(second)]).toEqual(before);
    expect(notifications.dispatch).not.toHaveBeenCalled();
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
    expect(warn.mock.calls).toEqual([
      [
        'Payout-details expiry skipped: WITHDRAWALS_ENABLED=false (PAYOUT_DETAILS_EXPIRY_ENABLED=apply).',
      ],
    ]);
  });

  it.each([undefined, '', 'true', 'FALSE', ' false', '0'])(
    'WITHDRAWALS_ENABLED=%j: every due request ends, as today',
    async (raw) => {
      const { first, second } = await seed('expire');
      if (raw === undefined) delete process.env.WITHDRAWALS_ENABLED;
      else process.env.WITHDRAWALS_ENABLED = raw;

      await cron.run();

      for (const id of [first, second]) {
        const { request, halves } = await stored(id);
        expect(request).toMatchObject({
          status: 'rejected',
          rejection_code: EXPIRED_CODE,
        });
        expect(halves.map((half) => half.status)).toEqual(['rejected']);
      }
      expect(
        await couponRedemptionModel.collection.countDocuments({
          withdraw_id: first,
        }),
      ).toBe(0);
      expect(notifications.dispatch).toHaveBeenCalledTimes(2);
      expect(logged(warn)).not.toMatch(/withdrawals_brake/);
    },
  );

  it.each<[Pass, (command: Sent) => boolean, Record<string, number>]>([
    // The brake lands as the first row's first write starts.
    ['stamp', firstWithdrawUpdate, { stamped: 1, noticed: 1 }],
    ['retry', firstWithdrawUpdate, { noticed: 1 }],
    ['remind', firstWithdrawUpdate, { reminded: 1 }],
    ['clear', firstWithdrawUpdate, { clock_cleared: 1 }],
    // The ending's commit is on its way when the brake lands, so it commits.
    [
      'expire',
      (command) => command.name === 'commitTransaction',
      { expired: 1 },
    ],
  ])(
    'the %s pass: brake set between two rows: the first row finishes, the second is left exactly as stored, and the tick logs the brake',
    async (pass, landsOn, soFar) => {
      const { first, second } = await seed(pass);
      const firstBefore = await stored(first);
      const secondBefore = await stored(second);
      brakeOn = landsOn;

      await expect(cron.run()).resolves.toBeUndefined();

      expect(await stored(second)).toEqual(secondBefore);
      expect(await stored(first)).not.toEqual(firstBefore);
      // The second row was never started: only the first ending opened a
      // transaction, so a rollback cannot be what left the second as it was.
      expect(transactions()).toHaveLength(pass === 'expire' ? 1 : 0);
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'withdrawals_brake',
          job: 'payout_details_expiry',
          reason: 'WITHDRAWALS_ENABLED=false',
          mode: 'apply',
          ...soFar,
          blocked: 0,
        }),
      );
      expect(logged(error)).toBe('');
      // Nothing was sent about the second row.
      for (const call of notifications.dispatch.mock.calls) {
        expect(JSON.stringify(call[0])).not.toContain(String(second));
      }
    },
  );

  it('brake set inside an ending, after its writes and before its commit: the transaction is aborted and rolled back, and the tick ends', async () => {
    const { first, second } = await seed('expire');
    const firstBefore = await stored(first);
    const secondBefore = await stored(second);
    // The ending's activity rows are its last writes; the brake is set as
    // the first one is sent, so every write of the ending is already in the
    // transaction.
    brakeOn = (command) =>
      command.name === 'insert' &&
      command.collection === 'admin_activity_events' &&
      command.txn !== null;

    await expect(cron.run()).resolves.toBeUndefined();

    expect(await stored(first)).toEqual(firstBefore);
    expect(await stored(second)).toEqual(secondBefore);
    expect(
      await couponRedemptionModel.collection.countDocuments({
        withdraw_id: first,
      }),
    ).toBe(1);
    expect(
      (
        await couponModel.collection.findOne({
          _id: firstBefore.request?.coupon_id,
        })
      )?.quantity_used,
    ).toBe(1);
    expect(await activityModel.countDocuments({})).toBe(0);
    // One transaction: every write of the ending, then an abort, no commit.
    const [txn, ...others] = transactions();
    expect(others).toEqual([]);
    expect(
      txn
        .filter((command) => WRITES.has(command.name))
        .map((command) => `${command.name} ${String(command.collection)}`),
    ).toEqual(
      expect.arrayContaining([
        'findAndModify withdraws',
        'update withdraws',
        'findAndModify withdraw_fee_coupon_redemptions',
        'update withdraw_fee_coupons',
        'insert admin_activity_events',
      ]),
    );
    expect(
      sent
        .filter((command) =>
          ['commitTransaction', 'abortTransaction'].includes(command.name),
        )
        .map((command) => command.name),
    ).toEqual(['abortTransaction']);
    // Never a blocked ending: no alert, no member notice, no failure line.
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
    expect(notifications.dispatch).not.toHaveBeenCalled();
    expect(logged(error)).toBe('');
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'withdrawals_brake',
        reason: 'WITHDRAWALS_ENABLED=false',
        expired: 0,
        blocked: 0,
      }),
    );

    // Control: with the brake lifted, the next tick ends both.
    delete process.env.WITHDRAWALS_ENABLED;
    await cron.run();
    expect((await stored(first)).request).toMatchObject({
      status: 'rejected',
      rejection_code: EXPIRED_CODE,
    });
    expect((await stored(second)).request).toMatchObject({
      status: 'rejected',
      rejection_code: EXPIRED_CODE,
    });
  });
});
