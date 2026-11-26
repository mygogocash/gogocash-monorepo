import mongoose, { Types } from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import {
  BrandRoute,
  BrandRouteSchema,
} from 'src/brand/schemas/brand-route.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { exact } from 'src/offer/testing/exact-command-log';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { BrandGrouping, BrandGroupingSchema } from '../brand-grouping.schema';

/**
 * In-memory stand-ins for the four models `MongoBrandGroupingAdapter` holds
 * (Offer, Brand, BrandGrouping and BrandRoute), and a connection whose
 * sessions run transactions across all four stores, for the port's contract on
 * a store CI can run (#6402 Part 37). The real MongoDB specs skip in CI.
 *
 * Each model answers exactly the calls the adapter sends, the way Mongoose 9
 * answers them, and nothing else: a method, a chain step, an option or an
 * update operator outside the list below throws, so an adapter that adds one
 * fails instead of being ignored:
 * - offers: `find(filter, projection?)`, `updateOne(filter, update, options?)`,
 *   `countDocuments(filter)`;
 * - brands: `find(filter, projection?)`, `findById(id, projection?)`,
 *   `findOne(filter, projection?)`, `create([doc], options?)`,
 *   `updateOne(filter, update, options?)`, `deleteOne(filter, options?)` and
 *   the raw `collection.insertOne(doc, options?)`;
 * - groupings: `findOne(filter)`, `findById(id)`, `find(filter)`,
 *   `create([doc], options?)`, `deleteOne(filter)`, `countDocuments(filter)`,
 *   `findOneAndUpdate(filter, update, options)` and `updateOne(filter, update)`;
 * - routes: `countDocuments(filter)` and `find(filter, projection?)`;
 * - chains: `select`, `session`, `sort`, `limit`, `lean`, `exec`, in any order
 *   the call allows; every read must be lean, as every read of the service is;
 * - options: `session` and `returnDocument`; update operators: `$set` and
 *   `$unset`.
 *
 * Within those calls it answers what MongoDB would, so a changed argument is a
 * wrong answer, not a refusal. Filters are read by `mongoFilterMatches`, with
 * string and ObjectId ranges added and a dotted path read through an array of
 * sub-documents (`links.before_brand_id`), and values compare as MongoDB
 * compares them: an ObjectId equals only an equal ObjectId, a null in a filter
 * matches a missing field, and nothing is cast. A write acts on the first
 * matching row in the order rows were stored.
 *
 * As the schemas do: a create hydrates the row through the real schema (its
 * defaults and setters), refuses what it would refuse, stamps `createdAt` and
 * `updatedAt` with one time and sets `__v` to 0; every update stamps
 * `updatedAt`. The unique indexes hold: a brand's `brand_slug` (sparse) and a
 * grouping's `request_id`; a write that would break one fails with MongoDB's
 * duplicate-key code and changes nothing.
 *
 * A session's transaction keeps its writes apart until it commits: a read in
 * the session sees them, a read outside it does not, a callback that throws
 * leaves the stores as they were, and a write made outside the session while
 * the transaction is open stays whatever happens to it. Every call is kept in
 * `calls`, its arguments as exact JSON text in their key order, and each chain
 * step with its arguments. A broken store fails every call when it runs.
 */

export type Row = Record<string, unknown>;
export type GroupingStoreKind = 'offers' | 'brands' | 'groupings' | 'routes';
type Store = Map<string, Row>;
type Stores = Record<GroupingStoreKind, Store>;
const KINDS: readonly GroupingStoreKind[] = [
  'offers',
  'brands',
  'groupings',
  'routes',
];

const STORE_DOWN = 'the brand grouping store is down';

/** How a session shows in a call's text. */
export const IN_THE_RUN = '<the run session>';

export type FakeGroupingCall = {
  model: 'Offer' | 'Brand' | 'BrandGrouping' | 'BrandRoute';
  method: string;
  /** The call's arguments, as exact JSON text in their key order. */
  text: string;
  /** The chain the adapter built, in order, each step with its arguments. */
  chain: Array<[string, ...unknown[]]>;
};

const RANGES = new Set(['$gt', '$gte', '$lt', '$lte']);

function refuse(what: string): never {
  throw new Error(`the fake brand grouping store takes no ${what}`);
}

/** A deep copy: plain objects and arrays copied, ObjectIds and dates kept as such. */
function copy<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Types.ObjectId) return value;
  if (Array.isArray(value)) return value.map((item) => copy(item)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, copy(inner)]),
    ) as T;
  }
  return value;
}

/** The store key of an id: its type and its value, so no type matches another. */
function keyOf(id: unknown): string {
  if (id instanceof Types.ObjectId) return `oid:${id.toHexString()}`;
  if (typeof id === 'string') return `text:${id}`;
  return `other:${JSON.stringify(id)}`;
}

function isOperators(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length > 0 &&
    Object.keys(value).every((key) => key.startsWith('$'))
  );
}

/** Documents are never hydrated by this fake, only created through the schema. */
type Hydrate = (row: Row) => { toObject(): unknown; validateSync(): unknown };
let hydrators: Record<GroupingStoreKind, Hydrate> | undefined;
function hydrator(kind: GroupingStoreKind): Hydrate {
  if (!hydrators) {
    const connection = mongoose.createConnection();
    const offers = connection.model(Offer.name, OfferSchema);
    const brands = connection.model(Brand.name, BrandSchema);
    const groupings = connection.model(BrandGrouping.name, BrandGroupingSchema);
    const routes = connection.model(BrandRoute.name, BrandRouteSchema);
    hydrators = {
      offers: (row) => new offers(row),
      brands: (row) => new brands(row),
      groupings: (row) => new groupings(row),
      routes: (row) => new routes(row),
    };
  }
  return hydrators[kind];
}

/** One value against a range, as MongoDB compares within one type. */
function inStringOrIdRange(value: unknown, op: string, operand: unknown) {
  const text = (each: unknown) =>
    each instanceof Types.ObjectId ? each.toHexString() : each;
  const left = text(value);
  const right = text(operand);
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  if (op === '$gt') return left > right;
  if (op === '$gte') return left >= right;
  if (op === '$lt') return left < right;
  return left <= right;
}

/**
 * The row as a filter reads it: a grouping's `links` is read as MongoDB reads
 * a dotted path through an array of sub-documents (`links.before_brand_id` is
 * the list of those values), and nothing else changes.
 */
function readable(kind: GroupingStoreKind, row: Row): Row {
  if (kind !== 'groupings' || !Array.isArray(row.links)) return row;
  const links = row.links as Row[];
  return {
    ...row,
    links: {
      offer_id: links.map((link) => link.offer_id),
      before_brand_id: links.map((link) => link.before_brand_id),
    },
  };
}

function matches(kind: GroupingStoreKind, row: Row, filter: Row): boolean {
  const seen = readable(kind, row);
  return Object.entries(filter).every(([key, condition]) => {
    if (
      isOperators(condition) &&
      Object.entries(condition).some(
        ([op, operand]) =>
          RANGES.has(op) &&
          (typeof operand === 'string' || operand instanceof Types.ObjectId),
      )
    ) {
      const value = (seen as Row)[key];
      return Object.entries(condition).every(([op, operand]) =>
        RANGES.has(op)
          ? inStringOrIdRange(value, op, operand)
          : mongoFilterMatches(seen, { [key]: { [op]: operand } }),
      );
    }
    return mongoFilterMatches(seen, { [key]: condition });
  });
}

/** Keeps `_id` and the named fields of a row, the ones it stores. */
function project(row: Row, fields: string | undefined): Row {
  if (!fields) return copy(row);
  const wanted = fields.split(/\s+/).filter(Boolean);
  if (wanted.some((name) => name.startsWith('-'))) refuse('excluding select');
  const out: Row = {};
  if ('_id' in row) out._id = copy(row._id);
  for (const name of wanted) {
    if (name !== '_id' && name in row) out[name] = copy(row[name]);
  }
  return out;
}

/** MongoDB's order of the values these sorts meet: nothing, then numbers, strings, dates. */
function compareValues(a: unknown, b: unknown): number {
  const rank = (value: unknown) => {
    if (value === undefined || value === null) return 0;
    if (typeof value === 'number') return 1;
    if (typeof value === 'string') return 2;
    if (value instanceof Date) return 3;
    return refuse(`sort over a value of type ${typeof value}`);
  };
  const byRank = rank(a) - rank(b);
  if (byRank !== 0) return byRank;
  if (a === undefined || a === null) return 0;
  const left = a instanceof Date ? a.getTime() : (a as number | string);
  const right = b instanceof Date ? b.getTime() : (b as number | string);
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

class FakeSession {
  private staged: Stores | null = null;
  active = false;
  touched: Record<GroupingStoreKind, Set<string>> | null = null;
  constructor(private readonly committed: Stores) {}

  /**
   * The transaction's rows: copied from the committed rows at its FIRST use,
   * as MongoDB takes a transaction's snapshot at its first operation, so a
   * write made outside it before that is part of what it sees.
   */
  get pending(): Stores | null {
    if (!this.active) return null;
    this.staged ??= Object.fromEntries(
      KINDS.map((kind) => [
        kind,
        new Map(
          [...this.committed[kind]].map(([key, row]) => [key, copy(row)]),
        ),
      ]),
    ) as Stores;
    return this.staged;
  }

  async withTransaction(fn: () => Promise<unknown>): Promise<unknown> {
    this.active = true;
    this.staged = null;
    this.touched = {
      offers: new Set(),
      brands: new Set(),
      groupings: new Set(),
      routes: new Set(),
    };
    try {
      const result = await fn();
      // Commit: the rows the transaction wrote become the stores' rows; a row
      // written outside it meanwhile stays.
      const staged = this.staged as Stores | null;
      if (staged) {
        for (const kind of KINDS) {
          for (const key of this.touched[kind]) {
            const row = staged[kind].get(key);
            if (row) this.committed[kind].set(key, row);
            else this.committed[kind].delete(key);
          }
        }
      }
      return result;
    } finally {
      this.active = false;
      this.staged = null;
      this.touched = null;
    }
  }

  async endSession(): Promise<void> {
    this.active = false;
    this.staged = null;
  }
}

function only(options: Row | undefined, allowed: readonly string[]): void {
  for (const key of Object.keys(options ?? {})) {
    if (!allowed.includes(key)) refuse(`option "${key}"`);
  }
}

function textOf(value: unknown): string {
  const plain = (each: unknown): unknown => {
    if (each instanceof FakeSession) return IN_THE_RUN;
    if (Array.isArray(each)) return each.map(plain);
    if (
      each !== null &&
      typeof each === 'object' &&
      Object.getPrototypeOf(each) === Object.prototype
    ) {
      return Object.fromEntries(
        Object.entries(each).map(([key, inner]) => [key, plain(inner)]),
      );
    }
    return each;
  };
  return JSON.stringify(exact(plain(value)));
}

const MODEL_NAME = {
  offers: 'Offer',
  brands: 'Brand',
  groupings: 'BrandGrouping',
  routes: 'BrandRoute',
} as const;

/** Each model's calls: the methods it answers, and the chain steps each takes. */
const CALLS: Record<GroupingStoreKind, Record<string, readonly string[]>> = {
  offers: {
    find: ['select', 'session', 'lean', 'exec'],
    updateOne: [],
    countDocuments: ['session', 'exec'],
  },
  brands: {
    find: ['lean', 'exec'],
    findById: ['session', 'lean', 'exec'],
    findOne: ['lean', 'exec'],
    create: [],
    updateOne: [],
    deleteOne: [],
  },
  groupings: {
    findOne: ['lean', 'exec'],
    findById: ['lean', 'exec'],
    find: ['sort', 'limit', 'lean', 'exec'],
    create: [],
    deleteOne: [],
    countDocuments: ['session', 'exec'],
    findOneAndUpdate: ['lean', 'exec'],
    updateOne: [],
  },
  routes: {
    countDocuments: ['session', 'exec'],
    find: ['lean', 'exec'],
  },
};

/** Names a framework reads off a value to ask what it is, which a model stand-in answers with nothing. */
const PROBES = new Set([
  'then',
  'constructor',
  'toJSON',
  'asymmetricMatch',
  '$$typeof',
  'nodeType',
  'onModuleInit',
  'onModuleDestroy',
  'onApplicationBootstrap',
  'onApplicationShutdown',
  'beforeApplicationShutdown',
]);

const DUPLICATE_KEY = (name: string) =>
  Object.assign(new Error(`E11000 duplicate key error: ${name}`), {
    name: 'MongoServerError',
    code: 11000,
  });

export class FakeBrandGroupingStore {
  readonly calls: FakeGroupingCall[] = [];
  private readonly committed: Stores = {
    offers: new Map(),
    brands: new Map(),
    groupings: new Map(),
    routes: new Map(),
  };

  readonly offerModel: unknown;
  readonly brandModel: unknown;
  readonly groupingModel: unknown;
  readonly routeModel: unknown;
  /** What `MongoTransactionAdapter` holds in place of a connection. */
  readonly connection: unknown;

  private constructor(private readonly down: boolean) {
    this.offerModel = this.model('offers');
    this.brandModel = this.model('brands');
    this.groupingModel = this.model('groupings');
    this.routeModel = this.model('routes');
    this.connection = {
      startSession: async () => new FakeSession(this.committed),
    };
  }

  static working(): FakeBrandGroupingStore {
    return new FakeBrandGroupingStore(false);
  }

  static broken(): FakeBrandGroupingStore {
    return new FakeBrandGroupingStore(true);
  }

  /** Empties the stores and the call log. */
  reset(): void {
    for (const kind of KINDS) this.committed[kind].clear();
    this.calls.length = 0;
  }

  clear(): void {
    this.calls.length = 0;
  }

  /** Stores rows exactly as given, outside any transaction, in the order given. */
  insert(kind: GroupingStoreKind, rows: readonly Row[]): void {
    for (const row of rows) {
      this.assertUnique(kind, this.committed[kind], row);
      this.committed[kind].set(keyOf(row._id), copy(row));
    }
  }

  /** Stores rows inside a session's transaction: they commit with it, and a read outside it does not see them. */
  insertIn(
    session: unknown,
    kind: GroupingStoreKind,
    rows: readonly Row[],
  ): void {
    for (const row of rows) {
      this.assertUnique(kind, this.view(kind, session), row);
      this.write(kind, session, keyOf(row._id), copy(row));
    }
  }

  /** The committed rows of a store as stored, in the order stored. */
  rows(kind: GroupingStoreKind): Row[] {
    return [...this.committed[kind].values()].map((row) => copy(row));
  }

  /** The store's rows a call sees: its transaction's when it carries one. */
  private view(kind: GroupingStoreKind, session: unknown): Store {
    return session instanceof FakeSession && session.pending
      ? session.pending[kind]
      : this.committed[kind];
  }

  private write(
    kind: GroupingStoreKind,
    session: unknown,
    key: string,
    row: Row | null,
  ): void {
    const store = this.view(kind, session);
    if (row) store.set(key, row);
    else store.delete(key);
    if (session instanceof FakeSession && session.touched) {
      session.touched[kind].add(key);
    }
  }

  /** The unique indexes: a brand's slug (sparse) and a grouping's request id. */
  private assertUnique(kind: GroupingStoreKind, store: Store, row: Row): void {
    const field =
      kind === 'brands'
        ? 'brand_slug'
        : kind === 'groupings'
          ? 'request_id'
          : null;
    if (!field || !(field in row)) return;
    for (const other of store.values()) {
      if (other !== row && field in other && other[field] === row[field]) {
        if (keyOf(other._id) !== keyOf(row._id)) throw DUPLICATE_KEY(field);
      }
    }
  }

  private log(
    kind: GroupingStoreKind,
    method: string,
    args: unknown[],
  ): FakeGroupingCall {
    const call: FakeGroupingCall = {
      model: MODEL_NAME[kind],
      method,
      text: textOf(args),
      chain: [],
    };
    this.calls.push(call);
    return call;
  }

  /** A query the adapter chains: each step is logged, `exec` and `then` run it. */
  private chained(
    call: FakeGroupingCall,
    steps: readonly string[],
    run: (seen: Map<string, unknown[]>) => unknown,
  ): unknown {
    const seen = new Map<string, unknown[]>();
    const go = async (): Promise<unknown> => {
      if (this.down) throw new Error(STORE_DOWN);
      return run(seen);
    };
    const query: Record<string, unknown> = {
      exec: () => {
        call.chain.push(['exec']);
        return go();
      },
      then: (
        onFulfilled?: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) => {
        call.chain.push(['then']);
        return go().then(onFulfilled, onRejected);
      },
    };
    for (const step of steps) {
      // `exec` runs the query (above); it is not a step that answers the query.
      if (step === 'exec') continue;
      query[step] = (...args: unknown[]) => {
        call.chain.push([step, ...args.map((a) => textOfStep(a))]);
        seen.set(step, args);
        return query;
      };
    }
    return query;
  }

  private model(kind: GroupingStoreKind): unknown {
    const allowed = CALLS[kind];
    const sessionOf = (steps: Map<string, unknown[]>, options?: Row) =>
      steps.has('session') ? steps.get('session')![0] : options?.session;
    const needLean = (steps: Map<string, unknown[]>) => {
      if (!steps.has('lean')) refuse('hydrated read');
    };
    const matching = (session: unknown, filter: Row | undefined): Row[] =>
      [...this.view(kind, session).values()].filter((row) =>
        matches(kind, row, filter ?? {}),
      );
    const sessionIn = (options: unknown): unknown => {
      only(options as Row | undefined, ['session', 'returnDocument']);
      return (options as Row | undefined)?.session;
    };

    const methods: Record<string, (...args: unknown[]) => unknown> = {
      find: (...args) => {
        const [filter, projection] = args;
        const call = this.log(kind, 'find', args);
        return this.chained(call, allowed.find, (steps) => {
          needLean(steps);
          let rows = matching(sessionOf(steps), filter as Row);
          const sort = steps.get('sort')?.[0] as Record<string, number>;
          if (sort) {
            const keys = Object.entries(sort);
            if (keys.length !== 1) refuse('sort on several keys');
            const [key, direction] = keys[0];
            rows = [...rows].sort(
              (a, b) =>
                compareValues(a[key], b[key]) * (direction < 0 ? -1 : 1),
            );
          }
          const limit = steps.get('limit')?.[0];
          if (typeof limit === 'number') rows = rows.slice(0, limit);
          const selected = steps.get('select')?.[0] ?? projection;
          return rows.map((row) => project(row, selected as string));
        });
      },
      findById: (...args) => {
        const [id, projection] = args;
        const call = this.log(kind, 'findById', args);
        return this.chained(call, allowed.findById, (steps) => {
          needLean(steps);
          const row = matching(sessionOf(steps), { _id: id })[0];
          return row ? project(row, projection as string) : null;
        });
      },
      findOne: (...args) => {
        const [filter, projection] = args;
        const call = this.log(kind, 'findOne', args);
        return this.chained(call, allowed.findOne, (steps) => {
          needLean(steps);
          const row = matching(sessionOf(steps), filter as Row)[0];
          return row ? project(row, projection as string) : null;
        });
      },
      countDocuments: (...args) => {
        const [filter] = args;
        const call = this.log(kind, 'countDocuments', args);
        return this.chained(
          call,
          allowed.countDocuments,
          (steps) => matching(sessionOf(steps), filter as Row).length,
        );
      },
      create: async (...args) => {
        const [docs, options] = args;
        this.log(kind, 'create', args);
        if (this.down) throw new Error(STORE_DOWN);
        const session = sessionIn(options);
        if (!Array.isArray(docs) || docs.length !== 1) refuse('create of many');
        const document = hydrator(kind)(copy(docs[0] as Row));
        const invalid = document.validateSync();
        if (invalid) throw invalid;
        const now = new Date();
        const row: Row = {
          ...(document.toObject() as Row),
          createdAt: now,
          updatedAt: now,
          __v: 0,
        };
        this.assertUnique(kind, this.view(kind, session), row);
        this.write(kind, session, keyOf(row._id), row);
        return [{ ...copy(row) }];
      },
      updateOne: async (...args) => {
        const [filter, update, options] = args;
        this.log(kind, 'updateOne', args);
        if (this.down) throw new Error(STORE_DOWN);
        const session = sessionIn(options);
        const row = matching(session, filter as Row)[0];
        if (!row) {
          return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
        }
        this.write(kind, session, keyOf(row._id), applyUpdate(row, update));
        return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
      },
      deleteOne: async (...args) => {
        const [filter, options] = args;
        this.log(kind, 'deleteOne', args);
        if (this.down) throw new Error(STORE_DOWN);
        const session = sessionIn(options);
        const row = matching(session, filter as Row)[0];
        if (!row) return { acknowledged: true, deletedCount: 0 };
        this.write(kind, session, keyOf(row._id), null);
        return { acknowledged: true, deletedCount: 1 };
      },
      findOneAndUpdate: (...args) => {
        const [filter, update, options] = args;
        const call = this.log(kind, 'findOneAndUpdate', args);
        return this.chained(call, allowed.findOneAndUpdate, (steps) => {
          needLean(steps);
          const session = sessionIn(options);
          if ((options as Row | undefined)?.returnDocument !== 'after') {
            refuse('returnDocument other than "after"');
          }
          const row = matching(session, filter as Row)[0];
          if (!row) return null;
          const updated = applyUpdate(row, update);
          this.write(kind, session, keyOf(row._id), updated);
          return copy(updated);
        });
      },
    };

    const collection = {
      insertOne: async (...args: unknown[]) => {
        const [doc, options] = args;
        this.log(kind, 'collection.insertOne', args);
        if (this.down) throw new Error(STORE_DOWN);
        const session = sessionIn(options);
        const row = copy(doc as Row);
        if (keyOf(row._id).startsWith('other:')) refuse('insert without an id');
        const store = this.view(kind, session);
        if (store.has(keyOf(row._id))) throw DUPLICATE_KEY('_id');
        this.assertUnique(kind, store, row);
        this.write(kind, session, keyOf(row._id), row);
        return { acknowledged: true, insertedId: row._id };
      },
    };

    return new Proxy(
      { collection },
      {
        get(target, name) {
          // What Nest and Jest ask of any value (is it a promise, does it have
          // a lifecycle hook), is answered as a plain object would answer it.
          if (typeof name !== 'string' || PROBES.has(name)) {
            return name === 'constructor' ? Object : undefined;
          }
          if (name === 'collection') {
            if (kind !== 'brands') {
              return () => refuse(`raw collection on ${MODEL_NAME[kind]}`);
            }
            return target.collection;
          }
          if (!(name in allowed)) {
            return () => refuse(`${MODEL_NAME[kind]}.${name}`);
          }
          return methods[name];
        },
      },
    );
  }
}

/** A chain step's arguments as text: a session is `IN_THE_RUN`. */
function textOfStep(value: unknown): unknown {
  return value instanceof FakeSession ? IN_THE_RUN : value;
}

/** `$set` and `$unset` on a copy of the row; every update stamps `updatedAt`. */
function applyUpdate(row: Row, update: unknown): Row {
  const out = copy(row);
  const operators = update as Row;
  for (const op of Object.keys(operators)) {
    if (op !== '$set' && op !== '$unset') refuse(`update operator ${op}`);
  }
  for (const [key, value] of Object.entries(
    (operators.$set as Row | undefined) ?? {},
  )) {
    out[key] = copy(value);
  }
  for (const key of Object.keys((operators.$unset as Row | undefined) ?? {})) {
    delete out[key];
  }
  out.updatedAt = new Date();
  return out;
}
