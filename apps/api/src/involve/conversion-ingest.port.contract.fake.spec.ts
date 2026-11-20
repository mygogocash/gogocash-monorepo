import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';
import { describeConversionIngestPortContract } from './conversion-ingest.port.contract';

/**
 * The conversion ingest's port contract on an in-memory fake (#6466 Part 4,
 * Part 5 for the conversion reads and Part 7 for the activation and
 * compensation reads). CI runs this file.
 * `conversion-ingest.port.contract.mongo.spec.ts` runs the same suite on a real
 * MongoDB and skips in CI.
 *
 * The fake is of the five models the adapter takes, so the real adapter runs
 * over it. It does not cast: an ObjectId matches only an equal ObjectId and a
 * string only an equal string, and a text id is never read as an ObjectId. It
 * honours exactly what the adapter asks of it and no more: the filter (read by
 * the shared `mongoFilterMatches`, which throws on an operator it does not
 * know), the selection (named fields, which bring `_id` with them as MongoDB
 * does), the sort (a missing or null value sorts below every other, as MongoDB
 * sorts it; rows with no sort come back in the order they were stored, as a
 * collection with no index returns them), and `findOne` (with a projection as
 * its second argument, as Mongoose takes it), `find`, `countDocuments` and
 * `exists`, the last built the way Mongoose builds it. A `findOne` or `find`
 * that does not ask for `lean()` answers documents (instances of a class, not
 * plain objects), as Mongoose does, so a read that drops its `lean()` fails
 * the contract's plain-row check here and not only on MongoDB: `lean()`
 * changes no command, so no command pin can see it (#6466 Part 7).
 *
 * For the stamps (Part 6) it also takes `updateOne` with a `$set` and no
 * options: the `$set` lands on the first row the filter matches, in the order
 * the rows were stored (a collection with no index scans them so), and on no
 * other. A path one level down (`raw.release_refused_at`) sets that member and
 * keeps the rest of its parent, and makes the parent when the row has none. As
 * Mongoose does for a model with timestamps, the write also sets `updatedAt` on
 * the row it changes, so a guard dropped from a stamp shows on a row that
 * already held the value. A row the filter does not match is not touched.
 */

const STORE_DOWN = 'database unavailable';

type Row = Record<string, unknown>;

const OFFER_ID_FIELDS = ['_id'] as const;
const LINK_ID_FIELDS = ['_id', 'user_id'] as const;
const CONVERSION_ID_FIELDS = ['_id', 'user_id', 'activation_event_id'] as const;
const ACTIVATION_ID_FIELDS = ['_id'] as const;
const COMPENSATION_ID_FIELDS = ['_id', 'user_id'] as const;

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

/** A value MongoDB projects into: a plain subdocument, not an array, a date or an id. */
function isSubdocument(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !(value instanceof Types.ObjectId)
  );
}

/**
 * What MongoDB returns for an inclusion selection: the named fields a row has,
 * and `_id`. A path one level down (`raw.released_at`) keeps the parent an
 * object that holds only the selected members, an empty one when the row's
 * parent holds none of them; a row whose parent is no subdocument has none.
 */
function project(row: Row, selection: unknown): Row {
  if (selection === undefined) return row;
  const out: Row = {};
  if ('_id' in row) out._id = row._id;
  for (const field of selectedFields(selection)) {
    const path = field.split('.');
    if (path.length > 2) {
      throw new Error('the fake reads a path one level down at most');
    }
    if (path.length === 1) {
      if (field in row) out[field] = row[field];
      continue;
    }
    const [head, member] = path;
    const nested = row[head];
    if (!isSubdocument(nested)) continue;
    const target = (out[head] ??= {}) as Row;
    if (member in nested) target[member] = nested[member];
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
  lean?: boolean;
};

/** A row a read answers without `lean()`: a document, not a plain object. */
class FakeDocument {
  constructor(row: Row) {
    Object.assign(this, row);
  }
}

/**
 * `$set` on one stored row, as MongoDB applies it: a top-level field, or a
 * member one level down whose parent is a subdocument or absent (the parent is
 * then made). A parent of another kind fails, as it does on MongoDB.
 */
function applySet(row: Row, set: Row): void {
  for (const [path, value] of Object.entries(set)) {
    const parts = path.split('.');
    if (parts.length > 2) {
      throw new Error('the fake writes a path one level down at most');
    }
    if (parts.length === 1) {
      row[path] = copyValue(value);
      continue;
    }
    const [head, member] = parts;
    if (!(head in row)) {
      row[head] = { [member]: copyValue(value) };
      continue;
    }
    const nested = row[head];
    if (!isSubdocument(nested)) {
      throw new Error(
        `the fake cannot set ${path} in a parent that is no subdocument`,
      );
    }
    nested[member] = copyValue(value);
  }
}

function matching(rows: Row[], filter: Row, state: QueryState): Row[] {
  let found = rows.filter((row) => mongoFilterMatches(row, filter));
  if (state.sort) found = sorted(found, state.sort);
  return found.map((row) => {
    const answer = project(copyRow(row), state.selection);
    return state.lean === true
      ? answer
      : (new FakeDocument(answer) as unknown as Row);
  });
}

/** A Mongoose query over the fake: each step returns the same query, and awaiting it runs the read. */
type FakeQuery = PromiseLike<unknown> & {
  exec(): Promise<unknown>;
  select(selection: unknown): FakeQuery;
  sort(spec: Record<string, 1 | -1>): FakeQuery;
  lean(): FakeQuery;
  setOptions(options: unknown): FakeQuery;
};

function modelQuery(
  answer: (state: QueryState) => unknown,
  selection?: unknown,
): FakeQuery {
  const state: QueryState = selection === undefined ? {} : { selection };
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
    lean: () => {
      state.lean = true;
      return query;
    },
    setOptions: (options) => {
      if (options !== undefined) {
        throw new Error('the fake reads no query options');
      }
      return query;
    },
  };
  return query;
}

/** One model over one list of rows: `findOne`, `find`, `countDocuments`, `exists` and `updateOne`, and nothing else. */
function fakeModel(rows: Row[]) {
  const findOne = (filter: Row, projection?: unknown): FakeQuery =>
    modelQuery((state) => matching(rows, filter, state)[0] ?? null, projection);
  return {
    findOne,
    find: (filter: Row): FakeQuery =>
      modelQuery((state) => matching(rows, filter, state)),
    countDocuments: (filter: Row): FakeQuery =>
      modelQuery(
        () => rows.filter((row) => mongoFilterMatches(row, filter)).length,
      ),
    // Built as Mongoose 9 builds it:
    // `findOne(filter).select({ _id: 1 }).lean().setOptions(options)`.
    exists: (filter: Row, options?: unknown): FakeQuery =>
      findOne(filter).select({ _id: 1 }).lean().setOptions(options),
    // The match and the write run together when the query is awaited, with no
    // await between them, so two stamps at once land one after the other.
    updateOne: (filter: Row, update: Row, options?: unknown): FakeQuery => {
      if (options !== undefined) {
        throw new Error('the fake reads no update options');
      }
      if (Object.keys(update).join() !== '$set') {
        throw new Error('the fake writes only a $set');
      }
      return modelQuery(() => {
        const row = rows.find((stored) => mongoFilterMatches(stored, filter));
        if (!row) return { acknowledged: true, matchedCount: 0 };
        applySet(row, { ...(update.$set as Row), updatedAt: new Date() });
        return { acknowledged: true, matchedCount: 1 };
      });
    },
  };
}

function fakeAdapter(
  offers: Row[],
  links: Row[],
  conversions: Row[],
  activations: Row[],
  compensations: Row[],
): MongoConversionIngestAdapter {
  return new MongoConversionIngestAdapter(
    fakeModel(offers) as never,
    fakeModel(links) as never,
    fakeModel(conversions) as never,
    fakeModel(activations) as never,
    fakeModel(compensations) as never,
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
    countDocuments: () => chain,
    exists: () => chain,
    updateOne: () => chain,
  };
  return new MongoConversionIngestAdapter(
    model as never,
    model as never,
    model as never,
    model as never,
    model as never,
  );
}

describe('MongoConversionIngestAdapter on the fake store (CI)', () => {
  const offers: Row[] = [];
  const links: Row[] = [];
  const conversions: Row[] = [];
  const activations: Row[] = [];
  const compensations: Row[] = [];

  describeConversionIngestPortContract('fake store', () => ({
    port: () =>
      fakeAdapter(offers, links, conversions, activations, compensations),
    reset: async () => {
      offers.length = 0;
      links.length = 0;
      conversions.length = 0;
      activations.length = 0;
      compensations.length = 0;
    },
    storeOffers: async (rows) => {
      offers.push(...rows.map((row) => stored(row, OFFER_ID_FIELDS)));
    },
    storeLinks: async (rows) => {
      links.push(...rows.map((row) => stored(row, LINK_ID_FIELDS)));
    },
    storeConversions: async (rows) => {
      conversions.push(...rows.map((row) => stored(row, CONVERSION_ID_FIELDS)));
    },
    storedConversions: async () => conversions.map(copyRow),
    storeActivations: async (rows) => {
      activations.push(...rows.map((row) => stored(row, ACTIVATION_ID_FIELDS)));
    },
    storeCompensations: async (rows) => {
      compensations.push(
        ...rows.map((row) => stored(row, COMPENSATION_ID_FIELDS)),
      );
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
      [
        'networkOrderRow',
        (a) => a.networkOrderRow('optimise', 'OPT-1', [1, 2]),
      ],
      [
        'postbackPredecessor',
        (a) => a.postbackPredecessor(7001, 'involve', null),
      ],
      ['pinnedFxRow', (a) => a.pinnedFxRow(7001)],
      ['manualAttributionRow', (a) => a.manualAttributionRow(7001)],
      ['conversionRow', (a) => a.conversionRow(7001)],
      ['involveConversionRow', (a) => a.involveConversionRow(7001)],
      ['conversionRowCount', (a) => a.conversionRowCount(7001)],
      ['claimAttachRow', (a) => a.claimAttachRow(7001)],
      [
        'stampPartnerStatus',
        (a) => a.stampPartnerStatus(7001, 'involve', 'paid'),
      ],
      [
        'stampPartnerPaidTime',
        (a) => a.stampPartnerPaidTime(7001, new Date('2026-11-09T05:00:00Z')),
      ],
      [
        'stampApprovedTime',
        (a) =>
          a.stampApprovedTime(
            7001,
            'involve',
            new Date('2026-11-09T05:00:00Z'),
            null,
          ),
      ],
      [
        'stampReleaseRefusal',
        (a) =>
          a.stampReleaseRefusal(7001, {
            at: new Date('2026-11-09T05:00:00Z'),
            reason: 'lifecycle_rejected',
            by: 'Synthetic Reviewer',
          }),
      ],
      [
        'orderCompensation',
        (a) => a.orderCompensation(MEMBER, ['ORDER-11111111']),
      ],
      [
        'ownedManualOfferActivation',
        (a) =>
          a.ownedManualOfferActivation(
            '6466a0000000000000001201',
            MEMBER,
            4400,
            new Date('2026-11-17T05:00:00Z'),
          ),
      ],
      ['activationEvent', (a) => a.activationEvent('6466a0000000000000001201')],
    ])('from %s reaches the caller as it came', async (_name, call) => {
      const storeError = Object.assign(new Error('mongo down'), { code: 6 });
      await expect(call(brokenAdapter(storeError))).rejects.toBe(storeError);
    });
  });
});
