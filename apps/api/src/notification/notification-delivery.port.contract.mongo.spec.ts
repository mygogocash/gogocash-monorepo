import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { EMAIL_COUNT_REQUIRED_INDEXES } from './email-count-index.migration';
import { MongoNotificationDeliveryAdapter } from './notification-delivery.mongo.adapter';
import { describeNotificationDeliveryPortContract } from './notification-delivery.port.contract';
import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from './schemas/notification-delivery.schema';

/**
 * #6400 Parts 4 and 6: the delivery port on a REAL MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoNotificationDeliveryAdapter on a real MongoDB (#6400)',
  () => {
    jest.setTimeout(60_000);
    let key = 0;
    const database = `data_access_delivery_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let deliveries: Model<NotificationDelivery>;
    let broken: Model<NotificationDelivery>;
    let unindexed: Model<NotificationDelivery>;
    let narrowed: Model<NotificationDelivery>;
    let missing: Model<NotificationDelivery>;

    const COUNT_INDEX = EMAIL_COUNT_REQUIRED_INDEXES[0];
    const model = (suffix: string) =>
      connection.model(
        `${NotificationDelivery.name}${suffix}`,
        NotificationDeliverySchema,
        `notificationdeliveries_${suffix.toLowerCase()}`,
      ) as never as Model<NotificationDelivery>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      deliveries = connection.model(
        NotificationDelivery.name,
        NotificationDeliverySchema,
      ) as never;
      // The indexes are the schema's own, as in production: the tie order
      // the contract pins is the one the Activity index gives.
      await deliveries.createCollection();
      await deliveries.createIndexes();
      // The count index is built by its migration, never by a deploy: the
      // real collection gets it as the migration names it.
      await deliveries.collection.createIndex(
        { ...COUNT_INDEX.key },
        { name: COUNT_INDEX.name },
      );
      unindexed = model('Unindexed');
      await unindexed.createCollection();
      narrowed = model('Narrowed');
      await narrowed.createCollection();
      await narrowed.collection.createIndex(
        { ...COUNT_INDEX.key },
        { name: 'narrowed', partialFilterExpression: { status: 'sent' } },
      );
      missing = model('Missing');
      await createFailingView(
        connection,
        deliveries.collection.name,
        'notificationdeliveries_failing',
      );
      broken = connection.model(
        `${NotificationDelivery.name}Failing`,
        NotificationDeliverySchema,
        'notificationdeliveries_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeNotificationDeliveryPortContract('MongoDB', () => ({
      port: () => new MongoNotificationDeliveryAdapter(deliveries),
      reset: async () => {
        await deliveries.deleteMany({});
        // A case that dropped the unique index leaves it back, as in production.
        await deliveries.createIndexes();
      },
      stored: async () =>
        (await deliveries.collection.find({}).toArray()) as Array<
          Record<string, unknown>
        >,
      storeRaw: async (row) => {
        await deliveries.collection.insertOne({ ...row });
      },
      indexes: async () =>
        (await deliveries.collection.indexes()).map((index) => ({
          name: String(index.name),
          key: index.key as Record<string, number>,
          unique: index.unique,
          partialFilterExpression: index.partialFilterExpression as
            Record<string, unknown> | undefined,
        })),
      dropIdempotencyIndex: async () => {
        await deliveries.collection.dropIndex(
          'uniq_notification_delivery_idempotency_key',
        );
      },
      seed: async (rows) => {
        for (const stored of rows) {
          // The raw collection: `createdAt` is the test's, not the clock's.
          await deliveries.collection.insertOne({
            ...stored,
            updatedAt: stored.createdAt,
          });
        }
      },
      brokenPort: () => new MongoNotificationDeliveryAdapter(broken),
      countReads: () => ({
        rowFor: (seed) => ({
          user_id: new Types.ObjectId(),
          idempotency_key: `${seed.event_key}:${seed.channel}:${(key += 1)}`,
          updatedAt: seed.createdAt,
          ...seed,
        }),
        read: (query, options) =>
          new MongoNotificationDeliveryAdapter(
            deliveries,
          ).outcomeCountsByMessage(query, options),
        readBroken: (query, options) =>
          new MongoNotificationDeliveryAdapter(broken).outcomeCountsByMessage(
            query,
            options,
          ),
        reset: async () => {
          await deliveries.deleteMany({});
        },
        seed: async (rows) => {
          await deliveries.collection.insertMany(rows);
        },
      }),
      countIndex: () => ({
        indexed: () =>
          new MongoNotificationDeliveryAdapter(deliveries).countIndexReady(),
        unindexed: () =>
          new MongoNotificationDeliveryAdapter(unindexed).countIndexReady(),
        narrowed: () =>
          new MongoNotificationDeliveryAdapter(narrowed).countIndexReady(),
        missing: () =>
          new MongoNotificationDeliveryAdapter(missing).countIndexReady(),
        broken: () =>
          new MongoNotificationDeliveryAdapter(broken).countIndexReady(),
      }),
    }));

    it('keeps the notificationdeliveries collection and the Activity index', async () => {
      expect(deliveries.collection.name).toBe('notificationdeliveries');
      expect(await deliveries.collection.indexes()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: { user_id: 1, channel: 1, createdAt: -1 },
          }),
        ]),
      );
    });
  },
);
