import mongoose, {
  type ClientSession,
  type Connection,
  type Model,
} from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoRewardKeyReleaseAdapter } from './reward-key-release.mongo.adapter';
import { describeRewardKeyReleasePortContract } from './reward-key-release.port.contract';
import {
  RewardKeyRefusal,
  RewardKeyRefusalSchema,
  RewardKeyRelease,
  RewardKeyReleaseSchema,
} from './schemas/reward-key.schema';

/**
 * #6405 Part 15a: the reward key store's port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The connection sets `autoIndex: false` and `autoCreate: false`, as the API
 * does, and the two collections are created with no index but `_id`, so the
 * refusals' unique key is the one the adapter builds, and two workers
 * refusing one key race on the server. Every `port()` is built on fresh
 * models, so each test meets the index build as the first grant after a
 * deploy does. Transactions are the server's own: a write in one is seen by
 * its session only, and an abort leaves none of it.
 *
 * The broken port runs on a second database whose two collections are views
 * that fail when read and take no write or index, so the adapter meets a real
 * store refusal and not a stub.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const RELEASES = 'reward_key_releases';
const REFUSALS = 'reward_key_refusals';

describeLocalMongo(
  'MongoRewardKeyReleaseAdapter on a real MongoDB (#6405 Part 15a)',
  () => {
    jest.setTimeout(120_000);
    // A database name holds at most 63 characters; `_failing` is added below.
    const database = `reward_keys_6405_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let failingDb: Connection;
    let modelCount = 0;

    /** A fresh pair of models on `db`: no index built through them yet. */
    const modelsOn = (db: Connection) => {
      modelCount += 1;
      return {
        releases: db.model(
          `${RewardKeyRelease.name}_${modelCount}`,
          RewardKeyReleaseSchema,
          RELEASES,
        ) as unknown as Model<RewardKeyRelease>,
        refusals: db.model(
          `${RewardKeyRefusal.name}_${modelCount}`,
          RewardKeyRefusalSchema,
          REFUSALS,
        ) as unknown as Model<RewardKeyRefusal>,
      };
    };
    const adapterOn = (db: Connection) => {
      const models = modelsOn(db);
      return new MongoRewardKeyReleaseAdapter(models.releases, models.refusals);
    };
    const collection = (name: string) => connection.db!.collection(name);

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      failingDb = connection.useDb(`${database}_failing`, { useCache: true });
      for (const name of [RELEASES, REFUSALS]) {
        await createFailingView(failingDb, `${name}_base`, name);
        await connection.db!.createCollection(name);
      }
    });

    afterAll(async () => {
      await failingDb?.dropDatabase().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    it('stores the two models in the collections the API reads', () => {
      const models = modelsOn(connection);
      expect(models.releases.collection.name).toBe(RELEASES);
      expect(models.refusals.collection.name).toBe(REFUSALS);
      expect(
        connection.model(RewardKeyRefusal.name, RewardKeyRefusalSchema)
          .collection.name,
      ).toBe(REFUSALS);
      expect(
        connection.model(RewardKeyRelease.name, RewardKeyReleaseSchema)
          .collection.name,
      ).toBe(RELEASES);
    });

    describeRewardKeyReleasePortContract('real MongoDB replica set', () => ({
      port: () => adapterOn(connection),
      models: () => modelsOn(connection),
      brokenPort: () => adapterOn(failingDb),
      brokenModels: () => modelsOn(failingDb),
      async reset() {
        for (const name of [RELEASES, REFUSALS]) {
          await collection(name).deleteMany({});
          await collection(name).dropIndexes();
        }
      },
      async storeRelease(row, session) {
        await collection(RELEASES).insertOne(
          row,
          session ? { session } : undefined,
        );
      },
      async storeRefusal(row, session) {
        await collection(REFUSALS).insertOne(
          row,
          session ? { session } : undefined,
        );
      },
      async storedRefusals() {
        return collection(REFUSALS).find({}).sort({ _id: 1 }).toArray();
      },
      async refusalIndexes() {
        const indexes = await collection(REFUSALS).listIndexes().toArray();
        return indexes.map((index) => ({
          name: String(index.name),
          key: index.key as Record<string, unknown>,
          ...(index.unique ? { unique: true } : {}),
        }));
      },
      async inTransaction(fn) {
        const session: ClientSession = connection.getClient().startSession();
        let committed = false;
        try {
          session.startTransaction();
          const result = await fn(session);
          await session.commitTransaction();
          committed = true;
          return result;
        } finally {
          if (!committed) {
            await session.abortTransaction().catch(() => undefined);
          }
          await session.endSession();
        }
      },
    }));
  },
);
