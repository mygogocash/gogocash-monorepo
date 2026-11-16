import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoAnalyticsOutboxAdapter } from './analytics-outbox.mongo.adapter';
import { describeAnalyticsOutboxPortContract } from './analytics-outbox.port.contract';
import {
  AnalyticsOutbox,
  AnalyticsOutboxSchema,
  type AnalyticsOutboxDocument,
} from './schemas/analytics-outbox.schema';

/**
 * #6400 Part 8: the analytics outbox port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoAnalyticsOutboxAdapter on a real MongoDB (#6400)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_analytics_outbox_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let outbox: Model<AnalyticsOutboxDocument>;
    let broken: Model<AnalyticsOutboxDocument>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      outbox = connection.model(
        AnalyticsOutbox.name,
        AnalyticsOutboxSchema,
      ) as never;
      // The indexes are the schema's own, as in production.
      await outbox.createCollection();
      await outbox.createIndexes();
      await createFailingView(
        connection,
        outbox.collection.name,
        'analytics_outbox_failing',
      );
      broken = connection.model(
        `${AnalyticsOutbox.name}Failing`,
        AnalyticsOutboxSchema,
        'analytics_outbox_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeAnalyticsOutboxPortContract('MongoDB', () => ({
      port: () => new MongoAnalyticsOutboxAdapter(outbox),
      reset: async () => {
        await outbox.deleteMany({});
      },
      seed: async (rows) => {
        const ids = [];
        for (const [index, stored] of rows.entries()) {
          const { available_at, ...rest } = stored;
          const doc = {
            source_type: 'analytics_money_event',
            source_event_id: `contract-${Date.now()}-${index}-${Math.random()}`,
            ...rest,
            ...(available_at === null ? {} : { available_at }),
            updatedAt: stored.createdAt,
          };
          const result = await outbox.collection.insertOne(doc);
          ids.push(result.insertedId);
        }
        return ids as never;
      },
      stored: async () =>
        (await outbox.collection.find({}).toArray()) as Array<
          Record<string, unknown>
        >,
      brokenPort: () => new MongoAnalyticsOutboxAdapter(broken),
    }));

    it('keeps the analytics_outbox collection and the dispatch index', async () => {
      expect(outbox.collection.name).toBe('analytics_outbox');
      expect(await outbox.collection.indexes()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'analytics_outbox_dispatch',
            key: {
              status: 1,
              available_at: 1,
              lease_expires_at: 1,
              createdAt: 1,
            },
          }),
        ]),
      );
    });
  },
);
