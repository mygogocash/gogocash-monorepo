import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { Offer, OfferSchema } from './schemas/offer.schema';
import { MongoOfferCashbackAllowedAdapter } from './offer-cashback-allowed.mongo.adapter';
import { describeOfferCashbackAllowedPortContract } from './offer-cashback-allowed.port.contract';

/**
 * #6463 Part 5: the cashback-allowed port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoOfferCashbackAllowedAdapter on a real MongoDB (#6463)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_offer_cashback_6463_${process.pid}_${Date.now()}`;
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
      await offers.createIndexes();
      await createFailingView(
        connection,
        offers.collection.name,
        'offers_cashback_failing',
      );
      brokenOffers = connection.model(
        `${Offer.name}CashbackFailing`,
        OfferSchema,
        'offers_cashback_failing',
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeOfferCashbackAllowedPortContract('MongoDB', () => ({
      port: () => new MongoOfferCashbackAllowedAdapter(offers),
      reset: async () => {
        await offers.deleteMany({});
      },
      insertOffer: async (doc) => {
        await offers.collection.insertOne(doc);
      },
      storedOffers: () =>
        offers.collection
          .find({}, { projection: { _id: 0, __v: 0 } })
          .toArray(),
      brokenPort: () => new MongoOfferCashbackAllowedAdapter(brokenOffers),
    }));

    it('keeps the offer collection and the offer id indexes these reads use', async () => {
      expect(offers.collection.name).toBe('offers');
      const indexes = await offers.collection.indexes();
      expect(indexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: { source: 1, offer_id: 1 },
            unique: true,
          }),
          expect.objectContaining({
            name: 'offer_lookup_offer_id_v1',
            key: { offer_id: 1 },
          }),
        ]),
      );
    });
  },
);
