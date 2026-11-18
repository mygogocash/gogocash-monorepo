import { isDeepStrictEqual } from 'node:util';

import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * In-memory stand-ins for the three models `MongoCouponInsightsAdapter` holds,
 * for the coupon insights contract on a store CI can run (#6463 Part 14). The
 * real MongoDB specs skip in CI.
 *
 * Each model answers exactly the calls the adapter sends, and a call or option
 * outside that list is a missing method, so an adapter that adds a `populate`,
 * a `hint` or a `maxTimeMS` fails instead of being ignored:
 *
 * - `Coupon`: `exists`, `findById` with `select` and `lean`, and `updateOne`
 *   with an update pipeline;
 * - `CouponActivity`: `updateOne` with `$setOnInsert` and `upsert`,
 *   `countDocuments`, and `find` with `sort`, `skip`, `limit` and `lean`;
 * - `Offer`: `find` with `select` and `lean`.
 *
 * A read that never called `lean()` answers documents, as Mongoose does: an
 * object with `toObject()`, which is not a plain object, so an adapter that
 * hands a document out fails `expectPlainRow`. Nothing is cast: a stored id is
 * read as it is stored, and a filter's id has to be an ObjectId.
 *
 * Filters run through `mongoFilterMatches`, which reads values as MongoDB does
 * and throws on an operator it does not know, so a changed filter fails loudly.
 * The activities keep the unique `dedupe_key` index the collection has: an
 * upsert on a stored key matches it and changes nothing, and a row stored
 * outside the model under a stored key raises the server's own error (code
 * 11000), which is allowed in test support under a `testing/` folder.
 *
 * `updateOne` on a coupon refuses an array update without `updatePipeline:
 * true`, as Mongoose 9 does (#5604), and evaluates ONE pipeline: the
 * `quantity_used` floor the adapter sends. Any other stage, field or option
 * throws, so the pipeline is pinned here as well as on MongoDB. The count is
 * read the way `$convert` to a double reads it: a number as it is, text that
 * is a number as that number, `null` and a missing field as `onNull`, any other
 * text as `onError`; a value of another type is not read at all.
 *
 * Every call is recorded in `calls`, in the order sent, with the options it was
 * given.
 */

type Row = Record<string, unknown>;

export type FakeInsightsCall = {
  model: 'Coupon' | 'CouponActivity' | 'Offer';
  method: 'exists' | 'findById' | 'find' | 'updateOne' | 'countDocuments';
  filter?: Row;
  update?: unknown;
  options?: Row;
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
  then(
    onFulfilled?: (value: T) => unknown,
    onRejected?: (reason: unknown) => unknown,
  ): Promise<unknown>;
};

export type FakeCouponInsightsStores = {
  /** What an adapter holds in place of each Mongoose model. */
  couponModel: unknown;
  activityModel: unknown;
  offerModel: unknown;
  /** Every call since the last `clear`, in the order sent. */
  calls: FakeInsightsCall[];
  clear(): void;
  /** Store rows outside the models, as they are. */
  insertCoupons(rows: readonly Row[]): void;
  insertOffers(rows: readonly Row[]): void;
  insertActivities(rows: readonly Row[]): void;
  /** Every stored row, as stored. */
  coupons(): Row[];
  activities(): Row[];
};

/** The one update the adapter sends, with the count it raises to. */
export const expectedQuantityPipeline = (atLeast: number) => [
  {
    $set: {
      quantity_used: {
        $max: [
          {
            $convert: {
              input: '$quantity_used',
              to: 'double',
              onError: 0,
              onNull: 0,
            },
          },
          atLeast,
        ],
      },
    },
  },
];

const UPDATE_PIPELINE_REFUSED =
  'Cannot pass an array to query updates unless the `updatePipeline` option is set to `true`';

const NUMERIC_TEXT = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

/** `$convert` to a double, for the values the fake reads. */
function convertToDouble(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    return NUMERIC_TEXT.test(value) ? Number(value) : 0;
  }
  throw new Error(
    `the fake store converts only numbers, text, null and a missing field, not ${typeof value}`,
  );
}

function duplicateKey(key: unknown): Error {
  return Object.assign(
    new Error(
      `E11000 duplicate key error collection: coupon_activities index: dedupe_key_1 dup key: { dedupe_key: "${String(key)}" }`,
    ),
    { code: 11000 },
  );
}

const HEX_ID = /^[a-f0-9]{24}$/i;

export function fakeCouponInsightsStores(): FakeCouponInsightsStores {
  const calls: FakeInsightsCall[] = [];
  const coupons: Row[] = [];
  const activities: Row[] = [];
  const offers: Row[] = [];

  /** Mongoose casts an `_id` given as text to an id, and refuses text that is not one. */
  const castId = (value: unknown): unknown => {
    if (value instanceof Types.ObjectId) return value;
    if (typeof value !== 'string') {
      throw new Error('the fake store reads an id as an ObjectId or text only');
    }
    if (!HEX_ID.test(value)) {
      throw new Error(`Cast to ObjectId failed for value "${value}"`);
    }
    return new Types.ObjectId(value);
  };
  const castIdCondition = (condition: unknown): unknown => {
    if (
      condition !== null &&
      typeof condition === 'object' &&
      !(condition instanceof Types.ObjectId)
    ) {
      const operators = Object.keys(condition);
      if (operators.length !== 1 || operators[0] !== '$in') {
        throw new Error('the fake store reads only an id or { $in: [ids] }');
      }
      return { $in: (condition as { $in: unknown[] }).$in.map(castId) };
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

  /** A hydrated document: `toObject()` is the row. */
  class FakeDocument {
    constructor(private readonly row: Row) {}

    toObject(): Row {
      return clonePlain(this.row) as Row;
    }
  }

  const compare = (left: unknown, right: unknown): number => {
    // A missing or null value sorts before every other, as on the server.
    const rank = (value: unknown) =>
      value === undefined || value === null ? 0 : 1;
    if (rank(left) !== rank(right)) return rank(left) - rank(right);
    if (rank(left) === 0) return 0;
    const key = (value: unknown): string | number =>
      value instanceof Date
        ? value.getTime()
        : value instanceof Types.ObjectId
          ? value.toHexString()
          : (value as string | number);
    const [a, b] = [key(left), key(right)];
    return a < b ? -1 : a > b ? 1 : 0;
  };

  function query<T>(
    call: FakeInsightsCall,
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
      then: (onFulfilled, onRejected) => run().then(onFulfilled, onRejected),
    };
    return q;
  }

  /** A promise for a call that has no chain: the answer comes at the await. */
  function direct<T>(call: FakeInsightsCall, answer: () => T): Promise<T> {
    calls.push(call);
    return Promise.resolve().then(answer);
  }

  const couponModel = {
    exists(filter: Row) {
      return direct(
        { model: 'Coupon', method: 'exists', filter },
        () =>
          matching(coupons, filter)
            .slice(0, 1)
            .map(({ _id }) => ({ _id }))[0] ?? null,
      );
    },
    findById(id: unknown) {
      const filter: Row = { _id: id };
      const call: FakeInsightsCall = {
        model: 'Coupon',
        method: 'findById',
        filter,
      };
      return query(call, ({ lean }) => {
        const found = matching(coupons, filter)[0];
        if (!found) return null;
        const row = project(found, call.select);
        return lean ? row : new FakeDocument(row);
      });
    },
    updateOne(filter: Row, update: unknown, options: Row = {}) {
      return direct(
        { model: 'Coupon', method: 'updateOne', filter, update, options },
        () => {
          if (!Array.isArray(update)) {
            throw new Error('the fake coupon model updates by pipeline only');
          }
          if (options.updatePipeline !== true) {
            throw new Error(UPDATE_PIPELINE_REFUSED);
          }
          const atLeast = (update as Row[])[0]?.$set as
            { quantity_used?: { $max?: unknown[] } } | undefined;
          const tracked = atLeast?.quantity_used?.$max?.[1];
          if (
            typeof tracked !== 'number' ||
            !isDeepStrictEqual(update, expectedQuantityPipeline(tracked))
          ) {
            throw new Error(
              'the fake store runs only the quantity_used floor the adapter sends',
            );
          }
          const found = matching(coupons, filter)[0];
          if (!found) {
            return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
          }
          const next = Math.max(convertToDouble(found.quantity_used), tracked);
          const changed = found.quantity_used !== next;
          found.quantity_used = next;
          return {
            matchedCount: 1,
            modifiedCount: changed ? 1 : 0,
            upsertedCount: 0,
          };
        },
      );
    },
  };

  const activityModel = {
    updateOne(filter: Row, update: Row, options: Row = {}) {
      return direct(
        {
          model: 'CouponActivity',
          method: 'updateOne',
          filter,
          update,
          options,
        },
        () => {
          const operators = Object.keys(update);
          if (operators.some((operator) => operator !== '$setOnInsert')) {
            throw new Error('the fake activity model reads $setOnInsert only');
          }
          const found = matching(activities, filter)[0];
          if (found) {
            return { matchedCount: 1, modifiedCount: 0, upsertedCount: 0 };
          }
          if (options.upsert !== true) {
            return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
          }
          const onInsert = Object.fromEntries(
            Object.entries((update.$setOnInsert ?? {}) as Row).filter(
              ([, value]) => value !== undefined,
            ),
          );
          const doc: Row = {
            _id: new Types.ObjectId(),
            ...filter,
            ...(clonePlain(onInsert) as Row),
          };
          if (activities.some((row) => row.dedupe_key === doc.dedupe_key)) {
            throw duplicateKey(doc.dedupe_key);
          }
          activities.push(doc);
          return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
        },
      );
    },
    countDocuments(filter: Row) {
      return direct(
        { model: 'CouponActivity', method: 'countDocuments', filter },
        () => matching(activities, filter).length,
      );
    },
    find(filter: Row) {
      const call: FakeInsightsCall = {
        model: 'CouponActivity',
        method: 'find',
        filter,
      };
      return query(call, ({ lean }) => {
        let found = matching(activities, filter);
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
        return lean ? shown : shown.map((row) => new FakeDocument(row));
      });
    },
  };

  const offerModel = {
    find(filter: Row) {
      const call: FakeInsightsCall = { model: 'Offer', method: 'find', filter };
      return query(call, ({ lean }) => {
        const shown = matching(offers, filter).map((row) =>
          project(row, call.select),
        );
        return lean ? shown : shown.map((row) => new FakeDocument(row));
      });
    },
  };

  const insertInto = (rows: Row[]) => (docs: readonly Row[]) => {
    for (const doc of docs) rows.push(clonePlain(doc) as Row);
  };

  return {
    calls,
    couponModel,
    activityModel,
    offerModel,
    clear() {
      coupons.length = 0;
      activities.length = 0;
      offers.length = 0;
      calls.length = 0;
    },
    insertCoupons: insertInto(coupons),
    insertOffers: insertInto(offers),
    insertActivities(docs) {
      for (const doc of docs) {
        if (activities.some((row) => row.dedupe_key === doc.dedupe_key)) {
          throw duplicateKey(doc.dedupe_key);
        }
        activities.push(clonePlain(doc) as Row);
      }
    },
    coupons: () => coupons.map((row) => clonePlain(row) as Row),
    activities: () => activities.map((row) => clonePlain(row) as Row),
  };
}

/**
 * Three models whose every call fails, as a database that is down. The failure
 * is one error, `BROKEN_INSIGHTS_STORE_MESSAGE`, so a contract can tell the
 * store's own failure from any other, a `TypeError` from a missing method
 * included. Every chain method exists for the same reason.
 */
export const BROKEN_INSIGHTS_STORE_MESSAGE = 'database unavailable';

export function brokenCouponInsightsStores(): {
  couponModel: unknown;
  activityModel: unknown;
  offerModel: unknown;
} {
  const failure = () =>
    Promise.reject(new Error(BROKEN_INSIGHTS_STORE_MESSAGE));
  const brokenQuery = () => {
    const q: Record<string, unknown> = {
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
    couponModel: {
      exists: failure,
      findById: brokenQuery,
      updateOne: failure,
    },
    activityModel: {
      updateOne: failure,
      countDocuments: failure,
      find: brokenQuery,
    },
    offerModel: { find: brokenQuery },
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
