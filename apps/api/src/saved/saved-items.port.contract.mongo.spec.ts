import mongoose, { type Connection, type Model } from 'mongoose';

import {
  InvolveShop,
  InvolveShopSchema,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoSavedItemsAdapter } from './saved-items.mongo.adapter';
import { describeSavedItemsPortContract } from './saved-items.port.contract';
import {
  SAVED_ITEM_COLLECTION,
  SavedItem,
  SavedItemSchema,
} from './schemas/saved-item.schema';

/**
 * #6397 Part 2: the saved-items port on a real MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoSavedItemsAdapter on a real MongoDB (#6397)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_saved_6397_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let saved: Model<SavedItem>;
  let shops: Model<InvolveShop>;
  let brokenSaved: Model<SavedItem>;
  let brokenShops: Model<InvolveShop>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    saved = connection.model(SavedItem.name, SavedItemSchema);
    shops = connection.model(InvolveShop.name, InvolveShopSchema);
    await saved.createCollection();
    await shops.createCollection();
    await saved.createIndexes();
    await createFailingView(
      connection,
      saved.collection.name,
      'saved_items_failing',
    );
    await createFailingView(
      connection,
      shops.collection.name,
      'involve_shops_failing',
    );
    brokenSaved = connection.model(
      `${SavedItem.name}Failing`,
      SavedItemSchema,
      'saved_items_failing',
    );
    brokenShops = connection.model(
      `${InvolveShop.name}Failing`,
      InvolveShopSchema,
      'involve_shops_failing',
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describeSavedItemsPortContract('MongoDB', () => ({
    port: () => new MongoSavedItemsAdapter(saved, shops),
    reset: async () => {
      await saved.deleteMany({});
      await shops.deleteMany({});
    },
    insertShop: async (shopId, source = 'involve_shopeextra') => {
      await shops.collection.insertOne({
        source,
        shopId,
        marketplace: 'shopee',
        shopName: `shop-${shopId}`,
        shopLink: 'https://example.test/shop',
      });
    },
    insertSaved: async (doc) => {
      await saved.collection.insertOne({
        _id: doc.id
          ? new mongoose.Types.ObjectId(doc.id)
          : new mongoose.Types.ObjectId(),
        user_id: new mongoose.Types.ObjectId(doc.userId),
        kind: doc.kind,
        ref: doc.ref,
        createdAt: doc.createdAt,
        updatedAt: doc.createdAt,
      });
    },
    countSaved: (userId, kind) =>
      saved.countDocuments({
        user_id: new mongoose.Types.ObjectId(userId),
        kind,
      }),
    brokenSavedPort: () => new MongoSavedItemsAdapter(brokenSaved, shops),
    brokenShopPort: () => new MongoSavedItemsAdapter(saved, brokenShops),
  }));

  it('keeps the saved_items collection and its two indexes', async () => {
    expect(saved.collection.name).toBe(SAVED_ITEM_COLLECTION);
    const indexes = await saved.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_saved_item_user_kind_ref_v1',
          key: { user_id: 1, kind: 1, ref: 1 },
          unique: true,
        }),
        expect.objectContaining({
          name: 'saved_item_user_kind_created_v1',
          key: { user_id: 1, kind: 1, createdAt: -1 },
        }),
      ]),
    );
  });
});
