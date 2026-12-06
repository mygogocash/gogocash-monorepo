import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import {
  ACTIVE_CART_INDEX,
  migrateActiveCartIndex,
  type ActiveCartIndexDatabase,
} from './cart-active-index.migration';
import { MongoCommerceCartAdapter } from './commerce-cart.mongo.adapter';
import { describeCommerceCartPortContract } from './commerce-cart.port.contract';
import { Cart, CartSchema } from './schemas/cart.schema';

/**
 * #6464 Part K6: the member carts port on a real throwaway replica set, with
 * the schema's own indexes and the one-active-cart index of
 * `cart-active-index.migration.ts` built by that migration, as in production.
 * Two connections stand for two API instances. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoCommerceCartAdapter on a real MongoDB (#6464 Part K6)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_commerce_carts_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let other: Connection;
    let carts: Model<Cart>;
    let otherCarts: Model<Cart>;
    let brokenCarts: Model<Cart>;

    beforeAll(async () => {
      const uri = localMongoDatabaseUri(baseMongoUri!, database);
      connection = await mongoose
        .createConnection(uri, { autoIndex: false, autoCreate: false })
        .asPromise();
      other = await mongoose
        .createConnection(uri, { autoIndex: false, autoCreate: false })
        .asPromise();
      carts = connection.model(Cart.name, CartSchema);
      otherCarts = other.model(Cart.name, CartSchema);
      await carts.createCollection();
      await carts.createIndexes();
      const report = await migrateActiveCartIndex(
        connection.db as unknown as ActiveCartIndexDatabase,
        { apply: true },
      );
      expect(report.index).toMatchObject({ action: 'created', ready: true });
      await createFailingView(
        connection,
        'commerce_carts',
        'commerce_carts_failing',
      );
      brokenCarts = connection.model(
        'CartFailing',
        CartSchema,
        'commerce_carts_failing',
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await Promise.all([connection?.close(), other?.close()]);
    });

    describeCommerceCartPortContract('MongoDB', () => ({
      port: () => new MongoCommerceCartAdapter(carts as never),
      otherPort: () => new MongoCommerceCartAdapter(otherCarts as never),
      brokenPort: () => new MongoCommerceCartAdapter(brokenCarts as never),
      reset: async () => {
        await connection.collection('commerce_carts').deleteMany({});
      },
      storeCarts: async (...rows) => {
        if (rows.length === 0) return;
        await connection
          .collection('commerce_carts')
          .insertMany(rows.map((row) => ({ ...row })));
      },
      storedCarts: () =>
        connection
          .collection('commerce_carts')
          .find({})
          .sort({ _id: 1 })
          .toArray(),
    }));

    it('reads the commerce_carts collection, whose only unique index is the one-active-cart index', async () => {
      expect(carts.collection.collectionName).toBe(
        ACTIVE_CART_INDEX.collection,
      );
      const indexes = await carts.collection.indexes();
      expect(
        indexes
          .filter((index) => index.unique === true)
          .map(({ name, key, partialFilterExpression }) => ({
            name,
            key,
            partialFilterExpression,
          })),
      ).toEqual([
        {
          name: ACTIVE_CART_INDEX.name,
          key: ACTIVE_CART_INDEX.key,
          partialFilterExpression: ACTIVE_CART_INDEX.partialFilterExpression,
        },
      ]);
      expect(indexes.map((index) => index.name).sort()).toEqual(
        [
          '_id_',
          'status_1',
          'user_id_1',
          'user_id_1_status_1',
          ACTIVE_CART_INDEX.name,
        ].sort(),
      );
    });
  },
);
