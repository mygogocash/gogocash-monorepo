import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * In-memory stand-ins for the four `customer-billing` adapters of #6404
 * Part 1b: the REAL adapters run over them in CI, where the real-MongoDB
 * specs skip. Each model answers exactly the chains the adapters build, and
 * any other method is missing:
 *
 * - `User`: `find(filter).select(fields).limit(n).lean().exec()` and
 *   `findById(id).select(fields).lean().exec()`, or `findById(id).lean()`
 *   awaited;
 * - `GoGoPassBillingEvent`: `find(filter).select(fields).sort(spec)
 *   .skip(n).limit(n).lean().exec()`, `countDocuments(filter).exec()`,
 *   `findOne(filter).select(fields).sort(spec).lean().exec()`,
 *   `create(doc)` and `collection.indexes()`;
 * - a connection whose `db.collection(name).indexes()` lists one
 *   collection's indexes.
 *
 * Filters run through `mongoFilterMatches`, which compares within one type
 * (an ObjectId equals only an equal ObjectId). Two things the real models do
 * before the server sees a value are done here too, and nothing else is cast:
 * `findById` casts its id to an ObjectId as Mongoose does (24 hex characters
 * in either case, any other text rejecting when the read runs), and the
 * `User` schema's `lowercase` and `trim` setters apply to the
 * `revenuecat_app_user_id` values a filter asks for. Sorts order a missing
 * field before any value, as MongoDB does. A unique index given to the
 * ledger refuses a second row with its key (inside its partial filter, a
 * missing field as null) with MongoDB's duplicate-key code. A missing
 * collection lists with MongoDB's NamespaceNotFound.
 *
 * Every call is logged with its chain. `failWith` makes every read and write
 * of a model reject (a store that is down).
 */
type Row = Record<string, unknown>;

export type FakeCall = { method: string; args: unknown[]; chain: unknown[][] };

/** An index as the store lists it. */
export type FakeIndex = Row & { name: string; key: Record<string, 1 | -1> };

/** MongoDB's duplicate-key refusal, as the driver raises it. */
class FakeDuplicateKeyError extends Error {
  readonly code = 11000;
  constructor(index: string) {
    super(`E11000 duplicate key error index: ${index}`);
    this.name = 'MongoServerError';
  }
}

/** MongoDB's NamespaceNotFound, as the driver raises it. */
class FakeNamespaceNotFoundError extends Error {
  readonly code = 26;
  readonly codeName = 'NamespaceNotFound';
  constructor(collection: string) {
    super(`ns does not exist: ${collection}`);
    this.name = 'MongoServerError';
  }
}

/** A document a read that is not lean would answer. */
class FakeDocument {
  constructor(fields: Row) {
    Object.assign(this, fields);
  }
}

/** The store's own id index, which every collection lists first. */
export const FAKE_ID_INDEX: FakeIndex = { v: 2, key: { _id: 1 }, name: '_id_' };

/** MongoDB's order of the value types these reads sort. */
function typeRank(value: unknown): number {
  if (value === undefined || value === null) return 1;
  if (typeof value === 'number') return 2;
  if (typeof value === 'string') return 3;
  if (value instanceof Types.ObjectId) return 7;
  if (typeof value === 'boolean') return 8;
  if (value instanceof Date) return 9;
  throw new Error(`the fake store sorts no ${typeof value} value`);
}

function compareValues(left: unknown, right: unknown): number {
  const byType = typeRank(left) - typeRank(right);
  if (byType !== 0) return byType;
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() - right.getTime();
  }
  if (left instanceof Types.ObjectId && right instanceof Types.ObjectId) {
    return left.toHexString().localeCompare(right.toHexString());
  }
  if (typeof left === 'number' && typeof right === 'number') {
    return left - right;
  }
  if (typeof left === 'string' && typeof right === 'string') {
    return left < right ? -1 : left > right ? 1 : 0;
  }
  return 0;
}

function sortRows(rows: Row[], spec: Record<string, unknown>): Row[] {
  const keys = Object.entries(spec).map(([field, direction]) => {
    if (direction !== 1 && direction !== -1) {
      throw new Error(
        `the fake store sorts by 1 or -1, not ${String(direction)}`,
      );
    }
    return [field, direction] as const;
  });
  return [...rows].sort((left, right) => {
    for (const [field, direction] of keys) {
      const order = compareValues(left[field], right[field]) * direction;
      if (order !== 0) return order;
    }
    return 0;
  });
}

/** An inclusion projection given as a list of field names, plus `_id`. */
function project(row: Row, fields: string | undefined): Row {
  if (fields === undefined) return { ...row };
  if (typeof fields !== 'string') {
    throw new Error('the fake store reads a projection as a field list only');
  }
  const keep = new Set(['_id', ...fields.split(/\s+/).filter(Boolean)]);
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => keep.has(key)),
  );
}

/** One read's chain, logged on its call and run by `exec`. */
function readChain(
  call: FakeCall,
  run: (state: ReadState) => Promise<unknown>,
  allowed: readonly string[],
) {
  const state: ReadState = { lean: false };
  const chain: Record<string, unknown> = {};
  const step =
    (name: string, apply: (arg: unknown) => void) => (arg: unknown) => {
      call.chain.push([name, arg]);
      apply(arg);
      return chain;
    };
  const steps: Record<string, (arg: unknown) => void> = {
    select: (fields) => (state.select = fields as string),
    sort: (spec) => (state.sort = spec as Record<string, unknown>),
    skip: (n) => (state.skip = n as number),
    limit: (n) => (state.limit = n as number),
  };
  for (const name of allowed) chain[name] = step(name, steps[name]);
  chain.lean = () => {
    call.chain.push(['lean']);
    state.lean = true;
    return chain;
  };
  chain.exec = () => {
    call.chain.push(['exec']);
    return run(state);
  };
  chain.then = (
    onFulfilled?: (value: unknown) => unknown,
    onRejected?: (reason: unknown) => unknown,
  ) => {
    call.chain.push(['then']);
    return run(state).then(onFulfilled, onRejected);
  };
  return chain;
}

type ReadState = {
  select?: string;
  sort?: Record<string, unknown>;
  skip?: number;
  limit?: number;
  lean: boolean;
};

function answer(rows: Row[], state: ReadState): Row[] {
  let out = state.sort ? sortRows(rows, state.sort) : [...rows];
  if (state.skip !== undefined) out = out.slice(state.skip);
  if (state.limit !== undefined && state.limit > 0) {
    out = out.slice(0, state.limit);
  }
  return out.map((row) => {
    const projected = project(row, state.select);
    return state.lean ? projected : new FakeDocument(projected);
  }) as Row[];
}

/** The `User` schema's setters on the RevenueCat id, applied to a filter's values. */
function castUserFilter(filter: Row): Row {
  const setter = (value: unknown) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value;
  const condition = filter.revenuecat_app_user_id;
  if (condition === undefined) return filter;
  const cast =
    condition !== null &&
    typeof condition === 'object' &&
    Array.isArray((condition as Row).$in)
      ? {
          ...(condition as Row),
          $in: ((condition as Row).$in as unknown[]).map(setter),
        }
      : setter(condition);
  return { ...filter, revenuecat_app_user_id: cast };
}

/** Mongoose's cast of a `findById` id: an ObjectId, or 24 hex characters. */
function castId(id: unknown): Types.ObjectId {
  if (id instanceof Types.ObjectId) return id;
  if (typeof id === 'string' && /^[0-9a-fA-F]{24}$/.test(id)) {
    return new Types.ObjectId(id);
  }
  const error = new Error(`Cast to ObjectId failed for value "${String(id)}"`);
  error.name = 'CastError';
  throw error;
}

export class FakeUserModel {
  docs: Row[] = [];
  failWith: unknown = undefined;
  readonly calls: FakeCall[] = [];

  find(filter: Row) {
    const call: FakeCall = { method: 'find', args: [filter], chain: [] };
    this.calls.push(call);
    return readChain(
      call,
      async (state) => {
        if (this.failWith !== undefined) throw this.failWith;
        const cast = castUserFilter(filter);
        return answer(
          this.docs.filter((doc) => mongoFilterMatches(doc, cast)),
          state,
        );
      },
      ['select', 'limit'],
    );
  }

  findById(id: unknown) {
    const call: FakeCall = { method: 'findById', args: [id], chain: [] };
    this.calls.push(call);
    return readChain(
      call,
      async (state) => {
        const wanted = castId(id);
        if (this.failWith !== undefined) throw this.failWith;
        const found = this.docs.filter(
          (doc) => doc._id instanceof Types.ObjectId && doc._id.equals(wanted),
        );
        return answer(found.slice(0, 1), state)[0] ?? null;
      },
      ['select'],
    );
  }
}

export class FakeLedgerModel {
  docs: Row[] = [];
  failWith: unknown = undefined;
  /** The listed indexes; null while the collection does not exist. */
  indexList: FakeIndex[] | null = null;
  readonly calls: FakeCall[] = [];

  readonly collection = {
    indexes: async (): Promise<FakeIndex[]> => {
      this.calls.push({ method: 'collection.indexes', args: [], chain: [] });
      if (this.failWith !== undefined) throw this.failWith;
      if (this.indexList === null) {
        throw new FakeNamespaceNotFoundError('gogopass_billing_events');
      }
      return this.indexList.map((index) => ({ ...index }));
    },
  };

  find(filter: Row) {
    const call: FakeCall = { method: 'find', args: [filter], chain: [] };
    this.calls.push(call);
    return readChain(
      call,
      async (state) => {
        if (this.failWith !== undefined) throw this.failWith;
        return answer(this.matching(filter), state);
      },
      ['select', 'sort', 'skip', 'limit'],
    );
  }

  findOne(filter: Row) {
    const call: FakeCall = { method: 'findOne', args: [filter], chain: [] };
    this.calls.push(call);
    return readChain(
      call,
      async (state) => {
        if (this.failWith !== undefined) throw this.failWith;
        return answer(this.matching(filter), { ...state, limit: 1 })[0] ?? null;
      },
      ['select', 'sort'],
    );
  }

  countDocuments(filter: Row) {
    const call: FakeCall = {
      method: 'countDocuments',
      args: [filter],
      chain: [],
    };
    this.calls.push(call);
    return {
      exec: async (): Promise<number> => {
        call.chain.push(['exec']);
        if (this.failWith !== undefined) throw this.failWith;
        return this.matching(filter).length;
      },
    };
  }

  async create(doc: Row): Promise<Row> {
    this.calls.push({ method: 'create', args: [doc], chain: [] });
    if (this.failWith !== undefined) throw this.failWith;
    for (const index of this.indexList ?? []) {
      if (index.unique !== true) continue;
      const inScope = (row: Row) =>
        index.partialFilterExpression === undefined ||
        mongoFilterMatches(row, index.partialFilterExpression as Row);
      if (!inScope(doc)) continue;
      const keyOf = (row: Row) =>
        Object.keys(index.key).map((field) => row[field] ?? null);
      const wanted = keyOf(doc);
      const clash = this.docs.some(
        (row) =>
          inScope(row) &&
          keyOf(row).every((value, i) => compareValues(value, wanted[i]) === 0),
      );
      if (clash) throw new FakeDuplicateKeyError(index.name);
    }
    const row = { _id: new Types.ObjectId(), ...doc };
    this.docs.push(row);
    return row;
  }

  private matching(filter: Row): Row[] {
    return this.docs.filter((doc) => mongoFilterMatches(doc, filter));
  }
}

/** A connection whose database lists the indexes of named collections. */
export class FakeIndexConnection {
  /** Each collection's listed indexes; a name not here does not exist. */
  readonly collections = new Map<string, FakeIndex[]>();
  failWith: unknown = undefined;
  readonly calls: FakeCall[] = [];

  readonly db = {
    collection: (name: string) => ({
      indexes: async (): Promise<FakeIndex[]> => {
        this.calls.push({
          method: 'db.collection.indexes',
          args: [name],
          chain: [],
        });
        if (this.failWith !== undefined) throw this.failWith;
        const listed = this.collections.get(name);
        if (!listed) throw new FakeNamespaceNotFoundError(name);
        return listed.map((index) => ({ ...index }));
      },
    }),
  };
}

/** An index as MongoDB lists one built with these options. */
export function listedIndex(index: {
  key: Record<string, 1 | -1>;
  name: string;
  [option: string]: unknown;
}): FakeIndex {
  return { v: 2, ...index };
}
