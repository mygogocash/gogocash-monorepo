import mongoose, { type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { Offer, OfferSchema } from '../offer/schemas/offer.schema';
import { MongoBrandCountriesAdapter } from './brand-countries.mongo.adapter';
import { describeBrandCountriesPortContract } from './brand-countries.port.contract';
import { Brand, BrandSchema } from './schemas/brand.schema';

/**
 * #6464 Part 3: the brand countries port on a real throwaway replica set,
 * with the schemas' own indexes built. Skipped unless QA_LOCAL_MONGO_URI is a
 * loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoBrandCountriesAdapter on a real MongoDB (#6464 Part 3)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_brand_countries_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brands: Model<Brand>;
    let offers: Model<Offer>;
    let brokenBrands: Model<Brand>;
    let brokenOffers: Model<Offer>;
    let transactions: MongoTransactionAdapter;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      brands = connection.model(Brand.name, BrandSchema);
      offers = connection.model(Offer.name, OfferSchema);
      for (const model of [brands, offers] as Model<unknown>[]) {
        await model.createCollection();
        await model.createIndexes();
      }
      await createFailingView(connection, 'brands', 'brands_failing');
      await createFailingView(connection, 'offers', 'offers_failing');
      brokenBrands = connection.model(
        'BrandFailing',
        BrandSchema,
        'brands_failing',
      );
      brokenOffers = connection.model(
        'OfferFailing',
        OfferSchema,
        'offers_failing',
      );
      transactions = new MongoTransactionAdapter(connection);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeBrandCountriesPortContract('MongoDB', () => ({
      port: () =>
        new MongoBrandCountriesAdapter(brands as never, offers as never),
      brokenPort: () =>
        new MongoBrandCountriesAdapter(
          brokenBrands as never,
          brokenOffers as never,
        ),
      reset: async () => {
        await connection.collection('brands').deleteMany({});
        await connection.collection('offers').deleteMany({});
      },
      storeBrands: async (...rows) => {
        if (rows.length === 0) return;
        await connection
          .collection('brands')
          .insertMany(rows.map((row) => ({ ...row })));
      },
      storePrograms: async (...rows) => {
        if (rows.length === 0) return;
        await connection
          .collection('offers')
          .insertMany(rows.map((row) => ({ ...row })));
      },
      storedBrands: () =>
        connection.collection('brands').find({}).sort({ _id: 1 }).toArray(),
      run: (fn) => transactions.run(fn),
    }));

    it('reads the brands and offers collections, whose slug indexes are unique', async () => {
      expect(brands.collection.collectionName).toBe('brands');
      expect(offers.collection.collectionName).toBe('offers');
      const brandIndexes = await brands.collection.indexes();
      expect(
        brandIndexes
          .filter((index) => index.unique === true)
          .map((index) => [index.name, index.sparse === true])
          .sort(),
      ).toEqual([
        ['brand_slug_1', true],
        ['shop_slug_1', true],
      ]);
      const offerIndexes = await offers.collection.indexes();
      expect(offerIndexes.map((index) => index.name)).toEqual(
        expect.arrayContaining(['brand_id_1']),
      );
    });
  },
);
