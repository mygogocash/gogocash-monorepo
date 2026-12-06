import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoCatalogProductsAdapter } from './catalog-products.mongo.adapter';
import { describeCatalogProductSlugPortContract } from './catalog-product-slug.port.contract';
import {
  CatalogProduct,
  CatalogProductSchema,
} from './schemas/catalog-product.schema';

/**
 * #6464 Part K4: the catalog product slug check on a real throwaway replica
 * set, with the schema's own indexes built, on the product writes' harness.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoCatalogProductsAdapter slug check on a real MongoDB (#6464 Part K4)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_catalog_product_slug_${process.pid}_${Date.now()}`;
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

    describeCatalogProductSlugPortContract('MongoDB', () => ({
      port: () => new MongoCatalogProductsAdapter(products as never),
      brokenPort: () =>
        new MongoCatalogProductsAdapter(brokenProducts as never),
      reset: async () => {
        await connection.collection('catalog_products').deleteMany({});
      },
      storeProducts: async (...rows) => {
        // One insert per row, in order, so the natural order is the order given.
        for (const row of rows) {
          await connection.collection('catalog_products').insertOne({ ...row });
        }
      },
      storedProducts: async () =>
        connection.collection('catalog_products').find({}).toArray(),
      inTransaction: async (outcome, work) => {
        const session = await connection.startSession();
        try {
          session.startTransaction();
          const answer = await work(session);
          if (outcome === 'commit') await session.commitTransaction();
          else await session.abortTransaction();
          return answer;
        } finally {
          await session.endSession();
        }
      },
    }));
  },
);
