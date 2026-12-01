import { HttpException } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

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
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from './schemas/wallet-adjustment.schema';
import {
  RewardKeyRefusal,
  RewardKeyRefusalSchema,
  RewardKeyRelease,
  RewardKeyReleaseSchema,
} from '../rewards/schemas/reward-key.schema';
import { WalletsService } from './wallets.service';

/**
 * #5376 on a REAL replica set: real transactions, the real member lock and
 * the real unique index. A disable that races "Add extra cashback" (POST
 * /admin/wallets/:userId/adjust) has exactly one outcome: the credit commits
 * before the disable, or it is refused with 403 MEMBER_ACCOUNT_DISABLED and
 * writes nothing. Never a credit after the disable, never both. The same
 * proof for a freeze racing Create Reward is
 * src/withdraw/withdraw-reward-frozen-wallet.mongo.spec.ts.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set URI, for example
 * mongodb://127.0.0.1:27027/?replicaSet=rs0&directConnection=true. Runs in its
 * own database, dropped in afterAll.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ACTOR = { id: 'admin-7', label: 'Admin A', role: 'superadmin' };
const PAYOUT_RECORD_ENV = 'PAYOUT_RECORD_DUAL_WRITE_ENABLED';

/** Untyped on purpose: tsc stays fast and the cases assert plain values. */
type AnyModel = Model<any>;
type HookedQuery = {
  exec: (...args: unknown[]) => Promise<unknown>;
  getOptions: () => { session?: unknown };
};

describeLocalMongo(
  'Add extra cashback against a racing disable (real replica set, #5376)',
  () => {
    jest.setTimeout(60_000);
    const database = `wallet_disable_race_${process.pid}_${Date.now()}`;
    const savedPayoutRecordEnv = process.env[PAYOUT_RECORD_ENV];
    let connection: Connection;
    let userModel: AnyModel;
    let walletAdjustmentModel: AnyModel;
    let refusalModel: AnyModel;
    let releaseModel: AnyModel;
    let service: WalletsService;

    beforeAll(async () => {
      // The payout record switch off: the adjustment writes no record.
      delete process.env[PAYOUT_RECORD_ENV];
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
      walletAdjustmentModel = connection.model(
        WalletAdjustment.name,
        WalletAdjustmentSchema,
      ) as AnyModel;
      const activityModel = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      ) as AnyModel;
      // #5484 review L1: every credit reads the reward key store; without it
      // the service refuses every credit (fail closed).
      refusalModel = connection.model(
        RewardKeyRefusal.name,
        RewardKeyRefusalSchema,
      ) as AnyModel;
      releaseModel = connection.model(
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
        'walletadjustments',
        'admin_activity_events',
      ]) {
        await connection.createCollection(name);
      }
      await walletAdjustmentModel.createIndexes();
      const unused = {};
      service = new WalletsService(
        userModel as never,
        unused as never, // conversion: a plain credit reads none
        unused as never, // withdraw
        walletAdjustmentModel as never,
        new AdminActivityService(
          new MongoAdminActivityAdapter(activityModel as never),
        ),
        unused as never, // withdrawService: only a debit checks the balance
        connection as never,
        undefined, // offerModel: a plain credit names no order
        undefined, // missionOrderModel
        refusalModel as never,
        releaseModel as never,
      );
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    afterAll(async () => {
      if (savedPayoutRecordEnv === undefined) {
        delete process.env[PAYOUT_RECORD_ENV];
      } else {
        process.env[PAYOUT_RECORD_ENV] = savedPayoutRecordEnv;
      }
      if (connection) {
        await Promise.allSettled(
          Object.values(connection.models).map((model) => model.init()),
        );
        await connection.dropDatabase();
        await connection.close();
      }
    });

    async function member(): Promise<Types.ObjectId> {
      const _id = new Types.ObjectId();
      await connection
        .collection('users')
        .insertOne({ _id, market: 'TH', withdraw_lock_seq: 0 });
      return _id;
    }

    /** "Add extra cashback": a plain credit, as the member wallet panel sends it. */
    const credit = (userId: Types.ObjectId, key: string) =>
      service.adjust(
        userId.toHexString(),
        {
          type: 'credit',
          amount: 50,
          currency: 'THB',
          reason: 'Goodwill credit',
        } as never,
        ACTOR,
        key,
      );

    /** A disable written outside the credit, as an operator's change is. */
    const disable = (userId: Types.ObjectId) =>
      connection
        .collection('users')
        .updateOne({ _id: userId }, { $set: { disabled: true } });

    async function written(userId: Types.ObjectId) {
      return {
        adjustments: await connection
          .collection('walletadjustments')
          .countDocuments({ user_id: userId }),
        adjusted: await connection
          .collection('admin_activity_events')
          .countDocuments({
            action: 'wallet.adjusted',
            entity_id: userId.toHexString(),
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
            ? 'expected the credit to be refused, but it was written'
            : `expected an HTTP refusal, got ${String(outcome)}`,
        );
      }
      return outcome;
    }

    /** Runs `write` right after the service's scope read, before the transaction. */
    function afterScopeRead(write: () => Promise<unknown>) {
      const original = userModel.findById.bind(userModel) as unknown as (
        ...args: unknown[]
      ) => HookedQuery;
      jest
        .spyOn(
          userModel as unknown as { findById: (...args: unknown[]) => unknown },
          'findById',
        )
        .mockImplementation((...args: unknown[]) => {
          const query = original(...args);
          const exec = query.exec.bind(query);
          query.exec = async (...execArgs: unknown[]) => {
            const found = await exec(...execArgs);
            await write();
            return found;
          };
          return query;
        });
    }

    /**
     * Runs `hook` once, at the credit's first in-transaction read of
     * walletadjustments: the replay check, right after the member lock.
     */
    function whileHoldingMemberLock(hook: () => Promise<void>) {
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

    it('a disable sent while the credit holds the member lock > waits for the credit, so the credit commits before the disable, never after', async () => {
      const userId = await member();
      let disabling: Promise<unknown> | undefined;
      let disabledWhileLocked = true;
      whileHoldingMemberLock(async () => {
        const started = disable(userId);
        disabling = started;
        disabledWhileLocked = await Promise.race([
          started.then(() => true),
          new Promise<boolean>((resolve) =>
            setTimeout(() => resolve(false), 500),
          ),
        ]);
      });

      const credited = await credit(userId, 'race-in-lock');
      await disabling;

      // One outcome: the credit landed first, and the disable waited for it.
      expect(disabledWhileLocked).toBe(false);
      expect(credited).toMatchObject({ type: 'credit', amount: 50 });
      expect(await written(userId)).toEqual({ adjustments: 1, adjusted: 1 });
      expect(
        await connection.collection('users').findOne({ _id: userId }),
      ).toMatchObject({ disabled: true });

      // Never a credit after it: the next credit is refused and writes nothing.
      jest.restoreAllMocks();
      const refusal = await refusalOf(credit(userId, 'after-disable'));
      expect(refusal.getResponse()).toMatchObject({
        code: 'MEMBER_ACCOUNT_DISABLED',
      });
      expect(await written(userId)).toEqual({ adjustments: 1, adjusted: 1 });
    });

    it('a disable committed after the scope read, before the member lock > 403 MEMBER_ACCOUNT_DISABLED, nothing written', async () => {
      const userId = await member();
      afterScopeRead(() => disable(userId));

      const refusal = await refusalOf(credit(userId, 'race-before-lock'));

      // The other outcome: refused from the locked row, and nothing written.
      expect(refusal.getStatus()).toBe(403);
      expect(refusal.getResponse()).toEqual({
        code: 'MEMBER_ACCOUNT_DISABLED',
        message:
          "This member's account is disabled, so they cannot sign in. Nothing was credited.",
      });
      expect(await written(userId)).toEqual({ adjustments: 0, adjusted: 0 });
    });

    it('control: an open member > one credit and one wallet.adjusted row', async () => {
      const userId = await member();

      await credit(userId, 'control-open');

      expect(await written(userId)).toEqual({ adjustments: 1, adjusted: 1 });
    });
  },
);
