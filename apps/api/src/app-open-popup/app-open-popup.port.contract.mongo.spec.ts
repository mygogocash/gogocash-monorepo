import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { MongoAppOpenPopupAdapter } from './app-open-popup.mongo.adapter';
import { describeAppOpenPopupPortContract } from './app-open-popup.port.contract';
import {
  APP_OPEN_POPUP_SET_KEY,
  AppOpenPopupSet,
  AppOpenPopupSetSchema,
} from './schemas/app-open-popup.schema';

/**
 * #6395 Part 4: the app-open popup's port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoAppOpenPopupAdapter on a real MongoDB (#6395)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_app_open_popup_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let sets: Model<AppOpenPopupSet>;
  let broken: Model<AppOpenPopupSet>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    sets = connection.model(
      AppOpenPopupSet.name,
      AppOpenPopupSetSchema,
    ) as never;
    await sets.createCollection();
    // The unique key and the unique sparse market the API builds at boot.
    await sets.createIndexes();
    await createFailingView(
      connection,
      sets.collection.name,
      'app_open_popup_sets_failing',
    );
    broken = connection.model(
      `${AppOpenPopupSet.name}Failing`,
      AppOpenPopupSetSchema,
      'app_open_popup_sets_failing',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describeAppOpenPopupPortContract('MongoDB', () => ({
    port: () => new MongoAppOpenPopupAdapter(sets),
    reset: async () => {
      await sets.deleteMany({});
    },
    // The schema's timestamps are the store's own: no reader uses them.
    stored: () =>
      connection
        .collection(sets.collection.name)
        .find(
          {},
          { projection: { _id: 0, __v: 0, createdAt: 0, updatedAt: 0 } },
        )
        .toArray(),
    storeLegacyThSet: async (popups) => {
      await connection
        .collection(sets.collection.name)
        .insertOne({ key: APP_OPEN_POPUP_SET_KEY, popups });
    },
    legacyKey: APP_OPEN_POPUP_SET_KEY,
    brokenPort: () => new MongoAppOpenPopupAdapter(broken),
  }));

  it('keeps the popup collection, its unique key and its unique sparse market', async () => {
    expect(sets.collection.name).toBe('app_open_popup_sets');
    const indexes = await sets.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: { key: 1 }, unique: true }),
        expect.objectContaining({
          name: 'uniq_app_open_popup_set_market',
          key: { market: 1 },
          unique: true,
          sparse: true,
        }),
      ]),
    );
  });
});
