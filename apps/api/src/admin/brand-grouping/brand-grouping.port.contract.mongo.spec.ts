import mongoose, { type Connection, type Model } from 'mongoose';

import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import {
  BrandRoute,
  BrandRouteSchema,
} from 'src/brand/schemas/brand-route.schema';
import { plainRows } from 'src/offer/offer-plain-rows';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoBrandGroupingAdapter } from './brand-grouping.mongo.adapter';
import {
  describeBrandGroupingPortContract,
  type GroupingStore,
  withRejectedUpdates,
} from './brand-grouping.port.contract';
import { BrandGrouping, BrandGroupingSchema } from './brand-grouping.schema';

/**
 * #6402 Part 37: the brand grouping port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The four collections are made with their schemas' own indexes, so every seed
 * and every write obeys the unique brand slug and the unique grouping request
 * id, and transactions are real. The broken port runs on a second database in
 * which each collection is a view that fails every read and refuses every
 * write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = {
  offers: Model<Offer>;
  brands: Model<Brand>;
  groupings: Model<BrandGrouping>;
  routes: Model<BrandRoute>;
};

function modelsOn(connection: Connection): Models {
  return {
    offers: connection.model<Offer>(Offer.name, OfferSchema),
    brands: connection.model<Brand>(Brand.name, BrandSchema),
    groupings: connection.model<BrandGrouping>(
      BrandGrouping.name,
      BrandGroupingSchema,
    ),
    routes: connection.model<BrandRoute>(BrandRoute.name, BrandRouteSchema),
  };
}

const adapterOn = (models: Models) =>
  new MongoBrandGroupingAdapter(
    models.offers,
    models.brands,
    models.groupings,
    models.routes,
  );

const textRow = (row: unknown) =>
  plainRows([row])[0] as Record<string, unknown>;

/** A key whose value is undefined is dropped: the driver would store it as null. */
const definedOnly = (row: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

describeLocalMongo(
  'MongoBrandGroupingAdapter on a real MongoDB (#6402 Part 37)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_brand_grouping_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: GroupingStore) =>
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

    describeBrandGroupingPortContract('MongoDB', () => ({
      port: () => adapterOn(models),
      transactions: () => new MongoTransactionAdapter(connection),
      reset: async () => {
        for (const kind of [
          'offers',
          'brands',
          'groupings',
          'routes',
        ] as const) {
          await collectionOf(kind).deleteMany({});
        }
      },
      store: async (kind, ...rows) => {
        if (rows.length === 0) return;
        await collectionOf(kind).insertMany(rows.map(definedOnly) as never);
      },
      storeIn: async (tx, kind, ...rows) => {
        if (rows.length === 0) return;
        await collectionOf(kind).insertMany(rows.map(definedOnly) as never, {
          session: mongoSessionOf(tx),
        });
      },
      stored: async (kind) =>
        (await collectionOf(kind).find({}).toArray()).map(textRow),
      brokenPort: () => adapterOn(brokenModels),
      portRefusingOfferWrites: () =>
        adapterOn({ ...models, offers: withRejectedUpdates(models.offers) }),
    }));

    it('reads and writes the four collections the grouping tool always used, with its two unique indexes', async () => {
      expect(models.offers.collection.collectionName).toBe('offers');
      expect(models.brands.collection.collectionName).toBe('brands');
      expect(models.groupings.collection.collectionName).toBe(
        'brand_groupings',
      );
      expect(models.routes.collection.collectionName).toBe('brand_routes');

      const uniqueOf = async (kind: GroupingStore) =>
        (await collectionOf(kind).indexes())
          .filter((index) => index.unique)
          .map(({ name, key, sparse }) => ({ name, key, sparse }));
      expect(await uniqueOf('groupings')).toEqual([
        { name: 'request_id_1', key: { request_id: 1 }, sparse: undefined },
      ]);
      expect(await uniqueOf('brands')).toEqual(
        expect.arrayContaining([
          { name: 'brand_slug_1', key: { brand_slug: 1 }, sparse: true },
        ]),
      );
    });
  },
);
