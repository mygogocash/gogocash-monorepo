import mongoose, {
  Types,
  type ClientSession,
  type Connection,
  type Model,
  type Schema,
} from 'mongoose';

import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from '../wallets/schemas/wallet-adjustment.schema';
import { MongoRewardKeyReleaseAdapter } from './reward-key-release.mongo.adapter';
import {
  describeRewardKeyReleaseRunContract,
  type RewardKeyReleaseStore,
} from './reward-key-release-run.port.contract';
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
 * #6405 Part 15b: the release of a refused reward key on a real MongoDB
 * replica set, through `MongoRewardKeyReleaseAdapter` and
 * `MongoTransactionAdapter`. Skipped unless QA_LOCAL_MONGO_URI is a loopback
 * URI (`npm run test:mongo`).
 *
 * The connection sets `autoIndex: false` and `autoCreate: false`, as the API
 * does, and every collection is created with no index but `_id`, so the
 * releases' unique key is the one the adapter builds, and two approvers
 * releasing one key race on the server: on the member lock (a WriteConflict
 * the driver retries) and on that unique key. Every `port()` is built on
 * fresh models, so each test meets the index build as the first release
 * after a deploy does. Transactions are the server's own.
 *
 * The broken port runs on a second database whose collections are views
 * that fail when read and take no write or index.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const SCHEMAS: Record<
  Exclude<RewardKeyReleaseStore, 'activity'>,
  { model: string; schema: Schema; collection: string }
> = {
  refusals: {
    model: RewardKeyRefusal.name,
    schema: RewardKeyRefusalSchema,
    collection: 'reward_key_refusals',
  },
  releases: {
    model: RewardKeyRelease.name,
    schema: RewardKeyReleaseSchema,
    collection: 'reward_key_releases',
  },
  users: { model: User.name, schema: UserSchema, collection: 'users' },
  conversions: {
    model: Conversion.name,
    schema: ConversionSchema,
    collection: 'conversions',
  },
  walletAdjustments: {
    model: WalletAdjustment.name,
    schema: WalletAdjustmentSchema,
    collection: 'walletadjustments',
  },
  scheduledRewards: {
    model: ScheduledReward.name,
    schema: ScheduledRewardSchema,
    collection: 'scheduled_rewards',
  },
};
const NAMES = Object.keys(SCHEMAS) as Array<keyof typeof SCHEMAS>;
const ACTIVITY = 'reward_key_release_contract_activity';
const collectionName = (name: RewardKeyReleaseStore) =>
  name === 'activity' ? ACTIVITY : SCHEMAS[name].collection;

describeLocalMongo(
  'MongoRewardKeyReleaseAdapter, the release, on a real MongoDB (#6405 Part 15b)',
  () => {
    jest.setTimeout(120_000);
    // A database name holds at most 63 characters; `_failing` is added below.
    const database = `reward_release_6405_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let failingDb: Connection;
    let transactions: MongoTransactionAdapter;
    let activityFailure: Error | undefined;
    let modelCount = 0;

    const adapterOn = (db: Connection) => {
      modelCount += 1;
      const models = Object.fromEntries(
        NAMES.map((name) => [
          name,
          db.model(
            `${SCHEMAS[name].model}_${modelCount}`,
            SCHEMAS[name].schema,
            SCHEMAS[name].collection,
          ),
        ]),
      ) as unknown as Record<keyof typeof SCHEMAS, Model<never>>;
      return new MongoRewardKeyReleaseAdapter(
        models.releases,
        models.refusals,
        models.users,
        models.conversions,
        models.walletAdjustments,
        models.scheduledRewards,
      );
    };
    const collection = (name: RewardKeyReleaseStore) =>
      connection.db!.collection(collectionName(name));

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const hello = await connection.db!.admin().command({ hello: 1 });
      if (!hello.setName) {
        throw new Error(
          'This suite needs a loopback replica set; set QA_LOCAL_MONGO_URI to e.g. mongodb://127.0.0.1:27027/?replicaSet=rs0&directConnection=true',
        );
      }
      failingDb = connection.useDb(`${database}_failing`, { useCache: true });
      for (const name of NAMES) {
        const stored = SCHEMAS[name].collection;
        await createFailingView(failingDb, `${stored}_base`, stored);
        await connection.db!.createCollection(stored);
      }
      await connection.db!.createCollection(ACTIVITY);
      transactions = new MongoTransactionAdapter(connection);
    });

    afterAll(async () => {
      await failingDb?.dropDatabase().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    it('stores the six models in the collections the API reads', () => {
      for (const name of NAMES) {
        const { model, schema, collection: stored } = SCHEMAS[name];
        expect(connection.model(model, schema).collection.name).toBe(stored);
      }
    });

    describeRewardKeyReleaseRunContract('real MongoDB replica set', () => ({
      port: () => adapterOn(connection),
      brokenPort: () => adapterOn(failingDb),
      // The failing view divides by zero on every read.
      isStoreDownError: (error) =>
        error instanceof mongoose.mongo.MongoServerError &&
        /divide by zero/i.test(error.message),
      transactions: () => transactions,
      activity: () => ({
        appendRequiredInTx: async (input, tx) => {
          if (activityFailure) throw activityFailure;
          const session: ClientSession | undefined = tx
            ? mongoSessionOf(tx)
            : undefined;
          await collection('activity').insertOne(
            {
              _id: new Types.ObjectId(),
              ...input,
              in_transaction: session?.inTransaction() === true,
            },
            session ? { session } : undefined,
          );
        },
      }),
      failActivity(error) {
        activityFailure = error;
      },
      async reset() {
        activityFailure = undefined;
        for (const name of [...NAMES, 'activity' as const]) {
          await collection(name).deleteMany({});
          await collection(name).dropIndexes();
        }
      },
      async store(name, row, tx) {
        const session: ClientSession | undefined = tx
          ? mongoSessionOf(tx)
          : undefined;
        await collection(name).insertOne(
          { ...row },
          session ? { session } : undefined,
        );
      },
      async stored(name) {
        return collection(name).find({}).sort({ _id: 1 }).toArray();
      },
      async indexes(name) {
        const indexes = await collection(name).listIndexes().toArray();
        return indexes.map((index) => ({
          name: String(index.name),
          key: index.key as Record<string, unknown>,
          ...(index.unique ? { unique: true } : {}),
        }));
      },
    }));
  },
);
