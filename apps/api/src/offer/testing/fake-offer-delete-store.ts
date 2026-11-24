import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * In-memory stand-ins for what `MongoOfferDeleteAdapter` and
 * `MongoTransactionAdapter` hold (#6463 Part 17): the eight models the
 * programme delete reads and writes, and a connection whose sessions run
 * transactions. The delete port's contract runs on them in CI; the real
 * MongoDB specs skip there.
 *
 * Each model answers exactly the calls the adapter sends, and a call, an
 * option or an update operator outside that list throws, so an adapter that
 * adds a projection, an upsert or another operator fails instead of being
 * ignored:
 *
 * - `Offer`: `findById` with `session`, `read('primary')` and `lean`, or
 *   awaited as a document; `findOneAndDelete(filter)`;
 *   `deleteOne(filter, { session })`;
 * - `FavoriteOffer`, `SearchBoostRule`: `deleteMany(filter)` and
 *   `deleteMany(filter, { session })`;
 * - `TopBrandConfig`: `updateOne(filter, { $pull })`, with `{ session }` or
 *   without; a `$pull` of a list the row does not store changes nothing;
 * - `Conversion`, `TrackingTap`, `Deeplink`, `MissionOrder`:
 *   `exists(filter).session(session or null).exec()`.
 *
 * Filters are read as MongoDB reads them (`mongoFilterMatches`): an ObjectId
 * matches only an equal ObjectId, text only equal text, a number only an equal
 * number, and null a missing field too. Nothing is cast, except the id
 * `findById` is given, which Mongoose casts: an ObjectId, or 24 hex
 * characters in either case; anything else throws a cast error. Rows keep the
 * order they were stored in, as MongoDB's natural order does.
 *
 * A session's transaction reads a snapshot of the store taken when it starts,
 * with its own writes on it; a read outside it sees only what is committed.
 * Its writes reach the store when it commits, row by row (the rows it deleted,
 * the lists it pulled from), so a row stored outside the run while it was
 * open stays. A transaction that throws leaves the store as it was. Every
 * call is kept in `calls`.
 */

type Row = Record<string, unknown>;

export const BROKEN_OFFER_DELETE_STORE_MESSAGE =
  'the offer delete store is down';

export type FakeOfferDeleteCollection =
  | 'offers'
  | 'favoriteoffers'
  | 'topbrandconfigs'
  | 'searchboostrules'
  | 'conversions'
  | 'tracking_taps'
  | 'deeplinks'
  | 'missionorders';

const COLLECTIONS: readonly FakeOfferDeleteCollection[] = [
  'offers',
  'favoriteoffers',
  'topbrandconfigs',
  'searchboostrules',
  'conversions',
  'tracking_taps',
  'deeplinks',
  'missionorders',
];

export type FakeOfferDeleteCall = {
  collection: FakeOfferDeleteCollection;
  method: string;
  /** The id or the filter the call was given, as given. */
  target: unknown;
  update?: Row;
  options?: Row;
  /** Whether the call carried a session, and whether that session was in a transaction. */
  session: 'none' | 'outside a transaction' | 'in a transaction';
  lean?: boolean;
  read?: string;
};

export type FakeOfferDeleteModels = {
  offerModel: unknown;
  favoriteOfferModel: unknown;
  topBrandConfigModel: unknown;
  searchBoostModel: unknown;
  conversionModel: unknown;
  trackingTapModel: unknown;
  deeplinkModel: unknown;
  missionOrderModel: unknown;
};

export type FakeOfferDeleteStores = FakeOfferDeleteModels & {
  /** What `MongoTransactionAdapter` holds in place of a connection. */
  connection: unknown;
  calls: FakeOfferDeleteCall[];
  clear(): void;
  insert(collection: FakeOfferDeleteCollection, rows: readonly Row[]): void;
  /** The committed rows of a collection, in stored order. */
  stored(collection: FakeOfferDeleteCollection): Row[];
};

const HEX_ID = /^[a-f0-9]{24}$/i;

function clonePlain(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return new Types.ObjectId(value);
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(clonePlain);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, clonePlain(inner)]),
    );
  }
  return value;
}

type Store = Record<FakeOfferDeleteCollection, Row[]>;

function emptyStore(): Store {
  return Object.fromEntries(
    COLLECTIONS.map((name) => [name, [] as Row[]]),
  ) as Store;
}

function cloneStore(store: Store): Store {
  return Object.fromEntries(
    COLLECTIONS.map((name) => [
      name,
      store[name].map((row) => clonePlain(row) as Row),
    ]),
  ) as Store;
}

function castError(value: unknown): Error {
  const error = new Error(
    `Cast to ObjectId failed for value "${String(value)}" (type ${typeof value}) at path "_id" for model "Offer"`,
  );
  error.name = 'CastError';
  return error;
}

/** The id as `findById` casts it. */
function castId(value: unknown): Types.ObjectId {
  if (value instanceof Types.ObjectId) return value;
  if (typeof value === 'string' && HEX_ID.test(value)) {
    return new Types.ObjectId(value.toLowerCase());
  }
  throw castError(value);
}

/** A hydrated document: `toObject()` is the row. */
class FakeDocument {
  constructor(private readonly row: Row) {}

  toObject(): Row {
    return clonePlain(this.row) as Row;
  }
}

type Write = (store: Store) => void;

/** A session; a transaction holds its snapshot and the writes to replay at commit. */
class FakeSession {
  transaction: { view: Store; writes: Write[] } | null = null;

  constructor(private readonly committed: Store) {}

  inTransaction(): boolean {
    return this.transaction !== null;
  }

  async withTransaction(fn: () => Promise<unknown>): Promise<unknown> {
    this.transaction = { view: cloneStore(this.committed), writes: [] };
    try {
      const result = await fn();
      for (const write of this.transaction.writes) write(this.committed);
      return result;
    } finally {
      this.transaction = null;
    }
  }

  async endSession(): Promise<void> {
    this.transaction = null;
  }
}

function only(
  options: Row | undefined,
  allowed: readonly string[],
  what: string,
): void {
  for (const key of Object.keys(options ?? {})) {
    if (!allowed.includes(key)) {
      throw new Error(`the fake ${what} takes no option "${key}"`);
    }
  }
}

function sessionOf(options: Row | undefined): unknown {
  const session = options?.session;
  if (
    session !== undefined &&
    session !== null &&
    !(session instanceof FakeSession)
  ) {
    throw new Error('the fake offer delete store takes only its own sessions');
  }
  return session;
}

function sessionLabel(session: unknown): FakeOfferDeleteCall['session'] {
  if (!(session instanceof FakeSession)) return 'none';
  return session.inTransaction() ? 'in a transaction' : 'outside a transaction';
}

const keyOf = (row: Row) => String(row._id);

export function fakeOfferDeleteStores(): FakeOfferDeleteStores {
  const calls: FakeOfferDeleteCall[] = [];
  const committed = emptyStore();

  /** The rows a call sees: its transaction's when it carries one. */
  const view = (
    collection: FakeOfferDeleteCollection,
    session: unknown,
  ): Row[] =>
    session instanceof FakeSession && session.transaction
      ? session.transaction.view[collection]
      : committed[collection];

  /**
   * Applies `write` to the rows the call sees, and in a transaction keeps it
   * to replay on the store when the transaction commits.
   */
  const apply = (session: unknown, write: Write): void => {
    if (session instanceof FakeSession && session.transaction) {
      write(session.transaction.view);
      session.transaction.writes.push(write);
      return;
    }
    write(committed);
  };

  /** Deletes the rows with these keys, wherever they still are. */
  const deleteKeys =
    (collection: FakeOfferDeleteCollection, keys: readonly string[]): Write =>
    (store) => {
      store[collection] = store[collection].filter(
        (row) => !keys.includes(keyOf(row)),
      );
    };

  const matching = (
    collection: FakeOfferDeleteCollection,
    session: unknown,
    filter: Row,
  ): Row[] =>
    view(collection, session).filter((row) => mongoFilterMatches(row, filter));

  /**
   * `findById(id)`: chainable, then a lean row or a document. As in Mongoose,
   * an id that cannot be cast fails when the query runs, not when it is built.
   */
  class FindByIdQuery {
    private session: unknown = undefined;
    private lean = false;
    private readPreference: string | undefined;

    constructor(private readonly target: unknown) {}

    sessionWith(value: unknown): this {
      if (value !== null && !(value instanceof FakeSession)) {
        throw new Error(
          'the fake offer delete store takes only its own sessions',
        );
      }
      this.session = value;
      return this;
    }

    readFrom(preference: unknown): this {
      if (preference !== 'primary') {
        throw new Error(
          `the fake offer store reads only from the primary, not ${String(preference)}`,
        );
      }
      this.readPreference = preference;
      return this;
    }

    asLean(): this {
      this.lean = true;
      return this;
    }

    run(): Promise<unknown> {
      calls.push({
        collection: 'offers',
        method: 'findById',
        target: this.target,
        session: sessionLabel(this.session),
        lean: this.lean,
        ...(this.readPreference ? { read: this.readPreference } : {}),
      });
      let id: Types.ObjectId;
      try {
        id = castId(this.target);
      } catch (error) {
        return Promise.reject(error);
      }
      const row = view('offers', this.session).find((each) =>
        mongoFilterMatches(each, { _id: id }),
      );
      if (!row) return Promise.resolve(null);
      return Promise.resolve(
        this.lean ? clonePlain(row) : new FakeDocument(row),
      );
    }
  }

  const findByIdChain = (query: FindByIdQuery): Row => {
    const chain: Row = {
      session: (value: unknown) => {
        query.sessionWith(value);
        return chain;
      },
      read: (preference: unknown) => {
        query.readFrom(preference);
        return chain;
      },
      lean: (...args: unknown[]) => {
        if (args.length > 0) {
          throw new Error('the fake offer store takes lean() with no options');
        }
        query.asLean();
        return chain;
      },
      exec: () => query.run(),
      then: (
        onFulfilled?: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) => query.run().then(onFulfilled, onRejected),
    };
    return chain;
  };

  const offerModel = {
    findById: (...args: unknown[]) => {
      if (args.length !== 1) {
        throw new Error('the fake offer store takes findById(id) alone');
      }
      return findByIdChain(new FindByIdQuery(args[0]));
    },
    findOneAndDelete: async (...args: unknown[]) => {
      if (args.length !== 1) {
        throw new Error(
          'the fake offer store takes findOneAndDelete(filter) alone',
        );
      }
      const filter = args[0] as Row;
      calls.push({
        collection: 'offers',
        method: 'findOneAndDelete',
        target: filter,
        session: 'none',
      });
      const [first] = matching('offers', undefined, filter);
      if (!first) return null;
      apply(undefined, deleteKeys('offers', [keyOf(first)]));
      return new FakeDocument(first);
    },
    deleteOne: async (filter: Row, options?: Row) => {
      only(options, ['session'], 'offer deleteOne');
      const session = sessionOf(options);
      calls.push({
        collection: 'offers',
        method: 'deleteOne',
        target: filter,
        options,
        session: sessionLabel(session),
      });
      const [first] = matching('offers', session, filter);
      if (first) apply(session, deleteKeys('offers', [keyOf(first)]));
      return { acknowledged: true, deletedCount: first ? 1 : 0 };
    },
  };

  const deleteManyModel = (collection: FakeOfferDeleteCollection) => ({
    deleteMany: async (...args: unknown[]) => {
      if (args.length < 1 || args.length > 2) {
        throw new Error(
          `the fake ${collection} store takes deleteMany(filter[, options])`,
        );
      }
      const [filter, options] = args as [Row, Row | undefined];
      if (args.length === 2)
        only(options, ['session'], `${collection} deleteMany`);
      const session = sessionOf(options);
      calls.push({
        collection,
        method: 'deleteMany',
        target: filter,
        ...(args.length === 2 ? { options } : {}),
        session: sessionLabel(session),
      });
      const keys = matching(collection, session, filter).map(keyOf);
      apply(session, deleteKeys(collection, keys));
      return { acknowledged: true, deletedCount: keys.length };
    },
  });

  const topBrandConfigModel = {
    updateOne: async (...args: unknown[]) => {
      if (args.length < 2 || args.length > 3) {
        throw new Error(
          'the fake top brand store takes updateOne(filter, update[, options])',
        );
      }
      const [filter, update, options] = args as [Row, Row, Row | undefined];
      if (args.length === 3) only(options, ['session'], 'top brand updateOne');
      const operators = Object.keys(update);
      if (operators.length !== 1 || operators[0] !== '$pull') {
        throw new Error(
          `the fake top brand store takes only $pull, got ${operators}`,
        );
      }
      const session = sessionOf(options);
      calls.push({
        collection: 'topbrandconfigs',
        method: 'updateOne',
        target: filter,
        update,
        ...(args.length === 3 ? { options } : {}),
        session: sessionLabel(session),
      });
      const [first] = matching('topbrandconfigs', session, filter);
      if (!first)
        return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
      const key = keyOf(first);
      const pulls = update.$pull as Record<string, Row>;
      apply(session, (store) => {
        const row = store.topbrandconfigs.find((each) => keyOf(each) === key);
        if (!row) return;
        for (const [list, condition] of Object.entries(pulls)) {
          const value = row[list];
          if (value === undefined) continue;
          if (!Array.isArray(value)) {
            throw new Error(
              `Cannot apply $pull to a non-array value at ${list}`,
            );
          }
          row[list] = value.filter(
            (element) => !mongoFilterMatches(element as Row, condition),
          );
        }
      });
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
    },
  };

  const existsModel = (collection: FakeOfferDeleteCollection) => ({
    exists: (...args: unknown[]) => {
      if (args.length !== 1) {
        throw new Error(
          `the fake ${collection} store takes exists(filter) alone`,
        );
      }
      const filter = args[0] as Row;
      let session: unknown = undefined;
      let sessionSet = false;
      const run = () => {
        if (!sessionSet) {
          throw new Error(
            `the fake ${collection} store reads exists() only after session()`,
          );
        }
        calls.push({
          collection,
          method: 'exists',
          target: filter,
          session: sessionLabel(session),
        });
        const [first] = matching(collection, session, filter);
        return Promise.resolve(first ? { _id: clonePlain(first._id) } : null);
      };
      const query = {
        session: (value: unknown) => {
          if (value !== null && !(value instanceof FakeSession)) {
            throw new Error(
              'the fake offer delete store takes only its own sessions',
            );
          }
          session = value;
          sessionSet = true;
          return query;
        },
        exec: run,
      };
      return query;
    },
  });

  return {
    offerModel,
    favoriteOfferModel: deleteManyModel('favoriteoffers'),
    topBrandConfigModel,
    searchBoostModel: deleteManyModel('searchboostrules'),
    conversionModel: existsModel('conversions'),
    trackingTapModel: existsModel('tracking_taps'),
    deeplinkModel: existsModel('deeplinks'),
    missionOrderModel: existsModel('missionorders'),
    connection: { startSession: async () => new FakeSession(committed) },
    calls,
    clear() {
      for (const name of COLLECTIONS) committed[name] = [];
      calls.length = 0;
    },
    insert(collection, rows) {
      for (const row of rows)
        committed[collection].push(clonePlain(row) as Row);
    },
    stored(collection) {
      return committed[collection].map((row) => clonePlain(row) as Row);
    },
  };
}

/**
 * A query that fails as a store that is down: awaiting it, `exec()`, `then`,
 * `catch` and `finally` act as a promise's do, so an adapter that swallows the
 * failure (`.catch(() => null)`) answers instead of throwing and fails the
 * contract; every other method answers the query again.
 */
function failing(): unknown {
  const rejected = () =>
    Promise.reject(new Error(BROKEN_OFFER_DELETE_STORE_MESSAGE));
  const query: unknown = new Proxy(() => undefined, {
    get: (_target, property) => {
      if (property === 'then') {
        return (
          onFulfilled?: (value: unknown) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) => rejected().then(onFulfilled, onRejected);
      }
      if (property === 'catch') {
        return (onRejected?: (reason: unknown) => unknown) =>
          rejected().catch(onRejected);
      }
      if (property === 'finally') {
        return (onFinally?: () => void) => rejected().finally(onFinally);
      }
      return () => query;
    },
    apply: () => query,
  });
  return query;
}

/** Models whose every call fails as a store that is down. */
export function brokenOfferDeleteStores(): FakeOfferDeleteModels {
  const model = new Proxy(
    {},
    { get: (_target, property) => (property === 'then' ? undefined : failing) },
  );
  return {
    offerModel: model,
    favoriteOfferModel: model,
    topBrandConfigModel: model,
    searchBoostModel: model,
    conversionModel: model,
    trackingTapModel: model,
    deeplinkModel: model,
    missionOrderModel: model,
  };
}
