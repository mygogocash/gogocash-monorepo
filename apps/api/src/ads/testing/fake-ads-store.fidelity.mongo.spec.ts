import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  RewardedAdPermit,
  RewardedAdPermitSchema,
} from '../schemas/rewarded-ad-permit.schema';
import { describeFakeAdsStoreFidelity } from './fake-ads-store.fidelity';

/**
 * #6395 Part 5 review 2: the fidelity table on a REAL MongoDB replica set,
 * with the permit schema and its unique indexes built, so the answers the
 * fake must give are MongoDB's own. Skipped unless QA_LOCAL_MONGO_URI is a
 * loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const COMPOUND = 'fidelity_compound';

describeLocalMongo('fake ads store fidelity on a real MongoDB (#6395)', () => {
  jest.setTimeout(60_000);
  const database = `fidelity_ads_store_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let permits: Model<RewardedAdPermit>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    permits = connection.model(
      RewardedAdPermit.name,
      RewardedAdPermitSchema,
    ) as never;
    await permits.createCollection();
    await permits.createIndexes();
    await connection
      .collection(COMPOUND)
      .createIndex({ a: 1, b: 1 }, { unique: true, name: 'uniq_ab' });
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describeFakeAdsStoreFidelity('MongoDB', async () => {
    const raw = connection.collection(permits.collection.name);
    await raw.deleteMany({});
    await connection.collection(COMPOUND).deleteMany({});
    return {
      model: permits,
      insertRaw: async (row) => {
        await raw.insertOne({ ...row });
      },
      insertCompound: async (doc) => {
        await connection.collection(COMPOUND).insertOne({ ...doc });
      },
      // The driver's ids rise in insertion order.
      rows: () => raw.find({}).sort({ _id: 1 }).toArray(),
    };
  });
});
