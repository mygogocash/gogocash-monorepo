import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';
import { MongoNotificationDeliveryAdapter } from './notification-delivery.mongo.adapter';
import { describeNotificationDeliveryPortContract } from './notification-delivery.port.contract';
import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from './schemas/notification-delivery.schema';

/**
 * The delivery ledger port on a REAL MongoDB replica set (#6557 measurement).
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoNotificationDeliveryAdapter on a real MongoDB', () => {
  jest.setTimeout(60_000);
  const database = `data_access_delivery_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let rows: Model<NotificationDelivery>;
  let broken: Model<NotificationDelivery>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    rows = connection.model(
      NotificationDelivery.name,
      NotificationDeliverySchema,
    ) as never;
    await rows.createCollection();
    // The unique idempotency key the API builds at boot: it makes a duplicate.
    await rows.createIndexes();
    await createFailingView(
      connection,
      rows.collection.name,
      'delivery_failing',
    );
    broken = connection.model(
      `${NotificationDelivery.name}Failing`,
      NotificationDeliverySchema,
      'delivery_failing',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describeNotificationDeliveryPortContract('MongoDB', () => ({
    port: () => new MongoNotificationDeliveryAdapter(rows),
    reset: async () => {
      await rows.deleteMany({});
    },
    stored: async () =>
      (await storedRows(connection, rows.collection.name)).map(
        ({ createdAt: _c, updatedAt: _u, ...rest }) => rest,
      ),
    store: async (fields) => {
      await rows.collection.insertOne({ status: 'claimed', ...fields });
    },
    brokenPort: () => new MongoNotificationDeliveryAdapter(broken),
  }));

  it('keeps the ledger collection and its unique idempotency key', async () => {
    expect(rows.collection.name).toBe('notificationdeliveries');
    const indexes = await rows.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_notification_delivery_idempotency_key',
          key: { idempotency_key: 1 },
          unique: true,
        }),
      ]),
    );
  });
});
