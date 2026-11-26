import mongoose, { type Connection, type Model } from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { Coupon, CouponSchema } from 'src/offer/schemas/coupon.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoBrandPagesAdapter } from './brand-pages.mongo.adapter';
import {
  describeBrandPagesPortContract,
  type BrandPagesStore,
} from './brand-pages.port.contract';

/**
 * #6402 Part 40a: the brand pages port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The four collections are made with their schemas' own indexes, so every
 * seed and every write obeys the unique brand slug, and transactions are real
 * (the Brand info write's rollback test is in the contract). The broken port
 * runs on a second database in which each collection is a view that fails
 * every read and refuses every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = {
  offers: Model<Offer>;
  brands: Model<Brand>;
  coupons: Model<Coupon>;
  feeRates: Model<FeeRate>;
};

function modelsOn(connection: Connection): Models {
  return {
    offers: connection.model<Offer>(Offer.name, OfferSchema),
    brands: connection.model<Brand>(Brand.name, BrandSchema),
    coupons: connection.model<Coupon>(Coupon.name, CouponSchema),
    feeRates: connection.model<FeeRate>(FeeRate.name, FeeRateSchema),
  };
}

const adapterOn = (models: Models) =>
  new MongoBrandPagesAdapter(
    models.offers,
    models.brands,
    models.coupons,
    models.feeRates,
  );

/** A key whose value is undefined is dropped: the driver would store it as null. */
const definedOnly = (row: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

describeLocalMongo(
  'MongoBrandPagesAdapter on a real MongoDB (#6402 Part 40a)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_brand_pages_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: BrandPagesStore) =>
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

    describeBrandPagesPortContract('MongoDB', () => ({
      port: () => adapterOn(models),
      transactions: () => new MongoTransactionAdapter(connection),
      reset: async () => {
        for (const kind of [
          'offers',
          'brands',
          'coupons',
          'feeRates',
        ] as const) {
          await collectionOf(kind).deleteMany({});
        }
      },
      store: async (kind, ...rows) => {
        if (rows.length === 0) return;
        await collectionOf(kind).insertMany(rows.map(definedOnly) as never);
      },
      stored: async (kind) =>
        (await collectionOf(kind).find({}).toArray()) as Record<
          string,
          unknown
        >[],
      brokenPort: () => adapterOn(brokenModels),
    }));

    it('reads and writes the four collections the brand pages always used, with the unique brand slug', async () => {
      expect(models.offers.collection.collectionName).toBe('offers');
      expect(models.brands.collection.collectionName).toBe('brands');
      expect(models.coupons.collection.collectionName).toBe('coupons');
      expect(models.feeRates.collection.collectionName).toBe('feerates');

      const uniqueBrandIndexes = (await collectionOf('brands').indexes())
        .filter((index) => index.unique)
        .map(({ name, key, sparse }) => ({ name, key, sparse }));
      expect(uniqueBrandIndexes).toEqual(
        expect.arrayContaining([
          { name: 'brand_slug_1', key: { brand_slug: 1 }, sparse: true },
        ]),
      );
    });
  },
);
