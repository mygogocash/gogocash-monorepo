import { MongoInvolveStorageIndexAdapter } from './involve-storage-index.mongo.adapter';
import {
  describeInvolveStorageIndexPortContract,
  type IndexTarget,
  type InvolveStorageIndexContractHarness,
  type SeedRow,
  type StoredIndex,
} from './involve-storage-index.port.contract';

/**
 * The storage-index port contract on an in-memory fake (#6465 Part 3). CI
 * runs this file. `involve-storage-index.port.contract.mongo.spec.ts` runs the
 * same suite on a real MongoDB and skips in CI.
 *
 * The real adapter runs over four collections. What each does the way
 * MongoDB does it, because a contract test reads it:
 *
 * - `createIndex` with the name of an index that exists and another
 *   definition (the key, its order, uniqueness, the partial limit or the TTL)
 *   is refused and leaves the old index. The same definition is a no-op.
 * - A unique index is refused when two rows inside its partial limit hold the
 *   same key; a field a row lacks counts as null, as it does in a real
 *   unique index.
 * - A partial limit tests equality and `$type` (`string`, `number`); a field
 *   that is absent or null is neither.
 * - `indexes` and `dropIndex` on a collection nothing has created yet fail with
 *   `NamespaceNotFound`, as a real server does; a seeded row or a created
 *   index makes the collection exist.
 * - `dropIndex` of a name that is not there fails with `IndexNotFound`, the
 *   error the adapter treats as "already gone"; a name the test refused fails
 *   with another error. A real MongoDB 8.3.7 answers `ok: 1` to that drop
 *   instead (probed on 18 Nov 2026), so only this fake reaches the adapter's
 *   `IndexNotFound` branch, which guards older servers. The contract passes
 *   with either answer.
 * - `aggregate` runs the four stages the duplicate check sends: `$match`,
 *   `$group` (an object `_id` of field paths and a `$sum: 1`), a second
 *   `$match` on the sum, and `$limit`. A field a row lacks is left out of the
 *   group key, as in a real `$group`; any other stage is refused.
 */

type Doc = Record<string, unknown>;

const STORE_DOWN = 'database unavailable';

function isObject(value: unknown): value is Doc {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasType(value: unknown, type: unknown): boolean {
  if (type === 'string') return typeof value === 'string';
  if (type === 'number') return typeof value === 'number';
  throw new Error(`unsupported $type ${String(type)}`);
}

function matches(doc: Doc, filter: unknown): boolean {
  if (!isObject(filter)) throw new Error('unsupported filter');
  return Object.entries(filter).every(([field, expected]) => {
    const value = doc[field];
    if (isObject(expected)) {
      return Object.entries(expected).every(([operator, operand]) => {
        if (operator === '$type') return hasType(value, operand);
        if (operator === '$gt') {
          return typeof value === 'number' && value > (operand as number);
        }
        throw new Error(`unsupported operator ${operator}`);
      });
    }
    return value === expected;
  });
}

function toStored(
  key: Record<string, 1 | -1>,
  options: {
    name: string;
    unique?: boolean;
    partialFilterExpression?: Doc;
    expireAfterSeconds?: number;
  },
): StoredIndex {
  return {
    name: options.name,
    key: Object.entries(key) as StoredIndex['key'] as never,
    unique: options.unique === true,
    partialFilter: options.partialFilterExpression ?? null,
    expireAfterSeconds: options.expireAfterSeconds ?? null,
  };
}

function sameDefinition(a: StoredIndex, b: StoredIndex): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function groupRows(rows: Doc[], spec: unknown): Doc[] {
  if (!isObject(spec) || !isObject(spec._id)) {
    throw new Error('unsupported $group');
  }
  const idSpec = spec._id;
  const groups = new Map<string, { _id: Doc; count: number }>();
  for (const doc of rows) {
    const id: Doc = {};
    for (const [outField, path] of Object.entries(idSpec)) {
      if (typeof path !== 'string' || !path.startsWith('$')) {
        throw new Error('unsupported $group key');
      }
      const value = doc[path.slice(1)];
      if (value !== undefined) id[outField] = value;
    }
    const key = JSON.stringify(id);
    const held = groups.get(key);
    if (held) held.count += 1;
    else groups.set(key, { _id: id, count: 1 });
  }
  return [...groups.values()];
}

const noNamespace = (): Promise<never> =>
  Promise.reject(
    Object.assign(new Error('ns does not exist'), {
      code: 26,
      codeName: 'NamespaceNotFound',
    }),
  );

class MemoryCollection {
  readonly docs: Doc[] = [];
  readonly userIndexes: StoredIndex[] = [];
  readonly refusedDrops = new Set<string>();
  /** False until a row is stored or an index is created, as in a real store. */
  created = false;

  createIndex(
    key: Record<string, 1 | -1>,
    options: {
      name: string;
      unique?: boolean;
      partialFilterExpression?: Doc;
      expireAfterSeconds?: number;
    },
  ): Promise<string> {
    const wanted = toStored(key, options);
    const existing = this.userIndexes.find(
      (index) => index.name === wanted.name,
    );
    if (existing) {
      return sameDefinition(existing, wanted)
        ? Promise.resolve(wanted.name)
        : Promise.reject(
            Object.assign(
              new Error(
                'An existing index has the same name as the requested index',
              ),
              { code: 85, codeName: 'IndexOptionsConflict' },
            ),
          );
    }
    if (wanted.unique) {
      const seen = new Set<string>();
      for (const doc of this.docs) {
        if (wanted.partialFilter && !matches(doc, wanted.partialFilter))
          continue;
        const tuple = JSON.stringify(
          wanted.key.map(([field]) => doc[field] ?? null),
        );
        if (seen.has(tuple)) {
          return Promise.reject(
            Object.assign(new Error('E11000 duplicate key error'), {
              code: 11000,
              codeName: 'DuplicateKey',
            }),
          );
        }
        seen.add(tuple);
      }
    }
    this.userIndexes.push(wanted);
    this.created = true;
    return Promise.resolve(wanted.name);
  }

  indexes(): Promise<Doc[]> {
    if (!this.created) return noNamespace();
    return Promise.resolve([
      { v: 2, name: '_id_', key: { _id: 1 } },
      ...this.userIndexes.map((index) => ({
        v: 2,
        name: index.name,
        key: Object.fromEntries(index.key),
        ...(index.unique ? { unique: true } : {}),
        ...(index.partialFilter
          ? { partialFilterExpression: index.partialFilter }
          : {}),
        ...(index.expireAfterSeconds === null
          ? {}
          : { expireAfterSeconds: index.expireAfterSeconds }),
      })),
    ]);
  }

  dropIndex(name: string): Promise<unknown> {
    if (!this.created) return noNamespace();
    if (this.refusedDrops.has(name)) {
      return Promise.reject(
        Object.assign(new Error('not authorized to drop an index'), {
          code: 13,
          codeName: 'Unauthorized',
        }),
      );
    }
    const at = this.userIndexes.findIndex((index) => index.name === name);
    if (at < 0) {
      return Promise.reject(
        Object.assign(new Error(`index not found with name [${name}]`), {
          code: 27,
          codeName: 'IndexNotFound',
        }),
      );
    }
    this.userIndexes.splice(at, 1);
    return Promise.resolve({ ok: 1 });
  }

  aggregate(pipeline: Doc[]): Promise<Doc[]> {
    let rows: Doc[] = this.docs.map((doc) => ({ ...doc }));
    for (const stage of pipeline) {
      const [name] = Object.keys(stage);
      if (name === '$match') {
        rows = rows.filter((doc) => matches(doc, stage.$match));
      } else if (name === '$group') {
        rows = groupRows(rows, stage.$group);
      } else if (name === '$limit') {
        rows = rows.slice(0, stage.$limit as number);
      } else {
        return Promise.reject(new Error(`unsupported stage ${name}`));
      }
    }
    return Promise.resolve(rows);
  }
}

function brokenCollection(): MemoryCollection {
  const fail = (): Promise<never> => Promise.reject(new Error(STORE_DOWN));
  const collection = new MemoryCollection();
  collection.createIndex = fail as MemoryCollection['createIndex'];
  collection.indexes = fail as MemoryCollection['indexes'];
  collection.dropIndex = fail as MemoryCollection['dropIndex'];
  collection.aggregate = fail as MemoryCollection['aggregate'];
  return collection;
}

/** The real adapter over the four collections, as two stand-in models. */
function adapterOver(stores: Record<IndexTarget, MemoryCollection>) {
  const offers = { collection: stores.offers };
  const deeplinks = {
    collection: stores.deeplinks,
    aggregate: (pipeline: Doc[]) => stores.deeplinks.aggregate(pipeline),
    db: {
      collection: (name: string): MemoryCollection => {
        if (
          name === 'gogosense_activation_events' ||
          name === 'affiliate_mint_reservations'
        ) {
          return stores[name];
        }
        throw new Error(`no such collection ${name}`);
      },
    },
  };
  return new MongoInvolveStorageIndexAdapter(
    offers as never,
    deeplinks as never,
  );
}

function canonical(doc: Doc): string {
  const copy: Doc = {};
  for (const key of Object.keys(doc).sort()) copy[key] = doc[key];
  return JSON.stringify(copy);
}

function harness(): InvolveStorageIndexContractHarness {
  const fresh = (): Record<IndexTarget, MemoryCollection> => ({
    offers: new MemoryCollection(),
    deeplinks: new MemoryCollection(),
    gogosense_activation_events: new MemoryCollection(),
    affiliate_mint_reservations: new MemoryCollection(),
  });
  const stores = fresh();
  const port = adapterOver(stores);
  const broken = adapterOver({
    offers: brokenCollection(),
    deeplinks: brokenCollection(),
    gogosense_activation_events: brokenCollection(),
    affiliate_mint_reservations: brokenCollection(),
  });
  return {
    port: () => port,
    brokenPort: () => broken,
    reset: async () => {
      for (const store of Object.values(stores)) {
        store.docs.length = 0;
        store.userIndexes.length = 0;
        store.refusedDrops.clear();
        store.created = false;
      }
    },
    seed: async (target: IndexTarget, rows: readonly SeedRow[]) => {
      for (const { id, ...fields } of rows) {
        stores[target].docs.push({ _id: id, ...fields });
        stores[target].created = true;
      }
    },
    snapshot: async (target: IndexTarget) =>
      stores[target].docs.map(canonical).sort(),
    setIndexes: async (
      target: IndexTarget,
      indexes: readonly StoredIndex[],
    ) => {
      for (const index of indexes) {
        stores[target].userIndexes.push({
          ...index,
          key: index.key.map(([field, direction]) => [
            field,
            direction,
          ]) as never,
        });
        stores[target].created = true;
      }
    },
    indexes: async (target: IndexTarget) =>
      stores[target].userIndexes
        .map((index) => ({
          ...index,
          key: index.key.map(([field, direction]) => [
            field,
            direction,
          ]) as never,
        }))
        .sort((a, b) => (a.name < b.name ? -1 : 1)),
    refuseDropOf: (name: string) => {
      stores.affiliate_mint_reservations.refusedDrops.add(name);
    },
  };
}

describeInvolveStorageIndexPortContract('in-memory fake', harness);

/**
 * The adapter reads a refused removal's `codeName` and nothing else. A server
 * error always carries one; these refusals do not, and each must still count
 * as a failed removal, never as "already gone".
 */
describe('MongoInvolveStorageIndexAdapter, a refused removal with no code name', () => {
  it.each([
    ['an Error with no codeName', new Error('refused')],
    [
      'an Error whose codeName is not a string',
      Object.assign(new Error('x'), { codeName: 27 }),
    ],
    ['a plain string', 'refused'],
    ['null', null],
  ])('counts %s as a failed removal', async (_case, refusal) => {
    const stores: Record<IndexTarget, MemoryCollection> = {
      offers: new MemoryCollection(),
      deeplinks: new MemoryCollection(),
      gogosense_activation_events: new MemoryCollection(),
      affiliate_mint_reservations: new MemoryCollection(),
    };
    stores.affiliate_mint_reservations.dropIndex = () =>
      Promise.reject(refusal);

    await expect(
      adapterOver(stores).ensureMintReservationRetentionIndex(),
    ).resolves.toEqual({ failedLegacyDrops: 2 });
    expect(
      stores.affiliate_mint_reservations.userIndexes.map((i) => i.name),
    ).toEqual(['affiliate_mint_reservation_safe_expiry_v3']);
  });
});
