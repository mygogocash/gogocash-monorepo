import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoNotificationDeliveryAdapter } from './notification-delivery.mongo.adapter';
import { describeNotificationDeliveryPortContract } from './notification-delivery.port.contract';
import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from './schemas/notification-delivery.schema';

/**
 * #6400 Part 4: the delivery port on a REAL MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoNotificationDeliveryAdapter on a real MongoDB (#6400)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_delivery_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let deliveries: Model<NotificationDelivery>;
    let broken: Model<NotificationDelivery>;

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
