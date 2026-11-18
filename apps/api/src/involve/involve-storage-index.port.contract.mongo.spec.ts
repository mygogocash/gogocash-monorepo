import mongoose, { type Connection, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { Offer, OfferSchema } from '../offer/schemas/offer.schema';
import { MongoInvolveStorageIndexAdapter } from './involve-storage-index.mongo.adapter';
import {
  describeInvolveStorageIndexPortContract,
  type IndexTarget,
  type InvolveStorageIndexContractHarness,
  type SeedRow,
  type StoredIndex,
} from './involve-storage-index.port.contract';
import { Deeplink, DeeplinkSchema } from './schemas/deeplink.schema';

/**
 * #6465 Part 3: the storage-index port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The broken port runs on a second database whose collections are views: the
 * server refuses an index command on a view, so the adapter meets a real store
 * refusal and not a stub. The one fault a view cannot give is a removal that
 * fails for a reason other than "not found" after the new index was created.
 * The test replica set has no fail points, so `refuseDropOf` rejects that one
 * call on the collection object the adapter reaches through the connection.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const TARGETS: readonly IndexTarget[] = [
  'offers',
  'deeplinks',
  'gogosense_activation_events',
  'affiliate_mint_reservations',
];
const RESERVATIONS: IndexTarget = 'affiliate_mint_reservations';

describeLocalMongo(
  'MongoInvolveStorageIndexAdapter on a real MongoDB (#6465 Part 3)',
  () => {
    jest.setTimeout(120_000);
    // A database name holds at most 63 characters; `_failing` is added below.
    const database = `involve_index_6465_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let adapter: MongoInvolveStorageIndexAdapter;
    let brokenAdapter: MongoInvolveStorageIndexAdapter;
    type DropIndex = (name: string, ...rest: unknown[]) => Promise<unknown>;
    let dropSpy: jest.SpyInstance | undefined;
    const refused = new Set<string>();

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const failingDb = connection.useDb(`${database}_failing`, {
        useCache: true,
      });
      for (const name of TARGETS) {
        await createFailingView(failingDb, `${name}_base`, name);
      }
      const offers = connection.model(Offer.name, OfferSchema);
      const deeplinks = connection.model(Deeplink.name, DeeplinkSchema);
      expect(offers.collection.name).toBe('offers');
      expect(deeplinks.collection.name).toBe('deeplinks');
      adapter = new MongoInvolveStorageIndexAdapter(offers, deeplinks);
      brokenAdapter = new MongoInvolveStorageIndexAdapter(
        failingDb.model(Offer.name, OfferSchema),
        failingDb.model(Deeplink.name, DeeplinkSchema),
      );
    });

    afterAll(async () => {
      dropSpy?.mockRestore();
      await connection
        ?.useDb(`${database}_failing`, { useCache: true })
        .dropDatabase()
        .catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const collectionOf = (target: IndexTarget) =>
      connection.db!.collection(target);

    function harness(): InvolveStorageIndexContractHarness {
      return {
        port: () => adapter,
        brokenPort: () => brokenAdapter,
        reset: async () => {
          dropSpy?.mockRestore();
          dropSpy = undefined;
          refused.clear();
          for (const target of TARGETS) {
            await collectionOf(target)
              .drop()
              .catch(() => undefined);
          }
        },
        seed: async (target: IndexTarget, rows: readonly SeedRow[]) => {
          if (rows.length === 0) return;
          await collectionOf(target).insertMany(
            rows.map(({ id, ...fields }) => ({
              _id: new Types.ObjectId(id),
              ...fields,
            })),
          );
        },
        snapshot: async (target: IndexTarget) => {
          const docs = await collectionOf(target).find({}).toArray();
          return docs
            .map((doc) => {
              const copy: Record<string, unknown> = {
                ...doc,
                _id: doc._id.toHexString(),
              };
              const ordered: Record<string, unknown> = {};
              for (const key of Object.keys(copy).sort()) {
                ordered[key] = copy[key];
              }
              return JSON.stringify(ordered);
            })
            .sort();
        },
        setIndexes: async (
          target: IndexTarget,
          indexes: readonly StoredIndex[],
        ) => {
          for (const index of indexes) {
            await collectionOf(target).createIndex(
              Object.fromEntries(index.key),
              {
                name: index.name,
                ...(index.unique ? { unique: true } : {}),
                ...(index.partialFilter
                  ? { partialFilterExpression: index.partialFilter }
                  : {}),
                ...(index.expireAfterSeconds === null
                  ? {}
                  : { expireAfterSeconds: index.expireAfterSeconds }),
              },
            );
          }
        },
        indexes: async (target: IndexTarget) => {
          const listed = await collectionOf(target)
            .listIndexes()
            .toArray()
            .catch(() => []);
          return listed
            .filter((index) => index.name !== '_id_')
            .map((index): StoredIndex => ({
              name: index.name as string,
              key: Object.entries(index.key).map(
                ([field, direction]) => [field, Number(direction)] as never,
              ),
              unique: index.unique === true,
              partialFilter:
                (index.partialFilterExpression as
                  Record<string, unknown> | undefined) ?? null,
              expireAfterSeconds:
                (index.expireAfterSeconds as number | undefined) ?? null,
            }))
            .sort((a, b) => (a.name < b.name ? -1 : 1));
        },
        refuseDropOf: (name: string) => {
          refused.add(name);
          if (dropSpy) return;
          const collection = connection.collection(RESERVATIONS) as unknown as {
            dropIndex: DropIndex;
          };
          const original = collection.dropIndex.bind(collection);
          dropSpy = jest
            .spyOn(collection, 'dropIndex')
            .mockImplementation((indexName: string, ...rest: unknown[]) =>
              refused.has(indexName)
                ? Promise.reject(
                    Object.assign(
                      new Error('not authorized to drop an index'),
                      {
                        code: 13,
                        codeName: 'Unauthorized',
                      },
                    ),
                  )
                : original(indexName, ...rest),
            );
        },
      };
    }

    describeInvolveStorageIndexPortContract('MongoDB', harness);
  },
);
