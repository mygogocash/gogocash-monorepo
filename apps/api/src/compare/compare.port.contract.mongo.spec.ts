import mongoose, { type Connection, type Model } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoCompareAdapter } from './compare.mongo.adapter';
import { describeComparePortContract } from './compare.port.contract';

/**
 * #6397 Part 1: the compare port on a real MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoCompareAdapter on a real MongoDB (#6397)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_compare_6397_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let offers: Model<Offer>;
  let fees: Model<FeeRate>;
  let brokenOffers: Model<Offer>;
  let brokenFees: Model<FeeRate>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    offers = connection.model(Offer.name, OfferSchema);
    fees = connection.model(FeeRate.name, FeeRateSchema);
    await offers.createCollection();
    // The server's own indexes, including unique `{ source, offer_id }`,
    // refuse an offer the real collection could not hold.
    await offers.createIndexes();
    await fees.createCollection();
    await createFailingView(
      connection,
      offers.collection.name,
      'offers_failing',
    );
    await createFailingView(
      connection,
      fees.collection.name,
      'feerates_failing',
    );
    brokenOffers = connection.model(
      `${Offer.name}Failing`,
      OfferSchema,
      'offers_failing',
    );
    brokenFees = connection.model(
      `${FeeRate.name}Failing`,
      FeeRateSchema,
      'feerates_failing',
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describeComparePortContract('MongoDB', () => ({
    port: () => new MongoCompareAdapter(offers, fees),
    reset: async () => {
      await offers.deleteMany({});
      await fees.deleteMany({});
    },
    insertFee: async (doc) => {
      await fees.collection.insertOne(doc);
    },
    insertOffer: async (doc) => {
      const stored = { ...doc };
      if (stored._id) {
        stored._id = new mongoose.Types.ObjectId(String(stored._id));
      }
      await offers.collection.insertOne(stored);
    },
    freshId: () => new mongoose.Types.ObjectId().toHexString(),
    brokenFeePort: () => new MongoCompareAdapter(offers, brokenFees),
    brokenOfferPort: () => new MongoCompareAdapter(brokenOffers, fees),
  }));
});
