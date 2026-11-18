import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { MongoReferralDigestsAdapter } from '../referral-digests.mongo.adapter';

/**
 * An in-memory store of the three models `MongoReferralDigestsAdapter` takes
 * (#6401 Part 11), for the specs CI runs: the port contract on the fake
 * (`referral-digests.port.contract.fake.spec.ts`) and the two services over it
 * (`referral-digests.services.fake.spec.ts`). The real adapter runs over it,
 * and so do the helpers it hands its models to.
 *
 * It does not cast: an ObjectId matches only an equal ObjectId and a string
 * only an equal string. It honours exactly what the adapter and those helpers
 * ask of it and no more: the filter (read by the shared `mongoFilterMatches`,
 * which throws on an operator it does not know), the selection, the sort (rows
 * with no sort come back in the order they were stored, as a collection with
 * no index returns them, and a missing value sorts below every other, as
 * MongoDB sorts it), the limit of `findOne`, and the count.
 *
 * Every model call is logged in the order it was made, before the query runs:
 * the model, the method and a copy of the filter. That is the order in which a
 * service starts its reads, and how many it makes.
 */
export type Row = Record<string, unknown>;

export type ModelCall = {
  model: 'Conversion' | 'FeeRate' | 'Offer';
  method: 'find' | 'findOne' | 'countDocuments';
  filter: Row;
};

function copyValue(value: unknown): unknown {
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof Types.ObjectId) return value;
  if (Array.isArray(value)) return value.map(copyValue);
  if (value !== null && typeof value === 'object') {
    const copy: Row = {};
    for (const [key, item] of Object.entries(value)) {
      copy[key] = copyValue(item);
    }
    return copy;
  }
  return value;
}

const copyRow = (row: Row): Row => copyValue(row) as Row;

/** The row as the store keeps it: each named id field is an ObjectId, not text. */
function storedRow(row: Row, idFields: readonly string[]): Row {
  const copy = copyRow(row);
  for (const field of idFields) {
    if (typeof copy[field] === 'string') {
      copy[field] = new Types.ObjectId(copy[field]);
    }
  }
  return copy;
}

/** What MongoDB returns for a selection: the named keys, and `_id` unless it is 0. */
function project(row: Row, projection: unknown): Row {
  if (projection === undefined || projection === null) return row;
  if (typeof projection !== 'object') {
    throw new Error('the fake reads only an object selection');
  }
  const spec = projection as Record<string, unknown>;
  const included = Object.entries(spec)
    .filter(([key, value]) => key !== '_id' && value === 1)
    .map(([key]) => key);
  if (included.length === 0) {
    throw new Error('the fake reads only a selection that names its keys');
  }
  const out: Row = {};
  if (spec._id !== 0 && '_id' in row) out._id = row._id;
  for (const key of included) {
    if (key in row) out[key] = row[key];
  }
  return out;
}

/** MongoDB's order of types for a sort: a missing or null value, then numbers, text, ids, flags and dates. */
function typeRank(value: unknown): number {
  if (value === undefined || value === null) return 1;
  if (typeof value === 'number') return 2;
  if (typeof value === 'string') return 3;
  if (value instanceof Types.ObjectId) return 4;
  if (typeof value === 'boolean') return 5;
  if (value instanceof Date) return 6;
  throw new Error('the fake sorts null, numbers, text, ids, flags and dates');
}

function compareValues(a: unknown, b: unknown): number {
  const rank = typeRank(a) - typeRank(b);
  if (rank !== 0) return rank;
  if (a === undefined || a === null) return 0;
  if (a instanceof Date) return a.getTime() - (b as Date).getTime();
  if (a instanceof Types.ObjectId)
    return a.toHexString().localeCompare(String(b));
  if (typeof a === 'number') return a - (b as number);
  if (typeof a === 'boolean') return Number(a) - Number(b);
  return (a as string) < (b as string)
    ? -1
    : (a as string) > (b as string)
      ? 1
      : 0;
}

/** A stable sort over the keys of a `{ key: 1 | -1 }` spec. */
function sorted(rows: Row[], spec: Record<string, 1 | -1>): Row[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      for (const [key, direction] of Object.entries(spec)) {
        const order = compareValues(a.row[key], b.row[key]);
        if (order !== 0) return order * direction;
      }
      return a.index - b.index;
    })
    .map(({ row }) => row);
}

type FindOptions = {
  projection?: unknown;
  sort?: Record<string, 1 | -1>;
  limit?: number;
};

function findRows(rows: Row[], filter: Row, options: FindOptions): Row[] {
  let found = rows.filter((row) => mongoFilterMatches(row, filter));
  if (options.sort) found = sorted(found, options.sort);
  if (options.limit !== undefined && options.limit > 0) {
    found = found.slice(0, options.limit);
  }
  return found.map((row) => project(copyRow(row), options.projection));
}

/** A promise-like that runs on `then`, `exec` or `toArray`, as a query does. */
function thenable(run: () => Promise<unknown>): Record<string, unknown> {
  return {
    exec: () => run(),
    toArray: () => run(),
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => run().then(onFulfilled, onRejected),
    catch: (onRejected?: (reason: unknown) => unknown) =>
      run().catch(onRejected),
    finally: (onFinally?: () => void) => run().finally(onFinally),
  };
}

/** A Mongoose query: `select`, `sort`, `limit` and `lean` return the same query. */
function modelQuery(
  run: (options: FindOptions) => unknown,
  options: FindOptions,
) {
  const query: Record<string, unknown> = thenable(async () => run(options));
  query.select = (spec: unknown) => {
    options.projection = spec;
    return query;
  };
  query.sort = (spec: Record<string, 1 | -1>) => {
    options.sort = spec;
    return query;
  };
  query.limit = (count: number) => {
    options.limit = count;
    return query;
  };
  query.lean = () => query;
  return query;
}

/** One model over one list of rows: `find`, `findOne` and `countDocuments`, and nothing else. */
function fakeModel(model: ModelCall['model'], rows: Row[], calls: ModelCall[]) {
  const log = (method: ModelCall['method'], filter: Row) =>
    calls.push({ model, method, filter: copyRow(filter) });
  return {
    find: (filter: Row, projection?: unknown) => {
      log('find', filter);
      return modelQuery((options) => findRows(rows, filter, options), {
        projection,
      });
    },
    findOne: (filter: Row = {}, projection?: unknown) => {
      log('findOne', filter);
      return modelQuery(
        (options) => findRows(rows, filter, options)[0] ?? null,
        { projection, limit: 1 },
      );
    },
    countDocuments: (filter: Row) => {
      log('countDocuments', filter);
      return thenable(
        async () =>
          rows.filter((row) => mongoFilterMatches(row, filter)).length,
      );
    },
  };
}

const CONVERSION_ID_FIELDS = ['_id', 'user_id'] as const;
const FEE_RATE_ID_FIELDS = ['_id'] as const;
const OFFER_ID_FIELDS = ['_id', 'brand_id'] as const;

/** The three collections, the adapter over them, and the log of every model call. */
export function referralDigestsFakeStore() {
  const conversions: Row[] = [];
  const feeRates: Row[] = [];
  const offers: Row[] = [];
  const calls: ModelCall[] = [];
  const models = {
    conversion: fakeModel('Conversion', conversions, calls),
    feeRate: fakeModel('FeeRate', feeRates, calls),
    offer: fakeModel('Offer', offers, calls),
  };
  return {
    calls,
    /** Rows written outside the port; hex text ids are stored as ObjectIds. */
    storeConversions(rows: Row[]): void {
      conversions.push(
        ...rows.map((row) => storedRow(row, CONVERSION_ID_FIELDS)),
      );
    },
    storeFeeRates(rows: Row[]): void {
      feeRates.push(...rows.map((row) => storedRow(row, FEE_RATE_ID_FIELDS)));
    },
    storeOffers(rows: Row[]): void {
      offers.push(...rows.map((row) => storedRow(row, OFFER_ID_FIELDS)));
    },
    reset(): void {
      conversions.length = 0;
      feeRates.length = 0;
      offers.length = 0;
      calls.length = 0;
    },
    adapter(): MongoReferralDigestsAdapter {
      return new MongoReferralDigestsAdapter(
        models.conversion as never,
        models.feeRate as never,
        models.offer as never,
      );
    },
  };
}

/** The adapter over models whose every call fails with `error`, as a database that is down. */
export function brokenReferralDigestsAdapter(
  error: unknown,
): MongoReferralDigestsAdapter {
  const down = () => Promise.reject(error);
  const chain: Record<string, unknown> = new Proxy(
    {},
    {
      get: (_target, property) => {
        if (property === 'then') {
          return (
            onFulfilled?: (value: unknown) => unknown,
            onRejected?: (reason: unknown) => unknown,
          ) => down().then(onFulfilled, onRejected);
        }
        if (property === 'catch') {
          return (onRejected?: (reason: unknown) => unknown) =>
            down().catch(onRejected);
        }
        if (property === 'finally') {
          return (onFinally?: () => void) => down().finally(onFinally);
        }
        if (property === 'exec' || property === 'toArray') return down;
        return () => chain;
      },
    },
  );
  const model = {
    find: () => chain,
    findOne: () => chain,
    countDocuments: () => chain,
  };
  return new MongoReferralDigestsAdapter(
    model as never,
    model as never,
    model as never,
  );
}
