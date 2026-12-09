import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoCatalogProductsAdapter } from './catalog-products.mongo.adapter';
import { describeCatalogProductsPortContract } from './catalog-products.port.contract';
import {
  CatalogProduct,
  CatalogProductSchema,
} from './schemas/catalog-product.schema';

/**
 * #6464 Part K2: the catalog products port on a real throwaway replica set,
 * with the schema's own indexes built. Skipped unless QA_LOCAL_MONGO_URI is a
 * loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoCatalogProductsAdapter on a real MongoDB (#6464 Part K2)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_catalog_products_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let products: Model<CatalogProduct>;
    let brokenProducts: Model<CatalogProduct>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      products = connection.model(CatalogProduct.name, CatalogProductSchema);
      await products.createCollection();
      await products.createIndexes();
      await createFailingView(
        connection,
        'catalog_products',
        'catalog_products_failing',
      );
      brokenProducts = connection.model(
        'CatalogProductFailing',
        CatalogProductSchema,
        'catalog_products_failing',
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeCatalogProductsPortContract('MongoDB', () => ({
      port: () => new MongoCatalogProductsAdapter(products as never),
      brokenPort: () =>
        new MongoCatalogProductsAdapter(brokenProducts as never),
      reset: async () => {
        await connection.collection('catalog_products').deleteMany({});
      },
      storeProducts: async (...rows) => {
        // One insert per row, in order, so the natural order a findOne reads
        // is the order given.
        for (const row of rows) {
          await connection.collection('catalog_products').insertOne({ ...row });
        }
      },
    }));

    it('reads the catalog_products collection, whose only unique index is the slug', async () => {
      expect(products.collection.collectionName).toBe('catalog_products');
      const indexes = await products.collection.indexes();
      expect(
        indexes
          .filter((index) => index.unique === true)
          .map((index) => index.name),
      ).toEqual(['slug_1']);
      expect(indexes.map((index) => index.name).sort()).toEqual(
        [
          '_id_',
          'brand_id_1',
          'brand_id_1_status_1',
          'offer_id_1',
          'published_at_1',
          'scheduled_end_at_1',
          'scheduled_start_at_1',
          'shop_slug_1',
          'shop_slug_1_status_1',
          'slug_1',
          'status_1',
          'status_1_scheduled_start_at_1_scheduled_end_at_1',
        ].sort(),
      );
    });
  },
);
