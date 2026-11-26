import mongoose, { Types, type Model } from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { Coupon, CouponSchema } from 'src/offer/schemas/coupon.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { exact } from 'src/offer/testing/exact-command-log';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

/**
 * In-memory stand-ins for the four models `MongoBrandPagesAdapter` holds
 * (Offer, Brand, Coupon and FeeRate), and a connection whose sessions run
 * transactions across all four stores, for the port's contract on a store CI
 * can run (#6402 Part 40a). The real MongoDB specs skip in CI.
 *
 * Each model answers exactly the calls the adapter sends, the way Mongoose 9
 * answers them, and nothing else: a method, a chain step, an option, an
 * update operator or an aggregation operator outside the list below throws,
 * so an adapter that adds one fails instead of being ignored:
 * - offers: `find(filter, projection)` then `lean`, `findById(id, projection)`
 *   then `lean`, and `updateMany(filter, update, options?)` then `exec`;
 * - brands: `find(filter, projection)`, `findById(id, projection)` and
 *   `findOne(filter)`, each then `lean`; `findByIdAndUpdate(id, update,
 *   options)` then `exec`; and `updateOne(filter, pipeline, options)`,
 *   awaited as it is;
 * - coupons: `find(filter)` then `lean`;
 * - fee rates: `findOne()` then `lean` and `exec`;
 * - options: `session` (offers' `updateMany`), `returnDocument` and
 *   `runValidators` (`findByIdAndUpdate`), `updatePipeline` (`updateOne`
 *   pipeline), and `arrayFilters` (`updateOne` with a plain `$set`);
 *   update operators: `$set`; pipeline stages:
 *   `$set`, with `$concatArrays`, `$filter`, `$ifNull`, `$not`, `$in`, `$eq`,
 *   `$and` and `$literal`.
 *
 * Within those calls it answers what Mongoose and MongoDB would, so a changed
 * argument is a wrong answer, not a refusal. A filter is first cast with the
 * model's real schema (`Query.prototype.cast`), as Mongoose casts it: an id
 * given as text on an id path becomes an id, and text that is no id fails
 * the call. Then values compare as MongoDB compares them: an ObjectId equals
 * only an equal ObjectId (a stored text id never matches an id), a date only
 * an equal date; a dotted path is read through an array of sub-documents
 * (`main_links.country`); `$ne` matches when no value is equal, a missing
 * field included; `$exists: false` matches a missing field only (a stored
 * null exists); and `$elemMatch` needs one element to match every clause.
 * An update pipeline is never cast, as Mongoose does not cast one: its
 * `$literal` values are stored exactly as given. A write acts on the matching
 * rows in the order rows were stored.
 *
 * As the schemas' timestamps do, every update stamps `updatedAt` (a pipeline
 * gets it as a last `$set` stage); no update bumps `__v`. Update values are
 * stored as given: the adapter sends values of the schemas' types. The brands'
 * unique `brand_slug` (sparse) holds: a write that would break it fails with
 * MongoDB's duplicate-key code and changes nothing.
 *
 * A session's transaction keeps its writes apart until it commits: a read in
 * the session sees them, a read outside it does not, a callback that throws
 * leaves the stores as they were, and a write made outside the session while
 * the transaction is open stays whatever happens to it. Every call is kept in
 * `calls`, its arguments as exact JSON text in their key order, and each chain
 * step. A broken store fails every call when it runs, never when it is made.
 */

export type Row = Record<string, unknown>;
export type BrandPagesStoreKind = 'offers' | 'brands' | 'coupons' | 'feeRates';
type Store = Map<string, Row>;
type Stores = Record<BrandPagesStoreKind, Store>;
const KINDS: readonly BrandPagesStoreKind[] = [
  'offers',
  'brands',
  'coupons',
  'feeRates',
];

const STORE_DOWN = 'the brand pages store is down';

/** How a session shows in a call's text. */
export const IN_THE_RUN = '<the run session>';

export type FakeBrandPagesCall = {
  model: 'Offer' | 'Brand' | 'Coupon' | 'FeeRate';
  method: string;
  /** The call's arguments, as exact JSON text in their key order. */
  text: string;
  /** The chain the adapter built, in order, each step with its arguments. */
  chain: Array<[string, ...unknown[]]>;
};

function refuse(what: string): never {
  throw new Error(`the fake brand pages store takes no ${what}`);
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

/** Two values as MongoDB compares them, within one type only. */
function same(a: unknown, b: unknown): boolean {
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
      a.every((item, i) => same(item, b[i]))
    );
  }
  return a === b;
}

function isPlainObject(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

/**
 * Every value a filter path reaches in a row, as MongoDB reads a path: through
 * each element of an array on the way, and, at its end, an array's elements
 * as well as the array. A path that reaches nothing gives `undefined`.
 */
function valuesAt(value: unknown, parts: readonly string[]): unknown[] {
  if (parts.length === 0) {
    return Array.isArray(value) ? [...value, value] : [value];
  }
  if (Array.isArray(value)) {
    if (/^\d+$/.test(parts[0])) {
      return valuesAt(value[Number(parts[0])], parts.slice(1));
    }
    return value.flatMap((item) => valuesAt(item, parts));
  }
  if (!isPlainObject(value)) return [undefined];
  return valuesAt(value[parts[0]], parts.slice(1));
}

function inList(values: unknown[], list: unknown[]): boolean {
  return list.some((wanted) =>
    values.some((value) =>
      wanted === null
        ? value === null || value === undefined
        : same(value, wanted),
    ),
  );
}

function fieldMatches(values: unknown[], condition: unknown): boolean {
  if (!isPlainObject(condition) || !Object.keys(condition).length) {
    return values.some((value) =>
      condition === null
        ? value === null || value === undefined
        : same(value, condition),
    );
  }
  if (!Object.keys(condition).every((key) => key.startsWith('$'))) {
    return values.some((value) => same(value, condition));
  }
  return Object.entries(condition).every(([op, operand]) => {
    switch (op) {
      case '$in':
        return inList(values, operand as unknown[]);
      case '$nin':
        return !inList(values, operand as unknown[]);
      case '$ne':
        return operand === null
          ? !values.some((value) => value === null || value === undefined)
          : !values.some((value) => same(value, operand));
      case '$exists':
        return values.some((value) => value !== undefined) === operand;
      case '$elemMatch':
        return values.some(
          (value) =>
            Array.isArray(value) &&
            value.some(
              (element) =>
                isPlainObject(element) && matches(element, operand as Row),
            ),
        );
      default:
        return refuse(`filter operator ${op}`);
    }
  });
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Row[]).some((branch) => matches(row, branch));
    }
    if (key === '$and') {
      return (condition as Row[]).every((branch) => matches(row, branch));
    }
    if (key === '$nor') {
      return !(condition as Row[]).some((branch) => matches(row, branch));
    }
    if (key.startsWith('$')) refuse(`filter operator ${key}`);
    return fieldMatches(valuesAt(row, key.split('.')), condition);
  });
}

/** Keeps `_id` and the named fields of a row, the ones it stores. */
function project(row: Row, fields: string | undefined): Row {
  if (fields === undefined) return copy(row);
  if (typeof fields !== 'string') refuse('projection that is not a list');
  const wanted = fields.split(/\s+/).filter(Boolean);
  if (wanted.some((name) => name.startsWith('-'))) refuse('excluding select');
  const out: Row = {};
  if ('_id' in row) out._id = copy(row._id);
  for (const name of wanted) {
    if (name !== '_id' && name in row) out[name] = copy(row[name]);
  }
  return out;
}

/** An aggregation value's truth, as MongoDB reads it. */
function truthy(value: unknown): boolean {
  return (
    value !== false && value !== null && value !== undefined && value !== 0
  );
}

function pathValue(value: unknown, parts: readonly string[]): unknown {
  let at = value;
  for (const part of parts) {
    if (!isPlainObject(at)) return undefined;
    at = at[part];
  }
  return at;
}

/** One aggregation expression of an update pipeline, over `doc`, with `$$` variables. */
function evaluate(expr: unknown, doc: Row, vars: Row): unknown {
  if (typeof expr === 'string') {
    if (expr.startsWith('$$')) {
      const [name, ...path] = expr.slice(2).split('.');
      if (!(name in vars)) refuse(`variable $$${name}`);
      return pathValue(vars[name], path);
    }
    if (expr.startsWith('$')) return pathValue(doc, expr.slice(1).split('.'));
    return expr;
  }
  if (Array.isArray(expr)) return expr.map((item) => evaluate(item, doc, vars));
  if (!isPlainObject(expr)) return expr;
  const keys = Object.keys(expr);
  if (keys.length !== 1 || !keys[0].startsWith('$')) {
    if (keys.some((key) => key.startsWith('$'))) {
      refuse('expression object that mixes operators and fields');
    }
    return Object.fromEntries(
      keys.map((key) => [key, evaluate(expr[key], doc, vars)]),
    );
  }
  const op = keys[0];
  const arg = expr[op];
  const args = () => {
    if (!Array.isArray(arg)) refuse(`${op} without a list of arguments`);
    return arg as unknown[];
  };
  switch (op) {
    case '$literal':
      return copy(arg);
    case '$ifNull': {
      const [value, fallback] = args();
      const found = evaluate(value, doc, vars);
      return found === null || found === undefined
        ? evaluate(fallback, doc, vars)
        : found;
    }
    case '$concatArrays': {
      const parts = args().map((part) => evaluate(part, doc, vars));
      if (parts.some((part) => part === null || part === undefined)) {
        return null;
      }
      if (!parts.every(Array.isArray)) {
        throw new Error('$concatArrays only supports arrays');
      }
      return ([] as unknown[]).concat(...(parts as unknown[][]));
    }
    case '$filter': {
      if (!isPlainObject(arg)) refuse('$filter without its fields');
      const { input, cond, as, ...rest } = arg;
      if (Object.keys(rest).length)
        refuse('$filter field other than input, cond, as');
      const list = evaluate(input, doc, vars);
      if (list === null || list === undefined) return null;
      if (!Array.isArray(list)) {
        throw new Error('input to $filter must be an array');
      }
      const name = typeof as === 'string' ? as : 'this';
      return list.filter((item) =>
        truthy(evaluate(cond, doc, { ...vars, [name]: item })),
      );
    }
    case '$not':
      return !truthy(evaluate(args()[0], doc, vars));
    case '$in': {
      const [value, list] = args().map((part) => evaluate(part, doc, vars));
      if (!Array.isArray(list)) {
        throw new Error('$in requires an array as a second argument');
      }
      return list.some((item) => same(item, value));
    }
    case '$eq': {
      const [left, right] = args().map((part) => evaluate(part, doc, vars));
      return same(left, right);
    }
    case '$and':
      return args().every((part) => truthy(evaluate(part, doc, vars)));
    default:
      return refuse(`aggregation operator ${op}`);
  }
}

/** A `$set` update on a copy of the row, then `updatedAt`, as the timestamps add it. */
function applySet(row: Row, update: unknown): Row {
  if (!isPlainObject(update)) refuse('update that is not an object');
  for (const op of Object.keys(update)) {
    if (op !== '$set') refuse(`update operator ${op}`);
  }
  const next = copy(row);
  for (const [field, value] of Object.entries(update.$set as Row)) {
    if (field.includes('.')) refuse('dotted $set path');
    next[field] = copy(value);
  }
  next.updatedAt = new Date();
  return next;
}

/** An update pipeline on a copy of the row, then `updatedAt` as its last `$set` stage. */
function applyPipeline(row: Row, pipeline: unknown[]): Row {
  let doc = copy(row);
  for (const stage of pipeline) {
    if (!isPlainObject(stage) || Object.keys(stage).join() !== '$set') {
      refuse('pipeline stage other than $set');
    }
    const next = copy(doc);
    for (const [field, expr] of Object.entries(stage.$set as Row)) {
      if (field.includes('.')) refuse('dotted $set path in a pipeline');
      next[field] = evaluate(expr, doc, {});
    }
    doc = next;
  }
  doc.updatedAt = new Date();
  return doc;
}

class FakeSession {
  private staged: Stores | null = null;
  active = false;
  touched: Record<BrandPagesStoreKind, Set<string>> | null = null;
  constructor(private readonly committed: Stores) {}

  /**
   * The transaction's rows: copied from the committed rows at its FIRST use,
   * as MongoDB takes a transaction's snapshot at its first operation.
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
      coupons: new Set(),
      feeRates: new Set(),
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

function only(options: unknown, allowed: readonly string[]): Row {
  if (options === undefined) return {};
  if (!isPlainObject(options)) refuse('options that are not an object');
  for (const key of Object.keys(options)) {
    if (!allowed.includes(key)) refuse(`option "${key}"`);
  }
  return options;
}

/** A call's arguments as the store logs them: exact JSON text, a run's session as `IN_THE_RUN`. */
export function callText(args: readonly unknown[]): string {
  return textOf(args);
}

function textOf(value: unknown): string {
  const plain = (each: unknown): unknown => {
    if (each instanceof FakeSession) return IN_THE_RUN;
    if (Array.isArray(each)) return each.map(plain);
    if (isPlainObject(each)) {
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
  coupons: 'Coupon',
  feeRates: 'FeeRate',
} as const;

/** Each model's calls: the methods it answers, and the chain steps each takes. */
function matchesArrayFilter(entry: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    const field = key.includes('.') ? key.split('.').slice(1).join('.') : key;
    const values = valuesAt(entry, field.split('.'));
    return fieldMatches(values, condition);
  });
}

function applyArrayFilterUpdate(
  row: Row,
  update: Row,
  arrayFilters: Row[] | undefined,
): Row {
  const next = copy(row);
  const $set = update.$set;
  if (!isPlainObject($set)) return next;
  for (const [path, value] of Object.entries($set)) {
    const match = /^program_orders\.\$\[(\w+)\]\.(.+)$/.exec(path);
    if (!match || !arrayFilters?.length)
      refuse(`$set on ${path} without arrayFilters`);
    const [, , field] = match;
    const filter = arrayFilters[0];
    const orders = Array.isArray(next.program_orders)
      ? (next.program_orders as Row[])
      : [];
    next.program_orders = orders.map((entry) => {
      if (!matchesArrayFilter(entry, filter)) return entry;
      return { ...entry, [field]: copy(value) };
    });
  }
  return next;
}

const CALLS: Record<BrandPagesStoreKind, Record<string, readonly string[]>> = {
  offers: { find: ['lean'], findById: ['lean'], updateMany: ['exec'] },
  brands: {
    find: ['lean'],
    findById: ['lean'],
    findOne: ['lean'],
    findByIdAndUpdate: ['exec'],
    updateOne: [],
  },
  coupons: { find: ['lean'] },
  feeRates: { findOne: ['lean', 'exec'] },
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

/** What the cast needs of a real model: a query it builds and never runs. */
type CastingModel = {
  find(filter: Row): { getFilter(): Row; cast(model: unknown, obj: Row): Row };
};

/** The real models, on a connection that never connects: Mongoose casts a filter with them. */
let casters: Record<BrandPagesStoreKind, CastingModel> | undefined;
function caster(kind: BrandPagesStoreKind): CastingModel {
  if (!casters) {
    const connection = mongoose.createConnection();
    const real = (model: Model<never>) => model as unknown as CastingModel;
    casters = {
      offers: real(connection.model(Offer.name, OfferSchema) as never),
      brands: real(connection.model(Brand.name, BrandSchema) as never),
      coupons: real(connection.model(Coupon.name, CouponSchema) as never),
      feeRates: real(connection.model(FeeRate.name, FeeRateSchema) as never),
    };
  }
  return casters[kind];
}

/** A filter as Mongoose sends it: cast with the model's schema. */
function castFilter(kind: BrandPagesStoreKind, filter: unknown): Row {
  if (filter === undefined) return {};
  if (!isPlainObject(filter)) refuse('filter that is not an object');
  const model = caster(kind);
  const query = model.find(copy(filter));
  return query.cast(model, query.getFilter());
}

export class FakeBrandPagesStore {
  readonly calls: FakeBrandPagesCall[] = [];
  private readonly committed: Stores = {
    offers: new Map(),
    brands: new Map(),
    coupons: new Map(),
    feeRates: new Map(),
  };

  readonly offerModel: unknown;
  readonly brandModel: unknown;
  readonly couponModel: unknown;
  readonly feeRateModel: unknown;
  /** What `MongoTransactionAdapter` holds in place of a connection. */
  readonly connection: unknown;

  private constructor(private readonly down: boolean) {
    this.offerModel = this.model('offers');
    this.brandModel = this.model('brands');
    this.couponModel = this.model('coupons');
    this.feeRateModel = this.model('feeRates');
    this.connection = {
      startSession: async () => new FakeSession(this.committed),
    };
  }

  static working(): FakeBrandPagesStore {
    return new FakeBrandPagesStore(false);
  }

  static broken(): FakeBrandPagesStore {
    return new FakeBrandPagesStore(true);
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
  insert(kind: BrandPagesStoreKind, rows: readonly Row[]): void {
    for (const row of rows) {
      if (keyOf(row._id).startsWith('other:')) refuse('row without an id');
      if (this.committed[kind].has(keyOf(row._id))) throw DUPLICATE_KEY('_id');
      this.assertUnique(kind, this.committed[kind], row);
      this.committed[kind].set(keyOf(row._id), copy(row));
    }
  }

  /** The committed rows of a store as stored, in the order stored. */
  rows(kind: BrandPagesStoreKind): Row[] {
    return [...this.committed[kind].values()].map((row) => copy(row));
  }

  /** The store's rows a call sees: its transaction's when it carries one. */
  private view(kind: BrandPagesStoreKind, session: unknown): Store {
    return session instanceof FakeSession && session.pending
      ? session.pending[kind]
      : this.committed[kind];
  }

  /** Writes rows into the view of `session`, all or none: the unique slug is checked first. */
  private write(
    kind: BrandPagesStoreKind,
    session: unknown,
    rows: ReadonlyArray<[string, Row]>,
  ): void {
    const store = this.view(kind, session);
    const after = new Map(store);
    for (const [key, row] of rows) after.set(key, row);
    for (const [, row] of rows) this.assertUnique(kind, after, row);
    for (const [key, row] of rows) {
      store.set(key, row);
      if (session instanceof FakeSession && session.touched) {
        session.touched[kind].add(key);
      }
    }
  }

  /** The unique index: a brand's slug (sparse). */
  private assertUnique(
    kind: BrandPagesStoreKind,
    store: Store,
    row: Row,
  ): void {
    if (kind !== 'brands' || !('brand_slug' in row)) return;
    for (const other of store.values()) {
      if (
        keyOf(other._id) !== keyOf(row._id) &&
        'brand_slug' in other &&
        same(other.brand_slug, row.brand_slug)
      ) {
        throw DUPLICATE_KEY('brand_slug');
      }
    }
  }

  private log(
    kind: BrandPagesStoreKind,
    method: string,
    args: unknown[],
  ): FakeBrandPagesCall {
    const call: FakeBrandPagesCall = {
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
    call: FakeBrandPagesCall,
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
        if (!steps.includes('exec')) refuse(`exec on ${call.method}`);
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
      if (step === 'exec') continue;
      query[step] = (...args: unknown[]) => {
        if (args.length) refuse(`arguments to ${step}`);
        call.chain.push([step]);
        seen.set(step, args);
        return query;
      };
    }
    return query;
  }

  private model(kind: BrandPagesStoreKind): unknown {
    const allowed = CALLS[kind];
    const needLean = (steps: Map<string, unknown[]>) => {
      if (!steps.has('lean')) refuse('hydrated read');
    };
    const matching = (session: unknown, filter: unknown): Row[] => {
      const cast = castFilter(kind, filter);
      return [...this.view(kind, session).values()].filter((row) =>
        matches(row, cast),
      );
    };

    const methods: Record<string, (...args: unknown[]) => unknown> = {
      find: (...args) => {
        const [filter, projection, ...rest] = args;
        if (rest.length) refuse('find options');
        const call = this.log(kind, 'find', args);
        return this.chained(call, allowed.find, (steps) => {
          needLean(steps);
          return matching(undefined, filter).map((row) =>
            project(row, projection as string | undefined),
          );
        });
      },
      findById: (...args) => {
        const [id, projection, ...rest] = args;
        if (rest.length) refuse('findById options');
        const call = this.log(kind, 'findById', args);
        return this.chained(call, allowed.findById, (steps) => {
          needLean(steps);
          const row = matching(undefined, { _id: id })[0];
          return row ? project(row, projection as string | undefined) : null;
        });
      },
      findOne: (...args) => {
        const [filter, ...rest] = args;
        if (rest.length) refuse('findOne projection or options');
        const call = this.log(kind, 'findOne', args);
        return this.chained(call, allowed.findOne, (steps) => {
          needLean(steps);
          const row = matching(undefined, filter)[0];
          return row ? copy(row) : null;
        });
      },
      findByIdAndUpdate: (...args) => {
        const [id, update, options, ...rest] = args;
        if (rest.length) refuse('findByIdAndUpdate argument past the options');
        const call = this.log(kind, 'findByIdAndUpdate', args);
        return this.chained(call, allowed.findByIdAndUpdate, () => {
          const given = only(options, ['returnDocument', 'runValidators']);
          if (given.returnDocument !== 'after') {
            refuse('returnDocument other than "after"');
          }
          const row = matching(undefined, { _id: id })[0];
          if (!row) return null;
          const updated = applySet(row, update);
          this.write(kind, undefined, [[keyOf(row._id), updated]]);
          return copy(updated);
        });
      },
      updateMany: (...args) => {
        const [filter, update, options, ...rest] = args;
        if (rest.length) refuse('updateMany argument past the options');
        if (args.length === 3 && options === undefined) {
          refuse('updateMany with an undefined options argument');
        }
        const call = this.log(kind, 'updateMany', args);
        return this.chained(call, allowed.updateMany, () => {
          const session = only(options, ['session']).session;
          const rows = matching(session, filter);
          this.write(
            kind,
            session,
            rows.map((row) => [keyOf(row._id), applySet(row, update)]),
          );
          return {
            acknowledged: true,
            matchedCount: rows.length,
            modifiedCount: rows.length,
          };
        });
      },
      updateOne: (...args) => {
        const [filter, update, options, ...rest] = args;
        if (rest.length) refuse('updateOne argument past the options');
        const call = this.log(kind, 'updateOne', args);
        return this.chained(call, allowed.updateOne, () => {
          const row = matching(undefined, filter)[0];
          if (!row) {
            return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
          }
          if (Array.isArray(update)) {
            const given = only(options, ['updatePipeline']);
            if (given.updatePipeline !== true) {
              refuse('updateOne pipeline without updatePipeline: true');
            }
            this.write(kind, undefined, [
              [keyOf(row._id), applyPipeline(row, update)],
            ]);
            return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
          }
          const given = only(options, ['arrayFilters']);
          const updated = applyArrayFilterUpdate(
            row,
            update as Row,
            given.arrayFilters as Row[] | undefined,
          );
          this.write(kind, undefined, [[keyOf(row._id), updated]]);
          return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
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
