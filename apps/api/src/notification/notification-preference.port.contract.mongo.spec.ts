import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoNotificationPreferenceAdapter } from './notification-preference.mongo.adapter';
import { describeNotificationPreferencePortContract } from './notification-preference.port.contract';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
} from './schemas/notification-preference.schema';

/**
 * #6400 Part 2: the preference port on a REAL MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoNotificationPreferenceAdapter on a real MongoDB (#6400)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_preference_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let preferences: Model<NotificationPreference>;
    let broken: Model<NotificationPreference>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      preferences = connection.model(
        NotificationPreference.name,
        NotificationPreferenceSchema,
      ) as never;
      // The unique member key is the server's own, as in production.
      await preferences.createCollection();
      await preferences.createIndexes();
      await createFailingView(
        connection,
        preferences.collection.name,
        'notificationpreferences_failing',
      );
      broken = connection.model(
        `${NotificationPreference.name}Failing`,
        NotificationPreferenceSchema,
        'notificationpreferences_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeNotificationPreferencePortContract('MongoDB', () => ({
      port: () => new MongoNotificationPreferenceAdapter(preferences as never),
      reset: async () => {
        await preferences.deleteMany({});
      },
      stored: () =>
        connection
          .collection(preferences.collection.name)
          .find(
            {},
            { projection: { _id: 0, __v: 0, createdAt: 0, updatedAt: 0 } },
          )
          .toArray(),
      storeRaw: async (row) => {
        await connection
          .collection(preferences.collection.name)
          .insertOne({ ...row });
      },
      brokenPort: () => new MongoNotificationPreferenceAdapter(broken as never),
    }));

    it('keeps the notificationpreferences collection and its unique member index', async () => {
      expect(preferences.collection.name).toBe('notificationpreferences');
      expect(await preferences.collection.indexes()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'uniq_notification_preference_user',
            key: { user_id: 1 },
            unique: true,
          }),
        ]),
      );
    });
  },
);
