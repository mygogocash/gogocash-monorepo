import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoQuestBrandPopularityAdapter } from './quest-brand-popularity.mongo.adapter';
import { describeQuestBrandPopularityPortContract } from './quest-brand-popularity.port.contract';

/**
 * #6403 Part 2a: the brand popularity port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 * The broken store is a view over `conversions` whose every read fails on the
 * server, so the adapter's own aggregation is what fails.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const CONVERSIONS = 'conversions';

describeLocalMongo(
  'MongoQuestBrandPopularityAdapter on a real MongoDB (#6403 Part 2a)',
  () => {
    jest.setTimeout(90_000);
    const database = `data_access_quest_brand_popularity_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let failing: Connection;
    let conversions: Model<Conversion>;
    let brokenConversions: Model<Conversion>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      conversions = connection.model(
        Conversion.name,
        ConversionSchema,
      ) as never;
      await conversions.createCollection();

      failing = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_f`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      await failing
        .collection('failing_rows')
        .insertOne({ _id: 'seed' } as never);
      await createFailingView(failing, 'failing_rows', CONVERSIONS);
      brokenConversions = failing.model(
        Conversion.name,
        ConversionSchema,
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      await failing?.dropDatabase().catch(() => undefined);
      await failing?.close();
    });

    it('reads the conversions collection', () => {
      expect(conversions.collection.name).toBe(CONVERSIONS);
    });

    describeQuestBrandPopularityPortContract('MongoDB', () => ({
      port: () => new MongoQuestBrandPopularityAdapter(conversions),
      brokenPort: () => new MongoQuestBrandPopularityAdapter(brokenConversions),
      reset: async () => {
        await connection.collection(CONVERSIONS).deleteMany({});
      },
      storeConversions: async (rows) => {
        if (rows.length === 0) return;
        await connection
          .collection(CONVERSIONS)
          .insertMany(rows.map((row) => ({ ...row })) as never);
      },
    }));
  },
);
