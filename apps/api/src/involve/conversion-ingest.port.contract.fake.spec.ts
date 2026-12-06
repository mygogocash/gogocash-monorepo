import { Types } from 'mongoose';

import {
  MongoTransactionAdapter,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionPort } from 'src/data-access/transaction.port';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';
import {
  describeConversionIngestPortContract,
  writesOpenTogether,
} from './conversion-ingest.port.contract';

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
 *
 * For the helper-wrapped writes (Part 9) it also takes what the withdraw/
 * rules send, and no more: `updateOne` with a `$set`, an `$unset` or both, and
 * with no options or exactly `{ timestamps: false }` (then `updatedAt` stays),
 * answering the rows it matched and changed as the driver does; a
 * `findOneAndUpdate` with a plain object and exactly `{ upsert: true,
 * returnDocument: 'after' }`, which sets the object's fields on the first
 * matching row or stores a new row holding them, with its own times, as
 * Mongoose's upsert does; `findOne` with a sort in its options (the
 * brand-terms history); `findById` with exactly `{ lean: true }` (the merge
 * pointer); and `create` of one row, which refuses a second line under one
 * member's key with the store's duplicate-key code, as the collection's unique
 * index does.
 *
 * For the Keep writes (Part 10) `updateOne` also takes `{}` and exactly
 * `{ session }`, a session of the fake: inside its open transaction, or at
 * once when none is open (`FakeSession`); and its filter may hold
 * `{ $type: 'object' }` (`fakeFilterMatches`). The real
 * `MongoTransactionAdapter` runs over the fake's connection.
 */

const STORE_DOWN = 'database unavailable';

/** The one error the broken store raises, so a case can tell it from an error made from it. */
const STORE_ERROR = new Error(STORE_DOWN);

type Row = Record<string, unknown>;

const OFFER_ID_FIELDS = ['_id'] as const;
const LINK_ID_FIELDS = ['_id', 'user_id'] as const;
const CONVERSION_ID_FIELDS = ['_id', 'user_id', 'activation_event_id'] as const;
const ACTIVATION_ID_FIELDS = ['_id'] as const;
const COMPENSATION_ID_FIELDS = ['_id', 'user_id'] as const;
const MEMBER_ID_FIELDS = ['_id', 'merged_into_user_id'] as const;
const FEE_ID_FIELDS = ['_id'] as const;
const TERMS_ID_FIELDS = ['_id'] as const;

/** The store's duplicate-key code, as the line collection's unique index answers a second line under one member's key. */
const DUPLICATE_KEY = 11000;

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

/** A value as plain text a comparison can read: a date as its time, an id as its hex. */
function canonical(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.getTime() };
  if (value instanceof Types.ObjectId) return { $oid: value.toHexString() };
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonical(item)]),
    );
  }
  return value;
}

const sameRow = (a: Row, b: Row): boolean =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** The options a sorted `findOne` takes: `{ sort }` and nothing else. */
function sortOption(options: unknown): Record<string, 1 | -1> | undefined {
  if (options === undefined) return undefined;
  const keys = Object.keys(options as Row);
  if (keys.join() !== 'sort') {
    throw new Error('the fake reads only a sort in the options of a read');
  }
  return (options as { sort: Record<string, 1 | -1> }).sort;
}

/** `$unset` on one stored row: top-level fields only. */
function applyUnset(row: Row, unset: Row): void {
  for (const path of Object.keys(unset)) {
    if (path.includes('.')) {
      throw new Error('the fake unsets top-level fields only');
    }
    delete row[path];
  }
}

/**
 * #6466 Part 10: a session of the fake, for the Keep writes. Its transaction
 * keeps its writes apart until it commits: a write on it lands on a copy of
 * the stored rows, made at the transaction's first write to them, so a read
 * outside it does not see them, and an abort, or a callback that throws,
 * leaves the stores as they were. A commit puts each copy in place of its
 * rows, in the same list, which the models hold. With no open transaction a
 * write on the session lands at once. `transaction` is the driver's open
 * transaction, replaced on every start, which `mongoTokenFor` and
 * `hasOpenMongoTransaction` read.
 *
 * A commit applies only the rows its transaction changed, each in place, so
 * two transactions that changed different rows both keep their change, as in
 * MongoDB. A row its transaction changed that another write changed since the
 * copy was made is a write conflict: the commit rejects, writes nothing and
 * leaves the stores as the other write left them (MongoDB refuses at the
 * write and the driver runs the callback again; the fake has no retry).
 */
class FakeSession {
  private staged = new Map<
    Row[],
    { originals: Row[]; base: Row[]; copy: Row[] }
  >();
  transaction: { isActive: boolean } | undefined;

  /** The rows a write on this session lands on: the transaction's copy, or `rows` when none is open. */
  target(rows: Row[]): Row[] {
    if (this.transaction?.isActive !== true) return rows;
    let entry = this.staged.get(rows);
    if (!entry) {
      entry = {
        originals: [...rows],
        base: rows.map(copyRow),
        copy: rows.map(copyRow),
      };
      this.staged.set(rows, entry);
    }
    return entry.copy;
  }

  startTransaction(): void {
    if (this.transaction?.isActive) {
      throw new Error('the fake opens one transaction at a time');
    }
    this.transaction = { isActive: true };
    this.staged = new Map();
  }

  async commitTransaction(): Promise<void> {
    const changes: Array<{ current: Row; copy: Row }> = [];
    for (const [rows, { originals, base, copy }] of this.staged) {
      originals.forEach((original, index) => {
        if (sameRow(copy[index], base[index])) return;
        if (!rows.includes(original) || !sameRow(original, base[index])) {
          this.close();
          throw new Error('the fake refuses a commit: write conflict');
        }
        changes.push({ current: original, copy: copy[index] });
      });
    }
    for (const { current, copy } of changes) {
      for (const key of Object.keys(current)) delete current[key];
      Object.assign(current, copy);
    }
    this.close();
  }

  async abortTransaction(): Promise<void> {
    this.close();
  }

  async withTransaction(fn: () => Promise<unknown>): Promise<unknown> {
    this.startTransaction();
    try {
      const result = await fn();
      await this.commitTransaction();
      return result;
    } finally {
      this.close();
    }
  }

  async endSession(): Promise<void> {
    this.close();
  }

  private close(): void {
    if (this.transaction) this.transaction.isActive = false;
    this.transaction = undefined;
    this.staged = new Map();
  }
}

/** The session of each `updateOne` sent with options, in order (`undefined`: none). */
const updateSessions: unknown[] = [];

/** The connection `MongoTransactionAdapter` opens its sessions on. */
const fakeConnection = {
  startSession: async (): Promise<FakeSession> => new FakeSession(),
};

/**
 * Whether `filter` keeps `row`, as MongoDB reads it. `mongoFilterMatches`
 * reads every condition but `{ $type: 'object' }`, which the note change
 * sends (Part 10); the fake reads that one here: a value that is a plain
 * object (not a list, a date or an id). A list is refused, as no test stores
 * one there and MongoDB reads it element by element.
 */
function fakeFilterMatches(row: Row, filter: Row): boolean {
  const rest: Row = {};
  for (const [path, condition] of Object.entries(filter)) {
    if (!sameRow({ v: condition }, { v: { $type: 'object' } })) {
      rest[path] = condition;
      continue;
    }
    let value: unknown = row;
    for (const key of path.split('.')) {
      value =
        value !== null && typeof value === 'object'
          ? (value as Row)[key]
          : undefined;
    }
    if (Array.isArray(value)) {
      throw new Error('the fake reads $type object on no list');
    }
    const isObject =
      value !== null &&
      typeof value === 'object' &&
      !(value instanceof Date) &&
      !(value instanceof Types.ObjectId);
    if (!isObject) return false;
  }
  return mongoFilterMatches(row, rest);
}

/**
 * One model over one list of rows: `findOne`, `find`, `countDocuments`,
 * `exists`, `updateOne`, `findOneAndUpdate`, `findById` and `create`, and
 * nothing else. `uniqueKey` names the fields a unique index covers, for the
 * line collection: a row whose key fields all hold a value refuses a second
 * row with the same values.
 */
function fakeModel(rows: Row[], uniqueKey: readonly string[] = []) {
  const findOne = (
    filter: Row | undefined,
    projection?: unknown,
    options?: unknown,
  ): FakeQuery => {
    const sort = sortOption(options);
    return modelQuery((state) => {
      const found = matching(rows, filter ?? {}, {
        ...state,
        ...(sort ? { sort } : {}),
      });
      return found[0] ?? null;
    }, projection ?? undefined);
  };
  return {
    findOne,
    find: (filter: Row, projection?: unknown): FakeQuery =>
      modelQuery((state) => matching(rows, filter, state), projection),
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
      const given = Object.keys((options ?? {}) as Row).join();
      const keepTime =
        given === 'timestamps' &&
        sameRow(options as Row, { timestamps: false });
      const session = (options as { session?: unknown } | undefined)?.session;
      if (given === 'session' && !(session instanceof FakeSession)) {
        throw new Error('the fake writes on no session but its own');
      }
      if (given !== '' && given !== 'session' && !keepTime) {
        throw new Error(
          'the fake reads no update options but timestamps off or a session',
        );
      }
      if (options !== undefined) updateSessions.push(session);
      const operators = Object.keys(update);
      if (
        operators.length === 0 ||
        operators.some((key) => key !== '$set' && key !== '$unset')
      ) {
        throw new Error('the fake writes only a $set and an $unset');
      }
      return modelQuery(() => {
        const target =
          session instanceof FakeSession ? session.target(rows) : rows;
        const row = target.find((stored) => fakeFilterMatches(stored, filter));
        if (!row) {
          return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
        }
        const before = copyRow(row);
        if (update.$set) applySet(row, update.$set as Row);
        if (update.$unset) applyUnset(row, update.$unset as Row);
        if (!keepTime) applySet(row, { updatedAt: new Date() });
        return {
          acknowledged: true,
          matchedCount: 1,
          modifiedCount: sameRow(before, row) ? 0 : 1,
        };
      });
    },
    // Mongoose wraps a plain object in a `$set`; an upsert stores the
    // filter's equality fields and the object, with its own times.
    findOneAndUpdate: (
      filter: Row,
      update: Row,
      options: unknown,
    ): FakeQuery => {
      if (!sameRow(options as Row, { upsert: true, returnDocument: 'after' })) {
        throw new Error('the fake upserts only with returnDocument after');
      }
      if (Object.keys(update).some((key) => key.startsWith('$'))) {
        throw new Error('the fake upserts only a plain object');
      }
      return modelQuery((state) => {
        let row = rows.find((stored) => mongoFilterMatches(stored, filter));
        const now = new Date();
        if (row) {
          applySet(row, { ...update, updatedAt: now });
        } else {
          row = {
            _id: new Types.ObjectId(),
            ...copyRow(filter),
            ...copyRow(update),
            createdAt: now,
            updatedAt: now,
          };
          rows.push(row);
        }
        const answer = copyRow(row);
        return state.lean === true
          ? answer
          : (new FakeDocument(answer) as unknown as Row);
      });
    },
    // `findById(id, projection, { lean: true })`, awaited as it comes.
    findById: (id: unknown, projection: unknown, options: unknown) => {
      if (!sameRow(options as Row, { lean: true })) {
        throw new Error('the fake reads a member by id only lean');
      }
      return modelQuery(
        (state) =>
          matching(rows, { _id: id }, { ...state, lean: true })[0] ?? null,
        projection,
      );
    },
    create: async (doc: unknown): Promise<Row> => {
      if (Array.isArray(doc)) {
        throw new Error('the fake creates one row, with no session');
      }
      const row: Row = {
        _id: new Types.ObjectId(),
        ...copyRow(doc as Row),
      };
      if (
        uniqueKey.length > 0 &&
        uniqueKey.every(
          (key) =>
            typeof row[key] === 'string' || row[key] instanceof Types.ObjectId,
        ) &&
        rows.some((stored) =>
          uniqueKey.every((key) =>
            sameRow({ v: stored[key] }, { v: row[key] }),
          ),
        )
      ) {
        throw Object.assign(
          new Error('E11000 duplicate key error (the fake line key)'),
          { code: DUPLICATE_KEY },
        );
      }
      const now = new Date();
      row.createdAt = now;
      row.updatedAt = now;
      rows.push(row);
      return copyRow(row);
    },
  };
}

/** The stores one adapter runs on. */
type FakeStores = {
  offers: Row[];
  links: Row[];
  conversions: Row[];
  activations: Row[];
  compensations: Row[];
  members: Row[];
  fees: Row[];
  termsVersions: Row[];
};

/** The line collection's unique key: one line per member and key. */
const LINE_KEY = ['user_id', 'idempotency_key'] as const;

function fakeAdapter(
  stores: FakeStores,
  termsVersions?: unknown,
): MongoConversionIngestAdapter {
  return new MongoConversionIngestAdapter(
    fakeModel(stores.offers) as never,
    fakeModel(stores.links) as never,
    fakeModel(stores.conversions) as never,
    fakeModel(stores.activations) as never,
    fakeModel(stores.compensations, LINE_KEY) as never,
    fakeModel(stores.members) as never,
    fakeModel(stores.fees) as never,
    (termsVersions ?? fakeModel(stores.termsVersions)) as never,
  );
}

/** A model whose every call fails with `error`, as a database that is down. */
function brokenModel(error: Error) {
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
  return {
    findOne: () => chain,
    find: () => chain,
    countDocuments: () => chain,
    exists: () => chain,
    updateOne: () => chain,
    findOneAndUpdate: () => chain,
    findById: () => chain,
    create: () => down(),
  };
}

/** An adapter whose every model fails with `error`. */
function brokenAdapter(error: Error): MongoConversionIngestAdapter {
  const model = brokenModel(error);
  return new MongoConversionIngestAdapter(
    model as never,
    model as never,
    model as never,
    model as never,
    model as never,
    model as never,
    model as never,
    model as never,
  );
}

describe('MongoConversionIngestAdapter on the fake store (CI)', () => {
  const stores: FakeStores = {
    offers: [],
    links: [],
    conversions: [],
    activations: [],
    compensations: [],
    members: [],
    fees: [],
    termsVersions: [],
  };

  describeConversionIngestPortContract('fake store', () => ({
    port: () => fakeAdapter(stores),
    reset: async () => {
      for (const rows of Object.values(stores)) rows.length = 0;
    },
    storeOffers: async (rows) => {
      stores.offers.push(...rows.map((row) => stored(row, OFFER_ID_FIELDS)));
    },
    storeLinks: async (rows) => {
      stores.links.push(...rows.map((row) => stored(row, LINK_ID_FIELDS)));
    },
    storeConversions: async (rows) => {
      stores.conversions.push(
        ...rows.map((row) => stored(row, CONVERSION_ID_FIELDS)),
      );
    },
    storedConversions: async () => stores.conversions.map(copyRow),
    storeActivations: async (rows) => {
      stores.activations.push(
        ...rows.map((row) => stored(row, ACTIVATION_ID_FIELDS)),
      );
    },
    storeCompensations: async (rows) => {
      stores.compensations.push(
        ...rows.map((row) => stored(row, COMPENSATION_ID_FIELDS)),
      );
    },
    storedAdjustments: async () => stores.compensations.map(copyRow),
    storeMembers: async (rows) => {
      stores.members.push(...rows.map((row) => stored(row, MEMBER_ID_FIELDS)));
    },
    storeFeeStructures: async (rows) => {
      stores.fees.push(...rows.map((row) => stored(row, FEE_ID_FIELDS)));
    },
    storeTermsVersions: async (rows) => {
      stores.termsVersions.push(
        ...rows.map((row) => stored(row, TERMS_ID_FIELDS)),
      );
    },
    brokenPort: () => brokenAdapter(STORE_ERROR),
    expectStoreFailure: (caught) => expect(caught).toBe(STORE_ERROR),
    portWithFailingTermsHistory: () =>
      fakeAdapter(stores, brokenModel(new Error(STORE_DOWN))),
    transactions: () => new MongoTransactionAdapter(fakeConnection as never),
    callerTransaction: async (fn) => {
      const session = await fakeConnection.startSession();
      try {
        session.startTransaction();
        try {
          await fn(mongoTokenFor(session as never));
        } catch (error) {
          await session.abortTransaction();
          throw error;
        }
        await session.commitTransaction();
      } finally {
        await session.endSession();
      }
    },
    idleSession: async (fn) => {
      const session = await fakeConnection.startSession();
      try {
        await fn(session as never);
      } finally {
        await session.endSession();
      }
    },
  }));

  it("sends each Keep write on the caller's idle session, and on none without one (#6466 Part 10)", async () => {
    for (const rows of Object.values(stores)) rows.length = 0;
    updateSessions.length = 0;
    const port = fakeAdapter(stores);
    const session = await fakeConnection.startSession();
    const keep = {
      keptBy: 'Synthetic Keeper',
      note: 'A note',
      now: new Date(),
    };
    const change = {
      by: 'Synthetic Editor',
      note: 'Another note',
      now: new Date(),
      version: 0,
      legacy: null,
    };

    await port.recordHoldKeep(7001, keep, null, session as never);
    await port.recordHoldKeepNote(7001, change, null, session as never);
    await port.recordHoldKeep(7001, keep, null);
    await port.recordHoldKeepNote(7001, change, null);

    expect(updateSessions).toHaveLength(4);
    expect(updateSessions[0]).toBe(session);
    expect(updateSessions[1]).toBe(session);
    expect(updateSessions[2]).toBeUndefined();
    expect(updateSessions[3]).toBeUndefined();
    await session.endSession();
  });

  it('a commit applies only the rows its transaction changed, and refuses a row another write changed since (#6466 Part 10)', async () => {
    for (const rows of Object.values(stores)) rows.length = 0;
    const holdRow = (id: number): Row => ({
      _id: new Types.ObjectId(`6466a${String(id).padStart(19, '0')}`),
      conversion_id: 7000 + id,
      source: 'involve',
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
      raw: { partner_field: 'synthetic partner payload' },
    });
    const keep = (by: string) => ({
      keptBy: by,
      note: 'A note',
      now: new Date('2026-11-20T05:00:00.000Z'),
    });
    const first = await fakeConnection.startSession();
    const second = await fakeConnection.startSession();
    stores.conversions.push(holdRow(1), holdRow(3));
    const port = fakeAdapter(stores);
    const keptOf = (conversionId: number) =>
      (
        stores.conversions.find(
          (stored) => stored.conversion_id === conversionId,
        )?.hold_keep as { by?: string } | undefined
      )?.by;

    // Different rows: both commits keep their Keep, in either order.
    first.startTransaction();
    second.startTransaction();
    await port.recordHoldKeep(
      7001,
      keep('First'),
      mongoTokenFor(first as never),
    );
    await port.recordHoldKeep(
      7003,
      keep('Second'),
      mongoTokenFor(second as never),
    );
    await first.commitTransaction();
    await second.commitTransaction();
    expect(keptOf(7001)).toBe('First');
    expect(keptOf(7003)).toBe('Second');

    // The same row: the later commit refuses and writes none of its staged
    // rows, not even the row ahead of the conflict, which an independent hold
    // stored before 7001 shows (a commit that applied each row as it checked
    // it would keep the Keep on 7002 and then refuse).
    stores.conversions.length = 0;
    stores.conversions.push(holdRow(2), holdRow(1));
    first.startTransaction();
    second.startTransaction();
    await port.recordHoldKeep(
      7001,
      keep('First'),
      mongoTokenFor(first as never),
    );
    await port.recordHoldKeep(
      7002,
      keep('Second'),
      mongoTokenFor(second as never),
    );
    await port.recordHoldKeep(
      7001,
      keep('Second'),
      mongoTokenFor(second as never),
    );
    await first.commitTransaction();
    await expect(second.commitTransaction()).rejects.toThrow('write conflict');
    expect(stores.conversions).toHaveLength(2);
    expect(keptOf(7001)).toBe('First');
    expect(keptOf(7002)).toBeUndefined();
    await first.endSession();
    await second.endSession();
  });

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

    // #6466 Part 9: each helper-wrapped write and the upsert let the store's
    // error through as it came (the cashback lock only when told to fail
    // closed), with the switches it needs on.
    describe('the helper-wrapped writes and the legacy upsert (Part 9)', () => {
      const SWITCHES = [
        'CASHBACK_LOCK_ENABLED',
        'PARTNER_REVERSAL_LINE_ENABLED',
      ] as const;
      const saved: Partial<Record<string, string>> = {};
      beforeEach(() => {
        for (const key of SWITCHES) {
          saved[key] = process.env[key];
          process.env[key] = '1';
        }
      });
      afterEach(() => {
        for (const key of SWITCHES) {
          if (saved[key] === undefined) delete process.env[key];
          else process.env[key] = saved[key];
        }
      });
      const silent = { log: () => undefined, warn: () => undefined };
      const shop = {
        conversion_id: 7001,
        source: 'involve',
        offer_id: 5031,
        merchant_id: 103877,
        adv_sub5: '123456789|PREFERRED|ORDERED_IN_SAME_SHOP',
      };

      it.each<
        [string, (adapter: MongoConversionIngestAdapter) => Promise<unknown>]
      >([
        [
          'upsertLegacyConversion',
          (a) =>
            a.upsertLegacyConversion(7001, {
              conversion_id: 7001,
              source: 'involve',
            }),
        ],
        [
          'stampUpsizeSnapshot',
          (a) =>
            a.stampUpsizeSnapshot(
              { conversion_id: 7001, source: 'involve' },
              new Date('2026-11-01T05:00:00Z'),
            ),
        ],
        [
          'stampPurchaseTerms',
          (a) =>
            a.stampPurchaseTerms(
              { conversion_id: 7001, source: 'involve' },
              new Date('2026-11-01T05:00:00Z'),
              () => undefined,
            ),
        ],
        ['stampProviderShop', (a) => a.stampProviderShop(shop)],
        [
          'lockConfirmedCashback, told to fail closed',
          (a) =>
            a.lockConfirmedCashback(
              { conversion_id: 7001, source: 'involve' },
              'before_write',
              silent,
              true,
            ),
        ],
        [
          'applyPartnerReversal',
          (a) =>
            a.applyPartnerReversal(
              {
                conversion_id: 7001,
                source: 'involve',
                conversion_status: 'rejected',
              },
              { adapter: 'postback', authoritative: false },
            ),
        ],
      ])('from %s reaches the caller as it came', async (_name, call) => {
        const storeError = Object.assign(new Error('mongo down'), { code: 6 });
        await expect(call(brokenAdapter(storeError))).rejects.toBe(storeError);
      });
    });
  });

  // #6466 Part 9: what only the adapter's own wiring decides. The service
  // handed each rule `feeRateModel ?? null`, `brandTermsVersionModel ?? null`
  // and `walletAdjustmentModel ?? null`, and always the User model; the
  // adapter hands its own the same way.
  describe('the helper-wrapped writes on an adapter built without a model (Part 9)', () => {
    const MEMBER = '6466a0000000000000000901';
    const ORDER = new Types.ObjectId('6466a0000000000000000701');
    const SWITCHES = [
      'CASHBACK_LOCK_ENABLED',
      'PARTNER_REVERSAL_LINE_ENABLED',
      'BRAND_TERMS_HISTORY_FROM',
      'PAID_ONLY_WITHDRAW_FROM',
      'MAX_CAP_ENFORCE_FROM',
      'UPSIZE_MAX_CAP_ENFORCE_FROM',
    ] as const;
    const saved: Partial<Record<string, string>> = {};
    beforeEach(() => {
      for (const key of SWITCHES) {
        saved[key] = process.env[key];
        delete process.env[key];
      }
    });
    afterEach(() => {
      for (const key of SWITCHES) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    });

    /** MEMBER's Involve order 7001: Confirmed, a 20% fee and a Max cap that is Off, a payout of 100, first stored on 2 Nov. */
    const order = (over: Row = {}): Row => ({
      _id: ORDER,
      conversion_id: 7001,
      source: 'involve',
      conversion_status: 'approved',
      user_id: new Types.ObjectId(MEMBER),
      aff_sub1: `user_id:${MEMBER}`,
      offer_id: 10,
      merchant_id: 77,
      offer_name: 'Synthetic Shop',
      currency: 'THB',
      payout: 100,
      terms_fee_percent: 20,
      terms_max_cap: 0,
      datetime_conversion: new Date('2026-11-02T05:00:00Z'),
      createdAt: new Date('2026-11-02T05:00:00Z'),
      updatedAt: new Date('2026-11-02T05:00:00Z'),
      ...over,
    });
    const offers = (): Row[] => [
      {
        _id: new Types.ObjectId('6466a0000000000000001352'),
        offer_id: 10,
        source: 'involve',
        max_cap: 50,
        commission_store: '8%',
      },
    ];
    const fees = (): Row[] => [
      {
        _id: new Types.ObjectId('6466a0000000000000001301'),
        system: 20,
        max_cap: 30,
      },
    ];
    const notice = { conversion_id: 7001, source: 'involve' };

    /** An adapter over these rows, with `wired` choosing which of the last four models it is built with. */
    function adapterOver(
      rows: {
        conversions: Row[];
        lines: Row[];
        members: Row[];
        versions: Row[];
      },
      wired: {
        lines?: boolean;
        users?: boolean;
        fees?: boolean;
        versions?: boolean;
      },
    ): MongoConversionIngestAdapter {
      return new MongoConversionIngestAdapter(
        fakeModel(offers()) as never,
        fakeModel([]) as never,
        fakeModel(rows.conversions) as never,
        fakeModel([]) as never,
        (wired.lines === false
          ? undefined
          : fakeModel(rows.lines, LINE_KEY)) as never,
        (wired.users === false ? undefined : fakeModel(rows.members)) as never,
        (wired.fees === false ? undefined : fakeModel(fees())) as never,
        (wired.versions === false
          ? undefined
          : fakeModel(rows.versions)) as never,
      );
    }
    const rows = (over: Row = {}) => ({
      conversions: [order(over)],
      lines: [] as Row[],
      members: [{ _id: new Types.ObjectId(MEMBER) }],
      versions: [
        {
          _id: new Types.ObjectId('6466a0000000000000001403'),
          scope: 'fee_structure',
          effective_from: new Date('2026-11-03T05:00:00Z'),
          before: { fee_percent: 15, global_max_cap: 80 },
        },
      ],
    });

    it('refuses to judge a reversal without the User model, naming it, before any read', async () => {
      process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
      const stored = rows();
      const adapter = new MongoConversionIngestAdapter(
        brokenModel(new Error(STORE_DOWN)) as never,
        brokenModel(new Error(STORE_DOWN)) as never,
        brokenModel(new Error(STORE_DOWN)) as never,
        brokenModel(new Error(STORE_DOWN)) as never,
        brokenModel(new Error(STORE_DOWN)) as never,
      );

      await expect(
        adapter.applyPartnerReversal(
          { ...notice, conversion_status: 'rejected' },
          { adapter: 'postback', authoritative: false },
        ),
      ).rejects.toThrow(/User model/);
      await expect(
        adapterOver(stored, { users: false }).applyPartnerReversal(
          { ...notice, conversion_status: 'approved' },
          { adapter: 'authoritative_pull', authoritative: true },
        ),
      ).rejects.toThrow(/User model/);
      expect(stored.conversions).toEqual([order()]);
    });

    it('takes a reversal back on the User, FeeRate and WalletAdjustment models it was built with', async () => {
      process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
      const stored = rows({ terms_max_cap: 50 });

      await expect(
        adapterOver(stored, {}).applyPartnerReversal(
          {
            ...notice,
            aff_sub1: `user_id:${MEMBER}`,
            conversion_status: 'rejected',
            rejection_reason_type: 'cancelled_or_returned',
          },
          { adapter: 'postback', authoritative: false },
        ),
      ).resolves.toEqual({
        refuseNotice: true,
        outcome: 'take_back_recorded',
        episode: 1,
        amount: 50,
        currency: 'THB',
      });
      expect(stored.lines).toHaveLength(1);
    });

    it('hands the take-back no Fee Structure without the FeeRate model: it cannot price the line', async () => {
      process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
      const stored = rows({ terms_max_cap: 50 });

      await expect(
        adapterOver(stored, { fees: false }).applyPartnerReversal(
          {
            ...notice,
            aff_sub1: `user_id:${MEMBER}`,
            conversion_status: 'rejected',
          },
          { adapter: 'postback', authoritative: false },
        ),
      ).resolves.toEqual({
        refuseNotice: false,
        outcome: 'take_back_skipped',
        reason: 'fee_unreadable',
      });
      expect(stored.lines).toEqual([]);
    });

    it('hands the take-back no line store without the WalletAdjustment model', async () => {
      process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
      const stored = rows({ terms_max_cap: 50 });

      await expect(
        adapterOver(stored, { lines: false }).applyPartnerReversal(
          {
            ...notice,
            aff_sub1: `user_id:${MEMBER}`,
            conversion_status: 'rejected',
          },
          { adapter: 'postback', authoritative: false },
        ),
      ).resolves.toEqual({
        refuseNotice: false,
        outcome: 'take_back_skipped',
        reason: 'line_store_missing',
      });
      expect(stored.conversions).toEqual([order({ terms_max_cap: 50 })]);
    });

    it('counts a line the store refuses as a duplicate of its key as written, and opens the order', async () => {
      process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
      const stored = rows({ terms_max_cap: 50 });
      // A racing writer stored the line after this one looked for it: the
      // look finds nothing and the store refuses the create by its key.
      const racedLines = {
        findOne: () => ({ lean: async () => null }),
        create: async () => {
          throw Object.assign(new Error('E11000 duplicate key error'), {
            code: DUPLICATE_KEY,
          });
        },
      };
      const adapter = new MongoConversionIngestAdapter(
        fakeModel(offers()) as never,
        fakeModel([]) as never,
        fakeModel(stored.conversions) as never,
        fakeModel([]) as never,
        racedLines as never,
        fakeModel(stored.members) as never,
        fakeModel(fees()) as never,
        fakeModel(stored.versions) as never,
      );

      await expect(
        adapter.applyPartnerReversal(
          {
            ...notice,
            aff_sub1: `user_id:${MEMBER}`,
            conversion_status: 'rejected',
          },
          { adapter: 'postback', authoritative: false },
        ),
      ).resolves.toMatchObject({
        refuseNotice: true,
        outcome: 'take_back_recorded',
      });
      expect(stored.conversions[0].partner_reversal_count).toBe(1);
      expect(stored.conversions[0].partner_reversal_open_at).toBeInstanceOf(
        Date,
      );
    });

    it('locks an order whose cap is Off at the Fee Structure limit it was built with, and reads no limit without the FeeRate model', async () => {
      process.env.CASHBACK_LOCK_ENABLED = '1';
      const wired = rows();
      const lines: string[] = [];
      const logger = {
        log: (m: string) => lines.push(`log ${m}`),
        warn: (m: string) => lines.push(`warn ${m}`),
      };
      await adapterOver(wired, {}).lockConfirmedCashback(
        notice,
        'after_write',
        logger,
        false,
      );
      expect(wired.conversions[0].locked_cashback).toBe(30);

      const bare = rows();
      await adapterOver(bare, { fees: false }).lockConfirmedCashback(
        notice,
        'after_write',
        logger,
        false,
      );
      expect(bare.conversions[0].locked_cashback).toBeUndefined();
      expect(lines).toEqual([
        'log cashback_locked conversion_id=7001 stage=after_write',
        'warn cashback_not_locked conversion_id=7001 stage=after_write reason=fee_limit_unreadable',
      ]);
    });

    it('saves the terms the history replaced with the BrandTermsVersion model, the live ones without it, and none without the FeeRate model', async () => {
      process.env.BRAND_TERMS_HISTORY_FROM = '2026-11-01T00:00:00.000Z';
      const from = new Date('2026-11-01T05:00:00Z');
      const unexpected = (m: string) => {
        throw new Error(m);
      };
      const terms = (row: Row) => ({
        fee: row.terms_fee_percent,
        cap: row.terms_max_cap,
        rate: row.terms_member_rate,
      });
      const pending = { conversion_status: 'pending' };

      const withHistory = rows(pending);
      delete withHistory.conversions[0].terms_fee_percent;
      delete withHistory.conversions[0].terms_max_cap;
      await expect(
        adapterOver(withHistory, {}).stampPurchaseTerms(
          notice,
          from,
          unexpected,
        ),
      ).resolves.toBe('stamped');
      expect(terms(withHistory.conversions[0])).toEqual({
        fee: 15,
        cap: 50,
        rate: 8,
      });

      const live = rows(pending);
      delete live.conversions[0].terms_fee_percent;
      delete live.conversions[0].terms_max_cap;
      await expect(
        adapterOver(live, { versions: false }).stampPurchaseTerms(
          notice,
          from,
          unexpected,
        ),
      ).resolves.toBe('stamped');
      expect(terms(live.conversions[0])).toEqual({ fee: 20, cap: 50, rate: 8 });

      // With the history off, nothing stands in for the live Fee Structure.
      delete process.env.BRAND_TERMS_HISTORY_FROM;
      const noFee = rows(pending);
      delete noFee.conversions[0].terms_fee_percent;
      delete noFee.conversions[0].terms_max_cap;
      await expect(
        adapterOver(noFee, { fees: false }).stampPurchaseTerms(
          notice,
          from,
          unexpected,
        ),
      ).resolves.toBe('fee_missing');
      expect(noFee.conversions[0].terms_fee_percent).toBeUndefined();
    });
  });
});

/**
 * `writesOpenTogether` holds every run open until all have written, and when a
 * write fails it rolls the other runs back and settles them before it rejects,
 * so no transaction is left open for the next test (#6466 Part 10, fix round 2).
 */
describe('writesOpenTogether', () => {
  /** A transaction port that counts the runs open, and which committed. */
  const countingPort = () => {
    const state = { open: 0, committed: 0, rolledBack: 0 };
    const transactions: TransactionPort = {
      async run(fn) {
        state.open += 1;
        try {
          const result = await fn({ kind: 'transaction-token' });
          state.committed += 1;
          return result;
        } catch (error) {
          state.rolledBack += 1;
          throw error;
        } finally {
          state.open -= 1;
        }
      },
    };
    return { state, transactions };
  };

  it('commits neither run before both have written', async () => {
    const { state, transactions } = countingPort();
    const committedAtSecondWrite: number[] = [];
    const answers = await writesOpenTogether(transactions, [
      async () => true,
      async () => {
        await new Promise((resolve) => setImmediate(resolve));
        committedAtSecondWrite.push(state.committed);
        return false;
      },
    ]);
    expect(answers).toEqual([true, false]);
    expect(committedAtSecondWrite).toEqual([0]);
    expect(state).toEqual({ open: 0, committed: 2, rolledBack: 0 });
  });

  it('rolls back the run that already wrote, and leaves none open, when the other write rejects', async () => {
    const { state, transactions } = countingPort();
    const refusal = new Error('the second write refused');
    await expect(
      writesOpenTogether(transactions, [
        async () => true,
        async () => {
          await new Promise((resolve) => setImmediate(resolve));
          throw refusal;
        },
      ]),
    ).rejects.toBe(refusal);
    expect(state).toEqual({ open: 0, committed: 0, rolledBack: 2 });
  });

  it('rejects with the first failure when the run itself fails before it writes', async () => {
    const { state, transactions } = countingPort();
    const refusal = new Error('the run refused');
    let calls = 0;
    const refusing: TransactionPort = {
      async run(fn) {
        calls += 1;
        if (calls === 2) throw refusal;
        return transactions.run(fn);
      },
    };
    await expect(
      writesOpenTogether(refusing, [async () => true, async () => true]),
    ).rejects.toBe(refusal);
    expect(state.open).toBe(0);
    expect(state.committed).toBe(0);
  });
});
