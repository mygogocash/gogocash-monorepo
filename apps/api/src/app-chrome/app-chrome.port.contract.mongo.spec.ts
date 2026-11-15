import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  createSlowView,
  isMaxTimeMSExpired,
  storedRows,
} from 'src/test-support/mongo-port-contract';
import { MongoAppChromeAdapter } from './app-chrome.mongo.adapter';
import { describeAppChromePortContract } from './app-chrome.port.contract';
import {
  AppChromeEntry,
  AppChromeEntrySchema,
  type AppChromeEntryDocument,
} from './schemas/app-chrome.schema';

/**
 * #6395 Part 3: the app chrome's port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/**
 * Twenty rows at 50 ms each: an unbounded read takes at least a second, and a
 * bounded one stops within 50 ms of its limit.
 */
const SLOW_ROWS = 20;
const SLOW_MS_PER_ROW = 50;

describeLocalMongo('MongoAppChromeAdapter on a real MongoDB (#6395)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_app_chrome_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let entries: Model<AppChromeEntryDocument>;
  let broken: Model<AppChromeEntryDocument>;
  let slow: Model<AppChromeEntryDocument>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    entries = connection.model(
      AppChromeEntry.name,
      AppChromeEntrySchema,
    ) as never;
    await entries.createCollection();
    // The unique (market, slot) index the API builds at boot: racing seeds
    // converge on it.
    await entries.createIndexes();
    await createFailingView(
      connection,
      entries.collection.name,
      'market_app_chrome_failing',
    );
    broken = connection.model(
      `${AppChromeEntry.name}Failing`,
      AppChromeEntrySchema,
      'market_app_chrome_failing',
    ) as never;
    // The slow store reads its own rows, so a reset of the real store
    // between tests does not empty it.
    await connection.collection('market_app_chrome_slow_rows').insertMany(
      Array.from({ length: SLOW_ROWS }, (_, i) => ({
        market: `S${i}`,
        slot: 'bottom_nav_4',
        destination: 'quest',
        updated_at: new Date(),
        updated_by: 'contract',
      })),
    );
    await createSlowView(
      connection,
      'market_app_chrome_slow_rows',
      'market_app_chrome_slow',
      SLOW_MS_PER_ROW,
    );
    slow = connection.model(
      `${AppChromeEntry.name}Slow`,
      AppChromeEntrySchema,
      'market_app_chrome_slow',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describeAppChromePortContract('MongoDB', () => ({
    port: () => new MongoAppChromeAdapter(entries),
    reset: async () => {
      await entries.deleteMany({});
    },
    stored: () => storedRows(connection, entries.collection.name),
    brokenPort: () => new MongoAppChromeAdapter(broken),
    slowPort: () => new MongoAppChromeAdapter(slow),
    msPerRow: SLOW_MS_PER_ROW,
    slowReadMs: SLOW_ROWS * SLOW_MS_PER_ROW,
    isTimeLimitError: isMaxTimeMSExpired,
  }));

  it('keeps the chrome collection and its unique (market, slot) index', async () => {
    expect(entries.collection.name).toBe('market_app_chrome');
    const indexes = await entries.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_market_slot',
          key: { market: 1, slot: 1 },
          unique: true,
        }),
      ]),
    );
  });
});
