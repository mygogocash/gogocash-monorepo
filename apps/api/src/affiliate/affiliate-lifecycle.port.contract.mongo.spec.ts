import mongoose, { type Connection, type Model } from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoAffiliateLifecycleAdapter } from './affiliate-lifecycle.mongo.adapter';
import {
  describeAffiliateLifecyclePortContract,
  type AffiliateLifecycleContractHarness,
} from './affiliate-lifecycle.port.contract';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoAffiliateLifecycleAdapter contract (#6398 Part 7b)',
  () => {
    jest.setTimeout(60_000);
    const database = `affiliate_lifecycle_p7b_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let offers: Model<Offer>;
    let brands: Model<Brand>;
    let brokenOffers: Model<Offer>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      offers = connection.model(Offer.name, OfferSchema);
      brands = connection.model(Brand.name, BrandSchema);
      await offers.createCollection();
      await brands.createCollection();
      await createFailingView(
        connection,
        offers.collection.name,
        'offers_fail_lifecycle',
      );
      brokenOffers = connection.model(
        `${Offer.name}Failing`,
        OfferSchema,
        'offers_fail_lifecycle',
      );
    });

    afterAll(async () => {
      await connection?.db?.dropDatabase();
      await connection?.close();
    });

    const harness = (): AffiliateLifecycleContractHarness => ({
      port: () => new MongoAffiliateLifecycleAdapter(offers, brands),
      reset: async () => {
        await offers.deleteMany({});
        await brands.deleteMany({});
      },
      seedOffer: async (doc) => {
        await offers.create(doc as never);
      },
      seedBrand: async (doc) => {
        await brands.create(doc as never);
      },
      brokenPrimaryRead: () =>
        new MongoAffiliateLifecycleAdapter(
          brokenOffers as Model<Offer>,
          brands,
        ),
    });

    describeAffiliateLifecyclePortContract('mongo', harness);
  },
);
