import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  ALL_BRAND_BANNER_COLLECTION,
  ALL_BRAND_BANNER_MODEL,
  Banner,
  BannerSchema,
} from 'src/offer/schemas/banner.schema';
import {
  SPECIFIC_PAGE_BANNER_COLLECTION,
  SPECIFIC_PAGE_BANNER_MODEL,
  SpecificPageBannerSchema,
} from 'src/offer/schemas/specific-page-banner.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoAdminBannersAdapter } from './admin-banners.mongo.adapter';
import {
  describeAdminBannersPortContract,
  type BannerStore,
} from './admin-banners.port.contract';

/**
 * #6402 Part 27: the admin banners port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The three collections are made with their schemas' own indexes, so every
 * seed and every write obeys the unique ones (one home or legacy row per
 * market, one page row per target and market). The broken port runs on a
 * second database in which each collection is a view that fails every read
 * and refuses every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = {
  home: Model<Banner>;
  page: Model<Banner>;
  legacy: Model<Banner>;
};

function modelsOn(connection: Connection): Models {
  return {
    home: connection.model<Banner>(Banner.name, BannerSchema),
    page: connection.model<Banner>(
      SPECIFIC_PAGE_BANNER_MODEL,
      SpecificPageBannerSchema as never,
      SPECIFIC_PAGE_BANNER_COLLECTION,
    ),
    legacy: connection.model<Banner>(
      ALL_BRAND_BANNER_MODEL,
      BannerSchema,
      ALL_BRAND_BANNER_COLLECTION,
    ),
  };
}

const adapterOn = (models: Models) =>
  new MongoAdminBannersAdapter(models.home, models.page, models.legacy);

describeLocalMongo(
  'MongoAdminBannersAdapter on a real MongoDB (#6402 Part 27)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_admin_banners_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: BannerStore) =>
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

    describeAdminBannersPortContract('MongoDB', () => ({
      port: () => adapterOn(models),
      reset: async () => {
        for (const kind of ['home', 'page', 'legacy'] as const) {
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
        (await collectionOf(kind).find({}).toArray()).map((row) => ({
          ...row,
          _id:
            row._id instanceof Types.ObjectId ? row._id.toHexString() : row._id,
        })),
      brokenPort: () => adapterOn(brokenModels),
    }));

    /**
     * Why `AdminService.updateBanner` drops `target` from the legacy row it
     * stands in with: the legacy schema has no `target` path, so the document
     * the save used to read showed none, while the row the port answers (the
     * document's `toObject()`) keeps every stored field.
     */
    it('a legacy document reads no target, while its toObject() keeps a stored one', async () => {
      await collectionOf('legacy').insertOne({
        _id: new Types.ObjectId(),
        target: 'all-brands',
        link_1: 'https://shop.example.invalid/legacy-target',
      } as never);
      try {
        const document = await models.legacy.findOne().exec();
        expect((document as unknown as { target?: unknown }).target).toBe(
          undefined,
        );
        expect(document?.toObject()).toHaveProperty('target', 'all-brands');
      } finally {
        await collectionOf('legacy').deleteMany({});
      }
    });

    it('reads and writes the three collections the admin banners always used, with their unique indexes', async () => {
      expect(models.home.collection.collectionName).toBe('banners');
      expect(models.page.collection.collectionName).toBe(
        'specific_page_banners',
      );
      expect(models.legacy.collection.collectionName).toBe('all_brand_banners');

      const uniqueIndexes = async (kind: BannerStore) =>
        (await collectionOf(kind).indexes())
          .filter((index) => index.unique)
          .map(({ name, key, sparse }) => ({ name, key, sparse }));
      await expect(uniqueIndexes('home')).resolves.toEqual([
        { name: 'uniq_banner_home_market', key: { market: 1 }, sparse: true },
      ]);
      await expect(uniqueIndexes('legacy')).resolves.toEqual([
        { name: 'uniq_banner_home_market', key: { market: 1 }, sparse: true },
      ]);
      await expect(uniqueIndexes('page')).resolves.toEqual([
        {
          name: 'uniq_specific_page_banner_target_market',
          key: { target: 1, market: 1 },
          sparse: true,
        },
      ]);
    });
  },
);
