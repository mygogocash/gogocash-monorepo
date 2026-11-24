import mongoose, { type Connection, type Model } from 'mongoose';

import { plainRows } from 'src/offer/offer-plain-rows';
import {
  LandingRailConfig,
  LandingRailConfigSchema,
} from 'src/offer/schemas/landing-rail-config.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoAdminCuratedListsAdapter } from './admin-curated-lists.mongo.adapter';
import {
  describeAdminCuratedListsPortContract,
  type CuratedStore,
} from './admin-curated-lists.port.contract';

/**
 * #6402 Part 27b: the admin curated-lists port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * Both collections are made with their schemas' own indexes, so every seed
 * and every write obeys the rails' unique `{ railId, market }` index, which
 * is also the index whose order decides the rail an every-market write
 * takes. The broken port runs on a second database in which each collection
 * is a view that fails every read and refuses every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = {
  rails: Model<LandingRailConfig>;
  offers: Model<Offer>;
};

function modelsOn(connection: Connection): Models {
  return {
    rails: connection.model<LandingRailConfig>(
      LandingRailConfig.name,
      LandingRailConfigSchema,
    ),
    offers: connection.model<Offer>(Offer.name, OfferSchema),
  };
}

const adapterOn = (models: Models) =>
  new MongoAdminCuratedListsAdapter(models.rails, models.offers);

const textRow = (row: unknown) =>
  plainRows([row])[0] as Record<string, unknown>;

describeLocalMongo(
  'MongoAdminCuratedListsAdapter on a real MongoDB (#6402 Part 27b)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_admin_curated_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: CuratedStore) =>
      connection.collection(models[kind].collection.collectionName);

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      models = modelsOn(connection);
      for (const model of Object.values(models)) {
        await model.createCollection();
        await model.createIndexes();
      }

      brokenConnection = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_broken`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      brokenModels = modelsOn(brokenConnection);
      await brokenConnection.db!.createCollection('failing_source');
      for (const model of Object.values(brokenModels)) {
        await createFailingView(
          brokenConnection,
          'failing_source',
          model.collection.collectionName,
        );
      }
    });

    afterAll(async () => {
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await brokenConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeAdminCuratedListsPortContract('MongoDB', () => ({
      port: () => adapterOn(models),
      reset: async () => {
        for (const kind of ['rails', 'offers'] as const) {
          await collectionOf(kind).deleteMany({});
        }
      },
      store: async (kind, ...rows) => {
        if (rows.length === 0) return;
        await collectionOf(kind).insertMany(
          rows.map((row) => ({ ...row })) as never,
        );
      },
      stored: async (kind) =>
        (await collectionOf(kind).find({}).toArray()).map(textRow),
      offerAsRead: (row) => textRow(models.offers.hydrate(row).toObject()),
      // A test-only partial unique index: the server's own refusal, with a
      // real duplicate-key error, stands in for two saves racing to insert.
      refuseDuplicateTitle: async (title) => {
        const name = 'test_only_unique_title';
        await collectionOf('rails').createIndex(
          { title: 1 },
          { unique: true, name, partialFilterExpression: { title } },
        );
        return async () => {
          await collectionOf('rails').dropIndex(name);
        };
      },
      brokenPort: () => adapterOn(brokenModels),
    }));

    it('reads and writes the two collections the admin rails always used, with the rails unique index', async () => {
      expect(models.rails.collection.collectionName).toBe('landingrailconfigs');
      expect(models.offers.collection.collectionName).toBe('offers');

      const uniqueIndexes = (await collectionOf('rails').indexes())
        .filter((index) => index.unique)
        .map(({ name, key, sparse }) => ({ name, key, sparse }));
      expect(uniqueIndexes).toEqual([
        {
          name: 'uniq_railid_market',
          key: { railId: 1, market: 1 },
          sparse: undefined,
        },
      ]);
    });
  },
);
