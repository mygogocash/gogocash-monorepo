import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import type { TermsStore } from '../search-terms.port.contract';

/**
 * In-memory stand-ins for the two models `MongoSearchTermsAdapter` holds,
 * FeaturedSearchTerm and SearchBlacklist, for the port's contract on a store
 * CI can run (#6402 Part 25a). The real MongoDB specs skip in CI.
 *
 * Each model answers exactly the calls the adapter sends, the way Mongoose
 * 9 answers them, and nothing else: a query method or an option outside that
 * list is missing or refused, so an adapter that adds a `select`, a `limit`,
 * `runValidators` or `upsert` fails instead of being ignored.
 *
 * - `find(filter?)` with `sort` and `lean`, awaited (`then`, `catch`,
 *   `exec`). Without `lean` it answers documents. Sorts follow MongoDB: a
 *   missing or null value is lowest; ties keep the order rows were stored.
 * - `findById(id)` with `lean` and `exec`; `findByIdAndUpdate(id,
 *   { $set }, { returnDocument })`, which answers the document before the
 *   write unless `returnDocument` is `'after'`, as Mongoose does;
 *   `findByIdAndDelete(id)`. Like Mongoose they take the id as an ObjectId
 *   or its 24-hex text and cast the text, since the schema's `_id` is an
 *   ObjectId; any other id fails the call.
 * - `create(fields)`: the schema's paths in its order (a field it does not
 *   have is dropped, as `strict` does), its defaults, then the new `_id`,
 *   `createdAt` and `updatedAt` at the time of the call, and `__v` 0. A
 *   missing, null or empty `term` fails the call (`required`).
 * - `bulkWrite(ops)` of `updateOne` with `$set` and `$setOnInsert` and an
 *   optional `upsert`, one after another; the timestamps are added as
 *   Mongoose adds them (`updatedAt` to every update's `$set`, and
 *   `createdAt` and `__v` 0 to an upsert's `$setOnInsert`). An empty list
 *   sends nothing and answers zeros, even from a broken store.
 *
 * The blacklist's unique term index refuses a second row with exactly the
 * same term (code 11000). Filters run through `mongoFilterMatches`, which
 * casts nothing. Every call is kept in `calls`, in the order it was made. A
 * broken store fails every call that would reach the database.
 */

type Row = Record<string, unknown>;
type Sort = Record<string, 1 | -1>;

type Shape = {
  model: 'FeaturedSearchTerm' | 'SearchBlacklist';
  /** The schema's paths, in its order, with each default. */
  paths: Array<[string, { default?: unknown }]>;
  /** The path a unique index covers, if any. */
  unique?: string;
};

const SHAPES: Record<TermsStore, Shape> = {
  featured: {
    model: 'FeaturedSearchTerm',
    paths: [
      ['term', {}],
      ['sort_order', { default: 0 }],
      ['is_active', { default: true }],
    ],
  },
  blacklist: {
    model: 'SearchBlacklist',
    paths: [
      ['term', {}],
      ['reason', {}],
    ],
    unique: 'term',
  },
};

export type FakeTermsCall = {
  model: Shape['model'];
  method: string;
  args: unknown[];
  sort?: Sort;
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
  if (a instanceof Date && b instanceof Date)
    return a.getTime() === b.getTime();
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
  throw new Error(`the fake search terms store cannot sort ${String(value)}`);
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

/** The id as Mongoose casts it for an ObjectId `_id`: an ObjectId, or its 24-hex text. */
function castId(id: unknown): Types.ObjectId {
  if (id instanceof Types.ObjectId) return id;
  if (typeof id === 'string' && /^[0-9a-fA-F]{24}$/.test(id)) {
    return new Types.ObjectId(id);
  }
  throw new Error(`Cast to ObjectId failed for value "${String(id)}"`);
}

/** What a Mongoose document has of its own: its state, its fields and a `toObject`. */
class FakeDocument {
  $__ = {};
  _doc: Row;
  $isNew = false;

  constructor(row: Row) {
    this._doc = copy(row);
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
  private isLean = false;

  constructor(
    private readonly call: FakeTermsCall,
    private readonly run: () => Row[] | Row | null,
    private readonly broken: boolean,
  ) {}

  sort(spec: Sort): this {
    if (this.sortSpec) throw new Error('sort is set twice');
    this.sortSpec = spec;
    this.call.sort = spec;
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
      const shape = (row: Row) =>
        this.isLean ? copy(row) : new FakeDocument(row);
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

class FakeModel {
  constructor(
    private readonly store: FakeTermsStore,
    private readonly kind: TermsStore,
  ) {}

  private get shape(): Shape {
    return SHAPES[this.kind];
  }

  private get rows(): Row[] {
    return this.store.rowsOf(this.kind);
  }

  private log(method: string, args: unknown[]): FakeTermsCall {
    const call: FakeTermsCall = { model: this.shape.model, method, args };
    this.store.calls.push(call);
    return call;
  }

  private indexOfId(id: unknown): number {
    const wanted = castId(id);
    return this.rows.findIndex((row) => same(row._id, wanted));
  }

  private assertUnique(candidate: Row, except?: Row): void {
    const path = this.shape.unique;
    if (!path) return;
    const taken = this.rows.some(
      (row) => row !== except && same(row[path], candidate[path]),
    );
    if (taken) {
      throw Object.assign(
        new Error(
          `E11000 duplicate key error dup key: { ${path}: "${String(candidate[path])}" }`,
        ),
        { code: 11000 },
      );
    }
  }

  find(...args: unknown[]): FakeQuery {
    if (args.length > 1) throw new Error('find takes at most a filter here');
    const call = this.log('find', args);
    const filter = (args[0] ?? {}) as Row;
    return new FakeQuery(
      call,
      () => this.rows.filter((row) => mongoFilterMatches(row, filter)),
      this.store.broken,
    );
  }

  findById(...args: unknown[]): FakeQuery {
    if (args.length !== 1) throw new Error('findById takes the id alone here');
    const call = this.log('findById', args);
    return new FakeQuery(
      call,
      () => this.rows[this.indexOfId(args[0])] ?? null,
      this.store.broken,
    );
  }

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
    return new FakeQuery(
      call,
      () => {
        const index = this.indexOfId(id);
        if (index < 0) return null;
        const before = copy(this.rows[index]);
        const set = this.allowed((update as { $set: Row }).$set);
        const next = {
          ...this.rows[index],
          ...copy(set),
          updatedAt: new Date(),
        };
        this.rows[index] = next;
        return after ? next : before;
      },
      this.store.broken,
    );
  }

  findByIdAndDelete(...args: unknown[]): FakeQuery {
    if (args.length !== 1)
      throw new Error('findByIdAndDelete takes the id alone here');
    const call = this.log('findByIdAndDelete', args);
    return new FakeQuery(
      call,
      () => {
        const index = this.indexOfId(args[0]);
        if (index < 0) return null;
        const [removed] = this.rows.splice(index, 1);
        return removed;
      },
      this.store.broken,
    );
  }

  create(...args: unknown[]): Promise<FakeDocument> {
    if (args.length !== 1 || Array.isArray(args[0])) {
      return Promise.reject(new Error('create takes one row here'));
    }
    this.log('create', args);
    if (this.store.broken) return Promise.reject(new Error(STORE_DOWN));
    const fields = args[0] as Row;
    const term = fields.term;
    if (term === undefined || term === null || term === '') {
      return Promise.reject(
        Object.assign(new Error('Path `term` is required.'), {
          name: 'ValidationError',
        }),
      );
    }
    const row: Row = {};
    for (const [path, rule] of this.shape.paths) {
      if (fields[path] !== undefined) row[path] = copy(fields[path]);
      else if ('default' in rule) row[path] = rule.default;
    }
    const now = new Date();
    Object.assign(row, {
      _id: new Types.ObjectId(),
      createdAt: now,
      updatedAt: now,
      __v: 0,
    });
    try {
      this.assertUnique(row);
    } catch (error) {
      return Promise.reject(error);
    }
    this.rows.push(row);
    return Promise.resolve(new FakeDocument(row));
  }

  bulkWrite(...args: unknown[]): Promise<Row> {
    if (args.length !== 1) {
      return Promise.reject(
        new Error('bulkWrite takes the operations alone here'),
      );
    }
    this.log('bulkWrite', args);
    const ops = args[0] as Array<Record<string, Row>>;
    const result = {
      insertedCount: 0,
      matchedCount: 0,
      modifiedCount: 0,
      deletedCount: 0,
      upsertedCount: 0,
    };
    if (ops.length === 0) return Promise.resolve(result);
    if (this.store.broken) return Promise.reject(new Error(STORE_DOWN));
    try {
      for (const op of ops) this.updateOne(op, result);
    } catch (error) {
      return Promise.reject(error);
    }
    return Promise.resolve(result);
  }

  private updateOne(
    op: Record<string, Row>,
    result: Record<string, number>,
  ): void {
    const names = Object.keys(op);
    if (names.length !== 1 || names[0] !== 'updateOne') {
      throw new Error(`bulkWrite operation not supported: ${names.join(', ')}`);
    }
    const { filter, update, upsert, ...rest } = op.updateOne as {
      filter: Row;
      update: Row;
      upsert?: boolean;
    };
    if (Object.keys(rest).length > 0) {
      throw new Error(
        `updateOne key not supported: ${Object.keys(rest).join(', ')}`,
      );
    }
    const operators = Object.keys(update);
    if (operators.some((key) => key !== '$set' && key !== '$setOnInsert')) {
      throw new Error(
        `updateOne update not supported: ${operators.join(', ')}`,
      );
    }
    const now = new Date();
    const set = { ...this.allowed((update.$set ?? {}) as Row), updatedAt: now };
    const cast =
      '_id' in filter ? { ...filter, _id: castId(filter._id) } : filter;
    const index = this.rows.findIndex((row) => mongoFilterMatches(row, cast));
    if (index >= 0) {
      result.matchedCount += 1;
      const current = this.rows[index];
      const changed = Object.entries(set).some(
        ([key, value]) => !same(current[key], value),
      );
      if (changed) {
        this.rows[index] = { ...current, ...copy(set) };
        result.modifiedCount += 1;
      }
      return;
    }
    if (!upsert) return;
    const insert = {
      _id: new Types.ObjectId(),
      ...copy(cast),
      ...this.allowed((update.$setOnInsert ?? {}) as Row),
      createdAt: now,
      __v: 0,
      ...copy(set),
    };
    this.assertUnique(insert);
    this.rows.push(insert);
    result.upsertedCount += 1;
  }

  /** The schema's own paths of a `$set`; Mongoose's `strict` drops any other. */
  private allowed(set: Row): Row {
    const known = new Set(this.shape.paths.map(([path]) => path));
    return Object.fromEntries(
      Object.entries(set).filter(([key]) => known.has(key)),
    );
  }
}

export class FakeTermsStore {
  /** Every model call since the last `reset`, in the order made. */
  readonly calls: FakeTermsCall[] = [];
  broken = false;
  private readonly stores: Record<TermsStore, Row[]> = {
    featured: [],
    blacklist: [],
  };

  /** What the adapter holds in place of each Mongoose model. */
  readonly featuredModel = new FakeModel(this, 'featured');
  readonly blacklistModel = new FakeModel(this, 'blacklist');

  rowsOf(kind: TermsStore): Row[] {
    return this.stores[kind];
  }

  reset(): void {
    this.stores.featured.length = 0;
    this.stores.blacklist.length = 0;
    this.calls.length = 0;
  }

  /** Stores rows exactly as given, as an insert outside the adapter would. */
  insert(kind: TermsStore, rows: readonly Row[]): void {
    this.stores[kind].push(...rows.map((row) => copy(row)));
  }

  /** A store whose every call that reaches the database fails. */
  static broken(): FakeTermsStore {
    const store = new FakeTermsStore();
    store.broken = true;
    return store;
  }
}
