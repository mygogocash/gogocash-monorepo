import mongoose, { type Connection, type Model } from 'mongoose';

import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoImpactAdapter } from './impact.mongo.adapter';
import { describeImpactPortContract } from './impact.port.contract';

/**
 * #6398 Part 3: the impact port on a real MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The Deeplink schema declares `autoIndex: false`, so `createIndexes()` builds
 * its unique index `affiliate_destination_identity_unique_v1` here, as the
 * server's own fence for the receipt's upsert.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoImpactAdapter on a real MongoDB (#6398)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_impact_6398_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let offers: Model<Offer>;
  let links: Model<Deeplink>;
  let fees: Model<FeeRate>;
  let brokenOffers: Model<Offer>;
  let brokenLinks: Model<Deeplink>;
  let brokenFees: Model<FeeRate>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    offers = connection.model(Offer.name, OfferSchema);
    links = connection.model(Deeplink.name, DeeplinkSchema);
    fees = connection.model(FeeRate.name, FeeRateSchema);
    await offers.createCollection();
    await links.createCollection();
    await fees.createCollection();
    await links.createIndexes();
    await createFailingView(
      connection,
      offers.collection.name,
      'offers_failing',
    );
    await createFailingView(
      connection,
      links.collection.name,
      'deeplinks_failing',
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
    brokenLinks = connection.model(
      `${Deeplink.name}Failing`,
      DeeplinkSchema,
      'deeplinks_failing',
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

  it('pins the collections the adapter writes and the receipt index it relies on', async () => {
    expect(offers.collection.name).toBe('offers');
    expect(links.collection.name).toBe('deeplinks');
    expect(fees.collection.name).toBe('feerates');
    const indexes = await links.collection.indexes();
    expect(indexes).toContainEqual(
      expect.objectContaining({
        name: 'affiliate_destination_identity_unique_v1',
        unique: true,
        key: {
          source: 1,
          user_id: 1,
          offer_id: 1,
          merchant_id: 1,
          destination_hash: 1,
        },
      }),
    );
  });

  describeImpactPortContract('MongoDB', () => ({
    port: () => new MongoImpactAdapter(offers, links, fees),
    reset: async () => {
      await offers.deleteMany({});
      await links.deleteMany({});
      await fees.deleteMany({});
    },
    seedOffer: async (doc) => {
      await offers.collection.insertOne(withObjectId(doc, ['_id']));
    },
    seedOffers: async (docs) => {
      await offers.collection.insertMany(
        docs.map((doc) => withObjectId(doc, ['_id'])),
      );
    },
    seedLink: async (doc) => {
      await links.collection.insertOne(withObjectId(doc, ['_id', 'user_id']));
    },
    seedFee: async (doc) => {
      await fees.collection.insertOne({ ...doc });
    },
    offers: async () => offers.collection.find().toArray(),
    links: async () => links.collection.find().toArray(),
    broken: (fault) => {
      if (fault === 'fee-read') {
        return new MongoImpactAdapter(offers, links, brokenFees);
      }
      if (fault === 'receipt') {
        return new MongoImpactAdapter(offers, brokenLinks, fees);
      }
      return new MongoImpactAdapter(brokenOffers, links, fees);
    },
    absentFeePort: () => new MongoImpactAdapter(offers, links, undefined),
  }));
});

function withObjectId(
  doc: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const stored = { ...doc };
  for (const key of keys) {
    const value = stored[key];
    if (typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value)) {
      stored[key] = new mongoose.Types.ObjectId(value);
    }
  }
  return stored;
}
