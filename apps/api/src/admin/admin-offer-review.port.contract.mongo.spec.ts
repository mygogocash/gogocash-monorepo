import mongoose, { type Connection, type Model } from 'mongoose';

import {
  InvolveShop,
  InvolveShopSchema,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import { plainRows } from 'src/offer/offer-plain-rows';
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
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoAdminOfferReviewAdapter } from './admin-offer-review.mongo.adapter';
import {
  describeAdminOfferReviewPortContract,
  type OfferReviewStore,
} from './admin-offer-review.port.contract';

/**
 * #6402 Part 42: the admin offer review port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The four collections are made with their schemas' own indexes, so the
 * shop read and the terms read meet the indexes production has (the shops'
 * `{ offerId, active }`, the terms' stamp key), which decide the order the
 * store answers in. The broken port runs on a second database in which each
 * collection is a view that fails every read and refuses every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = {
  offers: Model<Offer>;
  fees: Model<FeeRate>;
  shops: Model<InvolveShop>;
  terms: Model<BrandTermsVersion>;
};

function modelsOn(connection: Connection): Models {
  return {
    offers: connection.model<Offer>(Offer.name, OfferSchema),
    fees: connection.model<FeeRate>(FeeRate.name, FeeRateSchema),
    shops: connection.model<InvolveShop>(InvolveShop.name, InvolveShopSchema),
    terms: connection.model<BrandTermsVersion>(
      BrandTermsVersion.name,
      BrandTermsVersionSchema,
    ),
  };
}

const adapterOn = (models: Models) =>
  new MongoAdminOfferReviewAdapter(
    models.offers,
    models.fees,
    models.shops,
    models.terms,
  );

const textRow = (row: unknown) =>
  plainRows([row])[0] as Record<string, unknown>;

describeLocalMongo(
  'MongoAdminOfferReviewAdapter on a real MongoDB (#6402 Part 42)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_admin_offer_review_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: OfferReviewStore) =>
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

      brokenConnection = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_broken`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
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
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await brokenConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeAdminOfferReviewPortContract('MongoDB', () => ({
      port: () => adapterOn(models),
      reset: async () => {
        for (const kind of ['offers', 'fees', 'shops', 'terms'] as const) {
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
        (await collectionOf(kind).find({}).toArray()).map(textRow),
      asRead: (kind, row) =>
        textRow(
          (kind === 'offers'
            ? models.offers.hydrate(row)
            : models.fees.hydrate(row)
          ).toObject(),
        ),
      brokenPort: () => adapterOn(brokenModels),
    }));

    it('reads and writes the four collections the admin offer review always used', () => {
      expect(models.offers.collection.collectionName).toBe('offers');
      expect(models.fees.collection.collectionName).toBe('feerates');
      expect(models.shops.collection.collectionName).toBe('involve_shops');
      expect(models.terms.collection.collectionName).toBe(
        'brand_terms_versions',
      );
    });
  },
);
