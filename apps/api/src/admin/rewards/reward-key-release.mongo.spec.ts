import { HttpException } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV } from 'src/admin/rewards/reward-record';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { WithdrawService } from 'src/withdraw/withdraw.service';
import { MongoAdminActivityAdapter } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from '../wallets/schemas/wallet-adjustment.schema';
import { WalletsService } from '../wallets/wallets.service';
import { RewardKeyReleaseService } from './reward-key-release.service';
import { MongoRewardKeyReleaseAdapter } from './reward-key-release.mongo.adapter';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { RewardListService } from './reward-list.service';
import { MongoRewardListAdapter } from './reward-list.mongo.adapter';
import { ScheduledRewardPayoutService } from './scheduled-reward-payout.service';
import { MongoScheduledRewardPayoutAdapter } from './scheduled-reward-payout.mongo.adapter';
import {
  RewardKeyRefusal,
  RewardKeyRefusalSchema,
  RewardKeyRelease,
  RewardKeyReleaseSchema,
} from './schemas/reward-key.schema';
import {
  ScheduledReward,
  ScheduledRewardSchema,
} from './schemas/scheduled-reward.schema';

/**
 * #5484 on a REAL replica set: real transactions, the real member lock and
 * the real unique indexes. A refused Create Reward is recorded; a money
 * approver releases its key; and every race ends with exactly one outcome:
 * two releases of one key (one release), and a release against a retry of
 * the same reward once the member can be paid again (either the release or
 * the payment, never both, on the conversion path and the reward record
 * path).
 *
 * #5484 review: the list (paying now and kept for later) racing a release,
 * the list's own refusal record, a key that paid the account the refused
 * member was merged into, a key reused for another member, and the later
 * payout run under a released key.
 *
 * #5484 review L1: Add extra cashback under a released key.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set URI, for example
 * mongodb://127.0.0.1:27027/?replicaSet=rs0&directConnection=true. Runs in its
 * own database, dropped in afterAll. `npm run test:mongo -w gogocash-api --
 * src/admin/rewards/reward-key-release.mongo.spec.ts` starts one.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ASKER = { id: 'admin-asker', label: 'Admin Asker', role: 'superadmin' };
const APPROVER = { id: 'acct-1', label: 'Accountant', role: 'accountant' };
const APPROVER_2 = { id: 'acct-2', label: 'Accountant 2', role: 'accountant' };
const REASON = 'Refused for a frozen wallet, dropped on request';
const ENV_NAMES = [
  REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV,
  'REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY',
  'PAYOUT_RECORD_DUAL_WRITE_ENABLED',
  'REWARD_BATCH_ENABLED',
  'REWARD_SCHEDULE_ENABLED',
] as const;
const MINUTE = 60_000;

/** Untyped on purpose: tsc stays fast and the cases assert plain values. */
type AnyModel = Model<any>;

describeLocalMongo(
  'Releasing a refused reward key on a real replica set (#5484)',
  () => {
    jest.setTimeout(60_000);
    const database = `reward_key_release_${process.pid}_${Date.now()}`;
    const saved: Record<string, string | undefined> = {};
    let connection: Connection;
    let grants: WithdrawService;
    let releases: RewardKeyReleaseService;
    let list: RewardListService;
    let payouts: ScheduledRewardPayoutService;
    let wallets: WalletsService;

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
        throw new Error(
          'This suite needs a loopback replica set and its own database; set QA_LOCAL_MONGO_URI to e.g. mongodb://127.0.0.1:27027/?replicaSet=rs0&directConnection=true',
        );
      }
      const userModel = connection.model(User.name, UserSchema) as AnyModel;
      const conversionModel = connection.model(
        Conversion.name,
        ConversionSchema,
      ) as AnyModel;
      const adjustmentModel = connection.model(
        WalletAdjustment.name,
        WalletAdjustmentSchema,
      ) as AnyModel;
      const activityModel = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      ) as AnyModel;
      const scheduledModel = connection.model(
        ScheduledReward.name,
        ScheduledRewardSchema,
      ) as AnyModel;
      const refusalModel = connection.model(
        RewardKeyRefusal.name,
        RewardKeyRefusalSchema,
      ) as AnyModel;
      const releaseModel = connection.model(
        RewardKeyRelease.name,
        RewardKeyReleaseSchema,
      ) as AnyModel;
      // #4805: let every model's init settle first, so no index build
      // outlives dropDatabase.
      await Promise.allSettled(
        Object.values(connection.models).map((model) => model.init()),
      );
      for (const name of [
        'users',
        'conversions',
        'walletadjustments',
        'admin_activity_events',
        'scheduled_rewards',
        'reward_key_refusals',
        'reward_key_releases',
      ]) {
        await connection.createCollection(name);
      }
      await adjustmentModel.createIndexes();
      await scheduledModel.createIndexes();
      await refusalModel.createIndexes();
      await releaseModel.createIndexes();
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
      const activity = new AdminActivityService(
        new MongoAdminActivityAdapter(activityModel as never),
      );
      const unused = {};
      grants = new WithdrawService(
        userModel as never,
        unused as never, // withdraw
        unused as never, // feeRate
        unused as never, // offer
        conversionModel as never,
        unused as never, // rewardList
        unused as never, // quest
        unused as never, // withdrawMethod
        unused as never, // userMyCashback
        unused as never, // withdrawFeeCoupon
        unused as never, // withdrawFeeCouponRedemption
        unused as never, // gogopassBenefitRedemption
        unused as never, // membership
        adjustmentModel as never,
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
        refusalModel as never,
        releaseModel as never,
      );
      releases = new RewardKeyReleaseService(
        new MongoRewardKeyReleaseAdapter(
          releaseModel as never,
          refusalModel as never,
          userModel as never,
          conversionModel as never,
          adjustmentModel as never,
          scheduledModel as never,
        ),
        new MongoTransactionAdapter(connection),
        activity,
      );
      list = new RewardListService(
        new MongoRewardListAdapter(
          userModel as never,
          adjustmentModel as never,
          conversionModel as never,
          connection as never,
          activity,
          scheduledModel as never,
          refusalModel as never,
          releaseModel as never,
        ),
      );
      payouts = new ScheduledRewardPayoutService(
        new MongoScheduledRewardPayoutAdapter(
          scheduledModel as never,
          userModel as never,
          adjustmentModel as never,
          conversionModel as never,
          connection as never,
          activity,
          releaseModel as never,
        ),
      );
      // A credit not for an order reads no withdrawal, balance, catalogue
      // or claim.
      wallets = new WalletsService(
        userModel as never,
        conversionModel as never,
        unused as never, // withdraw
        adjustmentModel as never,
        activity,
        unused as never, // withdrawService (debits only)
        connection as never,
        undefined, // offer
        undefined, // missionOrder
        refusalModel as never,
        releaseModel as never,
      );
    });

    beforeEach(() => {
      process.env.REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY = 'true';
      delete process.env.PAYOUT_RECORD_DUAL_WRITE_ENABLED;
      delete process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV];
      delete process.env.REWARD_BATCH_ENABLED;
      delete process.env.REWARD_SCHEDULE_ENABLED;
    });

    afterAll(async () => {
      for (const name of ENV_NAMES) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
      }
      if (connection) {
        await Promise.allSettled(
          Object.values(connection.models).map((model) => model.init()),
        );
        await connection.dropDatabase();
        await connection.close();
      }
    });

    async function member(
      fields: Record<string, unknown> = {},
    ): Promise<Types.ObjectId> {
      const _id = new Types.ObjectId();
      await connection
        .collection('users')
        .insertOne({ _id, market: 'TH', withdraw_lock_seq: 0, ...fields });
      return _id;
    }

    const grant = (userId: Types.ObjectId) =>
      ({
        reward_type: 'Order not tracked',
        reward_amount: 50,
        reward_currency: 'THB',
        user: userId.toHexString(),
        reward_kind: 'prize',
        reason: 'Order not tracked',
        reference: 'Shopee #EXAMPLE123',
      }) as never;

    async function refusalOf(run: Promise<unknown>): Promise<HttpException> {
      const outcome = await run.then(
        () => null,
        (error: unknown) => error,
      );
      if (!(outcome instanceof HttpException)) {
        throw new Error(
          outcome === null
            ? 'expected a refusal, but it was written'
            : `expected an HTTP refusal, got ${String(outcome)}`,
        );
      }
      return outcome;
    }

    const codeOf = (refusal: HttpException) =>
      (refusal.getResponse() as { code?: unknown }).code;

    async function paid(key: string) {
      return (
        (await connection
          .collection('conversions')
          .countDocuments({ reward_idempotency_key: key })) +
        (await connection
          .collection('walletadjustments')
          .countDocuments({ idempotency_key: key }))
      );
    }

    const released = (key: string) =>
      connection
        .collection('reward_key_releases')
        .countDocuments({ idempotency_key: key });

    /** Create Reward refused for a frozen wallet, recorded for ASKER. */
    async function refusedFrozen(key: string): Promise<Types.ObjectId> {
      const userId = await member({ wallet_frozen: true });
      const refusal = await refusalOf(
        grants.createConversionReward(grant(userId), key, ASKER),
      );
      expect(codeOf(refusal)).toBe('MEMBER_WALLET_FROZEN');
      const record = await connection
        .collection('reward_key_refusals')
        .findOne({ idempotency_key: key });
      expect(record).toMatchObject({
        user_id: userId,
        actor_id: ASKER.id,
        code: 'wallet_frozen',
        source: 'single',
      });
      return userId;
    }

    it.each(['0', '1'])(
      'switch %s: two releases of one key at once > exactly one release and one activity row',
      async (flag) => {
        process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV] = flag;
        const key = `admin-reward:race-release-${flag}`;
        await refusedFrozen(key);

        const outcomes = await Promise.allSettled([
          releases.release(key, REASON, APPROVER, HQ_ACCESS),
          releases.release(key, REASON, APPROVER_2, HQ_ACCESS),
        ]);

        const lost = outcomes.filter(
          (o): o is PromiseRejectedResult => o.status === 'rejected',
        );
        expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(
          1,
        );
        expect(lost).toHaveLength(1);
        expect(codeOf(lost[0].reason as HttpException)).toBe(
          'REWARD_KEY_ALREADY_RELEASED',
        );
        expect(await released(key)).toBe(1);
        expect(
          await connection.collection('admin_activity_events').countDocuments({
            action: 'reward.key_released',
            'metadata.idempotency_key': key,
          }),
        ).toBe(1);
      },
    );

    it.each(['0', '1'])(
      'switch %s: a release racing a retry of the same reward once the wallet is unfrozen > the key is released or paid, never both',
      async (flag) => {
        process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV] = flag;
        for (let round = 0; round < 5; round += 1) {
          const key = `admin-reward:race-grant-${flag}-${round}`;
          const userId = await refusedFrozen(key);
          await connection
            .collection('users')
            .updateOne({ _id: userId }, { $set: { wallet_frozen: false } });

          const [release, retry] = await Promise.allSettled([
            releases.release(key, REASON, APPROVER, HQ_ACCESS),
            grants.createConversionReward(grant(userId), key, ASKER),
          ]);

          const nowReleased = await released(key);
          const nowPaid = await paid(key);
          expect(nowReleased + nowPaid).toBe(1);
          if (nowReleased === 1) {
            expect(release.status).toBe('fulfilled');
            expect(retry.status).toBe('rejected');
            expect(
              codeOf((retry as PromiseRejectedResult).reason as HttpException),
            ).toBe('REWARD_KEY_RELEASED');
          } else {
            expect(retry.status).toBe('fulfilled');
            expect(release.status).toBe('rejected');
            expect(
              codeOf(
                (release as PromiseRejectedResult).reason as HttpException,
              ),
            ).toBe('REWARD_KEY_PAID');
          }
        }
      },
    );

    it.each(['0', '1'])(
      'switch %s: a grant after a release is refused for good, nothing written',
      async (flag) => {
        process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV] = flag;
        const key = `admin-reward:after-release-${flag}`;
        const userId = await refusedFrozen(key);
        await releases.release(key, REASON, APPROVER, HQ_ACCESS);
        await connection
          .collection('users')
          .updateOne({ _id: userId }, { $set: { wallet_frozen: false } });

        const refusal = await refusalOf(
          grants.createConversionReward(grant(userId), key, ASKER),
        );

        expect(refusal.getStatus()).toBe(409);
        expect(codeOf(refusal)).toBe('REWARD_KEY_RELEASED');
        expect(await paid(key)).toBe(0);
      },
    );

    it('L1: Add extra cashback under a released key, once the wallet is unfrozen > 409 REWARD_KEY_RELEASED, nothing paid', async () => {
      const key = 'admin-reward:extra-cashback-released';
      const userId = await refusedFrozen(key);
      await releases.release(key, REASON, APPROVER, HQ_ACCESS);
      await connection
        .collection('users')
        .updateOne({ _id: userId }, { $set: { wallet_frozen: false } });

      const refusal = await refusalOf(
        wallets.adjust(
          userId.toHexString(),
          {
            type: 'credit',
            amount: 50,
            currency: 'THB',
            reason: 'Payout was three days late',
            reward_kind: 'compensation',
            not_for_order: true,
            reference: 'CS-2041',
          } as never,
          ASKER,
          key,
          HQ_ACCESS,
        ),
      );

      expect(refusal.getStatus()).toBe(409);
      expect(codeOf(refusal)).toBe('REWARD_KEY_RELEASED');
      expect(await paid(key)).toBe(0);
      expect(
        await connection.collection('admin_activity_events').countDocuments({
          action: 'wallet.adjusted',
          entity_id: userId.toHexString(),
        }),
      ).toBe(0);
    });

    it.each(['0', '1'])(
      'switch %s: a release after the retry paid is refused, nothing released',
      async (flag) => {
        process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV] = flag;
        const key = `admin-reward:after-grant-${flag}`;
        const userId = await refusedFrozen(key);
        await connection
          .collection('users')
          .updateOne({ _id: userId }, { $set: { wallet_frozen: false } });
        await grants.createConversionReward(grant(userId), key, ASKER);

        const refusal = await refusalOf(
          releases.release(key, REASON, APPROVER, HQ_ACCESS),
        );

        expect(refusal.getStatus()).toBe(409);
        expect(codeOf(refusal)).toBe('REWARD_KEY_PAID');
        expect(await released(key)).toBe(0);
        expect(await paid(key)).toBe(1);
      },
    );

    it('the asker cannot release the key, even holding the Accountant role', async () => {
      const key = 'admin-reward:asker';
      await refusedFrozen(key);

      const refusal = await refusalOf(
        releases.release(
          key,
          REASON,
          { ...ASKER, role: 'accountant' },
          HQ_ACCESS,
        ),
      );

      expect(codeOf(refusal)).toBe('REWARD_KEY_RELEASE_BY_ASKER');
      expect(await released(key)).toBe(0);
    });

    /* ---------- #5484 review: the list, merges, reuse, later payouts ---------- */

    const listRow = (
      key: string,
      userId: Types.ObjectId,
      payAt?: string,
    ): Record<string, unknown> => ({
      key,
      user: userId.toHexString(),
      reward_kind: 'prize',
      reason: 'October quest, 2nd place',
      amount: '500.00',
      currency: 'THB',
      ...(payAt ? { pay_at: payAt } : {}),
    });

    const kept = (key: string) =>
      connection
        .collection('scheduled_rewards')
        .countDocuments({ idempotency_key: key });

    function listSwitchesOn(): void {
      process.env.REWARD_BATCH_ENABLED = '1';
      process.env.REWARD_SCHEDULE_ENABLED = '1';
      process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV] = '1';
    }

    it('the list records a row refused for a frozen wallet: the key, the member, the session admin, source list', async () => {
      listSwitchesOn();
      const key = 'list-key:recorded';
      const userId = await member({ wallet_frozen: true });

      const answer = await list.give([listRow(key, userId)], ASKER, HQ_ACCESS);

      expect(answer.results[0]).toMatchObject({
        outcome: 'not_given',
        code: 'wallet_frozen',
      });
      expect(
        await connection
          .collection('reward_key_refusals')
          .findOne({ idempotency_key: key }),
      ).toMatchObject({
        user_id: userId,
        actor_id: ASKER.id,
        code: 'wallet_frozen',
        source: 'list',
      });
    });

    it('a list row paying now racing a release, once the wallet is unfrozen > released or paid, never both', async () => {
      listSwitchesOn();
      for (let round = 0; round < 5; round += 1) {
        const key = `list-key:race-now-${round}`;
        const userId = await member({ wallet_frozen: true });
        await list.give([listRow(key, userId)], ASKER, HQ_ACCESS);
        await connection
          .collection('users')
          .updateOne({ _id: userId }, { $set: { wallet_frozen: false } });

        const [release, retry] = await Promise.allSettled([
          releases.release(key, REASON, APPROVER, HQ_ACCESS),
          list.give([listRow(key, userId)], ASKER, HQ_ACCESS),
        ]);

        expect(retry.status).toBe('fulfilled');
        const row = (
          retry as PromiseFulfilledResult<
            Awaited<ReturnType<RewardListService['give']>>
          >
        ).value.results[0];
        const nowReleased = await released(key);
        const nowPaid = await paid(key);
        expect(nowReleased + nowPaid).toBe(1);
        if (nowReleased === 1) {
          expect(release.status).toBe('fulfilled');
          expect(row).toMatchObject({
            outcome: 'not_given',
            code: 'key_conflict',
          });
        } else {
          expect(row.outcome).toBe('paid');
          expect(
            codeOf((release as PromiseRejectedResult).reason as HttpException),
          ).toBe('REWARD_KEY_PAID');
        }
      }
    });

    it('a list row kept for later racing a release, once the wallet is unfrozen > released or kept, never both', async () => {
      listSwitchesOn();
      for (let round = 0; round < 5; round += 1) {
        const key = `list-key:race-later-${round}`;
        const payAt = new Date(Date.now() + 30 * MINUTE).toISOString();
        const userId = await member({ wallet_frozen: true });
        const first = await list.give(
          [listRow(key, userId, payAt)],
          ASKER,
          HQ_ACCESS,
        );
        expect(first.results[0].code).toBe('wallet_frozen');
        await connection
          .collection('users')
          .updateOne({ _id: userId }, { $set: { wallet_frozen: false } });

        const [release, retry] = await Promise.allSettled([
          releases.release(key, REASON, APPROVER, HQ_ACCESS),
          list.give([listRow(key, userId, payAt)], ASKER, HQ_ACCESS),
        ]);

        expect(retry.status).toBe('fulfilled');
        const row = (
          retry as PromiseFulfilledResult<
            Awaited<ReturnType<RewardListService['give']>>
          >
        ).value.results[0];
        const nowReleased = await released(key);
        const nowKept = await kept(key);
        expect(nowReleased + nowKept).toBe(1);
        if (nowReleased === 1) {
          expect(release.status).toBe('fulfilled');
          expect(row).toMatchObject({
            outcome: 'not_given',
            code: 'key_conflict',
          });
        } else {
          expect(row.outcome).toBe('scheduled');
          expect(
            codeOf((release as PromiseRejectedResult).reason as HttpException),
          ).toBe('REWARD_KEY_PAID');
        }
      }
    });

    it('MEDIUM: a key that paid the account the refused member was merged into > 409 REWARD_KEY_PAID, nothing released', async () => {
      process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV] = '1';
      const key = 'admin-reward:merged-into';
      const keptId = await member();
      const closedId = await member({ merged_into_user_id: keptId });
      // The record merge slice B2 moves: it paid the closed account under
      // this key, and now sits on the kept account.
      await connection.collection('walletadjustments').insertOne({
        user_id: keptId,
        type: 'credit',
        amount: 50,
        currency: 'THB',
        reason: 'Order not tracked',
        admin_id: ASKER.id,
        admin_name: ASKER.label,
        idempotency_key: key,
        idempotency_effect_hash: 'moved-by-merge',
      });
      const merged = await refusalOf(
        grants.createConversionReward(grant(closedId), key, ASKER),
      );
      expect(codeOf(merged)).toBe('MEMBER_ACCOUNT_MERGED');
      expect(
        await connection
          .collection('reward_key_refusals')
          .findOne({ idempotency_key: key }),
      ).toMatchObject({ user_id: closedId, code: 'account_merged' });

      const refusal = await refusalOf(
        releases.release(key, REASON, APPROVER, HQ_ACCESS),
      );

      expect(refusal.getStatus()).toBe(409);
      expect(codeOf(refusal)).toBe('REWARD_KEY_PAID');
      expect(await released(key)).toBe(0);
    });

    it('LOW-2: a key that paid another member before it was refused for this one > 409 REWARD_KEY_PAID', async () => {
      process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV] = '1';
      const key = 'admin-reward:reused-first';
      const other = await member();
      await grants.createConversionReward(grant(other), key, ASKER);
      await refusedFrozen(key);

      const refusal = await refusalOf(
        releases.release(key, REASON, APPROVER, HQ_ACCESS),
      );

      expect(codeOf(refusal)).toBe('REWARD_KEY_PAID');
      expect(await released(key)).toBe(0);
      expect(await paid(key)).toBe(1);
    });

    it.each(['0', '1'])(
      'LOW-2 switch %s: a grant of a key recorded as refused for another member > 409 REWARD_KEY_HELD_FOR_ANOTHER_MEMBER, nothing paid',
      async (flag) => {
        process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV] = flag;
        const key = `admin-reward:reused-later-${flag}`;
        await refusedFrozen(key);
        const other = await member();

        const refusal = await refusalOf(
          grants.createConversionReward(grant(other), key, ASKER),
        );

        expect(refusal.getStatus()).toBe(409);
        expect(codeOf(refusal)).toBe('REWARD_KEY_HELD_FOR_ANOTHER_MEMBER');
        expect(await paid(key)).toBe(0);
      },
    );

    it('LOW-3: a later payout under a released key pays nothing at its time: not_given key_conflict', async () => {
      listSwitchesOn();
      const key = 'list-key:payout-released';
      const payAtMs = Date.now() + 30 * MINUTE;
      const userId = await member();
      const answer = await list.give(
        [listRow(key, userId, new Date(payAtMs).toISOString())],
        ASKER,
        HQ_ACCESS,
      );
      expect(answer.results[0].outcome).toBe('scheduled');
      // A release cannot be made over a kept payout (the proof refuses it);
      // written here directly to prove the payout run reads it anyway.
      await connection.collection('reward_key_releases').insertOne({
        idempotency_key: key,
        user_id: userId,
        refusal_code: 'wallet_frozen',
        asked_by_id: ASKER.id,
        asked_by: ASKER.label,
        released_by_id: APPROVER.id,
        released_by: APPROVER.label,
        reason: REASON,
        released_at: new Date(),
      });

      // Payouts kept by earlier cases fall due too; only this one is read.
      await payouts.payDue(new Date(payAtMs + MINUTE));

      expect(
        await connection
          .collection('scheduled_rewards')
          .findOne({ idempotency_key: key }),
      ).toMatchObject({ status: 'not_given', not_given_code: 'key_conflict' });
      expect(await paid(key)).toBe(0);
    });
  },
);
