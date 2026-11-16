import mongoose, { type Connection, type Model, Types } from 'mongoose';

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
        // A case that dropped the unique member index leaves it back.
        await preferences.createIndexes();
      },
      dropIndexes: async () => {
        await preferences.collection.dropIndexes();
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

    // #6400 Part 18: the in-app marketing read goes through the native driver
    // so that the schema can never change who it answers. Proof against a
    // model compiled from a copy of the schema that does not declare the field,
    // with strict queries on (the mode that drops an undeclared path).
    describe('the in-app marketing read does not depend on the Mongoose schema', () => {
      const inApp = (id: Types.ObjectId, value?: boolean) => ({
        user_id: id,
        ...(value === undefined ? {} : { marketing_in_app_enabled: value }),
      });

      it('answers the same members through a model whose schema has no marketing_in_app_enabled path, while a Mongoose query on that model drops the path and answers everyone', async () => {
        const yes = new Types.ObjectId();
        const no = new Types.ObjectId();
        const missing = new Types.ObjectId();
        await preferences.deleteMany({});
        for (const row of [
          inApp(yes, true),
          inApp(no, false),
          inApp(missing),
        ]) {
          await connection
            .collection(preferences.collection.name)
            .insertOne({ ...row });
        }
        const strippedSchema = NotificationPreferenceSchema.clone();
        strippedSchema.remove('marketing_in_app_enabled');
        strippedSchema.set('strictQuery', true);
        expect(strippedSchema.path('marketing_in_app_enabled')).toBeUndefined();
        const stripped = connection.model(
          `${NotificationPreference.name}WithoutMarketing`,
          strippedSchema,
          preferences.collection.name,
        ) as never as Model<NotificationPreference>;
        const chunk = [yes, no, missing];
        const ids = (rows: unknown[]) => rows.map(String).sort();

        for (const value of [true, false]) {
          const declared = await new MongoNotificationPreferenceAdapter(
            preferences as never,
          ).inAppMarketingMemberIds(chunk, value);
          const undeclared = await new MongoNotificationPreferenceAdapter(
            stripped as never,
          ).inAppMarketingMemberIds(chunk, value);
          expect(ids(undeclared)).toEqual(ids(declared));
          expect(ids(undeclared)).toEqual(ids([value ? yes : no]));
        }

        // What a Mongoose query would have done on the same model.
        const viaMongoose = await stripped.distinct('user_id', {
          user_id: { $in: chunk },
          marketing_in_app_enabled: true,
        } as never);
        expect(ids(viaMongoose)).toEqual(ids(chunk));
      });
    });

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
