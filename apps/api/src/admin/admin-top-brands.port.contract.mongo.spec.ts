import mongoose, { type Connection, type Model } from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { plainRows } from 'src/offer/offer-plain-rows';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  TopBrandConfig,
  TopBrandConfigSchema,
} from 'src/offer/schemas/top-brand-config.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoAdminTopBrandsAdapter } from './admin-top-brands.mongo.adapter';
import {
  describeAdminTopBrandsPortContract,
  type TopBrandStore,
} from './admin-top-brands.port.contract';

/**
 * #6402 Part 27c: the admin Top brands port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The three collections are made with their schemas' own indexes. The Top
 * brands config has none beyond `_id`, so the first config a filter that no
 * index serves takes is the first one stored. The broken port runs on a second
 * database in which each collection is a view that fails every read and
 * refuses every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = {
  configs: Model<TopBrandConfig>;
  offers: Model<Offer>;
  brands: Model<Brand>;
};

function modelsOn(connection: Connection): Models {
  return {
    configs: connection.model<TopBrandConfig>(
      TopBrandConfig.name,
      TopBrandConfigSchema,
    ),
    offers: connection.model<Offer>(Offer.name, OfferSchema),
    brands: connection.model<Brand>(Brand.name, BrandSchema),
  };
}

const adapterOn = (models: Models) =>
  new MongoAdminTopBrandsAdapter(models.configs, models.offers, models.brands);

const textRow = (row: unknown) =>
  plainRows([row])[0] as Record<string, unknown>;

describeLocalMongo(
  'MongoAdminTopBrandsAdapter on a real MongoDB (#6402 Part 27c)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_admin_top_brands_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: TopBrandStore) =>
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
      await Promise.all(
        [brokenConnection, connection].map(async (db) => {
          try {
            await db?.dropDatabase();
          } finally {
            await db?.close();
          }
        }),
      );
    });

    describeAdminTopBrandsPortContract('MongoDB', () => ({
      port: () => adapterOn(models),
      reset: async () => {
        for (const kind of ['configs', 'offers', 'brands'] as const) {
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
      brokenPort: () => adapterOn(brokenModels),
    }));

    it('reads and writes the three collections the admin Top brands always used, and the config has no index beyond its id', async () => {
      expect(models.configs.collection.collectionName).toBe('topbrandconfigs');
      expect(models.offers.collection.collectionName).toBe('offers');
      expect(models.brands.collection.collectionName).toBe('brands');

      const configIndexes = (await collectionOf('configs').indexes()).map(
        ({ name, key, unique }) => ({ name, key, unique }),
      );
      expect(configIndexes).toEqual([
        { name: '_id_', key: { _id: 1 }, unique: undefined },
      ]);
    });
  },
);
