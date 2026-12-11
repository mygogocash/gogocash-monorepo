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

import { MongoAccountClosurePayoutAdapter } from './account-closure-payout.mongo.adapter';
import { ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY } from './account-closure-payout';
import {
  ACCOUNT_CLOSURE_PAYOUT_CANCELLED_REASON,
  findClosurePayoutsOfCancelledDeletions,
  rejectPendingAccountClosurePayout,
} from './account-closure-payout-cancel';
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

/**
 * #5862 R-L6 on a REAL replica set: cancelling an account deletion rejects
 * the still-unsent closure payout, its MyCashback half with it, in one real
 * transaction, against the strict Withdraw schema (the status and reason
 * pass its validators) and the real activity log. An approved one is left;
 * none writes nothing; a second cancel writes nothing more. Review round 1,
 * L-6: a cancel whose reject failed is taken back by the daily sweep, once,
 * and never from a member who asked to delete again or was erased.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set URI (run it
 * with `npm run test:mongo -w gogocash-api -- <this file>`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Untyped on purpose: tsc stays fast and the cases assert plain values. */
type AnyModel = Model<any>;

describeLocalMongo(
  'closure payout cancel on a real replica set (#5862 R-L6)',
  () => {
    jest.setTimeout(60_000);
    const database = `closure_payout_cancel_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let withdrawModel: AnyModel;
    let activityModel: AnyModel;
    let userModel: AnyModel;
    let deps: Parameters<typeof rejectPendingAccountClosurePayout>[0];
    /** #6405 Part 20b: the sweep's read goes through the port's adapter. */
    const sweepStore = () =>
      new MongoAccountClosurePayoutAdapter(
        userModel as never,
        withdrawModel as never,
        {} as never,
      );

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const hello = await connection.db.admin().command({ hello: 1 });
      if (connection.db.databaseName !== database || !hello.setName) {
        throw new Error(
          'This suite needs a loopback replica set and its own database.',
        );
      }
      withdrawModel = connection.model(
        Withdraw.name,
        WithdrawSchema,
      ) as AnyModel;
      activityModel = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      ) as AnyModel;
      // #5862 L-6: the member row the reject locks.
      userModel = connection.model(User.name, UserSchema) as AnyModel;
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
      await Promise.allSettled(
        Object.values(connection.models).map((model) => model.init()),
      );
      for (const model of Object.values(connection.models)) {
        await connection.createCollection(model.collection.collectionName);
      }
      deps = {
        // #6405 Part 20b: the cancel reads and writes through the port's
        // adapter, in one TransactionPort run.
        store: new MongoAccountClosurePayoutAdapter(
          userModel as never,
          withdrawModel as never,
          {} as never,
        ),
        transactions: new MongoTransactionAdapter(connection),
        adminActivity: new AdminActivityService(
          new MongoAdminActivityAdapter(activityModel as never),
        ),
        goGoPassBenefitRedemptionModel: gogopass as never,
        withdrawFeeCouponRedemptionModel: couponRedemptions as never,
        withdrawFeeCouponModel: coupons as never,
      } as never;
    });

    beforeEach(async () => {
      await withdrawModel.deleteMany({});
      await activityModel.deleteMany({});
      await userModel.deleteMany({});
    });

    afterAll(async () => {
      if (connection) {
        await Promise.allSettled(
          Object.values(connection.models).map((model) => model.init()),
        );
        await connection.dropDatabase();
        await connection.close();
      }
    });

    /** A closure payout; its member's deletion was cancelled unless `memberFields` says otherwise. */
    async function file(
      status: string,
      withHalf = false,
      memberFields: Record<string, unknown> = {},
    ): Promise<{ member: string; payout: Types.ObjectId }> {
      const member = new Types.ObjectId();
      const payout = new Types.ObjectId();
      await userModel.collection.insertOne({
        _id: member,
        market: 'TH',
        withdraw_lock_seq: 0,
        deletion_requested_at: null,
        deletion_scheduled_for: null,
        ...memberFields,
      });
      await withdrawModel.collection.insertOne({
        _id: payout,
        user_id: member,
        idempotency_key: ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
        method: 'bank_transfer',
        status,
        currency: 'THB',
        amount_net: 1234.56,
        amount_total: 1234.56,
        withdraw_fee_final: 0,
        account_closure_payout: true,
      });
      if (withHalf) {
        await withdrawModel.collection.insertOne({
          user_id: member,
          parent_withdraw_id: payout,
          mycashback_voided_at: null,
          method: 'bank_transfer',
          status,
          currency: 'THB',
          amount_total: 100,
        });
      }
      return { member: member.toHexString(), payout };
    }

    it('a pending closure payout and its MyCashback half > both rejected with the reason and one activity row; a second cancel writes nothing more', async () => {
      const { member, payout } = await file('pending', true);

      await expect(
        rejectPendingAccountClosurePayout(deps, member),
      ).resolves.toEqual({
        kind: 'rejected',
        withdrawId: String(payout),
        companions: 1,
      });

      const rows = await withdrawModel.collection.find({}).toArray();
      expect(rows.map((row) => row.status)).toEqual(['rejected', 'rejected']);
      expect(rows[0]).toMatchObject({
        rejection_reason: ACCOUNT_CLOSURE_PAYOUT_CANCELLED_REASON,
        amount_net: 1234.56,
        withdraw_fee_final: 0,
      });
      const activity = await activityModel.collection.find({}).toArray();
      expect(activity).toHaveLength(1);
      expect(activity[0]).toMatchObject({
        actor_type: 'system',
        action: 'withdraw.status_changed',
        entity_id: String(payout),
      });

      await expect(
        rejectPendingAccountClosurePayout(deps, member),
      ).resolves.toEqual({ kind: 'already_released', status: 'rejected' });
      expect(await activityModel.countDocuments({})).toBe(1);
    });

    it('an approved closure payout > left as it is, no activity row', async () => {
      const { member } = await file('approved');

      await expect(
        rejectPendingAccountClosurePayout(deps, member),
      ).resolves.toEqual({ kind: 'left', status: 'approved' });

      const [row] = await withdrawModel.collection.find({}).toArray();
      expect(row.status).toBe('approved');
      expect(row.rejection_reason).toBeUndefined();
      expect(await activityModel.countDocuments({})).toBe(0);
    });

    it('no closure payout > nothing is written', async () => {
      await expect(
        rejectPendingAccountClosurePayout(
          deps,
          new Types.ObjectId().toHexString(),
        ),
      ).resolves.toEqual({ kind: 'absent' });
      expect(await activityModel.countDocuments({})).toBe(0);
    });

    it('#5862 L-6: a cancel whose reject failed left the payout pending > the daily sweep finds it and rejects it once, with its source on the one activity row; a second sweep finds nothing', async () => {
      // The cancel cleared the deletion, then its reject threw: the payout
      // and its MyCashback half are still pending.
      const { member, payout } = await file('pending', true);

      const found = await findClosurePayoutsOfCancelledDeletions(sweepStore());
      expect(found).toEqual([member]);
      for (const userId of found) {
        await expect(
          rejectPendingAccountClosurePayout(deps, userId, 'daily_sweep'),
        ).resolves.toEqual({
          kind: 'rejected',
          withdrawId: String(payout),
          companions: 1,
        });
      }

      const rows = await withdrawModel.collection.find({}).toArray();
      expect(rows.map((row) => row.status)).toEqual(['rejected', 'rejected']);
      expect(rows[0].rejection_reason).toBe(
        ACCOUNT_CLOSURE_PAYOUT_CANCELLED_REASON,
      );
      const activity = await activityModel.collection.find({}).toArray();
      expect(activity).toHaveLength(1);
      expect(activity[0]).toMatchObject({
        actor_type: 'system',
        action: 'withdraw.status_changed',
        entity_id: String(payout),
        metadata: {
          reason: 'account_deletion_cancelled',
          source: 'daily_sweep',
        },
      });
      const [locked] = await userModel.collection
        .find({ _id: new Types.ObjectId(member) })
        .toArray();
      expect(locked.withdraw_lock_seq).toBe(1);

      await expect(
        findClosurePayoutsOfCancelledDeletions(sweepStore()),
      ).resolves.toEqual([]);
      expect(await activityModel.countDocuments({})).toBe(1);
    });

    it('#5862 L-6: the sweep never takes the payout of a member who asked to delete again, or was erased, nor a payout already sent or released', async () => {
      const again = await file('pending', false, {
        deletion_requested_at: new Date('2026-11-08T03:00:00.000Z'),
        deletion_scheduled_for: new Date('2026-12-08T03:00:00.000Z'),
      });
      await file('awaiting_payout_details', false, {
        deletion_requested_at: new Date('2026-10-01T03:00:00.000Z'),
        anonymized_at: new Date('2026-11-01T03:00:00.000Z'),
      });
      await file('approved');
      await file('rejected');

      await expect(
        findClosurePayoutsOfCancelledDeletions(sweepStore()),
      ).resolves.toEqual([]);
      // Called anyway (the member asked again after the sweep read): the
      // member lock refuses, and nothing is written.
      await expect(
        rejectPendingAccountClosurePayout(deps, again.member, 'daily_sweep'),
      ).resolves.toEqual({ kind: 'deletion_pending' });
      const [row] = await withdrawModel.collection
        .find({ _id: again.payout })
        .toArray();
      expect(row.status).toBe('pending');
      expect(await activityModel.countDocuments({})).toBe(0);
    });

    it('#3113 Call 4: a re-filed pending closure payout (account-closure:v1:2) after a rejected/returned attempt 1 > sweep finds it and cancel rejects attempt 2 only', async () => {
      const { member, payout: attempt1 } = await file('returned');
      const attempt2 = new Types.ObjectId();
      await withdrawModel.collection.insertOne({
        _id: attempt2,
        user_id: new Types.ObjectId(member),
        idempotency_key: `${ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY}:2`,
        method: 'bank_transfer',
        status: 'pending',
        currency: 'THB',
        amount_net: 1234.56,
        amount_total: 1234.56,
        withdraw_fee_final: 0,
        account_closure_payout: true,
      });

      await expect(
        findClosurePayoutsOfCancelledDeletions(sweepStore()),
      ).resolves.toEqual([member]);

      await expect(
        rejectPendingAccountClosurePayout(deps, member, 'daily_sweep'),
      ).resolves.toEqual({
        kind: 'rejected',
        withdrawId: String(attempt2),
        companions: 0,
      });

      const stored1 = await withdrawModel.collection.findOne({ _id: attempt1 });
      const stored2 = await withdrawModel.collection.findOne({ _id: attempt2 });
      expect(stored1?.status).toBe('returned');
      expect(stored2?.status).toBe('rejected');
      expect(stored2?.rejection_reason).toBe(
        ACCOUNT_CLOSURE_PAYOUT_CANCELLED_REASON,
      );
      await expect(
        findClosurePayoutsOfCancelledDeletions(sweepStore()),
      ).resolves.toEqual([]);
    });
  },
);
