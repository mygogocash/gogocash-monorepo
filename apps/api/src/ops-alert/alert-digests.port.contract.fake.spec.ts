import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { MongoAlertDigestsAdapter } from './alert-digests.mongo.adapter';
import { describeAlertDigestsPortContract } from './alert-digests.port.contract';

/**
 * The digests port contract on an in-memory fake (#6401 Part 9). CI runs this
 * file. `alert-digests.port.contract.mongo.spec.ts` runs the same suite on a
 * real MongoDB and skips in CI.
 *
 * The fake is of the four models the adapter takes, so the real adapter runs
 * over it. It does not cast: an ObjectId matches only an equal ObjectId and a
 * string only an equal string, and a text id is never read as an ObjectId. It
 * honours exactly what the adapter asks of it and no more: the filter (read by
 * the shared `mongoFilterMatches`, which throws on an operator it does not
 * know), the selection, the sort (rows with no sort come back in the order they
 * were stored, as a collection with no index returns them, and a missing value
 * sorts below every other, as MongoDB sorts it, so a filter that lets such a row
 * in changes the answer instead of crashing the fake), the limit and the count.
 */

const STORE_DOWN = 'database unavailable';

type Row = Record<string, unknown>;

const CONVERSION_ID_FIELDS = ['_id', 'user_id'] as const;
const OFFER_ID_FIELDS = ['_id', 'brand_id'] as const;
const WITHDRAW_ID_FIELDS = ['_id', 'user_id', 'parent_withdraw_id'] as const;
const ADMIN_ID_FIELDS = ['_id'] as const;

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
function stored(row: Row, fields: readonly string[]): Row {
  const copy = copyRow(row);
  for (const field of fields) {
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

/** A Mongoose find: `select`, `sort`, `limit` and `lean` return the same query. */
function modelQuery(rows: Row[], filter: Row, projection?: unknown) {
  const options: FindOptions = { projection };
  const query: Record<string, unknown> = thenable(async () =>
    findRows(rows, filter, options),
  );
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

/** One model over one list of rows: `find` and `countDocuments`, and nothing else. */
function fakeModel(rows: Row[]) {
  return {
    find: (filter: Row, projection?: unknown) =>
      modelQuery(rows, filter, projection),
    countDocuments: (filter: Row) =>
      thenable(
        async () =>
          rows.filter((row) => mongoFilterMatches(row, filter)).length,
      ),
  };
}

function fakeAdapter(
  conversions: Row[],
  offers: Row[],
  withdrawals: Row[],
  admins: Row[],
): MongoAlertDigestsAdapter {
  return new MongoAlertDigestsAdapter(
    fakeModel(conversions) as never,
    fakeModel(offers) as never,
    fakeModel(withdrawals) as never,
    fakeModel(admins) as never,
  );
}

/** Models whose every call fails with `error`, as a database that is down. */
function brokenAdapter(error: Error): MongoAlertDigestsAdapter {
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
  const model = { find: () => chain, countDocuments: () => chain };
  return new MongoAlertDigestsAdapter(
    model as never,
    model as never,
    model as never,
    model as never,
  );
}

describe('MongoAlertDigestsAdapter on the fake store (CI)', () => {
  const conversions: Row[] = [];
  const offers: Row[] = [];
  const withdrawals: Row[] = [];
  const admins: Row[] = [];

  describeAlertDigestsPortContract('fake store', () => ({
    port: () => fakeAdapter(conversions, offers, withdrawals, admins),
    reset: async () => {
      conversions.length = 0;
      offers.length = 0;
      withdrawals.length = 0;
      admins.length = 0;
    },
    storeConversions: async (rows) => {
      conversions.push(...rows.map((row) => stored(row, CONVERSION_ID_FIELDS)));
    },
    storeOffers: async (rows) => {
      offers.push(...rows.map((row) => stored(row, OFFER_ID_FIELDS)));
    },
    storeWithdrawals: async (rows) => {
      withdrawals.push(...rows.map((row) => stored(row, WITHDRAW_ID_FIELDS)));
    },
    storeAdmins: async (rows) => {
      admins.push(...rows.map((row) => stored(row, ADMIN_ID_FIELDS)));
    },
    brokenPort: () => brokenAdapter(new Error(STORE_DOWN)),
  }));

  describe('a store error', () => {
    const AT = new Date('2026-11-15T05:00:00.000Z');
    it.each<[string, (adapter: MongoAlertDigestsAdapter) => Promise<unknown>]>([
      ['onHoldConversions', (a) => a.onHoldConversions(5)],
      ['countOnHoldConversions', (a) => a.countOnHoldConversions()],
      ['overdueCandidateConversions', (a) => a.overdueCandidateConversions(AT)],
      ['offerTrackingWindows', (a) => a.offerTrackingWindows([10])],
      [
        'countPaymentOverdueConversions',
        (a) => a.countPaymentOverdueConversions(AT),
      ],
      ['paymentOverdueConversions', (a) => a.paymentOverdueConversions(AT, 5)],
      ['pendingBankWithdrawals', (a) => a.pendingBankWithdrawals(5)],
      [
        'liveCompanionWithdrawals',
        (a) => a.liveCompanionWithdrawals(['6551e0000000000000000601']),
      ],
      ['adminsWithRoles', (a) => a.adminsWithRoles(['superadmin'])],
    ])('from %s reaches the caller as it came', async (_name, call) => {
      const storeError = Object.assign(new Error('mongo down'), { code: 6 });
      await expect(call(brokenAdapter(storeError))).rejects.toBe(storeError);
    });
  });
});
