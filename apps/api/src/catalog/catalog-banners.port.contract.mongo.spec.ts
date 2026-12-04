import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoCatalogBannersAdapter } from './catalog-banners.mongo.adapter';
import { describeCatalogBannersPortContract } from './catalog-banners.port.contract';
import {
  CatalogBanner,
  CatalogBannerSchema,
} from './schemas/catalog-banner.schema';

/**
 * #6464 Part K1: the catalog banners port on a real throwaway replica set,
 * with the schema's own indexes built. Skipped unless QA_LOCAL_MONGO_URI is a
 * loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoCatalogBannersAdapter on a real MongoDB (#6464 Part K1)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_catalog_banners_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let banners: Model<CatalogBanner>;
    let brokenBanners: Model<CatalogBanner>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      banners = connection.model(CatalogBanner.name, CatalogBannerSchema);
      await banners.createCollection();
      await banners.createIndexes();
      await createFailingView(
        connection,
        'catalog_banners',
        'catalog_banners_failing',
      );
      brokenBanners = connection.model(
        'CatalogBannerFailing',
        CatalogBannerSchema,
        'catalog_banners_failing',
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeCatalogBannersPortContract('MongoDB', () => ({
      port: () => new MongoCatalogBannersAdapter(banners as never),
      brokenPort: () => new MongoCatalogBannersAdapter(brokenBanners as never),
      reset: async () => {
        await connection.collection('catalog_banners').deleteMany({});
      },
      storeBanners: async (...rows) => {
        if (rows.length === 0) return;
        await connection
          .collection('catalog_banners')
          .insertMany(rows.map((row) => ({ ...row })));
      },
      storedBanners: () =>
        connection
          .collection('catalog_banners')
          .find({})
          .sort({ _id: 1 })
          .toArray(),
    }));

    it('reads the catalog_banners collection, whose indexes are none of them unique', async () => {
      expect(banners.collection.collectionName).toBe('catalog_banners');
      const indexes = await banners.collection.indexes();
      expect(indexes.filter((index) => index.unique === true)).toEqual([]);
      expect(indexes.map((index) => index.name).sort()).toEqual(
        [
          '_id_',
          'device_1',
          'ends_at_1',
          'locale_1',
          'placement_1',
          'placement_1_status_1_priority_-1',
          'priority_1',
          'starts_at_1',
          'status_1',
          'status_1_starts_at_1_ends_at_1',
        ].sort(),
      );
    });
  },
);
