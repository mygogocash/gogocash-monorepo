import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * An in-memory stand-in for the `FavoriteOffer` model, for the favorites
 * port's contract on a store CI can run (#6463 Part 11). The real MongoDB
 * specs skip in CI.
 *
 * It answers exactly the calls `MongoOfferFavoriteAdapter` sends: a
 * constructor and `save()`, `findOne`, `deleteOne`, `countDocuments`, and
 * `find` with `skip`, `limit` and `lean`. Any other call or option is a
 * missing method, so an adapter that adds a `sort`, a `select` or a `hint`
 * fails instead of being ignored. Filters run through `mongoFilterMatches`,
 * which reads values as MongoDB does (an ObjectId matches only an equal
 * ObjectId) and throws on an operator it does not know. The collection's
 * index is not unique, so the fake keeps no unique key: a pair stored twice is
 * two rows, as on the server.
 *
 * Rows come out in the order they were stored. `limit(0)` is no limit, as on
 * the server. A `save()` stamps both dates with one `new Date()`, adds `__v: 0`
 * and puts the fields in the order Mongoose does (`offer_id`, `user_id`, `_id`,
 * the stamps, `__v`).
 */

type Row = Record<string, unknown>;

export type FakeFavoriteCall = {
  method: 'save' | 'findOne' | 'deleteOne' | 'countDocuments' | 'find';
  filter?: Row;
  document?: Row;
  skip?: number;
  limit?: number;
  lean?: boolean;
};

type FakeQuery<T> = {
  skip(count: number): FakeQuery<T>;
  limit(count: number): FakeQuery<T>;
  lean(): FakeQuery<T>;
  then(
    onFulfilled?: (value: T) => unknown,
    onRejected?: (reason: unknown) => unknown,
  ): Promise<unknown>;
};

export type FakeFavoriteStore = {
  /** What an adapter holds in place of the `FavoriteOffer` model. */
  model: unknown;
  /** Every call the adapter has sent since the last `clear`. */
  calls: FakeFavoriteCall[];
  clear(): void;
  /** Stores rows outside the model, as they are. */
  insert(rows: readonly Row[]): void;
  rows(): Row[];
};

/** A hydrated document's two methods the adapter reads. */
class FakeFavoriteDocument {
  constructor(protected row: Row) {}

  toObject(): Row {
    return clonePlain(this.row) as Row;
  }
}

export function fakeFavoriteStore(): FakeFavoriteStore {
  const stored: Row[] = [];
  const calls: FakeFavoriteCall[] = [];

  const matching = (filter: Row) =>
    stored.filter((row) => mongoFilterMatches(row, filter));

  function query<T>(call: FakeFavoriteCall, answer: () => T): FakeQuery<T> {
    calls.push(call);
    const run = () => Promise.resolve().then(answer);
    const q: FakeQuery<T> = {
      skip(count) {
        call.skip = count;
        return q;
      },
      limit(count) {
        call.limit = count;
        return q;
      },
      lean() {
        call.lean = true;
        return q;
      },
      then: (onFulfilled, onRejected) => run().then(onFulfilled, onRejected),
    };
    return q;
  }

  class FakeFavoriteModel extends FakeFavoriteDocument {
    constructor(document: Row) {
      super({ ...document });
      this.sent = { ...document };
    }

    private readonly sent: Row;

    async save(): Promise<this> {
      calls.push({ method: 'save', document: { ...this.sent } });
      const now = new Date();
      this.row = {
        offer_id: this.sent.offer_id,
        user_id: this.sent.user_id,
        _id: new Types.ObjectId(),
        createdAt: now,
        updatedAt: now,
        __v: 0,
      };
      stored.push({ ...this.row });
      return this;
    }

    static findOne(filter: Row) {
      return query({ method: 'findOne', filter }, () => {
        const [row] = matching(filter);
        return row ? new FakeFavoriteDocument({ ...row }) : null;
      });
    }

    static deleteOne(filter: Row) {
      calls.push({ method: 'deleteOne', filter });
      return Promise.resolve().then(() => {
        const [row] = matching(filter);
        if (!row) return { acknowledged: true, deletedCount: 0 };
        stored.splice(stored.indexOf(row), 1);
        return { acknowledged: true, deletedCount: 1 };
      });
    }

    static countDocuments(filter: Row) {
      return query(
        { method: 'countDocuments', filter },
        () => matching(filter).length,
      );
    }

    static find(filter: Row) {
      const call: FakeFavoriteCall = { method: 'find', filter };
      return query(call, () => {
        const skipped = matching(filter).slice(call.skip ?? 0);
        const page =
          call.limit && call.limit > 0 ? skipped.slice(0, call.limit) : skipped;
        return page.map((row) => clonePlain(row) as Row);
      });
    }
  }

  return {
    calls,
    model: FakeFavoriteModel,
    clear() {
      stored.length = 0;
      calls.length = 0;
    },
    insert(rows) {
      for (const row of rows) stored.push(clonePlain(row) as Row);
    },
    rows: () => stored.map((row) => clonePlain(row) as Row),
  };
}

/**
 * A `FavoriteOffer` model whose every read and write fails, as a database
 * that is down. Its failure is one error, `BROKEN_FAVORITE_STORE_MESSAGE`, so
 * a contract can tell the store's own failure from any other.
 */
export const BROKEN_FAVORITE_STORE_MESSAGE = 'database unavailable';

export function brokenFavoriteStore(): unknown {
  const failure = () =>
    Promise.reject(new Error(BROKEN_FAVORITE_STORE_MESSAGE));
  const query = {
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => failure().then(onFulfilled, onRejected),
  } as Record<string, unknown>;
  for (const method of ['skip', 'limit', 'lean']) {
    query[method] = () => query;
  }
  class BrokenFavoriteModel {
    save = failure;
    static findOne = () => query;
    static deleteOne = failure;
    static countDocuments = () => query;
    static find = () => query;
  }
  return BrokenFavoriteModel;
}

/** A deep copy of plain data, ObjectIds and dates kept as such. */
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
