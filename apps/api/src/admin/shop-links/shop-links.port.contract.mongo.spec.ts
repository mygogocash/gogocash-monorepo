import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  InvolveShop,
  InvolveShopSchema,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  createSlowView,
  isMaxTimeMSExpired,
} from 'src/test-support/mongo-port-contract';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import {
  SHOP_LINK_KEY_INDEX,
  SHOP_LINK_XTRA_SHOP_INDEX,
  ShopLink,
  ShopLinkSchema,
} from './schemas/shop-link.schema';
import { SHOP_LINK_REQUIRED_INDEXES } from './shop-link-index.migration';
import { MongoShopLinksAdapter } from './shop-links.mongo.adapter';
import {
  describeShopLinksPortContract,
  type ShopLinksContractHarness,
} from './shop-links.port.contract';

/**
 * #6402 Part 30: the shop-links port's contract on a real replica set
 * (`npm run test:mongo -w gogocash-api`; skipped without one). The models are
 * the schemas' own, on a connection that neither builds indexes nor creates
 * collections by itself; the unique fences are built from the migration's
 * own index list, as `migrate:shop-link-indexes` builds them. Rows go in
 * through the driver, as given. The broken store is a view over each
 * collection that fails every read and refuses every write; the slow store is
 * a view over the conversions whose every row costs server time.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('ShopLinksPort on a real MongoDB (#6402 Part 30)', () => {
  jest.setTimeout(120_000);
  const database = `shop_links_port_6402_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let shops: Model<ShopLink>;
  let offers: Model<Offer>;
  let conversions: Model<Conversion>;
  let feed: Model<InvolveShop>;
  let broken: Model<unknown>[];
  const slowConversions = new Map<number, Model<unknown>>();
  const downCodes = new Set<number>();

  const models = () =>
    [shops, offers, conversions, feed] as unknown as Model<unknown>[];

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    shops = connection.model(ShopLink.name, ShopLinkSchema);
    offers = connection.model(Offer.name, OfferSchema);
    conversions = connection.model(Conversion.name, ConversionSchema);
    feed = connection.model(InvolveShop.name, InvolveShopSchema);
    for (const model of models()) await model.createCollection();
    broken = [];
    for (const model of models()) {
      const name = `${model.collection.name}_failing`;
      await createFailingView(connection, model.collection.name, name);
      broken.push(
        connection.model(`${model.modelName}Failing`, model.schema, name),
      );
    }

    // The codes the broken store fails with, one sample of each call shape.
    const [brokenShops, brokenOffers, brokenConversions, brokenFeed] =
      broken as Array<Model<Record<string, unknown>>>;
    const sample = async (run: () => Promise<unknown>) => {
      const error = await run().then(
        () => {
          throw new Error('the failing view answered');
        },
        (thrown: unknown) => thrown as { code?: unknown },
      );
      if (typeof error.code !== 'number') throw error;
      downCodes.add(error.code);
    };
    await sample(() => brokenShops.find({}).sort({ _id: 1 }).lean().exec());
    await sample(() => brokenShops.countDocuments({}).exec());
    await sample(() =>
      brokenShops.findById(new Types.ObjectId()).lean().exec(),
    );
    await sample(() => brokenShops.collection.indexes());
    await sample(() => brokenShops.collection.insertOne({ shop_key: 'x' }));
    await sample(() =>
      brokenShops
        .findOneAndUpdate(
          { _id: new Types.ObjectId() },
          { $set: { shop_name: 'x' } },
          { returnDocument: 'after' },
        )
        .lean()
        .exec(),
    );
    await sample(() => brokenOffers.find({}, 'offer_name').lean().exec());
    await sample(async () =>
      brokenConversions.aggregate([{ $match: {} }], { maxTimeMS: 3_000 }),
    );
    await sample(() => brokenFeed.find({}, 'shopId').lean().exec());
    const session = await connection.startSession();
    try {
      // A document the schema accepts, so the server refuses it, not Mongoose.
      const valid = {
        shop_name: 'Sample',
        marketplace: 'shopee',
        country: 'TH',
        shop_url: 'https://shopee.co.th/sample',
        shop_key: 'shopee.co.th/sample',
        offer_id: new Types.ObjectId(),
        cashback_rate: 1,
        source: 'involve_xtra',
      };
      await sample(() =>
        session.withTransaction(() =>
          brokenShops.bulkWrite([{ insertOne: { document: valid } }], {
            ordered: true,
            session,
          }),
        ),
      );
    } finally {
      await session.endSession();
    }
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const harness = (): ShopLinksContractHarness => ({
    port: () => new MongoShopLinksAdapter(shops, offers, conversions, feed),
    transactions: () => new MongoTransactionAdapter(connection),
    reset: async () => {
      for (const model of models()) await model.collection.deleteMany({});
      await shops.collection.dropIndexes();
    },
    buildFences: async (which) => {
      const names =
        which === 'both'
          ? [SHOP_LINK_KEY_INDEX, SHOP_LINK_XTRA_SHOP_INDEX]
          : [
              which === 'link-key'
                ? SHOP_LINK_KEY_INDEX
                : SHOP_LINK_XTRA_SHOP_INDEX,
            ];
      for (const index of SHOP_LINK_REQUIRED_INDEXES) {
        if (!names.includes(index.name)) continue;
        await shops.collection.createIndex(
          { ...index.key },
          {
            name: index.name,
            unique: true,
            ...(index.partialFilterExpression
              ? {
                  partialFilterExpression: { ...index.partialFilterExpression },
                }
              : {}),
          },
        );
      }
    },
    insert: async (rows) => {
      const into = async (model: Model<unknown>, list?: object[]) => {
        if (list?.length) {
          await model.collection.insertMany(
            list.map((row) => ({ ...row })) as never[],
          );
        }
      };
      await into(shops as unknown as Model<unknown>, rows.shopLinks);
      await into(offers as unknown as Model<unknown>, rows.offers);
      await into(conversions as unknown as Model<unknown>, rows.conversions);
      await into(feed as unknown as Model<unknown>, rows.feed);
    },
    storedShopLinks: async () =>
      (await shops.collection.find().toArray()) as unknown as Record<
        string,
        unknown
      >[],
    idOf: (hex) => new Types.ObjectId(hex),
    hexOf: (id) => (id as Types.ObjectId).toHexString(),
    brokenPort: () =>
      new MongoShopLinksAdapter(...(broken as [never, never, never, never])),
    isStoreDownError: (error) => {
      const code = (error as { code?: unknown } | null)?.code;
      return typeof code === 'number' && downCodes.has(code);
    },
    slowConversionsPort: async (msPerRow) => {
      let slow = slowConversions.get(msPerRow);
      if (!slow) {
        const name = `${conversions.collection.name}_slow_${msPerRow}`;
        await createSlowView(
          connection,
          conversions.collection.name,
          name,
          msPerRow,
        );
        slow = connection.model(
          `${Conversion.name}Slow${msPerRow}`,
          ConversionSchema,
          name,
        ) as unknown as Model<unknown>;
        slowConversions.set(msPerRow, slow);
      }
      return new MongoShopLinksAdapter(shops, offers, slow as never, feed);
    },
    isTimeLimitError: isMaxTimeMSExpired,
  });

  describeShopLinksPortContract('MongoDB', harness);

  describe('on MongoDB only', () => {
    it('reads and writes the collections the schemas name', () => {
      expect(models().map((model) => model.collection.name)).toEqual([
        'shop_links',
        'offers',
        'conversions',
        'involve_shops',
      ]);
    });

    it('builds the fences the readiness check asks for under their own names', async () => {
      await shops.collection.dropIndexes();
      await harness().buildFences('both');
      const names = (await shops.collection.indexes()).map(
        (index) => index.name,
      );
      expect(names.sort()).toEqual(
        ['_id_', SHOP_LINK_KEY_INDEX, SHOP_LINK_XTRA_SHOP_INDEX].sort(),
      );
      await shops.collection.dropIndexes();
    });
  });
});
