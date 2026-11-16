import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';

import { MongoMarketAvailabilityAdapter } from './market-availability.mongo.adapter';
import { describeMarketAvailabilityPortContract } from './market-availability.port.contract';
import {
  MarketAvailabilityEntry,
  MarketAvailabilityEntrySchema,
  type MarketAvailabilityEntryDocument,
} from './schemas/market-availability.schema';

/**
 * #6396 Part 3: the market-availability port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoMarketAvailabilityAdapter on a real MongoDB (#6396)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_market_availability_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let entries: Model<MarketAvailabilityEntryDocument>;
    let broken: Model<MarketAvailabilityEntryDocument>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      entries = connection.model(
        MarketAvailabilityEntry.name,
        MarketAvailabilityEntrySchema,
      ) as never;
      await entries.createCollection();
      await entries.createIndexes();
      await createFailingView(
        connection,
        entries.collection.name,
        'market_availability_failing',
      );
      broken = connection.model(
        `${MarketAvailabilityEntry.name}Failing`,
        MarketAvailabilityEntrySchema,
        'market_availability_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeMarketAvailabilityPortContract('MongoDB', () => ({
      port: () => new MongoMarketAvailabilityAdapter(entries),
      reset: async () => {
        await entries.deleteMany({});
      },
      stored: () => storedRows(connection, entries.collection.name),
      storeRaw: async (row) => {
        await connection
          .collection(entries.collection.name)
          .insertOne({ ...row });
      },
      brokenPort: () => new MongoMarketAvailabilityAdapter(broken),
    }));

    it('keeps the market_availability collection and its unique market index', async () => {
      expect(entries.collection.name).toBe('market_availability');
      const indexes = await entries.collection.indexes();
      expect(indexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'uniq_market',
            key: { market: 1 },
            unique: true,
          }),
        ]),
      );
    });
  },
);
