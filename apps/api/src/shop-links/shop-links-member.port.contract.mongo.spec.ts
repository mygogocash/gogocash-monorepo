import mongoose, { type Connection, type Model } from 'mongoose';

import {
  ShopLink,
  ShopLinkSchema,
} from 'src/admin/shop-links/schemas/shop-link.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoShopLinksMemberAdapter } from './shop-links-member.mongo.adapter';
import { describeShopLinksMemberPortContract } from './shop-links-member.port.contract';

/**
 * #6397 Part 1: the member shop-links port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoShopLinksMemberAdapter on a real MongoDB (#6397)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_shop_links_6397_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let offers: Model<Offer>;
    let shops: Model<ShopLink>;
    let brokenOffers: Model<Offer>;
    let brokenShops: Model<ShopLink>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      offers = connection.model(Offer.name, OfferSchema);
      shops = connection.model(ShopLink.name, ShopLinkSchema);
      await offers.createCollection();
      await shops.createCollection();
      await createFailingView(
        connection,
        offers.collection.name,
        'offers_failing',
      );
      await createFailingView(
        connection,
        shops.collection.name,
        'shop_links_failing',
      );
      brokenOffers = connection.model(
        `${Offer.name}Failing`,
        OfferSchema,
        'offers_failing',
      );
      brokenShops = connection.model(
        `${ShopLink.name}Failing`,
        ShopLinkSchema,
        'shop_links_failing',
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeShopLinksMemberPortContract('MongoDB', () => ({
      port: () => new MongoShopLinksMemberAdapter(shops, offers),
      reset: async () => {
        await offers.deleteMany({});
        await shops.deleteMany({});
      },
      insertProgramme: async (doc) => {
        const _id = new mongoose.Types.ObjectId();
        await offers.collection.insertOne({ ...doc, _id });
        return _id;
      },
      insertShop: async (doc) => {
        await shops.collection.insertOne({
          ...doc,
          _id: new mongoose.Types.ObjectId(),
        });
      },
      brokenOfferPort: () =>
        new MongoShopLinksMemberAdapter(shops, brokenOffers),
      brokenShopPort: () =>
        new MongoShopLinksMemberAdapter(brokenShops, offers),
    }));
  },
);
