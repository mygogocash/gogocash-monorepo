import { HttpException } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { MongoAdminActivityAdapter } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV } from 'src/admin/rewards/reward-record';
import {
  RewardKeyRefusal,
  RewardKeyRefusalSchema,
  RewardKeyRelease,
  RewardKeyReleaseSchema,
} from 'src/admin/rewards/schemas/reward-key.schema';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { Conversion, ConversionSchema } from './schemas/conversion.schema';
import { WithdrawService } from './withdraw.service';

/**
 * #3504 S0 on a REAL replica set: real transactions, the real member lock and
 * the real unique indexes. A freeze or a closing that races Create Reward never
 * ends with a credit after it, on the conversion path (switch off) and on the
 * reward record path (switch on). #5124 left this as a follow-up. #5376: nor
 * does a disable (the account can no longer sign in).
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set URI, for example
 * mongodb://127.0.0.1:27027/?replicaSet=rs0&directConnection=true. Runs in its
 * own database, dropped in afterAll.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ACTOR = { id: 'admin-7', label: 'Admin A', role: 'superadmin' };
const ENV_NAMES = [
  REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV,
  'REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY',
  'PAYOUT_RECORD_DUAL_WRITE_ENABLED',
] as const;

/** Untyped on purpose: tsc stays fast and the cases assert plain values. */
type AnyModel = Model<any>;
type HookedQuery = {
  exec: (...args: unknown[]) => Promise<unknown>;
  getOptions: () => { session?: unknown };
};

describeLocalMongo(
  'Create Reward against a racing freeze, closing or disable (real replica set, #3504 S0, #5376)',
  () => {
    jest.setTimeout(60_000);
    const database = `reward_frozen_race_${process.pid}_${Date.now()}`;
    const saved: Record<string, string | undefined> = {};
    let connection: Connection;
    let userModel: AnyModel;
    let conversionModel: AnyModel;
    let walletAdjustmentModel: AnyModel;
    let rewardKeyRefusalModel: AnyModel;
    let rewardKeyReleaseModel: AnyModel;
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
        throw new Error(
          'This suite needs a loopback replica set and its own database; set QA_LOCAL_MONGO_URI to e.g. mongodb://127.0.0.1:27027/?replicaSet=rs0&directConnection=true',
        );
      }
      userModel = connection.model(User.name, UserSchema) as AnyModel;
      conversionModel = connection.model(
        Conversion.name,
        ConversionSchema,
      ) as AnyModel;
      walletAdjustmentModel = connection.model(
        WalletAdjustment.name,
        WalletAdjustmentSchema,
      ) as AnyModel;
      const activityModel = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      ) as AnyModel;
      // #5484: the reward key store every grant reads.
      rewardKeyRefusalModel = connection.model(
        RewardKeyRefusal.name,
        RewardKeyRefusalSchema,
      ) as AnyModel;
      rewardKeyReleaseModel = connection.model(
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
        'reward_key_refusals',
        'reward_key_releases',
      ]) {
        await connection.createCollection(name);
      }
      await walletAdjustmentModel.createIndexes();
      await rewardKeyRefusalModel.createIndexes();
      await rewardKeyReleaseModel.createIndexes();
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
      const unused = {};
      service = new WithdrawService(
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
        walletAdjustmentModel as never,
        unused as never, // involveService
        unused as never, // pointService
        connection as never,
        new AdminActivityService(
          new MongoAdminActivityAdapter(activityModel as never),
        ),
        unused as never, // notifications
        unused as never, // opsAlerts
        unused as never, // revenueCatOptions
        unused as never, // gogopassIndexReadiness
        unused as never, // marketAvailability
        undefined, // analytics
        undefined, // countries
        undefined, // reauthProofs
        rewardKeyRefusalModel as never,
        rewardKeyReleaseModel as never,
      );
    });

    beforeEach(() => {
      process.env.REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY = 'true';
      delete process.env.PAYOUT_RECORD_DUAL_WRITE_ENABLED;
      delete process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV];
    });

    afterEach(() => {
      jest.restoreAllMocks();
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

    const setOutside = (
      userId: Types.ObjectId,
      fields: Record<string, unknown>,
    ) =>
      connection
        .collection('users')
        .updateOne({ _id: userId }, { $set: fields });

    async function written(userId: Types.ObjectId) {
      return {
        conversions: await connection
          .collection('conversions')
          .countDocuments({ user_id: userId }),
        adjustments: await connection
          .collection('walletadjustments')
          .countDocuments({ user_id: userId }),
        granted: await connection
          .collection('admin_activity_events')
          .countDocuments({
            action: 'conversion.reward_granted',
            'metadata.user_id': userId.toHexString(),
          }),
      };
    }

    async function refusalOf(run: Promise<unknown>): Promise<HttpException> {
      const outcome = await run.then(
        () => null,
        (error: unknown) => error,
      );
      if (!(outcome instanceof HttpException)) {
        throw new Error(
          outcome === null
            ? 'expected the grant to be refused, but it was written'
            : `expected an HTTP refusal, got ${String(outcome)}`,
        );
      }
      return outcome;
    }

    /** Runs `write` right after the grant's member lookup, before its transaction. */
    function afterLookup(write: () => Promise<unknown>) {
      const original = userModel.findById.bind(userModel) as unknown as (
        ...args: unknown[]
      ) => PromiseLike<unknown>;
      jest
        .spyOn(
          userModel as unknown as { findById: (...args: unknown[]) => unknown },
          'findById',
        )
        .mockImplementation(async (...args: unknown[]) => {
          const found = await original(...args);
          await write();
          return found;
        });
    }

    /** Runs `hook` once, at the grant's first in-transaction read of walletadjustments. */
    function atFirstSessionAdjustmentRead(hook: () => Promise<void>) {
      const original = walletAdjustmentModel.findOne.bind(
        walletAdjustmentModel,
      ) as unknown as (...args: unknown[]) => HookedQuery;
      let fired = false;
      jest
        .spyOn(
          walletAdjustmentModel as unknown as {
            findOne: (...args: unknown[]) => unknown;
          },
          'findOne',
        )
        .mockImplementation((...args: unknown[]) => {
          const query = original(...args);
          const exec = query.exec.bind(query);
          query.exec = async (...execArgs: unknown[]) => {
            if (!fired && query.getOptions().session) {
              fired = true;
              await hook();
            }
            return exec(...execArgs);
          };
          return query;
        });
    }

    it.each(['0', '1'])(
      'a freeze that lands after the member lookup (switch %s) > 403 MEMBER_WALLET_FROZEN, nothing written',
      async (flag) => {
        process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV] = flag;
        const userId = await member();
        afterLookup(() => setOutside(userId, { wallet_frozen: true }));

        const refusal = await refusalOf(
          service.createConversionReward(
            grant(userId),
            `race-lookup-${flag}`,
            ACTOR,
          ),
        );

        expect(refusal.getStatus()).toBe(403);
        expect(refusal.getResponse()).toMatchObject({
          code: 'MEMBER_WALLET_FROZEN',
        });
        expect(await written(userId)).toEqual({
          conversions: 0,
          adjustments: 0,
          granted: 0,
        });
      },
    );

    it('switch off: a freeze that commits inside the grant transaction, before the member lock > the lock conflicts, the retry is refused, nothing written', async () => {
      const userId = await member();
      atFirstSessionAdjustmentRead(async () => {
        await setOutside(userId, { wallet_frozen: true });
      });

      const refusal = await refusalOf(
        service.createConversionReward(grant(userId), 'race-in-tx-off', ACTOR),
      );

      expect(refusal.getResponse()).toMatchObject({
        code: 'MEMBER_WALLET_FROZEN',
      });
      expect(await written(userId)).toEqual({
        conversions: 0,
        adjustments: 0,
        granted: 0,
      });
    });

    it('switch on: a freeze sent while the grant holds the member lock > waits for the grant, so the credit commits before the freeze, never after', async () => {
      process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV] = '1';
      const userId = await member();
      let freezing: Promise<unknown> | undefined;
      let frozeWhileLocked = true;
      atFirstSessionAdjustmentRead(async () => {
        const started = setOutside(userId, { wallet_frozen: true });
        freezing = started;
        frozeWhileLocked = await Promise.race([
          started.then(() => true),
          new Promise<boolean>((resolve) =>
            setTimeout(() => resolve(false), 500),
          ),
        ]);
      });

      const granted = (await service.createConversionReward(
        grant(userId),
        'race-in-tx-on',
        ACTOR,
      )) as Record<string, unknown>;
      await freezing;

      expect(frozeWhileLocked).toBe(false);
      expect(granted).toMatchObject({ record: 'wallet_adjustment' });
      expect(await written(userId)).toEqual({
        conversions: 0,
        adjustments: 1,
        granted: 1,
      });
      expect(
        await connection.collection('users').findOne({ _id: userId }),
      ).toMatchObject({ wallet_frozen: true });
    });

    it.each(['0', '1'])(
      'an account scheduled for deletion after the member lookup (switch %s) > 403 MEMBER_ACCOUNT_CLOSED, nothing written',
      async (flag) => {
        process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV] = flag;
        const userId = await member();
        afterLookup(() =>
          setOutside(userId, {
            deletion_scheduled_for: new Date('2026-12-01T00:00:00.000Z'),
          }),
        );

        const refusal = await refusalOf(
          service.createConversionReward(
            grant(userId),
            `closing-lookup-${flag}`,
            ACTOR,
          ),
        );

        expect(refusal.getStatus()).toBe(403);
        expect(refusal.getResponse()).toMatchObject({
          code: 'MEMBER_ACCOUNT_CLOSED',
        });
        expect(await written(userId)).toEqual({
          conversions: 0,
          adjustments: 0,
          granted: 0,
        });
      },
    );

    it('switch off: a deletion scheduled inside the grant transaction, before the member lock > 403 MEMBER_ACCOUNT_CLOSED, nothing written', async () => {
      const userId = await member();
      atFirstSessionAdjustmentRead(async () => {
        await setOutside(userId, {
          deletion_scheduled_for: new Date('2026-12-01T00:00:00.000Z'),
        });
      });

      const refusal = await refusalOf(
        service.createConversionReward(
          grant(userId),
          'closing-in-tx-off',
          ACTOR,
        ),
      );

      expect(refusal.getResponse()).toMatchObject({
        code: 'MEMBER_ACCOUNT_CLOSED',
      });
      expect(await written(userId)).toEqual({
        conversions: 0,
        adjustments: 0,
        granted: 0,
      });
    });

    // #5376 (founder, 3 Nov 2026): every admin credit refuses a disabled
    // account. A disable that races the grant has one of two outcomes: the
    // credit commits before it, or the grant is refused and writes nothing.
    const DISABLED_REFUSAL = {
      code: 'MEMBER_ACCOUNT_DISABLED',
      message:
        "This member's account is disabled, so they cannot sign in. Nothing was credited.",
    };

    it.each(['0', '1'])(
      'a disable that lands after the member lookup (switch %s) > 403 MEMBER_ACCOUNT_DISABLED, nothing written, and the key recorded as account_disabled',
      async (flag) => {
        process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV] = flag;
        const userId = await member();
        afterLookup(() => setOutside(userId, { disabled: true }));
        const key = `disable-lookup-${flag}`;

        const refusal = await refusalOf(
          service.createConversionReward(grant(userId), key, ACTOR),
        );

        expect(refusal.getStatus()).toBe(403);
        expect(refusal.getResponse()).toEqual(DISABLED_REFUSAL);
        expect(await written(userId)).toEqual({
          conversions: 0,
          adjustments: 0,
          granted: 0,
        });
        // #5484: the real schema takes the new refusal code, so a money
        // approver can release the key later.
        expect(
          await connection
            .collection('reward_key_refusals')
            .findOne({ idempotency_key: key }),
        ).toMatchObject({ user_id: userId, code: 'account_disabled' });
      },
    );

    it('switch off: a disable that commits inside the grant transaction, before the member lock > 403 MEMBER_ACCOUNT_DISABLED, nothing written', async () => {
      const userId = await member();
      atFirstSessionAdjustmentRead(async () => {
        await setOutside(userId, { disabled: true });
      });

      const refusal = await refusalOf(
        service.createConversionReward(
          grant(userId),
          'disable-in-tx-off',
          ACTOR,
        ),
      );

      expect(refusal.getResponse()).toEqual(DISABLED_REFUSAL);
      expect(await written(userId)).toEqual({
        conversions: 0,
        adjustments: 0,
        granted: 0,
      });
    });

    it('switch on: a disable sent while the grant holds the member lock > waits for the grant, so the credit commits before the disable, never after', async () => {
      process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV] = '1';
      const userId = await member();
      let disabling: Promise<unknown> | undefined;
      let disabledWhileLocked = true;
      atFirstSessionAdjustmentRead(async () => {
        const started = setOutside(userId, { disabled: true });
        disabling = started;
        disabledWhileLocked = await Promise.race([
          started.then(() => true),
          new Promise<boolean>((resolve) =>
            setTimeout(() => resolve(false), 500),
          ),
        ]);
      });

      const granted = (await service.createConversionReward(
        grant(userId),
        'disable-in-tx-on',
        ACTOR,
      )) as Record<string, unknown>;
      await disabling;

      expect(disabledWhileLocked).toBe(false);
      expect(granted).toMatchObject({ record: 'wallet_adjustment' });
      expect(await written(userId)).toEqual({
        conversions: 0,
        adjustments: 1,
        granted: 1,
      });
      expect(
        await connection.collection('users').findOne({ _id: userId }),
      ).toMatchObject({ disabled: true });

      // Never a credit after it: the next grant is refused and writes
      // nothing, while the paid key still replays its one record.
      jest.restoreAllMocks();
      const refusal = await refusalOf(
        service.createConversionReward(
          grant(userId),
          'disable-after-on',
          ACTOR,
        ),
      );
      expect(refusal.getResponse()).toEqual(DISABLED_REFUSAL);
      const replayed = (await service.createConversionReward(
        grant(userId),
        'disable-in-tx-on',
        ACTOR,
      )) as Record<string, unknown>;
      expect(String(replayed._id)).toBe(String(granted._id));
      expect(await written(userId)).toEqual({
        conversions: 0,
        adjustments: 1,
        granted: 1,
      });
    });

    it.each<
      [string, { conversions: number; adjustments: number; granted: number }]
    >([
      ['0', { conversions: 1, adjustments: 0, granted: 1 }],
      ['1', { conversions: 0, adjustments: 1, granted: 1 }],
    ])(
      'control: an open member (switch %s) > one credit and one conversion.reward_granted row',
      async (flag, expected) => {
        process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV] = flag;
        const userId = await member();

        await service.createConversionReward(
          grant(userId),
          `open-${flag}`,
          ACTOR,
        );

        expect(await written(userId)).toEqual(expected);
      },
    );

    // #4179: the real schema keeps the mark (a field it did not declare would
    // be dropped on save), and the audit row carries the mark and the ticket.
    it('switch on: a compensation not for an order keeps its mark and ticket on the record and the audit row, and its retry is the same one row', async () => {
      process.env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV] = '1';
      const userId = await member();
      const body = {
        reward_type: 'Payout was three days late',
        reward_amount: 50,
        reward_currency: 'THB',
        user: userId.toHexString(),
        reward_kind: 'compensation',
        reason: 'Payout was three days late',
        reference: 'CS-2041',
        not_for_order: true,
      } as never;

      const first = (await service.createConversionReward(
        body,
        'no-order-4179',
        ACTOR,
      )) as Record<string, unknown>;
      const second = (await service.createConversionReward(
        body,
        'no-order-4179',
        ACTOR,
      )) as Record<string, unknown>;

      expect(String(second._id)).toBe(String(first._id));
      expect(await written(userId)).toEqual({
        conversions: 0,
        adjustments: 1,
        granted: 1,
      });
      const stored = await connection
        .collection('walletadjustments')
        .findOne({ user_id: userId });
      expect(stored).toMatchObject({
        reward_kind: 'compensation',
        reference: 'CS-2041',
        not_for_order: true,
      });
      expect(stored).not.toHaveProperty('compensation_order');
      const audit = await connection
        .collection('admin_activity_events')
        .findOne({
          action: 'conversion.reward_granted',
          'metadata.user_id': userId.toHexString(),
        });
      expect(audit?.metadata).toMatchObject({
        reward_kind: 'compensation',
        reference: 'CS-2041',
        not_for_order: true,
      });
    });
  },
);
