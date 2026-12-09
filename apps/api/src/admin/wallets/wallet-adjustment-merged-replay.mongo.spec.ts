import { ConflictException } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { MongoAdminActivityAdapter } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import {
  MEMBER_MERGE_RECORD_MOVERS,
  MemberMergeTrail,
  type MemberMergeMoverModels,
} from 'src/admin/member-merge/member-merge-record-movers';
import {
  RewardKeyRefusal,
  RewardKeyRefusalSchema,
  RewardKeyRelease,
  RewardKeyReleaseSchema,
} from 'src/admin/rewards/schemas/reward-key.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { MERGED_ACCOUNT_REFUSED_MESSAGE } from 'src/user/merged-account-lock';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import {
  PayoutRecord,
  PayoutRecordSchema,
} from 'src/withdraw/schemas/payout-record.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';
import { WithdrawService } from 'src/withdraw/withdraw.service';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from './schemas/wallet-adjustment.schema';
import { commitWalletAdjustmentWithOutcome } from './wallet-adjustment-command';

/**
 * #5862 X1 (#5384) on a REAL replica set: a credit whose answer was lost, and
 * whose member was then merged, replays its first write when the admin retries
 * the same key. It never answers "merged, so nothing was changed", which
 * invites a second grant to the kept account. The merge is the real ledger
 * mover (the one that re-points `walletadjustments` and `conversions`), called
 * directly in a transaction with the merge pointer, as the merge write does.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set URI:
 * `npm run test:mongo -w gogocash-api -- src/admin/wallets/wallet-adjustment-merged-replay.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ACTOR = { id: 'admin-7', label: 'Admin A', role: 'superadmin' };
const ENV_NAMES = [
  'REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED',
  'REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY',
  'PAYOUT_RECORD_DUAL_WRITE_ENABLED',
] as const;

/** Untyped on purpose: tsc stays fast and the cases assert plain values. */
type AnyModel = Model<any>;

const LEDGER_MOVER = MEMBER_MERGE_RECORD_MOVERS.find((mover) =>
  mover.fields.includes(
    'admin/wallets/schemas/wallet-adjustment.schema.ts::WalletAdjustment.user_id',
  ),
)!;

describeLocalMongo(
  'a keyed credit retried after its member was merged (real replica set, #5862 X1, #5384)',
  () => {
    jest.setTimeout(60_000);
    const database = `wallet_merged_replay_${process.pid}_${Date.now()}`;
    const saved: Record<string, string | undefined> = {};
    let connection: Connection;
    let users: AnyModel;
    let conversions: AnyModel;
    let walletAdjustments: AnyModel;
    let withdraws: AnyModel;
    let payoutRecords: AnyModel;
    let activity: AdminActivityService;
    let service: WithdrawService;

    beforeAll(async () => {
      for (const name of ENV_NAMES) saved[name] = process.env[name];
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const hello = await connection.db.admin().command({ hello: 1 });
      if (connection.db.databaseName !== database || !hello.setName) {
        throw new Error('This suite needs a loopback replica set.');
      }
      users = connection.model(User.name, UserSchema) as AnyModel;
      conversions = connection.model(
        Conversion.name,
        ConversionSchema,
      ) as AnyModel;
      walletAdjustments = connection.model(
        WalletAdjustment.name,
        WalletAdjustmentSchema,
      ) as AnyModel;
      withdraws = connection.model(Withdraw.name, WithdrawSchema) as AnyModel;
      payoutRecords = connection.model(
        PayoutRecord.name,
        PayoutRecordSchema,
      ) as AnyModel;
      const activityModel = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      ) as AnyModel;
      const refusals = connection.model(
        RewardKeyRefusal.name,
        RewardKeyRefusalSchema,
      ) as AnyModel;
      const releases = connection.model(
        RewardKeyRelease.name,
        RewardKeyReleaseSchema,
      ) as AnyModel;
      activity = new AdminActivityService(
        new MongoAdminActivityAdapter(activityModel as never),
      );
      await Promise.allSettled(
        Object.values(connection.models).map((model) => model.init()),
      );
      for (const model of Object.values(connection.models)) {
        await model.createCollection();
      }
      await walletAdjustments.createIndexes();
      await refusals.createIndexes();
      await releases.createIndexes();
      await connection.collection('conversions').createIndex(
        { reward_idempotency_key: 1 },
        {
          name: 'uniq_conversion_reward_idempotency_key',
          unique: true,
          partialFilterExpression: {
            reward_idempotency_key: { $type: 'string', $gt: '' },
          },
        },
      );
      await Promise.all(
        Object.values(connection.models).map((model) => model.init()),
      );
      const unused = {};
      service = new WithdrawService(
        users as never,
        unused as never, // withdraw
        unused as never, // feeRate
        unused as never, // offer
        conversions as never,
        unused as never, // rewardList
        unused as never, // quest
        unused as never, // withdrawMethod
        unused as never, // userMyCashback
        unused as never, // withdrawFeeCoupon
        unused as never, // withdrawFeeCouponRedemption
        unused as never, // gogopassBenefitRedemption
        unused as never, // membership
        walletAdjustments as never,
        unused as never, // involveService
        unused as never, // pointService
        connection as never,
        activity,
        unused as never, // notifications
        unused as never, // opsAlerts
        unused as never, // revenueCatOptions
        unused as never, // gogopassIndexReadiness
        unused as never, // marketAvailability
        undefined, // analytics
        undefined, // countries
        undefined, // reauthProofs
        refusals as never,
        releases as never,
      );
    });

    beforeEach(async () => {
      process.env.REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY = 'true';
      delete process.env.PAYOUT_RECORD_DUAL_WRITE_ENABLED;
      delete process.env.REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED;
      for (const name of ['users', 'conversions', 'walletadjustments']) {
        await connection.collection(name).deleteMany({});
      }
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

    async function member(): Promise<Types.ObjectId> {
      const _id = new Types.ObjectId();
      await connection.collection('users').insertOne({
        _id,
        market: 'TH',
        withdraw_lock_seq: 0,
        quest_task_award_lock_seq: 0,
      });
      return _id;
    }

    /** The merge's money move and its pointer, in one transaction, as the merge write does. */
    async function merge(
      keptId: Types.ObjectId,
      closedId: Types.ObjectId,
    ): Promise<void> {
      const models = {
        users,
        conversions,
        withdraws,
        walletAdjustments,
        payoutRecords,
      } as unknown as MemberMergeMoverModels;
      const session = await connection.startSession();
      try {
        await session.withTransaction(async () => {
          await LEDGER_MOVER.move({
            session,
            keptId,
            closedId,
            mergeId: `merge-${closedId.toHexString()}`,
            now: new Date(),
            models,
            // The merge frame always passes its trail; the mover records into it.
            trail: new MemberMergeTrail(),
          });
          await connection
            .collection('users')
            .updateOne(
              { _id: closedId },
              { $set: { merged_into_user_id: keptId } },
              { session },
            );
        });
      } finally {
        await session.endSession();
      }
    }

    function credit(
      userId: Types.ObjectId,
      key: string,
      amount = 50,
    ): ReturnType<typeof commitWalletAdjustmentWithOutcome> {
      return commitWalletAdjustmentWithOutcome(
        {
          userModel: users as never,
          walletAdjustmentModel: walletAdjustments as never,
          connection,
          adminActivity: activity,
        },
        {
          userId: userId.toHexString(),
          effect: {
            type: 'credit',
            amount,
            currency: 'THB',
            reason: 'Order not tracked',
            reward_kind: 'prize',
          },
          actor: ACTOR,
          idempotencyKey: key,
          refuseDisabledAccount: true,
          activity: (adjustmentId) => ({
            actor_type: 'admin',
            actor_id: ACTOR.id,
            actor_label: ACTOR.label,
            action: 'conversion.reward_granted',
            entity_type: 'wallet_adjustment',
            entity_id: adjustmentId,
            summary: 'test',
            metadata: {},
          }),
        },
      );
    }

    async function refusalOf(promise: Promise<unknown>) {
      try {
        await promise;
      } catch (error) {
        return error as ConflictException;
      }
      throw new Error('expected a refusal');
    }

    it('credit, merge, retry the same key: the retry replays the first credit and the member is paid once', async () => {
      const kept = await member();
      const closed = await member();
      const first = await credit(closed, 'reward-key-1');
      expect(first.created).toBe(true);

      await merge(kept, closed);
      // The merge moved the credit to the kept account.
      expect(
        await walletAdjustments.collection.countDocuments({ user_id: kept }),
      ).toBe(1);

      const retry = await credit(closed, 'reward-key-1');

      expect(retry.created).toBe(false);
      expect(String(retry.adjustment._id)).toBe(String(first.adjustment._id));
      expect(
        await walletAdjustments.collection.countDocuments({
          idempotency_key: 'reward-key-1',
        }),
      ).toBe(1);
      expect(await walletAdjustments.collection.countDocuments({})).toBe(1);
    });

    it('a replay follows a chain of merges to the account that holds the key', async () => {
      const end = await member();
      const middle = await member();
      const closed = await member();
      const first = await credit(closed, 'reward-key-chain');
      await merge(middle, closed);
      await merge(end, middle);

      const retry = await credit(closed, 'reward-key-chain');

      expect(retry.created).toBe(false);
      expect(String(retry.adjustment._id)).toBe(String(first.adjustment._id));
      expect(await walletAdjustments.collection.countDocuments({})).toBe(1);
    });

    it('the same key with another amount after the merge is not a replay: still the merged 409, and nothing is written', async () => {
      const kept = await member();
      const closed = await member();
      await credit(closed, 'reward-key-2');
      await merge(kept, closed);

      const refusal = await refusalOf(credit(closed, 'reward-key-2', 51));

      expect(refusal.getResponse()).toEqual({
        code: 'MEMBER_ACCOUNT_MERGED',
        message: MERGED_ACCOUNT_REFUSED_MESSAGE,
      });
      expect(await walletAdjustments.collection.countDocuments({})).toBe(1);
    });

    it('control: a new key to the merged account is still the merged 409, and nothing is written', async () => {
      const kept = await member();
      const closed = await member();
      await merge(kept, closed);

      const refusal = await refusalOf(credit(closed, 'reward-key-new'));

      expect(refusal.getStatus()).toBe(409);
      expect(refusal.getResponse()).toEqual({
        code: 'MEMBER_ACCOUNT_MERGED',
        message: MERGED_ACCOUNT_REFUSED_MESSAGE,
      });
      expect(await walletAdjustments.collection.countDocuments({})).toBe(0);
    });

    it('control: a key spent on another member does not replay for the merged one', async () => {
      const kept = await member();
      const closed = await member();
      const stranger = await member();
      await credit(stranger, 'reward-key-3');
      await merge(kept, closed);

      const refusal = await refusalOf(credit(closed, 'reward-key-3'));

      expect(refusal.getResponse()).toEqual({
        code: 'MEMBER_ACCOUNT_MERGED',
        message: MERGED_ACCOUNT_REFUSED_MESSAGE,
      });
      expect(await walletAdjustments.collection.countDocuments({})).toBe(1);
    });

    it('Create Reward on the conversion path (switch off): grant, merge, retry the same key: one reward conversion', async () => {
      const kept = await member();
      const closed = await member();
      const payload = {
        reward_type: 'Order not tracked',
        reward_amount: 25,
        reward_currency: 'THB',
        user: closed.toHexString(),
      };
      const first = (await service.createConversionReward(
        payload as never,
        'reward-conv-key-1',
        ACTOR as never,
      )) as Record<string, unknown>;

      await merge(kept, closed);
      const moved = await conversions.collection.findOne({
        reward_idempotency_key: 'reward-conv-key-1',
      });
      expect(String(moved?.user_id)).toBe(kept.toHexString());

      const retry = (await service.createConversionReward(
        payload as never,
        'reward-conv-key-1',
        ACTOR as never,
      )) as Record<string, unknown>;

      expect(String(retry._id)).toBe(String(first._id));
      expect(
        await conversions.collection.countDocuments({
          reward_idempotency_key: 'reward-conv-key-1',
        }),
      ).toBe(1);
      expect(await conversions.collection.countDocuments({})).toBe(1);
    });
  },
);
