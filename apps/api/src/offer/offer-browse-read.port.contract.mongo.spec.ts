import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoOfferBrowseReadAdapter } from './offer-browse-read.mongo.adapter';
import { describeOfferBrowseReadPortContract } from './offer-browse-read.port.contract';
import { Offer, OfferSchema } from './schemas/offer.schema';

/**
 * #6463 Part 10: the browse read port on a real MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The broken store is a view whose every read fails on the server. The page
 * is a hydrated read, so a stored offer comes back with the schema's defaults,
 * which the contract checks here and not on the in-memory fake.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const HEX_ID = /^[a-f0-9]{24}$/i;

describeLocalMongo(
  'MongoOfferBrowseReadAdapter on a real MongoDB (#6463)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_offer_browse_read_6463_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let offers: Model<Offer>;
    let brokenOffers: Model<Offer>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      offers = connection.model(Offer.name, OfferSchema);
      await offers.createCollection();
      // The server's own unique `{ source, offer_id }` index refuses an offer
      // the real collection could not hold.
      await offers.createIndexes();
      expect(offers.collection.name).toBe('offers');

      await createFailingView(
        connection,
        offers.collection.name,
        'offers_failing',
      );
      brokenOffers = connection.model(
        `${Offer.name}Failing`,
        OfferSchema,
        'offers_failing',
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeOfferBrowseReadPortContract('MongoDB', () => ({
      port: () => new MongoOfferBrowseReadAdapter(offers),
      reset: async () => {
        await offers.deleteMany({});
      },
      insertOffers: async (docs) => {
        await offers.collection.insertMany(docs.map(stored));
      },
      idAt: (n: number) => n.toString(16).padStart(24, '0'),
      brokenPort: () => new MongoOfferBrowseReadAdapter(brokenOffers),
      fillsSchemaDefaults: true,
    }));
  },
);

function stored(doc: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...doc };
  for (const field of ['_id', 'brand_id']) {
    const value = out[field];
    if (typeof value === 'string' && HEX_ID.test(value)) {
      out[field] = new mongoose.Types.ObjectId(value);
    }
  }
  return out;
}
