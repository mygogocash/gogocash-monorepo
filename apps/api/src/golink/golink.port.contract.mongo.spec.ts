import mongoose, { type Connection, type Model } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoGolinkAdapter } from './golink.mongo.adapter';
import { describeGolinkPortContract } from './golink.port.contract';

/**
 * #6397 Part 1: the GoGoLink port on a real MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoGolinkAdapter on a real MongoDB (#6397)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_golink_6397_${process.pid}_${Date.now()}`;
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
    // The server's own indexes, including unique `{ source, offer_id }`,
    // refuse an offer the real collection could not hold.
    await offers.createIndexes();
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

  describeGolinkPortContract('MongoDB', () => ({
    port: () => new MongoGolinkAdapter(offers),
    reset: async () => {
      await offers.deleteMany({});
    },
    insertOffer: async (doc) => {
      await offers.collection.insertOne(doc);
    },
    brokenPort: () => new MongoGolinkAdapter(brokenOffers),
  }));
});
