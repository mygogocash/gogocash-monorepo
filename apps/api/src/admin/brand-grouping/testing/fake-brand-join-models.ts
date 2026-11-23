import mongoose, { Types } from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import {
  BrandRoute,
  BrandRouteSchema,
} from 'src/brand/schemas/brand-route.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { exact } from 'src/offer/testing/exact-command-log';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { BrandJoin, BrandJoinSchema } from '../brand-join.schema';

/**
 * In-memory stand-ins for the four models `MongoBrandJoinAdapter` holds
 * (Offer, Brand, BrandJoin and BrandRoute), and a connection whose sessions
 * run transactions across all four stores, for the port's contract on a store
 * CI can run (#6402 Part 38). The real MongoDB specs skip in CI. It is the
 * brand join's sibling of `fake-brand-grouping-models.ts`, kept apart so each
 * fake refuses every call its own adapter does not send.
 *
 * Each model answers exactly the calls the adapter sends, the way Mongoose 9
 * answers them, and nothing else: a method, a chain step, an option or an
 * update operator outside the list below throws, so an adapter that adds one
 * fails instead of being ignored:
 * - offers: `find(filter)`, `findById(id)` and
 *   `updateOne(filter, update, options?)`;
 * - brands: `findById(id)` and `updateOne(filter, update, options?)`;
 * - joins: `findOne(filter)`, `findById(id)`, `create([doc], options?)`,
 *   `deleteOne(filter)`, `findOneAndUpdate(filter, update, options)` and
 *   `updateOne(filter, update)`;
 * - routes: `countDocuments(filter)`;
 * - chains: `select`, `limit`, `session`, `lean` and `exec` where the list in
 *   `CALLS` allows them, in any order; every read must be lean, as every read
 *   of the service is;
 * - options: `session` and `returnDocument`; update operators: `$set` and
 *   `$unset`. No model takes a raw `collection`.
 *
 * Within those calls it answers what MongoDB would, so a changed argument is a
 * wrong answer, not a refusal. Filters are read by `mongoFilterMatches` (a
 * null in a filter matches a missing field, `$ne` and `$in` as MongoDB reads
 * them; a filter value of undefined is read as null, as the driver sends it),
 * and values compare as MongoDB compares them: an ObjectId equals only an
 * equal ObjectId, a number never equals its text, and nothing is cast. A
 * write acts on the first matching row in the order rows were stored; a read
 * answers rows in that order.
 *
 * As the schemas do: a create hydrates the row through the real schema (its
 * defaults, casts and trims), refuses what it would refuse, stamps
 * `createdAt` and `updatedAt` with one time and sets `__v` to 0; every update
 * stamps `updatedAt`. The unique indexes of the four collections hold for a
 * stored or created row: an offer's `{ source, offer_id }`, a brand's
 * `brand_slug` (sparse), a join's `request_id` and a route's
 * `{ brand_id, country, integration_id }`, a missing field counting as null
 * (as a non-sparse index stores it). A row that would break one fails with
 * MongoDB's duplicate-key code and changes nothing. No update the adapter
 * sends writes a unique field, so updates are not checked.
 *
 * A session's transaction keeps its writes apart until it commits: a read in
 * the session sees them, a read outside it does not, a callback that throws
 * leaves the stores as they were, and a write made outside the session while
 * the transaction is open, to a row the transaction does not write, stays
 * whatever happens to it. Its snapshot is taken at its first operation, as
 * MongoDB takes it. MongoDB's write conflict is not kept: when the
 * transaction and an outside write change one row, the commit keeps the
 * transaction's row. The races are proven on a real replica set
 * (`brand-join.mongo.integration.spec.ts`). Every call is kept in `calls`,
 * its arguments as exact JSON text in their key order, and each chain step
 * with its arguments. A broken store fails every call when it runs.
 */

export type Row = Record<string, unknown>;
export type JoinStoreKind = 'offers' | 'brands' | 'joins' | 'routes';
type Store = Map<string, Row>;
type Stores = Record<JoinStoreKind, Store>;
const KINDS: readonly JoinStoreKind[] = ['offers', 'brands', 'joins', 'routes'];

const STORE_DOWN = 'the brand join store is down';

/** How a session shows in a call's text. */
export const IN_THE_RUN = '<the run session>';

export type FakeJoinCall = {
  model: 'Offer' | 'Brand' | 'BrandJoin' | 'BrandRoute';
  method: string;
  /** The call's arguments, as exact JSON text in their key order. */
  text: string;
  /** The chain the adapter built, in order, each step with its arguments. */
  chain: Array<[string, ...unknown[]]>;
};

function refuse(what: string): never {
  throw new Error(`the fake brand join store takes no ${what}`);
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

/** One value of a unique key as an index stores it: a missing field is null. */
function indexValue(value: unknown): string {
  if (value === undefined || value === null) return 'null';
  if (value instanceof Types.ObjectId) return `oid:${value.toHexString()}`;
  if (value instanceof Date) return `date:${value.getTime()}`;
  return `${typeof value}:${JSON.stringify(value)}`;
}

/**
 * Each collection's unique indexes: the fields of each, and whether it is
 * sparse. The offers' partial `{ source, provider_external_id }` index holds
 * only for a row with a text `provider_external_id`, which no row the join's
 * contract stores has, so it is not kept here.
 */
const UNIQUE: Record<
  JoinStoreKind,
  ReadonlyArray<{ fields: readonly string[]; sparse: boolean }>
> = {
  offers: [{ fields: ['source', 'offer_id'], sparse: false }],
  brands: [{ fields: ['brand_slug'], sparse: true }],
  joins: [{ fields: ['request_id'], sparse: false }],
  routes: [
    { fields: ['brand_id', 'country', 'integration_id'], sparse: false },
  ],
};

/** Documents are never hydrated by this fake, only created through the schema. */
type Hydrate = (row: Row) => { toObject(): unknown; validateSync(): unknown };
let hydrators: Record<JoinStoreKind, Hydrate> | undefined;
function hydrator(kind: JoinStoreKind): Hydrate {
  if (!hydrators) {
    const connection = mongoose.createConnection();
    const offers = connection.model(Offer.name, OfferSchema);
    const brands = connection.model(Brand.name, BrandSchema);
    const joins = connection.model(BrandJoin.name, BrandJoinSchema);
    const routes = connection.model(BrandRoute.name, BrandRouteSchema);
    hydrators = {
      offers: (row) => new offers(row),
      brands: (row) => new brands(row),
      joins: (row) => new joins(row),
      routes: (row) => new routes(row),
    };
  }
  return hydrators[kind];
}

/**
 * Two values as MongoDB's equality compares them: same type, ObjectIds by
 * value, dates by time, arrays element by element in order, and embedded
 * documents key by key in order.
 */
function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return (
      a instanceof Types.ObjectId && b instanceof Types.ObjectId && a.equals(b)
    );
  }
  if (a instanceof Date || b instanceof Date) {
    return (
      a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
    );
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => sameValue(item, b[index]))
    );
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const left = Object.keys(a);
    const right = Object.keys(b);
    return (
      left.length === right.length &&
      left.every(
        (key, index) =>
          key === right[index] && sameValue((a as Row)[key], (b as Row)[key]),
      )
    );
  }
  return a === b;
}

/**
 * A filter over one row. A value of undefined is null: Mongoose keeps the key
 * and the driver sends it as null (its default `ignoreUndefined: false`), so it
 * matches a missing field or a null one, as null does. An array in a filter is
 * an equality MongoDB reads as "the field holds exactly this array, or an
 * array with this array as an element" (the shared matcher compares arrays by
 * reference, so it is read here); every other condition is the shared
 * matcher's.
 */
function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, given]) => {
    const condition = given === undefined ? null : given;
    if (!Array.isArray(condition)) {
      return mongoFilterMatches(row, { [key]: condition });
    }
    if (key.includes('.')) refuse('array equality on a dotted path');
    const value = row[key];
    return (
      sameValue(value, condition) ||
      (Array.isArray(value) && value.some((item) => sameValue(item, condition)))
    );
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

class FakeSession {
  private staged: Stores | null = null;
  active = false;
  touched: Record<JoinStoreKind, Set<string>> | null = null;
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
      joins: new Set(),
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
  joins: 'BrandJoin',
  routes: 'BrandRoute',
} as const;

/** Each model's calls: the methods it answers, and the chain steps each takes. */
const CALLS: Record<JoinStoreKind, Record<string, readonly string[]>> = {
  offers: {
    find: ['select', 'limit', 'lean', 'exec'],
    findById: ['select', 'session', 'lean', 'exec'],
    updateOne: [],
  },
  brands: {
    findById: ['select', 'lean', 'exec'],
    updateOne: [],
  },
  joins: {
    findOne: ['lean', 'exec'],
    findById: ['lean', 'exec'],
    create: [],
    deleteOne: [],
    findOneAndUpdate: ['lean', 'exec'],
    updateOne: [],
  },
  routes: {
    countDocuments: ['session', 'exec'],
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

export class FakeBrandJoinStore {
  readonly calls: FakeJoinCall[] = [];
  private readonly committed: Stores = {
    offers: new Map(),
    brands: new Map(),
    joins: new Map(),
    routes: new Map(),
  };

  readonly offerModel: unknown;
  readonly brandModel: unknown;
  readonly joinModel: unknown;
  readonly routeModel: unknown;
  /** What `MongoTransactionAdapter` holds in place of a connection. */
  readonly connection: unknown;

  private constructor(private readonly down: boolean) {
    this.offerModel = this.model('offers');
    this.brandModel = this.model('brands');
    this.joinModel = this.model('joins');
    this.routeModel = this.model('routes');
    this.connection = {
      startSession: async () => new FakeSession(this.committed),
    };
  }

  static working(): FakeBrandJoinStore {
    return new FakeBrandJoinStore(false);
  }

  static broken(): FakeBrandJoinStore {
    return new FakeBrandJoinStore(true);
  }

  /** Empties the stores and the call log. */
  reset(): void {
    for (const kind of KINDS) this.committed[kind].clear();
    this.calls.length = 0;
  }

  /** Empties the call log only. */
  clear(): void {
    this.calls.length = 0;
  }

  /** Stores rows exactly as given, outside any transaction, in the order given. */
  insert(kind: JoinStoreKind, rows: readonly Row[]): void {
    for (const row of rows) {
      this.assertUnique(kind, this.committed[kind], row);
      this.committed[kind].set(keyOf(row._id), copy(row));
    }
  }

  /** Stores rows inside a session's transaction: they commit with it, and a read outside it does not see them. */
  insertIn(session: unknown, kind: JoinStoreKind, rows: readonly Row[]): void {
    for (const row of rows) {
      this.assertUnique(kind, this.view(kind, session), row);
      this.write(kind, session, keyOf(row._id), copy(row));
    }
  }

  /** The committed rows of a store as stored, in the order stored. */
  rows(kind: JoinStoreKind): Row[] {
    return [...this.committed[kind].values()].map((row) => copy(row));
  }

  /** The store's rows a call sees: its transaction's when it carries one. */
  private view(kind: JoinStoreKind, session: unknown): Store {
    return session instanceof FakeSession && session.pending
      ? session.pending[kind]
      : this.committed[kind];
  }

  private write(
    kind: JoinStoreKind,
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

  /** The unique indexes of the collection, a missing field counting as null. */
  private assertUnique(kind: JoinStoreKind, store: Store, row: Row): void {
    if (store.has(keyOf(row._id))) throw DUPLICATE_KEY('_id');
    for (const { fields, sparse } of UNIQUE[kind]) {
      if (sparse && fields.every((field) => !(field in row))) continue;
      const key = fields.map((field) => indexValue(row[field])).join('|');
      for (const other of store.values()) {
        if (sparse && fields.every((field) => !(field in other))) continue;
        const otherKey = fields
          .map((field) => indexValue(other[field]))
          .join('|');
        if (otherKey === key) throw DUPLICATE_KEY(fields.join('_'));
      }
    }
  }

  private log(
    kind: JoinStoreKind,
    method: string,
    args: unknown[],
  ): FakeJoinCall {
    const call: FakeJoinCall = {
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
    call: FakeJoinCall,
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

  private model(kind: JoinStoreKind): unknown {
    const allowed = CALLS[kind];
    const sessionOf = (steps: Map<string, unknown[]>) =>
      steps.has('session') ? steps.get('session')![0] : undefined;
    const needLean = (steps: Map<string, unknown[]>) => {
      if (!steps.has('lean')) refuse('hydrated read');
    };
    const matching = (session: unknown, filter: Row | undefined): Row[] =>
      [...this.view(kind, session).values()].filter((row) =>
        matches(row, filter ?? {}),
      );
    const sessionIn = (options: unknown): unknown => {
      only(options as Row | undefined, ['session', 'returnDocument']);
      return (options as Row | undefined)?.session;
    };
    const noProjection = (projection: unknown) => {
      if (projection !== undefined) refuse('projection argument');
    };

    const methods: Record<string, (...args: unknown[]) => unknown> = {
      find: (...args) => {
        const [filter, projection] = args;
        noProjection(projection);
        const call = this.log(kind, 'find', args);
        return this.chained(call, allowed.find, (steps) => {
          needLean(steps);
          let rows = matching(sessionOf(steps), filter as Row);
          const limit = steps.get('limit')?.[0];
          if (typeof limit === 'number') rows = rows.slice(0, limit);
          const selected = steps.get('select')?.[0];
          return rows.map((row) => project(row, selected as string));
        });
      },
      findById: (...args) => {
        const [id, projection] = args;
        noProjection(projection);
        const call = this.log(kind, 'findById', args);
        return this.chained(call, allowed.findById, (steps) => {
          needLean(steps);
          const row = matching(sessionOf(steps), { _id: id })[0];
          const selected = steps.get('select')?.[0];
          return row ? project(row, selected as string) : null;
        });
      },
      findOne: (...args) => {
        const [filter, projection] = args;
        noProjection(projection);
        const call = this.log(kind, 'findOne', args);
        return this.chained(call, allowed.findOne, (steps) => {
          needLean(steps);
          const row = matching(sessionOf(steps), filter as Row)[0];
          return row ? copy(row) : null;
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

    return new Proxy(
      {},
      {
        get(_target, name) {
          // What Nest and Jest ask of any value (is it a promise, does it have
          // a lifecycle hook), is answered as a plain object would answer it.
          if (typeof name !== 'string' || PROBES.has(name)) {
            return name === 'constructor' ? Object : undefined;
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
