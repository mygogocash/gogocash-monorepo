import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoUntaggedOrderAlertSettingsAdapter } from './untagged-order-alert-settings.mongo.adapter';
import { describeUntaggedOrderAlertSettingsPortContract } from './untagged-order-alert-settings.port.contract';
import {
  UNTAGGED_ORDER_ALERT_SETTINGS_COLLECTION,
  UntaggedOrderAlertSettings,
  UntaggedOrderAlertSettingsSchema,
} from './schemas/untagged-order-alert-settings.schema';

/**
 * #6401 Part 5: the settings port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const FAILING_ROWS = 'untagged_order_alert_settings_failing_rows';
const FAILING = 'untagged_order_alert_settings_failing';

describeLocalMongo(
  'MongoUntaggedOrderAlertSettingsAdapter on a real MongoDB (#6401)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_untagged_settings_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let settings: Model<UntaggedOrderAlertSettings>;
    let broken: Model<UntaggedOrderAlertSettings>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      settings = connection.model(
        UntaggedOrderAlertSettings.name,
        UntaggedOrderAlertSettingsSchema,
      ) as never;
      await settings.createCollection();
      await settings.createIndexes();
      await connection
        .collection(FAILING_ROWS)
        .insertOne({ _id: 'seed' } as never);
      await createFailingView(connection, FAILING_ROWS, FAILING);
      broken = connection.model(
        `${UntaggedOrderAlertSettings.name}Failing`,
        UntaggedOrderAlertSettingsSchema,
        FAILING,
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeUntaggedOrderAlertSettingsPortContract('MongoDB', () => ({
      port: () => new MongoUntaggedOrderAlertSettingsAdapter(settings),
      reset: async () => {
        await settings.deleteMany({});
      },
      stored: () =>
        connection
          .collection(UNTAGGED_ORDER_ALERT_SETTINGS_COLLECTION)
          .find({}, { projection: { __v: 0 } })
          .toArray(),
      store: async (row) => {
        await connection
          .collection(UNTAGGED_ORDER_ALERT_SETTINGS_COLLECTION)
          .insertOne(structuredClone(row));
      },
      brokenPort: () => new MongoUntaggedOrderAlertSettingsAdapter(broken),
    }));

    it('keeps the settings collection name and its _id index', async () => {
      expect(settings.collection.name).toBe(
        UNTAGGED_ORDER_ALERT_SETTINGS_COLLECTION,
      );
      expect(await settings.collection.indexes()).toEqual([
        expect.objectContaining({ key: { _id: 1 } }),
      ]);
    });
  },
);
