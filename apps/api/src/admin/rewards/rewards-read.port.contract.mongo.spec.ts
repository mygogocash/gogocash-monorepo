import mongoose, { type Connection, type Model } from 'mongoose';

import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  createSlowView,
} from 'src/test-support/mongo-port-contract';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from '../wallets/schemas/wallet-adjustment.schema';
import { MongoRewardsReadAdapter } from './rewards-read.mongo.adapter';
import {
  describeRewardsReadPortContract,
  type RewardsReadStore,
} from './rewards-read.port.contract';

/**
 * #6405 Part 15c: the rewards read port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The rows are written with the driver, exactly as given. The broken port
 * runs on a second database whose reward credits and members are views that
 * fail when read; the slow port on a third, whose reward credits are a view
 * that takes a second of server time per row (six rows).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** An admin id the Given by read accepts (24 hexadecimal characters). */
const SLOW_GIVER_ID = '5f0000000000000000000a01';

const COLLECTIONS: Record<RewardsReadStore, string> = {
  walletAdjustments: 'walletadjustments',
  conversions: 'conversions',
  scheduledRewards: 'scheduled_rewards',
  users: 'users',
  userAdmins: 'useradmins',
};

describeLocalMongo(
  'MongoRewardsReadAdapter on a real MongoDB (#6405 Part 15c)',
  () => {
    jest.setTimeout(120_000);
    // A database name holds at most 63 characters; `_failing` is added below.
    const database = `rewards_read_6405_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let failingDb: Connection;
    let slowDb: Connection;
    let modelCount = 0;

    const adapterOn = (db: Connection) => {
      modelCount += 1;
      return new MongoRewardsReadAdapter(
        db.model(
          `${WalletAdjustment.name}_${modelCount}`,
          WalletAdjustmentSchema,
          COLLECTIONS.walletAdjustments,
        ) as unknown as Model<WalletAdjustment>,
        db.model(
          `${User.name}_${modelCount}`,
          UserSchema,
          COLLECTIONS.users,
        ) as unknown as Model<User>,
      );
    };

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      failingDb = connection.useDb(`${database}_failing`, { useCache: true });
      slowDb = connection.useDb(`${database}_slow`, { useCache: true });
      for (const name of [COLLECTIONS.walletAdjustments, COLLECTIONS.users]) {
        await createFailingView(failingDb, `${name}_base`, name);
      }
      // Each credit names a giver: the Given by read's `$match` on the
      // admin id moves ahead of its `$group` into the find, and MongoDB
      // tests that cheaper condition before the view's sleep, so a credit
      // with no giver would never be slowed.
      await slowDb.db!.collection('walletadjustments_base').insertMany(
        Array.from({ length: 6 }, () => ({
          type: 'credit',
          amount: 1,
          admin_id: SLOW_GIVER_ID,
          createdAt: new Date('2026-10-01T00:00:00.000Z'),
        })),
      );
      await createSlowView(
        slowDb,
        'walletadjustments_base',
        COLLECTIONS.walletAdjustments,
        1_000,
      );
    });

    afterAll(async () => {
      await failingDb?.dropDatabase().catch(() => undefined);
      await slowDb?.dropDatabase().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    it('reads the collections the API stores the rewards and members in', () => {
      expect(
        connection.model(WalletAdjustment.name, WalletAdjustmentSchema)
          .collection.name,
      ).toBe(COLLECTIONS.walletAdjustments);
      expect(connection.model(User.name, UserSchema).collection.name).toBe(
        COLLECTIONS.users,
      );
    });

    describeRewardsReadPortContract('real MongoDB replica set', () => ({
      port: () => adapterOn(connection),
      brokenPort: () => adapterOn(failingDb),
      slowPort: () => adapterOn(slowDb),
      recordingPort: () => {
        const sent: Array<number | undefined> = [];
        modelCount += 1;
        const wallet = connection.model(
          `${WalletAdjustment.name}_${modelCount}`,
          WalletAdjustmentSchema,
          COLLECTIONS.walletAdjustments,
        ) as unknown as Model<WalletAdjustment>;
        const aggregate = wallet.aggregate.bind(wallet);
        wallet.aggregate = ((
          pipeline: never,
          options?: { maxTimeMS?: number },
        ) => {
          sent.push(options?.maxTimeMS);
          return aggregate(pipeline, options);
        }) as typeof wallet.aggregate;
        return {
          port: new MongoRewardsReadAdapter(
            wallet,
            connection.model(
              `${User.name}_${modelCount}`,
              UserSchema,
              COLLECTIONS.users,
            ) as unknown as Model<User>,
          ),
          maxTimeMSSent: () => sent,
        };
      },
      async reset() {
        for (const name of Object.values(COLLECTIONS)) {
          await connection.db!.collection(name).deleteMany({});
        }
      },
      async store(kind, ...rows) {
        if (rows.length === 0) return;
        await connection
          .db!.collection(COLLECTIONS[kind])
          .insertMany(rows.map((row) => ({ ...row })));
      },
    }));
  },
);
