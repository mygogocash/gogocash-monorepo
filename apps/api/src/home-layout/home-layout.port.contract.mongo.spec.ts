import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';
import { MongoHomeLayoutAdapter } from './home-layout.mongo.adapter';
import { describeHomeLayoutPortContract } from './home-layout.port.contract';
import {
  HomeLayoutEntry,
  HomeLayoutEntrySchema,
  type HomeLayoutDocument,
} from './schemas/home-layout.schema';

/**
 * #6395 Part 3: the home layout's port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoHomeLayoutAdapter on a real MongoDB (#6395)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_home_layout_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let entries: Model<HomeLayoutDocument>;
  let broken: Model<HomeLayoutDocument>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    entries = connection.model(
      HomeLayoutEntry.name,
      HomeLayoutEntrySchema,
    ) as never;
    await entries.createCollection();
    await entries.createIndexes();
    await createFailingView(
      connection,
      entries.collection.name,
      'market_home_layout_failing',
    );
    broken = connection.model(
      `${HomeLayoutEntry.name}Failing`,
      HomeLayoutEntrySchema,
      'market_home_layout_failing',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describeHomeLayoutPortContract('MongoDB', () => ({
    port: () => new MongoHomeLayoutAdapter(entries),
    reset: async () => {
      await entries.deleteMany({});
    },
    stored: () => storedRows(connection, entries.collection.name),
    brokenPort: () => new MongoHomeLayoutAdapter(broken),
  }));

  it('keeps the layout collection and its unique market index', async () => {
    expect(entries.collection.name).toBe('market_home_layout');
    const indexes = await entries.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_market_home_layout',
          key: { market: 1 },
          unique: true,
        }),
      ]),
    );
  });
});
