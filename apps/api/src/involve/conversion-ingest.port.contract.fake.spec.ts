import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';
import { describeConversionIngestPortContract } from './conversion-ingest.port.contract';

/**
 * The conversion ingest's port contract on an in-memory fake (#6466 Part 4).
 * CI runs this file. `conversion-ingest.port.contract.mongo.spec.ts` runs the
 * same suite on a real MongoDB and skips in CI.
 *
 * The fake is of the two models the adapter takes, so the real adapter runs
 * over it. It does not cast: an ObjectId matches only an equal ObjectId and a
 * string only an equal string, and a text id is never read as an ObjectId. It
 * honours exactly what the adapter asks of it and no more: the filter (read by
 * the shared `mongoFilterMatches`, which throws on an operator it does not
 * know), the selection (named fields, which bring `_id` with them as MongoDB
 * does), the sort (a missing or null value sorts below every other, as MongoDB
 * sorts it; rows with no sort come back in the order they were stored, as a
 * collection with no index returns them), and `findOne`, `find` and `exists`,
 * the last built the way Mongoose builds it.
 */

const STORE_DOWN = 'database unavailable';

type Row = Record<string, unknown>;

const OFFER_ID_FIELDS = ['_id'] as const;
const LINK_ID_FIELDS = ['_id', 'user_id'] as const;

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

/** The field names a selection includes: `'a b'` or `{ a: 1, b: 1 }`. */
function selectedFields(selection: unknown): string[] {
  if (typeof selection === 'string') {
    const fields = selection.split(/\s+/).filter(Boolean);
    if (fields.some((field) => field.startsWith('-'))) {
      throw new Error('the fake reads only an inclusion selection');
    }
    return fields;
  }
  if (selection !== null && typeof selection === 'object') {
    const entries = Object.entries(selection as Row);
    if (entries.some(([, value]) => value !== 1)) {
      throw new Error('the fake reads only an inclusion selection');
    }
    return entries.map(([key]) => key);
  }
  throw new Error('the fake reads only a string or object selection');
}

/** What MongoDB returns for an inclusion selection: the named fields a row has, and `_id`. */
function project(row: Row, selection: unknown): Row {
  if (selection === undefined) return row;
  const out: Row = {};
  if ('_id' in row) out._id = row._id;
  for (const field of selectedFields(selection)) {
    if (field in row) out[field] = row[field];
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
  if (a instanceof Types.ObjectId) {
    return a.toHexString().localeCompare((b as Types.ObjectId).toHexString());
  }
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

type QueryState = {
  selection?: unknown;
  sort?: Record<string, 1 | -1>;
};

function matching(rows: Row[], filter: Row, state: QueryState): Row[] {
  let found = rows.filter((row) => mongoFilterMatches(row, filter));
  if (state.sort) found = sorted(found, state.sort);
  return found.map((row) => project(copyRow(row), state.selection));
}

/** A Mongoose query over the fake: each step returns the same query, and awaiting it runs the read. */
type FakeQuery = PromiseLike<unknown> & {
  exec(): Promise<unknown>;
  select(selection: unknown): FakeQuery;
  sort(spec: Record<string, 1 | -1>): FakeQuery;
  lean(): FakeQuery;
  setOptions(options: unknown): FakeQuery;
};

function modelQuery(answer: (state: QueryState) => unknown): FakeQuery {
  const state: QueryState = {};
  const run = async () => answer(state);
  const query: FakeQuery = {
    exec: run,
    then: (onFulfilled, onRejected) => run().then(onFulfilled, onRejected),
    select: (selection) => {
      state.selection = selection;
      return query;
    },
    sort: (spec) => {
      state.sort = spec;
      return query;
    },
    lean: () => query,
    setOptions: (options) => {
      if (options !== undefined) {
        throw new Error('the fake reads no query options');
      }
      return query;
    },
  };
  return query;
}

/** One model over one list of rows: `findOne`, `find` and `exists`, and nothing else. */
function fakeModel(rows: Row[]) {
  const findOne = (filter: Row): FakeQuery =>
    modelQuery((state) => matching(rows, filter, state)[0] ?? null);
  return {
    findOne,
    find: (filter: Row): FakeQuery =>
      modelQuery((state) => matching(rows, filter, state)),
    // Built as Mongoose 9 builds it:
    // `findOne(filter).select({ _id: 1 }).lean().setOptions(options)`.
    exists: (filter: Row, options?: unknown): FakeQuery =>
      findOne(filter).select({ _id: 1 }).lean().setOptions(options),
  };
}

function fakeAdapter(
  offers: Row[],
  links: Row[],
): MongoConversionIngestAdapter {
  return new MongoConversionIngestAdapter(
    fakeModel(offers) as never,
    fakeModel(links) as never,
  );
}

/** Models whose every call fails with `error`, as a database that is down. */
function brokenAdapter(error: Error): MongoConversionIngestAdapter {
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
        if (property === 'exec') return down;
        return () => chain;
      },
    },
  );
  const model = {
    findOne: () => chain,
    find: () => chain,
    exists: () => chain,
  };
  return new MongoConversionIngestAdapter(model as never, model as never);
}

describe('MongoConversionIngestAdapter on the fake store (CI)', () => {
  const offers: Row[] = [];
  const links: Row[] = [];

  describeConversionIngestPortContract('fake store', () => ({
    port: () => fakeAdapter(offers, links),
    reset: async () => {
      offers.length = 0;
      links.length = 0;
    },
    storeOffers: async (rows) => {
      offers.push(...rows.map((row) => stored(row, OFFER_ID_FIELDS)));
    },
    storeLinks: async (rows) => {
      links.push(...rows.map((row) => stored(row, LINK_ID_FIELDS)));
    },
    brokenPort: () => brokenAdapter(new Error(STORE_DOWN)),
  }));

  describe('a store error', () => {
    const MEMBER = '6466a0000000000000000901';
    const DIRECT = { offer_id: 10, merchant_id: 77 };
    it.each<
      [string, (adapter: MongoConversionIngestAdapter) => Promise<unknown>]
    >([
      ['involveOfferMerchant', (a) => a.involveOfferMerchant(10)],
      [
        'relinkedInvolveOfferMerchant',
        (a) => a.relinkedInvolveOfferMerchant(4400),
      ],
      ['legacyOfferMerchant', (a) => a.legacyOfferMerchant(10)],
      [
        'hasManualProviderBinding',
        (a) => a.hasManualProviderBinding(4400, 5500),
      ],
      [
        'relinkedInvolveCatalogueIdentity',
        (a) => a.relinkedInvolveCatalogueIdentity(4400),
      ],
      ['hasMint', (a) => a.hasMint(MEMBER, 'involve', DIRECT)],
      ['firstMint', (a) => a.firstMint(MEMBER, 'involve', DIRECT)],
      ['mintIds', (a) => a.mintIds(MEMBER, 'involve', [DIRECT])],
    ])('from %s reaches the caller as it came', async (_name, call) => {
      const storeError = Object.assign(new Error('mongo down'), { code: 6 });
      await expect(call(brokenAdapter(storeError))).rejects.toBe(storeError);
    });
  });
});
