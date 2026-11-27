import mongoose, { Types, type Connection, type Model } from 'mongoose';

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

import { MongoBrandJoinAdapter } from './brand-join.mongo.adapter';
import {
  describeBrandJoinPortContract,
  type JoinStore,
} from './brand-join.port.contract';
import { BrandJoin, BrandJoinSchema } from './brand-join.schema';

/**
 * #6402 Part 38: the brand join port on a REAL MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The four collections are made with their schemas' own indexes, so every
 * seed and every write obeys the unique join request id, the unique
 * `{ source, offer_id }` of an offer, the brand slug and the route key, and
 * transactions are real. The broken port runs on a second database in which
 * each collection is a view that fails every read and refuses every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = {
  offers: Model<Offer>;
  brands: Model<Brand>;
  joins: Model<BrandJoin>;
  routes: Model<BrandRoute>;
};

function modelsOn(connection: Connection): Models {
  return {
    offers: connection.model<Offer>(Offer.name, OfferSchema),
    brands: connection.model<Brand>(Brand.name, BrandSchema),
    joins: connection.model<BrandJoin>(BrandJoin.name, BrandJoinSchema),
    routes: connection.model<BrandRoute>(BrandRoute.name, BrandRouteSchema),
  };
}

const adapterOn = (models: Models) =>
  new MongoBrandJoinAdapter(
    models.offers,
    models.brands,
    models.joins,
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
  'MongoBrandJoinAdapter on a real MongoDB (#6402 Part 38)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_brand_join_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: JoinStore) =>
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

    describeBrandJoinPortContract('MongoDB', () => ({
      port: () => adapterOn(models),
      transactions: () => new MongoTransactionAdapter(connection),
      reset: async () => {
        for (const kind of ['offers', 'brands', 'joins', 'routes'] as const) {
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
    }));

    it('reads and writes the four collections the join always used, with their indexes', async () => {
      expect(models.offers.collection.collectionName).toBe('offers');
      expect(models.brands.collection.collectionName).toBe('brands');
      expect(models.joins.collection.collectionName).toBe('brand_joins');
      expect(models.routes.collection.collectionName).toBe('brand_routes');

      const indexesOf = async (kind: JoinStore) =>
        (await collectionOf(kind).indexes()).map(
          ({ name, key, unique, sparse, partialFilterExpression }) => ({
            name,
            key,
            unique,
            sparse,
            ...(partialFilterExpression ? { partialFilterExpression } : {}),
          }),
        );
      expect(await indexesOf('joins')).toEqual([
        { name: '_id_', key: { _id: 1 }, unique: undefined, sparse: undefined },
        {
          name: 'request_id_1',
          key: { request_id: 1 },
          unique: true,
          sparse: undefined,
        },
        {
          name: 'program_id_1_joined_at_-1',
          key: { program_id: 1, joined_at: -1 },
          unique: undefined,
          sparse: undefined,
        },
        {
          name: 'brand_id_1_joined_at_-1',
          key: { brand_id: 1, joined_at: -1 },
          unique: undefined,
          sparse: undefined,
        },
      ]);
      const uniqueOf = async (kind: JoinStore) =>
        (await indexesOf(kind)).filter((index) => index.unique);
      // The second applies only to a row with a text provider_external_id, which
      // no row of the contract has.
      expect(await uniqueOf('offers')).toEqual([
        {
          name: 'source_1_offer_id_1',
          key: { source: 1, offer_id: 1 },
          unique: true,
          sparse: undefined,
        },
        {
          name: 'offer_source_provider_external_identity_unique',
          key: { source: 1, provider_external_id: 1 },
          unique: true,
          sparse: undefined,
          partialFilterExpression: {
            provider_external_id: { $type: 'string' },
          },
        },
      ]);
      expect(await uniqueOf('routes')).toEqual([
        {
          name: 'brand_route_country_integration_unique',
          key: { brand_id: 1, country: 1, integration_id: 1 },
          unique: true,
          sparse: undefined,
        },
      ]);
    });

    it('stores the ids of a new join record as ObjectIds, as the join always did', async () => {
      const id = await adapterOn(models).createJoin(
        {
          request_id: 'join-raw-ids',
          payload_hash: 'hash-raw',
          partner: 'involve',
          campaign_id: '7001',
          program_id: '6438a1000000000000000001',
          brand_id: '6438b2000000000000000001',
          brand_name: 'Synthetic Brand 1',
          countries: ['TH'],
          program_before: { brand_id: null, status: null, disabled: null },
          status: 'joined',
          joined_by: { id: 'admin-1', label: 'ops@example.invalid' },
          joined_at: new Date('2026-11-10T05:00:00.000Z'),
        },
        null,
      );

      const raw = await collectionOf('joins').findOne({
        _id: new Types.ObjectId(id),
      });
      expect(raw?._id).toBeInstanceOf(Types.ObjectId);
      expect(raw?.program_id).toBeInstanceOf(Types.ObjectId);
      expect(raw?.brand_id).toBeInstanceOf(Types.ObjectId);
      await collectionOf('joins').deleteMany({});
    });
  },
);
