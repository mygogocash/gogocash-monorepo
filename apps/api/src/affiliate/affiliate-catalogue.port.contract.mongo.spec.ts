import mongoose, { type Connection, type Model } from 'mongoose';

import {
  PartnerFeedBaseline,
  PartnerFeedBaselineSchema,
} from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoAffiliateCatalogueAdapter } from './affiliate-catalogue.mongo.adapter';
import {
  describeAffiliateCataloguePortContract,
  type AffiliateCatalogueContractHarness,
} from './affiliate-catalogue.port.contract';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ROLLBACK = 'contract rollback';

/**
 * #6398 Part 7c: the adapter over the three models. Nest sets the Brand
 * model as a property; a spec that builds the adapter itself sets it here.
 * Part 8 adds the FeeRate model the same way, left out to build the adapter
 * as Nest does when a module does not register it.
 */
function withBrands(
  offers: Model<Offer>,
  baselines: Model<PartnerFeedBaseline>,
  brands: Model<Brand>,
  feeRates?: Model<FeeRate>,
): MongoAffiliateCatalogueAdapter {
  const adapter = new MongoAffiliateCatalogueAdapter(offers, baselines);
  Object.assign(adapter, feeRates ? { brands, feeRates } : { brands });
  return adapter;
}

/**
 * #6398 Part 7a: the catalogue port contract on MongoDB. Rows are stored
 * with `collection.insertOne`, so the Offer schema's defaults
 * (`partner_availability`, `status`) never fill a field a case leaves out,
 * and read back with the driver, as stored. The broken port reads and writes
 * views whose every row fails. Part 7c adds the brands collection, stored and
 * failing the same way, and Part 8 the feerates collection.
 */
describeLocalMongo(
  'MongoAffiliateCatalogueAdapter contract (#6398 Part 7a)',
  () => {
    jest.setTimeout(60_000);
    const database = `affiliate_catalogue_p7a_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let offers: Model<Offer>;
    let baselines: Model<PartnerFeedBaseline>;
    let brokenOffers: Model<Offer>;
    let brokenBaselines: Model<PartnerFeedBaseline>;
    let brands: Model<Brand>;
    let brokenBrands: Model<Brand>;
    let feeRates: Model<FeeRate>;
    let brokenFeeRates: Model<FeeRate>;
    let transactions = false;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const hello = await connection.db!.admin().command({ hello: 1 });
      transactions = Boolean(hello.setName);
      offers = connection.model(Offer.name, OfferSchema);
      baselines = connection.model(
        PartnerFeedBaseline.name,
        PartnerFeedBaselineSchema,
      );
      brands = connection.model(Brand.name, BrandSchema);
      await offers.createCollection();
      await baselines.createCollection();
      await brands.createCollection();
      feeRates = connection.model(FeeRate.name, FeeRateSchema);
      await feeRates.createCollection();
      await createFailingView(
        connection,
        feeRates.collection.name,
        'feerates_contract_failing',
      );
      brokenFeeRates = connection.model(
        `${FeeRate.name}Failing`,
        FeeRateSchema,
        'feerates_contract_failing',
      );
      await createFailingView(
        connection,
        brands.collection.name,
        'brands_contract_failing',
      );
      brokenBrands = connection.model(
        `${Brand.name}Failing`,
        BrandSchema,
        'brands_contract_failing',
      );
      await createFailingView(
        connection,
        offers.collection.name,
        'offers_contract_failing',
      );
      await createFailingView(
        connection,
        baselines.collection.name,
        'partner_feed_baselines_fail',
      );
      brokenOffers = connection.model(
        `${Offer.name}Failing`,
        OfferSchema,
        'offers_contract_failing',
      );
      brokenBaselines = connection.model(
        `${PartnerFeedBaseline.name}Failing`,
        PartnerFeedBaselineSchema,
        'partner_feed_baselines_fail',
      );
    });

    afterAll(async () => {
      await connection?.db?.dropDatabase();
      await connection?.close();
    });

    const harness = (): AffiliateCatalogueContractHarness => ({
      port: () => withBrands(offers, baselines, brands, feeRates),
      broken: () =>
        withBrands(brokenOffers, brokenBaselines, brokenBrands, brokenFeeRates),
      noFeeStructure: () => withBrands(offers, baselines, brands),
      reset: async () => {
        await offers.collection.deleteMany({});
        await baselines.collection.deleteMany({});
        await brands.collection.deleteMany({});
        await feeRates.collection.deleteMany({});
      },
      seedOffer: async (doc) => {
        await offers.collection.insertOne({ ...doc });
      },
      seedBaseline: async (doc) => {
        await baselines.collection.insertOne({ ...doc } as never);
      },
      seedBrand: async (doc) => {
        await brands.collection.insertOne({ ...doc });
      },
      seedFee: async (doc) => {
        await feeRates.collection.insertOne({ ...doc });
      },
      patchOffer: async (_id, patch, session) => {
        await offers.collection.updateOne(
          { _id },
          { $set: patch },
          { session },
        );
      },
      offers: async (session) =>
        (await offers.collection.find({}, { session }).toArray()) as Record<
          string,
          unknown
        >[],
      baselines: async () =>
        (await baselines.collection.find().toArray()) as Record<
          string,
          unknown
        >[],
      transactions: () => transactions,
      abortedTransaction: async (work) => {
        const session = await connection.startSession();
        try {
          await session.withTransaction(async () => {
            await work(session);
            throw new Error(ROLLBACK);
          });
        } catch (error) {
          if (!(error instanceof Error) || error.message !== ROLLBACK) {
            throw error;
          }
        } finally {
          await session.endSession();
        }
      },
    });

    describeAffiliateCataloguePortContract('mongo', harness);
  },
);
