import { MongoOfferStorageAdapter } from './offer-storage.mongo.adapter';
import {
  describeOfferStoragePortContract,
  type OfferStorageContractHarness,
  type RailSeed,
  type SentUpdate,
  type StorageCollection,
  type StoredIndex,
} from './offer-storage.port.contract';

/**
 * The offer-storage port contract on an in-memory fake (#6463 Part 7). CI
 * runs this file. `offer-storage.port.contract.mongo.spec.ts` runs the same
 * suite on a real MongoDB and skips in CI.
 *
 * The real adapter runs over three collections. `updateMany` applies
 * `{ market: null }` the way MongoDB does (null or missing) and records the
 * filter it was given, so dropping a branch of the `$or` fails the named
 * filter test even when the rows would still match. `indexes` lists `_id_`
 * plus the indexes the test seeded, in that order. `createIndex` with the
 * same name and a different key throws and leaves the old index. There is
 * no `dropIndexes`.
 */

const DB_NAME = 'offer-storage-fake';

type Doc = Record<string, unknown>;
type IndexRow = {
  name: string;
  key: Record<string, number>;
  unique?: boolean;
  sparse?: boolean;
};

const STORE_DOWN = 'database unavailable';

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function matches(doc: Doc, filter: unknown): boolean {
  if (!isObject(filter)) return false;
  const or = filter.$or;
  const rest = { ...filter };
  delete rest.$or;
  if (Array.isArray(or) && !or.some((branch) => matches(doc, branch))) {
    return false;
  }
  return Object.entries(rest).every(([key, expected]) =>
    matchesValue(doc, key, expected),
  );
}

function matchesValue(doc: Doc, key: string, expected: unknown): boolean {
  const has = Object.prototype.hasOwnProperty.call(doc, key);
  if (
    isObject(expected) &&
    Object.keys(expected).length === 1 &&
    Object.prototype.hasOwnProperty.call(expected, '$exists')
  ) {
    return expected.$exists === true ? has : !has;
  }
  if (expected === null) return !has || doc[key] === null;
  return has && doc[key] === expected;
}

function sameIndex(
  index: IndexRow,
  key: Record<string, number>,
  options: {
    name?: string;
    unique?: boolean;
    sparse?: boolean;
  },
): boolean {
  return (
    index.name === options.name &&
    JSON.stringify(index.key) === JSON.stringify(key) &&
    (index.unique === true) === (options.unique === true) &&
    (index.sparse === true) === (options.sparse === true)
  );
}

class MemoryCollection {
  readonly docs: Doc[] = [];
  readonly userIndexes: IndexRow[] = [];
  readonly updates: SentUpdate[] = [];

  updateMany(
    filter: unknown,
    update: unknown,
  ): Promise<{ modifiedCount: number }> {
    this.updates.push({
      filter: JSON.parse(JSON.stringify(filter)) as unknown,
      update: JSON.parse(JSON.stringify(update)) as unknown,
    });
    const set = isObject(update) ? update.$set : undefined;
    if (!isObject(set)) {
      return Promise.reject(new Error('unsupported update'));
    }
    let modified = 0;
    for (const doc of this.docs) {
      if (!matches(doc, filter)) continue;
      for (const [key, value] of Object.entries(set)) doc[key] = value;
      modified += 1;
    }
    return Promise.resolve({ modifiedCount: modified });
  }

  indexes(): Promise<IndexRow[]> {
    return Promise.resolve([
      { name: '_id_', key: { _id: 1 }, unique: true },
      ...this.userIndexes.map((index) => ({ ...index, key: { ...index.key } })),
    ]);
  }

  dropIndex(name: string): Promise<string> {
    const at = this.userIndexes.findIndex((index) => index.name === name);
    if (at < 0) return Promise.reject(new Error(`index not found: ${name}`));
    this.userIndexes.splice(at, 1);
    return Promise.resolve('ok');
  }

  createIndex(
    key: Record<string, number>,
    options: { name?: string; unique?: boolean; sparse?: boolean },
  ): Promise<string> {
    const name = options.name ?? JSON.stringify(key);
    const existing = this.userIndexes.find((index) => index.name === name);
    if (existing) {
      if (!sameIndex(existing, key, options)) {
        return Promise.reject(
          new Error(
            `An existing index has the same name as the requested index. name: "${name}"`,
          ),
        );
      }
      return Promise.resolve(name);
    }
    this.userIndexes.push({
      name,
      key: { ...key },
      ...(options.unique === true ? { unique: true } : {}),
      ...(options.sparse === true ? { sparse: true } : {}),
    });
    return Promise.resolve(name);
  }
}

function brokenCollection(): MemoryCollection {
  const fail = (): Promise<never> => Promise.reject(new Error(STORE_DOWN));
  const collection = new MemoryCollection();
  collection.updateMany = fail as MemoryCollection['updateMany'];
  collection.indexes = fail as MemoryCollection['indexes'];
  collection.dropIndex = fail as MemoryCollection['dropIndex'];
  collection.createIndex = fail as MemoryCollection['createIndex'];
  return collection;
}

function model(collection: MemoryCollection): {
  collection: MemoryCollection;
  db: { name: string };
} {
  return { collection, db: { name: DB_NAME } };
}

function canonical(doc: Doc): string {
  const copy: Doc = {};
  for (const key of Object.keys(doc).sort()) copy[key] = doc[key];
  return JSON.stringify(copy);
}

function toStored(index: IndexRow): StoredIndex {
  return {
    name: index.name,
    key: { ...index.key },
    unique: index.unique === true,
    sparse: index.sparse === true,
  };
}

function harness(): OfferStorageContractHarness {
  const rails = new MemoryCollection();
  const banners = new MemoryCollection();
  const offers = new MemoryCollection();
  const collections: Record<StorageCollection, MemoryCollection> = {
    landingrailconfigs: rails,
    specific_page_banners: banners,
    offers,
  };
  const port = new MongoOfferStorageAdapter(
    model(rails) as never,
    model(banners) as never,
    model(offers) as never,
  );
  const broken = new MongoOfferStorageAdapter(
    model(brokenCollection()) as never,
    model(brokenCollection()) as never,
    model(brokenCollection()) as never,
  );
  return {
    port: () => port,
    brokenPort: () => broken,
    dbName: () => DB_NAME,
    reset: async () => {
      rails.docs.length = 0;
      rails.userIndexes.length = 0;
      rails.updates.length = 0;
      banners.userIndexes.length = 0;
      offers.userIndexes.length = 0;
    },
    seedLandingRails: async (rows: readonly RailSeed[]) => {
      rails.docs.length = 0;
      for (const row of rows) {
        const doc: Doc = { _id: row.id, railId: row.railId };
        if ('market' in row) doc.market = row.market;
        rails.docs.push(doc);
      }
    },
    landingRailSnapshots: async () => rails.docs.map(canonical).sort(),
    landingRails: async () =>
      rails.docs
        .map((doc) => ({
          id: String(doc._id),
          railId: String(doc.railId),
          ...('market' in doc ? { market: doc.market as string | null } : {}),
        }))
        .sort((a, b) => (a.id < b.id ? -1 : 1)),
    setIndexes: async (collection, indexes) => {
      const target = collections[collection];
      target.userIndexes.length = 0;
      for (const index of indexes) {
        target.userIndexes.push({
          name: index.name,
          key: { ...index.key },
          ...(index.unique ? { unique: true } : {}),
          ...(index.sparse ? { sparse: true } : {}),
        });
      }
    },
    indexes: async (collection) =>
      collections[collection].userIndexes
        .map(toStored)
        .sort((a, b) => (a.name < b.name ? -1 : 1)),
    landingRailUpdates: () => rails.updates.map((update) => ({ ...update })),
  };
}

describeOfferStoragePortContract('in-memory fake', harness);
