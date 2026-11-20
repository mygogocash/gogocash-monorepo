import mongoose, { type Connection, type Model } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoAffiliateCatalogAdapter } from './affiliate-catalog.mongo.adapter';
import { describeAffiliateCatalogPortContract } from './affiliate-catalog.port.contract';

/**
 * #6402 Part 41: the catalogue coverage port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collection is made with the schema's own indexes, so every seed obeys
 * the unique ones. The broken port runs on a second database in which the
 * collection is a view under its real name that fails every read. The
 * collection name is pinned here too.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoAffiliateCatalogAdapter on a real MongoDB (#6402 Part 41)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_affiliate_catalog_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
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

      brokenConnection = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_broken`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      brokenOffers = brokenConnection.model(Offer.name, OfferSchema);
      await brokenConnection.db!.createCollection('failing_source');
      await createFailingView(
        brokenConnection,
        'failing_source',
        offers.collection.collectionName,
      );
    });

    afterAll(async () => {
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await brokenConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeAffiliateCatalogPortContract('MongoDB', () => ({
      port: () => new MongoAffiliateCatalogAdapter(offers),
      reset: async () => {
        await connection
          .collection(offers.collection.collectionName)
          .deleteMany({});
      },
      storeProgrammes: async (...rows) => {
        if (rows.length === 0) return;
        await connection
          .collection(offers.collection.collectionName)
          .insertMany(rows.map((row) => ({ ...row })) as never);
      },
      brokenPort: () => new MongoAffiliateCatalogAdapter(brokenOffers),
    }));

    it('reads the collection the catalogue coverage always read', () => {
      expect(offers.collection.collectionName).toBe('offers');
    });
  },
);
