import mongoose, { type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  BrandTermsVersion,
  BrandTermsVersionSchema,
} from 'src/withdraw/schemas/brand-terms-version.schema';

import { MongoAdminOfferSaveAdapter } from './admin-offer-save.mongo.adapter';
import {
  describeAdminOfferSavePortContract,
  type OfferSaveStore,
} from './admin-offer-save.port.contract';
import { offerAsRead } from './testing/fake-offer-save-models';

/**
 * #6402 Part 43: the admin offer save port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The two collections are made with their schemas' own indexes, so `_id` and
 * the programmes' `{ source, offer_id }` are held unique by the server, and
 * the runs are the real `MongoTransactionAdapter`'s. The broken port runs on
 * a second database of the same client, in which each collection is a view
 * that fails every read and refuses every write. A stored programme as the schema reads it back is
 * the offer model's own hydration (`offerAsRead`, the real schema on a
 * connection that never opens).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = { offers: Model<Offer>; terms: Model<BrandTermsVersion> };

function modelsOn(connection: Connection): Models {
  return {
    offers: connection.model<Offer>(Offer.name, OfferSchema),
    terms: connection.model<BrandTermsVersion>(
      BrandTermsVersion.name,
      BrandTermsVersionSchema,
    ),
  };
}

const adapterOn = (models: Models, withTerms = true) =>
  new MongoAdminOfferSaveAdapter(
    models.offers,
    withTerms ? models.terms : undefined,
  );

describeLocalMongo(
  'MongoAdminOfferSaveAdapter on a real MongoDB (#6402 Part 43)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_admin_offer_save_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: OfferSaveStore) =>
      connection.collection(models[kind].collection.collectionName);

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      models = modelsOn(connection);
      for (const model of Object.values(models)) {
        await model.createCollection();
        await model.createIndexes();
      }

      // The broken database shares the working connection's client, so a run
      // token of the working connection is usable on it: the in-run cases of
      // "a store that is down" then fail on the failing views, not on a
      // session of another client.
      brokenConnection = connection.useDb(`${database}_broken`, {
        useCache: false,
      });
      brokenModels = modelsOn(brokenConnection);
      await brokenConnection.db!.createCollection('failing_source');
      for (const model of Object.values(brokenModels)) {
        await createFailingView(
          brokenConnection,
          'failing_source',
          model.collection.collectionName,
        );
      }
    });

    afterAll(async () => {
      // One client serves both databases: closing the working connection
      // closes it for the broken one too.
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeAdminOfferSavePortContract('MongoDB', () => ({
      port: () => adapterOn(models),
      portWithoutTerms: () => adapterOn(models, false),
      transactions: () => new MongoTransactionAdapter(connection),
      reset: async () => {
        for (const kind of ['offers', 'terms'] as const) {
          await collectionOf(kind).deleteMany({});
        }
      },
      store: async (kind, ...rows) => {
        if (rows.length === 0) return;
        await collectionOf(kind).insertMany(
          rows.map((row) => ({ ...row })) as never,
        );
      },
      stored: async (kind) =>
        (await collectionOf(kind).find({}).toArray()) as Record<
          string,
          unknown
        >[],
      asRead: (row, options) => offerAsRead(row, options),
      brokenPort: () => adapterOn(brokenModels),
    }));

    it('reads and writes the two collections the admin offer save always used, with their unique indexes', async () => {
      expect(models.offers.collection.collectionName).toBe('offers');
      expect(models.terms.collection.collectionName).toBe(
        'brand_terms_versions',
      );
      const unique = (await collectionOf('offers').indexes())
        .filter((index) => index.unique)
        .map((index) => index.key);
      expect(unique).toContainEqual({ source: 1, offer_id: 1 });
    });
  },
);
