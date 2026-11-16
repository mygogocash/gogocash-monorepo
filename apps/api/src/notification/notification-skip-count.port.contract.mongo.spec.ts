import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';
import {
  NOTIFICATION_SKIP_COUNT_INDEX_KEY,
  NOTIFICATION_SKIP_COUNT_INDEX_NAME,
} from './notification-skip-count-index.migration';
import { MongoNotificationSkipCountAdapter } from './notification-skip-count.mongo.adapter';
import { describeNotificationSkipCountPortContract } from './notification-skip-count.port.contract';
import {
  NotificationSkipCount,
  NotificationSkipCountSchema,
  type NotificationSkipCountDocument,
} from './schemas/notification-skip-count.schema';

/**
 * The skip count port on a REAL MongoDB replica set (#6557 measurement).
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoNotificationSkipCountAdapter on a real MongoDB',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_skip_count_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let counts: Model<NotificationSkipCountDocument>;
    let unindexed: Model<NotificationSkipCountDocument>;
    let missing: Model<NotificationSkipCountDocument>;
    let broken: Model<NotificationSkipCountDocument>;

    const model = (modelName: string, collection: string) =>
      connection.model(
        modelName,
        NotificationSkipCountSchema,
        collection,
      ) as never as Model<NotificationSkipCountDocument>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      counts = model(NotificationSkipCount.name, 'skip_counts');
      await counts.createCollection();
      await counts.collection.createIndex(
        { ...NOTIFICATION_SKIP_COUNT_INDEX_KEY },
        { name: NOTIFICATION_SKIP_COUNT_INDEX_NAME, unique: true },
      );
      unindexed = model(
        `${NotificationSkipCount.name}Unindexed`,
        'skip_unindexed',
      );
      await unindexed.createCollection();
      missing = model(`${NotificationSkipCount.name}Missing`, 'skip_missing');
      await createFailingView(connection, 'skip_counts', 'skip_failing');
      broken = model(`${NotificationSkipCount.name}Failing`, 'skip_failing');
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeNotificationSkipCountPortContract('MongoDB', () => ({
      port: () => new MongoNotificationSkipCountAdapter(counts),
      unindexedPort: () => new MongoNotificationSkipCountAdapter(unindexed),
      missingCollectionPort: () =>
        new MongoNotificationSkipCountAdapter(missing),
      reset: async () => {
        await counts.deleteMany({});
      },
      stored: () => storedRows(connection, counts.collection.name),
      brokenPort: () => new MongoNotificationSkipCountAdapter(broken),
    }));

    it('keeps the collection name of the schema and the unique key by its name', async () => {
      expect(NotificationSkipCountSchema.get('collection')).toBe(
        'notification_skip_counts',
      );
      const indexes = await counts.collection.indexes();
      expect(indexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: NOTIFICATION_SKIP_COUNT_INDEX_NAME,
            key: NOTIFICATION_SKIP_COUNT_INDEX_KEY,
            unique: true,
          }),
        ]),
      );
    });
  },
);
