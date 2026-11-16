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
 * The preference port on a REAL MongoDB replica set (#6557 measurement).
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoNotificationPreferenceAdapter on a real MongoDB',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_preference_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let rows: Model<NotificationPreference>;
    let broken: Model<NotificationPreference>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      rows = connection.model(
        NotificationPreference.name,
        NotificationPreferenceSchema,
      ) as never;
      await rows.createCollection();
      // The unique member key the API builds at boot: it makes a duplicate.
      await rows.createIndexes();
      await createFailingView(connection, rows.collection.name, 'pref_failing');
      broken = connection.model(
        `${NotificationPreference.name}Failing`,
        NotificationPreferenceSchema,
        'pref_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeNotificationPreferencePortContract('MongoDB', () => ({
      port: () => new MongoNotificationPreferenceAdapter(rows),
      reset: async () => {
        await rows.deleteMany({});
      },
      count: () => rows.collection.countDocuments({}),
      brokenPort: () => new MongoNotificationPreferenceAdapter(broken),
    }));

    it('keeps the preference collection and its unique member key', async () => {
      expect(rows.collection.name).toBe('notificationpreferences');
      const indexes = await rows.collection.indexes();
      expect(indexes).toEqual(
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
