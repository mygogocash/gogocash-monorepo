import { Types } from 'mongoose';

import { GOTOTRACK_ACTIVATION_EVENT_COLLECTION } from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { MongoInvolveClickWriteAdapter } from './involve-click-write.mongo.adapter';
import {
  describeInvolveClickWritePortContract,
  type InvolveClickWriteContractHarness,
  type SeedRow,
  type StoredRow,
} from './involve-click-write.port.contract';

/**
 * The click write port contract on an in-memory fake (#6465 Part 6). CI runs
 * this file. `involve-click-write.port.contract.mongo.spec.ts` runs the same
 * suite on a real MongoDB and skips in CI.
 *
 * The real adapter runs over three models. Each does what MongoDB does with
 * the calls the adapter sends, and refuses every other call, option and
 * operator, so a changed call fails a named contract test here and not only
 * on a real store:
 *
 * - `User.findOne` takes a filter alone and is awaited as it is: the first
 *   member that matches, as a document, or `null`.
 * - `Deeplink.create` takes one link and stores it in the order a Mongoose
 *   document holds its fields (the schema's paths, then `_id`, the two
 *   timestamps and `__v`). It refuses a second link of one network, member,
 *   offer, merchant and destination with MongoDB's own duplicate-key code,
 *   as the partial unique destination index does: a row with no destination
 *   hash is outside it.
 * - `Deeplink.updateOne` takes a `$push` of a tap time, and with `upsert:
 *   true` a `$setOnInsert`. It changes the first row that matches. With
 *   `upsert` and no match it inserts one row: the filter's fields, the
 *   `$setOnInsert` fields and the tap time.
 * - `Deeplink.findOneAndUpdate` takes a `$push` and `returnDocument`, and
 *   answers the row after the update (or before it, as asked) as a document.
 * - `Deeplink.db.collection(...).insertOne` stores a receipt as given, as the
 *   driver does, and refuses an `_id` that is stored already.
 * - `Offer.findOneAndUpdate` takes an `$inc` and a `$set`, `returnDocument`
 *   and a projection, and `lean` answers the projected row. Awaited without
 *   `lean` it answers a document, whose fields are not properties.
 * - `Offer.updateOne` takes a `$set` and answers how many rows matched.
 *
 * Values are compared within one type, as MongoDB compares them: an id
 * matches only an equal id, never its hex text. The one cast is Mongoose's
 * own on a filter's `_id` given as text, because the legacy tap hands the
 * row's id over as the text the read port gave. A write changes `updatedAt`,
 * as the schemas' timestamps do. Each call reads and writes in one step, so
 * two calls sent at once land one after the other, each on what the other
 * left.
 */

type Doc = Record<string, unknown>;

const STORE_DOWN = 'database unavailable';

const refuse = (what: string): never => {
  throw new Error(`the fake store refuses ${what}`);
};

const isObject = (value: unknown): value is Doc =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  !(value instanceof Date) &&
  !(value instanceof Types.ObjectId);

/**
 * A copy that shares nothing with the original and keeps every type: an id
 * stays an id and a date a date (`structuredClone` would make an id a plain
 * object).
 */
function copy<T>(value: T): T {
  if (value instanceof Types.ObjectId) {
    return new Types.ObjectId(value.toHexString()) as T;
  }
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (Array.isArray(value)) return value.map((item) => copy(item)) as T;
  if (isObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, copy(item)]),
    ) as T;
  }
  return value;
}

/** Refuses a key the adapter never sends. */
function onlyKeys(value: Doc, allowed: readonly string[], what: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) refuse(`${key} in ${what}`);
  }
}

/** MongoDB's own refusal of a duplicate key. */
function duplicateKey(what: string): Error {
  return Object.assign(new Error(`E11000 duplicate key error: ${what}`), {
    code: 11000,
  });
}

/** A filter with its `_id` cast as Mongoose casts it: 24 hex digits or a refusal. */
function withCastId(filter: Doc): Doc {
  if (typeof filter._id !== 'string') return filter;
  if (!/^[0-9a-f]{24}$/i.test(filter._id)) {
    throw new Error(`Cast to ObjectId failed for value "${filter._id}"`);
  }
  return { ...filter, _id: new Types.ObjectId(filter._id) };
}

/**
 * The update operators the adapter sends, with MongoDB's meaning. `$push`
 * appends one value and makes the list when the row has none; `$inc` counts
 * from zero on a row that has no count; `$setOnInsert` applies to an
 * inserted row only.
 */
function applyUpdate(
  doc: Doc,
  update: Doc,
  allowed: readonly string[],
  inserting: boolean,
): void {
  onlyKeys(update, allowed, 'an update');
  for (const [operator, fields] of Object.entries(update)) {
    if (!isObject(fields)) return refuse(`${operator} with no fields`);
    for (const [field, value] of Object.entries(fields)) {
      if (operator === '$set') {
        doc[field] = value;
      } else if (operator === '$setOnInsert') {
        if (inserting) doc[field] = value;
      } else if (operator === '$push') {
        const list = doc[field] === undefined ? [] : doc[field];
        if (!Array.isArray(list)) return refuse(`$push onto ${field}`);
        doc[field] = [...list, value];
      } else if (operator === '$inc') {
        const held = doc[field] === undefined ? 0 : doc[field];
        if (typeof held !== 'number' || typeof value !== 'number') {
          return refuse(`$inc of ${field}`);
        }
        doc[field] = held + value;
      } else {
        return refuse(`the operator ${operator}`);
      }
    }
  }
}

type FakeStore = {
  users: Doc[];
  offers: Doc[];
  deeplinks: Doc[];
  receipts: Doc[];
};

/** The order a Mongoose link document holds the schema's paths in. */
const LINK_PATHS = [
  'offer_id',
  'merchant_id',
  'user_id',
  'deeplink',
  'click_date',
  'source',
  'destination_url',
  'destination_hash',
];

/** The defaults the link schema gives a path a stored row lacks. */
const LINK_DEFAULTS: Readonly<Doc> = { source: 'involve', click_date: [] };

/**
 * A row read as a document. Its fields are not properties: `toObject()`
 * hands them out, the schema's defaults first where the row lacks them, then
 * every stored field, as a hydrated read's `toObject()` does.
 */
class FakeDocument {
  readonly #stored: Doc;
  readonly #defaults: Readonly<Doc>;

  constructor(stored: Doc, defaults: Readonly<Doc> = {}) {
    this.#stored = copy(stored);
    this.#defaults = defaults;
  }

  /** A document shows its id, as a hydrated read does. */
  get _id(): unknown {
    return this.#stored._id;
  }

  toObject(): Doc {
    const defaults = Object.fromEntries(
      Object.entries(this.#defaults)
        .filter(([key]) => !(key in this.#stored))
        .map(([key, value]) => [key, copy(value)]),
    );
    return { ...defaults, ...copy(this.#stored) };
  }
}

/**
 * A model call awaited as it is. Like a Mongoose query, it asks the store
 * only when it is awaited, so a chained call the adapter never sends fails
 * on its own and leaves no refused call unhandled.
 */
class Awaited<T> implements PromiseLike<T> {
  constructor(
    private readonly run: () => Promise<T>,
    private readonly what: string,
  ) {}

  then<A = T, B = never>(
    onFulfilled?: ((value: T) => A | PromiseLike<A>) | null,
    onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return this.run().then(onFulfilled, onRejected);
  }

  /** A query can be caught without being awaited first, as Mongoose's can. */
  catch<B = never>(
    onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<T | B> {
    return this.run().catch(onRejected);
  }

  lean(): never {
    return refuse(`a lean ${this.what}`);
  }

  exec(): never {
    return refuse(`exec on ${this.what}`);
  }

  select(): never {
    return refuse(`a select on ${this.what}`);
  }
}

/** Two links of one identity that the partial unique index holds apart. */
function sameDestination(a: Doc, b: Doc): boolean {
  return (
    typeof a.destination_hash === 'string' &&
    typeof a.source === 'string' &&
    a.destination_hash === b.destination_hash &&
    a.source === b.source &&
    a.user_id instanceof Types.ObjectId &&
    b.user_id instanceof Types.ObjectId &&
    a.user_id.equals(b.user_id) &&
    a.offer_id === b.offer_id &&
    a.merchant_id === b.merchant_id
  );
}

/** `'a b'` as the fields an inclusion projection keeps, with `_id`. */
function projected(doc: Doc, projection: string): Doc {
  const keep = new Set(['_id', ...projection.split(' ')]);
  return Object.fromEntries(
    Object.entries(copy(doc)).filter(([key]) => keep.has(key)),
  );
}

/** What `returnDocument` asks for, or a refusal. */
function wantsAfter(options: Doc): boolean {
  if (options.returnDocument === 'after') return true;
  if (options.returnDocument === 'before') return false;
  return refuse('a findOneAndUpdate that does not say which row it returns');
}

/** The models of one store: the rows of a fake database, or one that is down. */
function models(store: FakeStore, down: boolean) {
  /** One step: nothing else runs between its read and its write. */
  const answer = <T>(step: () => T): Promise<T> =>
    down ? Promise.reject(new Error(STORE_DOWN)) : Promise.resolve().then(step);

  const user = {
    findOne(...args: unknown[]) {
      if (args.length !== 1 || !isObject(args[0])) {
        return refuse('a member read with a projection or no filter');
      }
      const filter = args[0];
      return new Awaited(
        () =>
          answer(() => {
            const hit = store.users.find((doc) =>
              mongoFilterMatches(doc, filter),
            );
            return hit ? new FakeDocument(hit) : null;
          }),
        'read of the members',
      );
    },
  };

  const deeplink = {
    create(...args: unknown[]) {
      if (args.length !== 1 || !isObject(args[0])) {
        return refuse('a create of anything but one link');
      }
      const given = args[0];
      onlyKeys(given, LINK_PATHS, 'a new link');
      return answer(() => {
        const now = new Date();
        const row: Doc = {};
        for (const path of LINK_PATHS) {
          if (path in given) row[path] = copy(given[path]);
          else if (path in LINK_DEFAULTS) {
            row[path] = copy(LINK_DEFAULTS[path]);
          }
        }
        if (store.deeplinks.some((held) => sameDestination(held, row))) {
          throw duplicateKey('affiliate_destination_identity_unique_v1');
        }
        Object.assign(row, {
          _id: new Types.ObjectId(),
          createdAt: now,
          updatedAt: now,
          __v: 0,
        });
        store.deeplinks.push(row);
        return new FakeDocument(row, LINK_DEFAULTS);
      });
    },

    updateOne(...args: unknown[]) {
      const [filter, update, options] = args;
      if (args.length > 3 || !isObject(filter) || !isObject(update)) {
        return refuse('this updateOne on the links');
      }
      if (options !== undefined) {
        if (!isObject(options)) return refuse('these options on the links');
        onlyKeys(options, ['upsert'], 'the options of a link update');
      }
      const upsert = isObject(options) && options.upsert === true;
      return answer(() => {
        const cast = withCastId(filter);
        const hit = store.deeplinks.find((doc) =>
          mongoFilterMatches(doc, cast),
        );
        // `$set` is not what the adapter sends: it is applied all the same,
        // so a write that used it fails the contract and not this fake.
        const operators = upsert
          ? ['$push', '$set', '$setOnInsert']
          : ['$push', '$set'];
        const now = new Date();
        if (hit) {
          applyUpdate(hit, update, operators, false);
          hit.updatedAt = now;
          return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
        }
        if (!upsert) {
          return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
        }
        // An upsert inserts the filter's own fields, then the update's.
        const row: Doc = {};
        for (const [field, value] of Object.entries(cast)) {
          if (isObject(value)) return refuse(`an upsert on ${field}`);
          row[field] = value;
        }
        applyUpdate(row, update, operators, true);
        if (store.deeplinks.some((held) => sameDestination(held, row))) {
          throw duplicateKey('affiliate_destination_identity_unique_v1');
        }
        Object.assign(row, {
          _id: new Types.ObjectId(),
          createdAt: now,
          updatedAt: now,
          __v: 0,
        });
        store.deeplinks.push(row);
        return {
          acknowledged: true,
          matchedCount: 0,
          modifiedCount: 0,
          upsertedCount: 1,
        };
      });
    },

    findOneAndUpdate(...args: unknown[]) {
      const [filter, update, options] = args;
      if (
        args.length !== 3 ||
        !isObject(filter) ||
        !isObject(update) ||
        !isObject(options)
      ) {
        return refuse('this findOneAndUpdate on the links');
      }
      onlyKeys(options, ['returnDocument'], 'the options of a link touch');
      const after = wantsAfter(options);
      return new Awaited(
        () =>
          answer(() => {
            const hit = store.deeplinks.find((doc) =>
              mongoFilterMatches(doc, withCastId(filter)),
            );
            if (!hit) return null;
            const before = new FakeDocument(hit, LINK_DEFAULTS);
            applyUpdate(hit, update, ['$push', '$set'], false);
            hit.updatedAt = new Date();
            return after ? new FakeDocument(hit, LINK_DEFAULTS) : before;
          }),
        'touch of the links',
      );
    },

    db: {
      collection(name: unknown) {
        if (name !== GOTOTRACK_ACTIVATION_EVENT_COLLECTION) {
          return refuse(`the collection ${String(name)}`);
        }
        return {
          insertOne(...args: unknown[]) {
            if (args.length !== 1 || !isObject(args[0])) {
              return refuse('an insert of anything but one receipt');
            }
            const given = args[0];
            return answer(() => {
              const taken = store.receipts.some(
                (held) =>
                  held._id instanceof Types.ObjectId &&
                  given._id instanceof Types.ObjectId &&
                  held._id.equals(given._id),
              );
              if (taken) throw duplicateKey('_id');
              store.receipts.push(copy(given));
              return { acknowledged: true, insertedId: given._id };
            });
          },
        };
      },
    },
  };

  const offer = {
    findOneAndUpdate(...args: unknown[]) {
      const [filter, update, options] = args;
      if (
        args.length !== 3 ||
        !isObject(filter) ||
        !isObject(update) ||
        !isObject(options)
      ) {
        return refuse('this findOneAndUpdate on the offers');
      }
      onlyKeys(
        options,
        ['returnDocument', 'projection'],
        'the options of a failure count',
      );
      const after = wantsAfter(options);
      const projection = options.projection;
      if (typeof projection !== 'string') {
        return refuse('a failure count with no projection');
      }
      const run = () =>
        answer(() => {
          const hit = store.offers.find((doc) =>
            mongoFilterMatches(doc, filter),
          );
          if (!hit) return null;
          const before = projected(hit, projection);
          applyUpdate(hit, update, ['$inc', '$set'], false);
          hit.updatedAt = new Date();
          return after ? projected(hit, projection) : before;
        });
      return {
        lean: run,
        // Without `lean` a read answers a document, not the plain row.
        then: (
          onFulfilled?: ((value: unknown) => unknown) | null,
          onRejected?: ((reason: unknown) => unknown) | null,
        ) =>
          run()
            .then((row) => (row ? new FakeDocument(row) : null))
            .then(onFulfilled, onRejected),
      };
    },

    updateOne(...args: unknown[]) {
      const [filter, update] = args;
      if (args.length !== 2 || !isObject(filter) || !isObject(update)) {
        return refuse('this updateOne on the offers');
      }
      return answer(() => {
        const hit = store.offers.find((doc) => mongoFilterMatches(doc, filter));
        if (!hit) {
          return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
        }
        applyUpdate(hit, update, ['$set'], false);
        hit.updatedAt = new Date();
        return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
      });
    },
  };

  return { user, deeplink, offer };
}

function adapterOver(store: FakeStore, down: boolean) {
  const fake = models(store, down);
  return new MongoInvolveClickWriteAdapter(
    fake.offer as never,
    fake.deeplink as never,
    fake.user as never,
  );
}

/**
 * Every row as a store hands it out: in `_id` order, each id as hex, and no
 * `__v`. A store keeps an id as the id type, so a row whose `_id`, or a link
 * whose member, is held as text is a failure here: on a real store the
 * schema would have cast it, and the contract could not tell.
 */
function rowsOf(
  rows: readonly Doc[],
  idFields: readonly string[],
): StoredRow[] {
  return rows
    .map((held) => {
      for (const field of ['_id', ...idFields]) {
        if (!(held[field] instanceof Types.ObjectId)) {
          throw new Error(
            `the fake store holds ${field} as something else than an id`,
          );
        }
      }
      return Object.fromEntries(
        Object.entries(copy(held))
          .filter(([key]) => key !== '__v')
          .map(([key, value]) => [
            key,
            held[key] instanceof Types.ObjectId
              ? (held[key] as Types.ObjectId).toHexString()
              : value,
          ]),
      ) as StoredRow;
    })
    .sort((a, b) => (a._id < b._id ? -1 : a._id > b._id ? 1 : 0));
}

function fakeHarness(): InvolveClickWriteContractHarness {
  const store: FakeStore = {
    users: [],
    offers: [],
    deeplinks: [],
    receipts: [],
  };
  /** `id` becomes `_id`, as the id type. */
  const stored = ({ id, ...fields }: SeedRow): Doc => ({
    _id: new Types.ObjectId(id),
    ...fields,
  });
  return {
    port: () => adapterOver(store, false),
    brokenPort: () => adapterOver(store, true),
    reset: async () => {
      store.users.length = 0;
      store.offers.length = 0;
      store.deeplinks.length = 0;
      store.receipts.length = 0;
    },
    seedUsers: async (rows) => {
      store.users.push(...rows.map(stored));
    },
    seedOffers: async (rows) => {
      store.offers.push(...rows.map(stored));
    },
    // A store keeps a link's member as the id type.
    seedDeeplinks: async (rows) => {
      store.deeplinks.push(
        ...rows.map((entry) => {
          const doc = stored(entry);
          return typeof doc.user_id === 'string'
            ? { ...doc, user_id: new Types.ObjectId(doc.user_id) }
            : doc;
        }),
      );
    },
    storedOffers: async () => rowsOf(store.offers, []),
    storedDeeplinks: async () => rowsOf(store.deeplinks, ['user_id']),
    storedReceipts: async () => rowsOf(store.receipts, []),
  };
}

describeInvolveClickWritePortContract('in-memory fake', fakeHarness);
