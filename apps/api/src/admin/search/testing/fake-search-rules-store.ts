import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import type { RulesStore } from '../search-rules.port.contract';

/**
 * In-memory stand-ins for the two models `MongoSearchRulesAdapter` holds,
 * SearchBoostRule and Offer, for the port's contract on a store CI can run
 * (#6402 Part 25b). The real MongoDB specs skip in CI.
 *
 * Each model answers exactly the calls the adapter sends, the way Mongoose 9
 * answers them, and nothing else: a query method or an option outside that
 * list is missing or refused, so an adapter that adds a `limit`,
 * `runValidators` or `upsert`, or writes to the shops, fails instead of being
 * ignored.
 *
 * - `find(filter?)` and `findById(id)` with `sort`, `select` and `lean`,
 *   awaited (`then`, `catch`, `exec`). `select` takes the space-separated
 *   names of an inclusion projection; the id always comes, and the fields
 *   keep their stored order. Without `lean` a read answers documents, which
 *   carry the schema's defaults for the paths a row lacks, as Mongoose's
 *   hydration does. Sorts follow MongoDB: a missing or null value is lowest;
 *   ties keep the order rows were stored.
 * - An id, and an `_id` or `_id: { $in }` in a filter, is cast as Mongoose
 *   casts it for an ObjectId `_id`: an ObjectId, or 24 hex characters in
 *   either case; any other id fails the call.
 * - The rules model also has `create(fields)`, `findByIdAndUpdate(id,
 *   { $set }, { returnDocument })` and `findByIdAndDelete(id)`. `create`
 *   stores the schema's paths in its order (a field it does not have is
 *   dropped, as `strict` does), its defaults, then the new `_id`, `createdAt`
 *   and `updatedAt` at the time of the call, and `__v` 0; a missing, null or
 *   empty `offer_id`, a `treatment` outside the three, or a negative
 *   `weight` fails the call. `findByIdAndUpdate` checks nothing, sets the
 *   update time, and answers the document before the write unless
 *   `returnDocument` is `'after'`, as Mongoose does.
 *
 * Filters run through `mongoFilterMatches`. Every call is kept in `calls`, in
 * the order it was made. A broken store fails every call that would reach
 * the database.
 */

type Row = Record<string, unknown>;
type Sort = Record<string, 1 | -1>;
type Path = { default?: unknown };

const RULE_PATHS: Array<[string, Path]> = [
  ['offer_id', {}],
  ['treatment', { default: 'boost' }],
  ['keywords', { default: [] }],
  ['weight', {}],
  ['boost_weight', { default: 1 }],
  ['reason', {}],
  ['is_active', { default: true }],
];
const TREATMENTS = ['pinned', 'boost', 'blocked'];

const MODEL_OF: Record<RulesStore, 'SearchBoostRule' | 'Offer'> = {
  rules: 'SearchBoostRule',
  offers: 'Offer',
};

export type FakeRulesCall = {
  model: 'SearchBoostRule' | 'Offer';
  method: string;
  args: unknown[];
  sort?: Sort;
  select?: string;
  lean?: boolean;
};

const STORE_DOWN = 'database unavailable';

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

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId && b instanceof Types.ObjectId) {
    return a.equals(b);
  }
  return a === b;
}

/** MongoDB's order of kinds: missing and null, then numbers, text, then dates. */
function rank(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number') return 1;
  if (typeof value === 'string') return 2;
  if (value instanceof Date) return 4;
  throw new Error(`the fake search rules store cannot sort ${String(value)}`);
}

function compare(a: unknown, b: unknown): number {
  const kinds = rank(a) - rank(b);
  if (kinds !== 0) return kinds;
  if (a === undefined || a === null) return 0;
  const left = a instanceof Date ? a.getTime() : (a as number | string);
  const right = b instanceof Date ? b.getTime() : (b as number | string);
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortRows(rows: Row[], sort: Sort): Row[] {
  return [...rows].sort((a, b) => {
    for (const [key, direction] of Object.entries(sort)) {
      const order = compare(a[key], b[key]) * direction;
      if (order !== 0) return order;
    }
    return 0;
  });
}

/** The id as Mongoose casts it for an ObjectId `_id`: an ObjectId, or 24 hex characters. */
function castId(id: unknown): Types.ObjectId {
  if (id instanceof Types.ObjectId) return id;
  if (typeof id === 'string' && /^[0-9a-fA-F]{24}$/.test(id)) {
    return new Types.ObjectId(id);
  }
  throw new Error(`Cast to ObjectId failed for value "${String(id)}"`);
}

/** A filter with its `_id` cast as Mongoose casts it. */
function castFilter(filter: Row): Row {
  if (!('_id' in filter)) return filter;
  const condition = filter._id;
  if (
    condition &&
    typeof condition === 'object' &&
    !(condition instanceof Types.ObjectId)
  ) {
    const operators = Object.keys(condition);
    if (operators.length !== 1 || operators[0] !== '$in') {
      throw new Error(`_id filter not supported: ${operators.join(', ')}`);
    }
    const ids = (condition as { $in: unknown[] }).$in.map(castId);
    return { ...filter, _id: { $in: ids } };
  }
  return { ...filter, _id: castId(condition) };
}

/** The row as an inclusion projection answers it: the id and the named fields, in stored order. */
function project(row: Row, names: readonly string[]): Row {
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => key === '_id' || names.includes(key)),
  );
}

/** What a Mongoose document has of its own: its state, its fields and a `toObject`. */
class FakeDocument {
  $__ = {};
  _doc: Row;
  $isNew = false;

  constructor(row: Row, defaults: Array<[string, Path]>) {
    // Hydration applies the defaults of the paths the row lacks, first.
    const missing = defaults
      .filter(([path, rule]) => 'default' in rule && row[path] === undefined)
      .map(([path, rule]) => [path, copy(rule.default)]);
    this._doc = { ...Object.fromEntries(missing), ...copy(row) };
  }

  get _id(): unknown {
    return this._doc._id;
  }

  toObject(): Row {
    return copy(this._doc);
  }
}

class FakeQuery {
  private sortSpec?: Sort;
  private selected?: string[];
  private isLean = false;

  constructor(
    private readonly call: FakeRulesCall,
    private readonly run: () => Row[] | Row | null,
    private readonly broken: boolean,
    private readonly defaults: Array<[string, Path]>,
  ) {}

  sort(spec: Sort): this {
    if (this.sortSpec) throw new Error('sort is set twice');
    this.sortSpec = spec;
    this.call.sort = spec;
    return this;
  }

  select(spec: string): this {
    if (this.selected) throw new Error('select is set twice');
    if (typeof spec !== 'string' || /[-+]/.test(spec)) {
      throw new Error(`select takes field names here: ${String(spec)}`);
    }
    this.selected = spec.split(' ').filter(Boolean);
    this.call.select = spec;
    return this;
  }

  lean(...args: unknown[]): this {
    if (args.length > 0) throw new Error('lean takes no argument here');
    this.isLean = true;
    this.call.lean = true;
    return this;
  }

  exec(): Promise<unknown> {
    if (this.broken) return Promise.reject(new Error(STORE_DOWN));
    try {
      const found = this.run();
      const shape = (row: Row) => {
        const fields = this.selected ? project(row, this.selected) : row;
        return this.isLean
          ? copy(fields)
          : new FakeDocument(fields, this.selected ? [] : this.defaults);
      };
      if (Array.isArray(found)) {
        const rows = this.sortSpec ? sortRows(found, this.sortSpec) : found;
        return Promise.resolve(rows.map(shape));
      }
      return Promise.resolve(found ? shape(found) : null);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  then<T, R = never>(
    onFulfilled?: (value: unknown) => T | PromiseLike<T>,
    onRejected?: (reason: unknown) => R | PromiseLike<R>,
  ): Promise<T | R> {
    return this.exec().then(onFulfilled, onRejected);
  }

  catch<R = never>(
    onRejected?: (reason: unknown) => R | PromiseLike<R>,
  ): Promise<unknown> {
    return this.exec().catch(onRejected);
  }
}

/** The reads both models answer. */
class FakeReadModel {
  constructor(
    protected readonly store: FakeRulesStore,
    protected readonly kind: RulesStore,
    protected readonly defaults: Array<[string, Path]>,
  ) {}

  protected get rows(): Row[] {
    return this.store.rowsOf(this.kind);
  }

  protected log(method: string, args: unknown[]): FakeRulesCall {
    const call: FakeRulesCall = { model: MODEL_OF[this.kind], method, args };
    this.store.calls.push(call);
    return call;
  }

  protected indexOfId(id: unknown): number {
    const wanted = castId(id);
    return this.rows.findIndex((row) => same(row._id, wanted));
  }

  protected query(call: FakeRulesCall, run: () => Row[] | Row | null) {
    return new FakeQuery(call, run, this.store.broken, this.defaults);
  }

  find(...args: unknown[]): FakeQuery {
    if (args.length > 1) throw new Error('find takes at most a filter here');
    const call = this.log('find', args);
    const filter = castFilter((args[0] ?? {}) as Row);
    return this.query(call, () =>
      this.rows.filter((row) => mongoFilterMatches(row, filter)),
    );
  }

  findById(...args: unknown[]): FakeQuery {
    if (args.length !== 1) throw new Error('findById takes the id alone here');
    const call = this.log('findById', args);
    return this.query(call, () => this.rows[this.indexOfId(args[0])] ?? null);
  }
}

/** The rules model: the reads, and the writes the adapter sends. */
class FakeRulesModel extends FakeReadModel {
  findByIdAndUpdate(...args: unknown[]): FakeQuery {
    const [id, update, options, ...rest] = args;
    if (rest.length > 0) throw new Error('findByIdAndUpdate takes 3 arguments');
    const keys = Object.keys((options ?? {}) as Row);
    if (keys.some((key) => key !== 'returnDocument')) {
      throw new Error(
        `findByIdAndUpdate option not supported: ${keys.join(', ')}`,
      );
    }
    const operators = Object.keys(update as Row);
    if (operators.length !== 1 || operators[0] !== '$set') {
      throw new Error(
        `findByIdAndUpdate update not supported: ${operators.join(', ')}`,
      );
    }
    const call = this.log('findByIdAndUpdate', args);
    const after = (options as Row | undefined)?.returnDocument === 'after';
    return this.query(call, () => {
      const index = this.indexOfId(id);
      if (index < 0) return null;
      const before = copy(this.rows[index]);
      const set = allowed((update as { $set: Row }).$set);
      const next = {
        ...this.rows[index],
        ...copy(set),
        updatedAt: new Date(),
      };
      this.rows[index] = next;
      return after ? next : before;
    });
  }

  findByIdAndDelete(...args: unknown[]): FakeQuery {
    if (args.length !== 1)
      throw new Error('findByIdAndDelete takes the id alone here');
    const call = this.log('findByIdAndDelete', args);
    return this.query(call, () => {
      const index = this.indexOfId(args[0]);
      if (index < 0) return null;
      const [removed] = this.rows.splice(index, 1);
      return removed;
    });
  }

  create(...args: unknown[]): Promise<FakeDocument> {
    if (args.length !== 1 || Array.isArray(args[0])) {
      return Promise.reject(new Error('create takes one row here'));
    }
    this.log('create', args);
    if (this.store.broken) return Promise.reject(new Error(STORE_DOWN));
    const fields = args[0] as Row;
    const refusal = refusalOf(fields);
    if (refusal) {
      return Promise.reject(
        Object.assign(new Error(refusal), { name: 'ValidationError' }),
      );
    }
    const row: Row = {};
    for (const [path, rule] of RULE_PATHS) {
      if (fields[path] !== undefined) row[path] = copy(fields[path]);
      else if ('default' in rule) row[path] = copy(rule.default);
    }
    const now = new Date();
    Object.assign(row, {
      _id: new Types.ObjectId(),
      createdAt: now,
      updatedAt: now,
      __v: 0,
    });
    this.rows.push(row);
    return Promise.resolve(new FakeDocument(row, RULE_PATHS));
  }
}

/** Why the rule schema's validators refuse these fields, or null. */
function refusalOf(fields: Row): string | null {
  const offerId = fields.offer_id;
  if (offerId === undefined || offerId === null || offerId === '') {
    return 'Path `offer_id` is required.';
  }
  const treatment = fields.treatment;
  if (
    treatment !== undefined &&
    treatment !== null &&
    !TREATMENTS.includes(treatment as string)
  ) {
    return `\`${String(treatment)}\` is not a valid enum value for path \`treatment\`.`;
  }
  if (typeof fields.weight === 'number' && fields.weight < 0) {
    return `Path \`weight\` (${fields.weight}) is less than minimum allowed value (0).`;
  }
  return null;
}

/** The rule schema's own paths of a `$set`; Mongoose's `strict` drops any other. */
function allowed(set: Row): Row {
  const known = new Set(RULE_PATHS.map(([path]) => path));
  return Object.fromEntries(
    Object.entries(set).filter(([key]) => known.has(key)),
  );
}

export class FakeRulesStore {
  /** Every model call since the last `reset`, in the order made. */
  readonly calls: FakeRulesCall[] = [];
  broken = false;
  private readonly stores: Record<RulesStore, Row[]> = {
    rules: [],
    offers: [],
  };

  /** What the adapter holds in place of each Mongoose model. */
  readonly ruleModel = new FakeRulesModel(this, 'rules', RULE_PATHS);
  /** The shops are only read; their schema's defaults are never answered here. */
  readonly offerModel = new FakeReadModel(this, 'offers', []);

  rowsOf(kind: RulesStore): Row[] {
    return this.stores[kind];
  }

  reset(): void {
    this.stores.rules.length = 0;
    this.stores.offers.length = 0;
    this.calls.length = 0;
  }

  /** Stores rows exactly as given, as an insert outside the adapter would. */
  insert(kind: RulesStore, rows: readonly Row[]): void {
    this.stores[kind].push(...rows.map((row) => copy(row)));
  }

  /** A store whose every call that reaches the database fails. */
  static broken(): FakeRulesStore {
    const store = new FakeRulesStore();
    store.broken = true;
    return store;
  }
}
