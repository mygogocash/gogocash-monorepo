import mongoose, { type Connection, type Model } from 'mongoose';

import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { Offer, OfferSchema } from '../offer/schemas/offer.schema';
import { FeeRate, FeeRateSchema } from '../withdraw/schemas/feeRate.schema';
import { BrandRoute, BrandRouteSchema } from './schemas/brand-route.schema';
import { MongoBrandReadAdapter } from './brand-read.mongo.adapter';
import { describeBrandReadPortContract } from './brand-read.port.contract';
import { Brand, BrandSchema } from './schemas/brand.schema';

/**
 * #6464 Part 4: the brand read port on a real throwaway replica set, with the
 * schemas' own indexes built. Skipped unless QA_LOCAL_MONGO_URI is a
 * loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoBrandReadAdapter on a real MongoDB (#6464 Part 4)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_brand_read_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brands: Model<Brand>;
    let offers: Model<Offer>;
    let feeRates: Model<FeeRate>;
    let routes: Model<BrandRoute>;
    let brokenBrands: Model<Brand>;
    let brokenOffers: Model<Offer>;
    let brokenFeeRates: Model<FeeRate>;
    let brokenRoutes: Model<BrandRoute>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      brands = connection.model(Brand.name, BrandSchema);
      offers = connection.model(Offer.name, OfferSchema);
      feeRates = connection.model(FeeRate.name, FeeRateSchema);
      routes = connection.model(BrandRoute.name, BrandRouteSchema);
      for (const model of [
        brands,
        offers,
        feeRates,
        routes,
      ] as Model<unknown>[]) {
        await model.createCollection();
        await model.createIndexes();
      }
      await createFailingView(connection, 'brands', 'brands_failing');
      await createFailingView(connection, 'offers', 'offers_failing');
      await createFailingView(connection, 'feerates', 'feerates_failing');
      await createFailingView(
        connection,
        'brand_routes',
        'brand_routes_failing',
      );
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
      brokenFeeRates = connection.model(
        'FeeRateFailing',
        FeeRateSchema,
        'feerates_failing',
      );
      brokenRoutes = connection.model(
        'BrandRouteFailing',
        BrandRouteSchema,
        'brand_routes_failing',
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const insert = async (
      collection: string,
      rows: Array<Record<string, unknown>>,
    ) => {
      if (rows.length === 0) return;
      await connection
        .collection(collection)
        .insertMany(rows.map((row) => ({ ...row })));
    };

    describeBrandReadPortContract('MongoDB', () => ({
      port: () =>
        new MongoBrandReadAdapter(
          brands as never,
          offers as never,
          feeRates as never,
          routes as never,
        ),
      brokenPort: () =>
        new MongoBrandReadAdapter(
          brokenBrands as never,
          brokenOffers as never,
          brokenFeeRates as never,
          brokenRoutes as never,
        ),
      reset: async () => {
        for (const name of ['brands', 'offers', 'feerates', 'brand_routes']) {
          await connection.collection(name).deleteMany({});
        }
      },
      storeBrands: (...rows) => insert('brands', rows),
      storePrograms: (...rows) => insert('offers', rows),
      storeFeeRates: (...rows) => insert('feerates', rows),
      storeRoutes: (...rows) => insert('brand_routes', rows),
      inAbortedTransaction: async (brand, fn, programs = []) => {
        const session = await connection.startSession();
        try {
          session.startTransaction();
          if (brand) {
            await connection
              .collection('brands')
              .insertOne({ ...brand }, { session });
          }
          for (const program of programs) {
            await connection
              .collection('offers')
              .insertOne({ ...program }, { session });
          }
          return await fn(mongoTokenFor(session));
        } finally {
          if (session.inTransaction()) await session.abortTransaction();
          await session.endSession();
        }
      },
    }));

    it('reads the brands, offers, feerates and brand_routes collections', async () => {
      expect(brands.collection.collectionName).toBe('brands');
      expect(offers.collection.collectionName).toBe('offers');
      expect(feeRates.collection.collectionName).toBe('feerates');
      expect(routes.collection.collectionName).toBe('brand_routes');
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
