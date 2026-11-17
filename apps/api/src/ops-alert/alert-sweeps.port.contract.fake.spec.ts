import { Types } from 'mongoose';

import { AFFILIATE_MINT_RESERVATION_COLLECTION } from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { MongoAlertSweepsAdapter } from './alert-sweeps.mongo.adapter';
import { describeAlertSweepsPortContract } from './alert-sweeps.port.contract';

/**
 * The sweeps port contract on an in-memory fake (#6401 Part 7). CI runs this
 * file. `alert-sweeps.port.contract.mongo.spec.ts` runs the same suite on a
 * real MongoDB and skips in CI.
 *
 * The fake is of the three models the adapter takes, so the real adapter runs
 * over it. It does not cast: an ObjectId matches only an equal ObjectId and a
 * string only an equal string, and a text id is never read as an ObjectId. It
 * honours exactly what the adapter asks of it and no more: the filter (read
 * by the shared `mongoFilterMatches`), the selection, the sort (rows with no
 * sort come back in the order they were stored, as a collection without an
 * index returns them), the limit, the update's `$set`, and the model's
 * `updatedAt` on an update. The aggregation is a `$match` and a `$group` with
 * `$sum`, `$max`, `$min`, `$first` and `$last`, and a `$dateToString` in a
 * named time zone; any other stage or operator throws, so a changed pipeline
 * fails loudly instead of passing by accident.
 */

const CLOCK = new Date('2026-11-16T05:00:00.000Z');
const STORE_DOWN = 'database unavailable';

type Row = Record<string, unknown>;

const OFFER_ID_FIELDS = ['_id', 'brand_id'] as const;
const CONVERSION_ID_FIELDS = ['_id', 'user_id'] as const;
const RESERVATION_ID_FIELDS = ['user_id'] as const;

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

/** The row as the contract reads it: each named id field is hex text. */
function asText(row: Row, fields: readonly string[]): Row {
  const copy = copyRow(row);
  for (const field of fields) {
    const value = copy[field];
    if (value instanceof Types.ObjectId) copy[field] = value.toHexString();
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
    const copy = { ...row };
    for (const [key, value] of Object.entries(spec)) {
      if (value === 0) delete copy[key];
    }
    return copy;
  }
  const out: Row = {};
  if (spec._id !== 0 && '_id' in row) out._id = row._id;
  for (const key of included) {
    if (key in row) out[key] = row[key];
  }
  return out;
}

function comparable(value: unknown): number | string {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number' || typeof value === 'string') return value;
  throw new Error('the fake sorts dates, numbers and strings only');
}

/** A stable sort over the keys of a `{ key: 1 | -1 }` spec. */
function sorted(rows: Row[], spec: Record<string, 1 | -1>): Row[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      for (const [key, direction] of Object.entries(spec)) {
        const left = comparable(a.row[key]);
        const right = comparable(b.row[key]);
        if (left < right) return -direction;
        if (left > right) return direction;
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
  const ready: Record<string, unknown> = {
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
  return ready;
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

/** A driver find cursor: `project`, `sort` and `limit` return the same cursor. */
function driverCursor(rows: Row[], filter: Row) {
  const options: FindOptions = {};
  const cursor: Record<string, unknown> = thenable(async () =>
    findRows(rows, filter, options),
  );
  cursor.project = (spec: unknown) => {
    options.projection = spec;
    return cursor;
  };
  cursor.sort = (spec: Record<string, 1 | -1>) => {
    options.sort = spec;
    return cursor;
  };
  cursor.limit = (count: number) => {
    options.limit = count;
    return cursor;
  };
  return cursor;
}

function setOn(
  rows: Row[],
  filter: Row,
  update: { $set?: Row },
  touchUpdatedAt: boolean,
) {
  let matched = 0;
  rows.forEach((row, index) => {
    if (!mongoFilterMatches(row, filter)) return;
    matched += 1;
    const next = copyRow(row);
    Object.assign(next, copyRow(update.$set ?? {}));
    if (touchUpdatedAt) next.updatedAt = new Date(CLOCK.getTime());
    rows[index] = next;
  });
  return { matchedCount: matched, modifiedCount: matched };
}

const valueAt = (row: Row, path: string): unknown => row[path];

/** One `$group` expression over one row: a `'$field'` or a `$dateToString`. */
function expression(row: Row, expr: unknown): unknown {
  if (typeof expr === 'string' && expr.startsWith('$')) {
    return valueAt(row, expr.slice(1));
  }
  if (expr !== null && typeof expr === 'object' && '$dateToString' in expr) {
    const spec = (expr as { $dateToString: Row }).$dateToString;
    if (spec.format !== '%Y-%m-%d') {
      throw new Error('the fake formats only %Y-%m-%d');
    }
    const at = expression(row, spec.date);
    if (!(at instanceof Date)) return undefined;
    const zone = typeof spec.timezone === 'string' ? spec.timezone : 'UTC';
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(at);
  }
  throw new Error('the fake reads only a field or a $dateToString');
}

/** The one accumulator over the rows of a group. */
function accumulate(rows: Row[], accumulator: unknown): unknown {
  const [operator, operand] = Object.entries(accumulator as Row)[0] ?? [];
  if (operator === '$sum' && operand === 1) return rows.length;
  const values = rows
    .map((row) => expression(row, operand))
    .filter((value) => value !== undefined);
  switch (operator) {
    case '$first':
      return values[0] ?? null;
    case '$last':
      return values[values.length - 1] ?? null;
    case '$max':
    case '$min': {
      const present = values.filter((value) => value !== null);
      if (present.length === 0) return null;
      return present.reduce((best, value) =>
        (
          operator === '$max'
            ? (value as string) > (best as string)
            : (value as string) < (best as string)
        )
          ? value
          : best,
      );
    }
    default:
      throw new Error(`the fake does not read ${String(operator)}`);
  }
}

function aggregateRows(rows: Row[], pipeline: unknown[]): Row[] {
  const [matchStage, groupStage, ...rest] = pipeline as Array<Row>;
  if (rest.length > 0 || !matchStage?.$match || !groupStage?.$group) {
    throw new Error('the fake reads a $match and then a $group, and no more');
  }
  const matched = rows.filter((row) =>
    mongoFilterMatches(row, matchStage.$match as Row),
  );
  const { _id: keySpec, ...accumulators } = groupStage.$group as Row;
  const groups = new Map<string, { key: Row; rows: Row[] }>();
  for (const row of matched) {
    const key: Row = {};
    for (const [name, expr] of Object.entries(keySpec as Row)) {
      const value = expression(row, expr);
      if (value !== undefined) key[name] = value;
    }
    const id = JSON.stringify(key);
    const group = groups.get(id) ?? { key, rows: [] };
    group.rows.push(row);
    groups.set(id, group);
  }
  return [...groups.values()].map((group) => {
    const out: Row = { _id: group.key };
    for (const [name, accumulator] of Object.entries(accumulators)) {
      out[name] = accumulate(group.rows, accumulator);
    }
    return out;
  });
}

function fakeAdapter(
  offers: Row[],
  reservations: Row[],
  conversions: Row[],
): MongoAlertSweepsAdapter {
  const offerModel = {
    find: (filter: Row, projection?: unknown) =>
      modelQuery(offers, filter, projection),
    updateMany: (filter: Row, update: { $set?: Row }) =>
      thenable(async () => setOn(offers, filter, update, true)),
  };
  const deeplinkModel = {
    db: {
      collection: (name: string) => {
        if (name !== AFFILIATE_MINT_RESERVATION_COLLECTION) {
          throw new Error(`the fake has no collection named ${name}`);
        }
        return {
          find: (filter: Row) => driverCursor(reservations, filter),
          updateMany: (filter: Row, update: { $set?: Row }) =>
            Promise.resolve(setOn(reservations, filter, update, false)),
        };
      },
    },
  };
  const conversionModel = {
    aggregate: (pipeline: unknown[]) =>
      thenable(async () => aggregateRows(conversions, pipeline)),
  };
  return new MongoAlertSweepsAdapter(
    offerModel as never,
    deeplinkModel as never,
    conversionModel as never,
  );
}

/** Models whose every call fails with `error`, as a database that is down. */
function brokenAdapter(error: Error): MongoAlertSweepsAdapter {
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
    updateMany: () => chain,
    aggregate: () => chain,
  };
  return new MongoAlertSweepsAdapter(
    model as never,
    { db: { collection: () => model } } as never,
    model as never,
  );
}

describe('MongoAlertSweepsAdapter on the fake store (CI)', () => {
  const offers: Row[] = [];
  const reservations: Row[] = [];
  const conversions: Row[] = [];

  describeAlertSweepsPortContract('fake store', () => ({
    port: () => fakeAdapter(offers, reservations, conversions),
    reset: async () => {
      offers.length = 0;
      reservations.length = 0;
      conversions.length = 0;
    },
    storeOffers: async (rows) => {
      offers.push(...rows.map((row) => stored(row, OFFER_ID_FIELDS)));
    },
    storeReservations: async (rows) => {
      reservations.push(
        ...rows.map((row) => stored(row, RESERVATION_ID_FIELDS)),
      );
    },
    storeConversions: async (rows) => {
      conversions.push(...rows.map((row) => stored(row, CONVERSION_ID_FIELDS)));
    },
    storedOffers: async () => offers.map((row) => asText(row, OFFER_ID_FIELDS)),
    storedReservations: async () =>
      reservations.map((row) => asText(row, RESERVATION_ID_FIELDS)),
    brokenPort: () => brokenAdapter(new Error(STORE_DOWN)),
  }));

  describe('a store error', () => {
    const AT = new Date('2026-11-15T05:00:00.000Z');
    it.each<[string, (adapter: MongoAlertSweepsAdapter) => Promise<unknown>]>([
      ['pendingReviewOffers', (a) => a.pendingReviewOffers(5)],
      [
        'stampOffersAlerted',
        (a) => a.stampOffersAlerted(['6551e0000000000000000001'], AT),
      ],
      ['stuckMintReservations', (a) => a.stuckMintReservations(AT, 5)],
      [
        'stampReservationsAlerted',
        (a) => a.stampReservationsAlerted(['r'], AT),
      ],
      ['offerNamesForIds', (a) => a.offerNamesForIds([101])],
      ['untaggedOrderDayCounts', (a) => a.untaggedOrderDayCounts(AT, AT)],
      ['offerBrandRefs', (a) => a.offerBrandRefs([101])],
    ])('from %s reaches the caller as it came', async (_name, call) => {
      const storeError = Object.assign(new Error('mongo down'), { code: 6 });
      await expect(call(brokenAdapter(storeError))).rejects.toBe(storeError);
    });
  });
});
