import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * In-memory stand-ins for the two models `MongoOfferCouponReadAdapter` holds,
 * for the coupon port's contract on a store CI can run (#6463 Part 13). The
 * real MongoDB specs skip in CI.
 *
 * Each model answers exactly the calls the adapter sends, and a call or option
 * outside that list is a missing method, so an adapter that adds a `populate`,
 * a `hint` or a `maxTimeMS` fails instead of being ignored:
 *
 * - `Coupon`: `find` with `select`, `sort`, `skip`, `limit`, `lean` and `exec`,
 *   and `countDocuments`;
 * - `Offer`: `find` with `select`, `lean` and `exec`, and `distinct`.
 *
 * A read that never called `lean()` answers documents, as Mongoose does: an
 * object with `toObject()`, which is not a plain object, so an adapter that
 * hands a document out fails `expectPlainRow`. A coupon document fills in what
 * the coupon schema defaults (`quantity_used`, `disabled`) for a field the
 * projection keeps, ahead of the stored fields as Mongoose does, and keeps a
 * field the schema does not declare. It casts nothing: a stored id is read as
 * it is stored.
 *
 * Filters run through `mongoFilterMatches`, which reads values as MongoDB does
 * (an ObjectId matches only an ObjectId, `$exists: false` matches a field that
 * is absent and not one stored as null) and throws on an operator it does not
 * know, so a changed filter fails loudly. An `_id` the filter names as text is
 * read as the ObjectId Mongoose casts it to, and text that is not an id fails
 * the query, as the cast does. A limit of `0` is no limit, as on the server.
 * Every query is recorded in `calls`, in the order it was sent, with the
 * options it was given.
 */

type Row = Record<string, unknown>;

export type FakeCouponCall = {
  model: 'Coupon' | 'Offer';
  method: 'find' | 'countDocuments' | 'distinct';
  filter: Row;
  /** The field `distinct` reads. */
  field?: string;
  select?: string;
  sort?: Record<string, 1 | -1>;
  skip?: number;
  limit?: number;
  lean?: boolean;
};

type FakeQuery<T> = {
  select(fields: string): FakeQuery<T>;
  sort(order: Record<string, 1 | -1>): FakeQuery<T>;
  skip(count: number): FakeQuery<T>;
  limit(count: number): FakeQuery<T>;
  lean(): FakeQuery<T>;
  exec(): Promise<T>;
  then(
    onFulfilled?: (value: T) => unknown,
    onRejected?: (reason: unknown) => unknown,
  ): Promise<unknown>;
};

export type FakeCouponStores = {
  /** What an adapter holds in place of each Mongoose model. */
  couponModel: unknown;
  offerModel: unknown;
  /** Every query since the last `clear`, in the order sent. */
  calls: FakeCouponCall[];
  clear(): void;
  /** Store rows outside the models, as they are. */
  insertCoupons(rows: readonly Row[]): void;
  insertOffers(rows: readonly Row[]): void;
};

/** What the coupon schema fills in for a row that lacks it. */
const COUPON_DEFAULTS = () => ({ quantity_used: 0, disabled: false });

const HEX_ID = /^[a-f0-9]{24}$/i;

export function fakeCouponStores(): FakeCouponStores {
  const calls: FakeCouponCall[] = [];
  const coupons: Row[] = [];
  const offers: Row[] = [];

  const castId = (value: unknown): unknown => {
    if (typeof value !== 'string') return value;
    if (!HEX_ID.test(value)) {
      throw new Error(
        `Cast to ObjectId failed for value "${value}" (type string) at path "_id"`,
      );
    }
    return new Types.ObjectId(value);
  };
  const castIdCondition = (condition: unknown): unknown => {
    if (Array.isArray(condition)) return condition.map(castId);
    if (
      condition !== null &&
      typeof condition === 'object' &&
      !(condition instanceof Types.ObjectId)
    ) {
      return Object.fromEntries(
        Object.entries(condition).map(([operator, operand]) => [
          operator,
          castIdCondition(operand),
        ]),
      );
    }
    return castId(condition);
  };
  const matching = (rows: Row[], filter: Row): Row[] => {
    const cast: Row =
      '_id' in filter
        ? { ...filter, _id: castIdCondition(filter._id) }
        : filter;
    return rows.filter((row) => mongoFilterMatches(row, cast));
  };

  const project = (row: Row, fields: string | undefined): Row => {
    if (fields === undefined) return clonePlain(row) as Row;
    const names = fields.split(/\s+/).filter(Boolean);
    for (const name of names) {
      if (name.includes('.') || name.startsWith('-')) {
        throw new Error(`the fake store reads no projection "${name}"`);
      }
    }
    const keep = new Set(['_id', ...names]);
    return clonePlain(
      Object.fromEntries(Object.entries(row).filter(([key]) => keep.has(key))),
    ) as Row;
  };

  /** A hydrated document: `toObject()` is the row, with defaults for a Coupon. */
  class FakeDocument {
    constructor(
      private readonly row: Row,
      private readonly defaults: Row,
    ) {}

    toObject(): Row {
      const filled: Row = {};
      for (const [key, value] of Object.entries(this.defaults)) {
        if (this.row[key] === undefined) filled[key] = value;
      }
      return { ...filled, ...(clonePlain(this.row) as Row) };
    }
  }

  const compare = (left: unknown, right: unknown): number => {
    // A missing or null value sorts before every other, as on the server.
    const rank = (value: unknown) =>
      value === undefined || value === null ? 0 : 1;
    if (rank(left) !== rank(right)) return rank(left) - rank(right);
    if (rank(left) === 0) return 0;
    const [a, b] =
      left instanceof Date && right instanceof Date
        ? [left.getTime(), right.getTime()]
        : [left as string | number, right as string | number];
    return a < b ? -1 : a > b ? 1 : 0;
  };

  function query<T>(
    call: FakeCouponCall,
    answer: (options: { lean: boolean }) => T,
  ): FakeQuery<T> {
    calls.push(call);
    const run = () =>
      Promise.resolve().then(() => answer({ lean: call.lean === true }));
    const q: FakeQuery<T> = {
      select(fields) {
        call.select = fields;
        return q;
      },
      sort(order) {
        call.sort = order;
        return q;
      },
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
      exec: run,
      then: (onFulfilled, onRejected) => run().then(onFulfilled, onRejected),
    };
    return q;
  }

  const readModel = (
    name: FakeCouponCall['model'],
    rows: Row[],
    defaults: () => Row,
  ) => ({
    find(filter: Row) {
      const call: FakeCouponCall = { model: name, method: 'find', filter };
      return query(call, ({ lean }) => {
        let found = matching(rows, filter);
        if (call.sort) {
          const order = Object.entries(call.sort);
          found = [...found].sort((left, right) => {
            for (const [field, direction] of order) {
              const result = compare(left[field], right[field]) * direction;
              if (result !== 0) return result;
            }
            return 0;
          });
        }
        found = found.slice(call.skip ?? 0);
        if (call.limit && call.limit > 0) found = found.slice(0, call.limit);
        const shown = found.map((row) => project(row, call.select));
        return lean
          ? shown
          : shown.map(
              (row) =>
                new FakeDocument(
                  row,
                  call.select === undefined ? defaults() : {},
                ),
            );
      });
    },
    countDocuments(filter: Row) {
      return query(
        { model: name, method: 'countDocuments', filter },
        () => matching(rows, filter).length,
      );
    },
  });

  const couponModel = readModel('Coupon', coupons, COUPON_DEFAULTS);
  const offerModel = {
    ...readModel('Offer', offers, () => ({})),
    distinct(field: string, filter: Row) {
      calls.push({ model: 'Offer', method: 'distinct', field, filter });
      return Promise.resolve().then(() => {
        const seen = new Map<string, unknown>();
        for (const row of matching(offers, filter)) {
          const value = row[field];
          if (value !== undefined) seen.set(String(value), clonePlain(value));
        }
        return [...seen.entries()]
          .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
          .map(([, value]) => value);
      });
    },
  };
  // The coupon model reads no `distinct`, and the offer model no more than it
  // is given: a missing method is the failure an extra call should be.
  delete (couponModel as Row).distinct;

  const insertInto = (rows: Row[]) => (docs: readonly Row[]) => {
    for (const doc of docs) rows.push(clonePlain(doc) as Row);
  };

  return {
    calls,
    couponModel,
    offerModel,
    clear() {
      coupons.length = 0;
      offers.length = 0;
      calls.length = 0;
    },
    insertCoupons: insertInto(coupons),
    insertOffers: insertInto(offers),
  };
}

/**
 * Two models whose every read fails, as a database that is down. The failure
 * is one error, `BROKEN_COUPON_STORE_MESSAGE`, so a contract can tell the
 * store's own failure from any other, a `TypeError` from a missing method
 * included. Every chain method exists for the same reason.
 */
export const BROKEN_COUPON_STORE_MESSAGE = 'database unavailable';

export function brokenCouponStores(): {
  couponModel: unknown;
  offerModel: unknown;
} {
  const failure = () => Promise.reject(new Error(BROKEN_COUPON_STORE_MESSAGE));
  const brokenQuery = () => {
    const q: Record<string, unknown> = {
      exec: failure,
      then: (
        onFulfilled?: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) => failure().then(onFulfilled, onRejected),
    };
    for (const method of ['select', 'sort', 'skip', 'limit', 'lean']) {
      q[method] = () => q;
    }
    return q;
  };
  return {
    couponModel: { find: brokenQuery, countDocuments: brokenQuery },
    offerModel: {
      find: brokenQuery,
      countDocuments: brokenQuery,
      distinct: failure,
    },
  };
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
