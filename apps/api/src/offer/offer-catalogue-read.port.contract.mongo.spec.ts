import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  createSlowView,
  isMaxTimeMSExpired,
} from 'src/test-support/mongo-port-contract';

import { MongoOfferCatalogueReadAdapter } from './offer-catalogue-read.mongo.adapter';
import { describeOfferCatalogueReadPortContract } from './offer-catalogue-read.port.contract';
import { Offer, OfferSchema } from './schemas/offer.schema';

/**
 * #6463 Part 9: the catalogue read port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The slow store is a view that sleeps one second for each row it reads, over
 * more rows than the counts' five seconds allow, so `maxTimeMS` has to stop
 * each count.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const HEX_ID = /^[a-f0-9]{24}$/i;
const SLOW_ROWS = 7;
/** `idAt(1)`: the category the contract's time-bound test counts for. */
const SLOW_CATEGORY_ID = (1).toString(16).padStart(24, '0');
const SLOW_MS_PER_ROW = 1_000;

describeLocalMongo(
  'MongoOfferCatalogueReadAdapter on a real MongoDB (#6463)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_offer_catalogue_read_6463_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let offers: Model<Offer>;
    let brokenOffers: Model<Offer>;
    let slowOffers: Model<Offer>;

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
      // The slow store reads its own rows, so the contract's reset of the
      // real store does not empty it.
      // Each row is a live offer that both counts select (category "Food",
      // terms picked from category id 1), because the server drops a row a
      // filter refuses before the view's sleep can run.
      await connection.collection('offers_slow_rows').insertMany(
        Array.from({ length: SLOW_ROWS }, (_, index) => ({
          offer_id: index + 1,
          source: 'involve',
          offer_name: `Slow ${index}`,
          categories: 'Food',
          policy_category_id: SLOW_CATEGORY_ID,
        })),
      );
      await createSlowView(
        connection,
        'offers_slow_rows',
        'offers_slow',
        SLOW_MS_PER_ROW,
      );
      slowOffers = connection.model(
        `${Offer.name}Slow`,
        OfferSchema,
        'offers_slow',
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeOfferCatalogueReadPortContract('MongoDB', () => ({
      port: () => new MongoOfferCatalogueReadAdapter(offers),
      reset: async () => {
        await offers.deleteMany({});
      },
      insertOffers: async (docs) => {
        await offers.collection.insertMany(docs.map(stored));
      },
      idAt: (n: number) => n.toString(16).padStart(24, '0'),
      brokenPort: () => new MongoOfferCatalogueReadAdapter(brokenOffers),
      slowPort: () => new MongoOfferCatalogueReadAdapter(slowOffers),
      isTimeLimitError: isMaxTimeMSExpired,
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
