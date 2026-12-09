import mongoose, { type Connection, type Model } from 'mongoose';
import { MongoBrandReadAdapter } from 'src/brand/brand-read.mongo.adapter';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import {
  InvolveCampaign,
  InvolveCampaignSchema,
} from 'src/involve-xtra/schemas/involve-campaign.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoHomeFeedAdapter } from './home-feed.mongo.adapter';
import { describeHomeFeedPortContract } from './home-feed.port.contract';
import { Coupon, CouponSchema } from './schemas/coupon.schema';
import { Offer, OfferSchema } from './schemas/offer.schema';

/**
 * #6463 Part 4: the home-feed port on a real MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const HEX_ID = /^[a-f0-9]{24}$/i;

describeLocalMongo('MongoHomeFeedAdapter on a real MongoDB (#6463)', () => {
  jest.setTimeout(120_000);
  const database = `data_access_home_feed_6463_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let offers: Model<Offer>;
  let brands: Model<Brand>;
  let coupons: Model<Coupon>;
  let deals: Model<InvolveCampaign>;
  let brokenOffers: Model<Offer>;
  let brokenBrands: Model<Brand>;
  let brokenCoupons: Model<Coupon>;
  let brokenDeals: Model<InvolveCampaign>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    offers = connection.model(Offer.name, OfferSchema);
    brands = connection.model(Brand.name, BrandSchema);
    coupons = connection.model(Coupon.name, CouponSchema);
    deals = connection.model(InvolveCampaign.name, InvolveCampaignSchema);
    await offers.createCollection();
    await brands.createCollection();
    await coupons.createCollection();
    await deals.createCollection();
    expect(offers.collection.name).toBe('offers');
    expect(brands.collection.name).toBe('brands');
    expect(coupons.collection.name).toBe('coupons');
    expect(deals.collection.name).toBe('involve_campaigns');

    await createFailingView(
      connection,
      offers.collection.name,
      'offers_failing',
    );
    await createFailingView(
      connection,
      brands.collection.name,
      'brands_failing',
    );
    await createFailingView(
      connection,
      coupons.collection.name,
      'coupons_failing',
    );
    await createFailingView(
      connection,
      deals.collection.name,
      'involve_campaigns_failing',
    );
    brokenOffers = connection.model(
      `${Offer.name}Failing`,
      OfferSchema,
      'offers_failing',
    );
    brokenBrands = connection.model(
      `${Brand.name}Failing`,
      BrandSchema,
      'brands_failing',
    );
    brokenCoupons = connection.model(
      `${Coupon.name}Failing`,
      CouponSchema,
      'coupons_failing',
    );
    brokenDeals = connection.model(
      `${InvolveCampaign.name}Failing`,
      InvolveCampaignSchema,
      'involve_campaigns_failing',
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describeHomeFeedPortContract('MongoDB', () => ({
    port: () =>
      new MongoHomeFeedAdapter(
        offers,
        MongoBrandReadAdapter.forPublicReads(brands),
        coupons,
        deals,
      ),
    reset: async () => {
      await offers.deleteMany({});
      await brands.deleteMany({});
      await coupons.deleteMany({});
      await deals.deleteMany({});
    },
    insertOffers: async (docs) => {
      await offers.collection.insertMany(
        docs.map((doc) => stored(doc, ['brand_id'])),
      );
    },
    insertBrands: async (docs) => {
      await brands.collection.insertMany(docs.map((doc) => stored(doc, [])));
    },
    insertCoupons: async (docs) => {
      await coupons.collection.insertMany(
        docs.map((doc) => stored(doc, ['offer_id'])),
      );
    },
    insertDeals: async (docs) => {
      await deals.collection.insertMany(
        docs.map((doc) => stored(doc, ['offerId'])),
      );
    },
    idAt: (n: number) => n.toString(16).padStart(24, '0'),
    brokenPort: () =>
      new MongoHomeFeedAdapter(
        brokenOffers,
        MongoBrandReadAdapter.forPublicReads(brokenBrands),
        brokenCoupons,
        brokenDeals,
      ),
  }));
});

function stored(
  doc: Record<string, unknown>,
  idFields: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...doc };
  for (const field of ['_id', ...idFields]) {
    const value = out[field];
    if (typeof value === 'string' && HEX_ID.test(value)) {
      out[field] = new mongoose.Types.ObjectId(value);
    }
  }
  return out;
}
