import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY } from './account-closure-payout';
import {
  ACCOUNT_CLOSURE_PAYOUT_CANCELLED_REASON,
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
 * none writes nothing; a second cancel writes nothing more.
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
    let deps: Parameters<typeof rejectPendingAccountClosurePayout>[0];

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
        withdrawModel: withdrawModel as never,
        connection,
        adminActivity: new AdminActivityService(activityModel as never),
        goGoPassBenefitRedemptionModel: gogopass as never,
        withdrawFeeCouponRedemptionModel: couponRedemptions as never,
        withdrawFeeCouponModel: coupons as never,
      } as never;
    });

    beforeEach(async () => {
      await withdrawModel.deleteMany({});
      await activityModel.deleteMany({});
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

    async function file(
      status: string,
      withHalf = false,
    ): Promise<{ member: string; payout: Types.ObjectId }> {
      const member = new Types.ObjectId();
      const payout = new Types.ObjectId();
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
  },
);
