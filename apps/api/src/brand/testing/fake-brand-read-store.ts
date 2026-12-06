import { Types, type ClientSession } from 'mongoose';

import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * The brands, offers, feerates and brand_routes collections in memory, for
 * the brand read port contract's plain-spec leg (#6464 Parts 4, 6, 7 and K4).
 * The real `MongoBrandReadAdapter` runs over them, so CI checks the adapter's
 * queries as well as the contract.
 *
 * Values compare as MongoDB compares them, never across types: an ObjectId
 * only equals an ObjectId, a string only an equal string, and a stored list
 * matches a value it holds. A read without `.lean()` answers a document, not
 * a plain row. A row written inside an open transaction is seen only by a
 * read that joins that transaction, until the transaction ends. A query
 * shape the fake does not know (an operator, a method, a second projection)
 * throws, so an adapter that changes its query fails here instead of passing
 * by accident.
 *
 * Part K4 adds what the catalog's reads send: `$eq`, `$gt` (strings only, as
 * MongoDB compares only within a type), a Date in a sort (by its time, and
 * after every string, as BSON orders types) and `exists(filter)` (answers
 * `{ _id }` or null, and runs when awaited).
 */
type Row = Record<string, unknown>;

/** A transaction the fake takes: `mongoTokenFor` reads `transaction.isActive`. */
type FakeSession = { transaction: { isActive: boolean } };

/** What a read returns without `.lean()`: not a plain row. */
class FakeDocument {
  constructor(row: Row) {
    Object.assign(this, row);
  }
}

function isPlainObject(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function clone<T>(value: T): T {
  if (Array.isArray(value)) return value.map(clone) as T;
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, clone(item)]),
    ) as T;
  }
  return value;
}

function valueEquals(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return (
      a instanceof Types.ObjectId && b instanceof Types.ObjectId && a.equals(b)
    );
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => valueEquals(item, b[index]))
    );
  }
  return a === b;
}

const has = (row: Row, field: string) =>
  Object.prototype.hasOwnProperty.call(row, field);

/** `{ field: operand }`, MongoDB's equality for the scalar operands here. */
function fieldEquals(row: Row, field: string, operand: unknown): boolean {
  if (operand === null || isPlainObject(operand)) {
    throw new Error('fake brand read store: no null or object operand');
  }
  if (!has(row, field)) return false;
  const stored = row[field];
  if (valueEquals(stored, operand)) return true;
  return (
    Array.isArray(stored) && stored.some((item) => valueEquals(item, operand))
  );
}

function isOperatorClause(value: unknown): value is Row {
  return (
    isPlainObject(value) &&
    Object.keys(value).length > 0 &&
    Object.keys(value).every((key) => key.startsWith('$'))
  );
}

/**
 * `{ field: { $ne: null } }`: MongoDB's `{ field: null }` matches a missing
 * field and a stored null, so its negation needs a stored value that is not
 * null (a list holding a null is not modelled).
 */
function holdsNonNull(row: Row, field: string): boolean {
  if (!has(row, field)) return false;
  const stored = row[field];
  if (Array.isArray(stored)) {
    throw new Error('fake brand read store: no $ne null on a list');
  }
  return stored !== null;
}

/** `$regex` with its `$options`: a stored string, or a list holding one. */
function regexMatches(row: Row, field: string, clause: Row): boolean {
  if (!has(row, field)) return false;
  const pattern = new RegExp(
    clause.$regex as string,
    (clause.$options as string | undefined) ?? '',
  );
  const stored = row[field];
  const values = Array.isArray(stored) ? stored : [stored];
  return values.some((item) => typeof item === 'string' && pattern.test(item));
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([field, clause]) => {
    if (field === '$or') {
      return (clause as Row[]).some((branch) => matches(row, branch));
    }
    if (field === '$and') {
      return (clause as Row[]).every((branch) => matches(row, branch));
    }
    if (field.startsWith('$')) {
      throw new Error(`fake brand read store: no ${field} operator`);
    }
    if (!isOperatorClause(clause)) return fieldEquals(row, field, clause);
    return Object.entries(clause).every(([operator, operand]) => {
      if (operator === '$eq') return fieldEquals(row, field, operand);
      if (operator === '$gt') {
        const stored = row[field];
        if (typeof operand !== 'string') {
          throw new Error('fake brand read store: $gt takes a string here');
        }
        return typeof stored === 'string' && stored > operand;
      }
      if (operator === '$in') {
        return (operand as unknown[]).some((item) =>
          fieldEquals(row, field, item),
        );
      }
      if (operator === '$nin') {
        return !(operand as unknown[]).some((item) =>
          fieldEquals(row, field, item),
        );
      }
      if (operator === '$ne') {
        return operand === null
          ? holdsNonNull(row, field)
          : !fieldEquals(row, field, operand);
      }
      if (operator === '$exists') {
        if (typeof operand !== 'boolean') {
          throw new Error('fake brand read store: $exists takes a boolean');
        }
        return has(row, field) === operand;
      }
      if (operator === '$regex') return regexMatches(row, field, clause);
      if (operator === '$options') {
        if (!('$regex' in clause)) {
          throw new Error('fake brand read store: $options without $regex');
        }
        return true;
      }
      throw new Error(`fake brand read store: no ${operator} operator`);
    });
  });
}

/**
 * BSON's sort order for the types here: missing and null, numbers, strings,
 * dates (the BSON types between strings and dates are not sorted here).
 */
function sortRank(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number') return 1;
  if (typeof value === 'string') return 2;
  if (value instanceof Date) return 3;
  throw new Error('fake brand read store: no sort on this type');
}

/** MongoDB's default (binary) collation: strings compare by UTF-8 bytes. */
function compareForSort(a: unknown, b: unknown): number {
  const rank = sortRank(a) - sortRank(b);
  if (rank !== 0) return rank;
  if (typeof a === 'number') return a - (b as number);
  if (typeof a === 'string') {
    return Buffer.compare(Buffer.from(a), Buffer.from(b as string));
  }
  if (a instanceof Date) return a.getTime() - (b as Date).getTime();
  return 0;
}

type SortSpec = Array<[string, 1 | -1]>;

function parseSort(spec: unknown): SortSpec {
  if (!isPlainObject(spec)) {
    throw new Error('fake brand read store: a sort is an object here');
  }
  return Object.entries(spec).map(([field, direction]) => {
    if (direction !== 1 && direction !== -1) {
      throw new Error('fake brand read store: a sort direction is 1 or -1');
    }
    return [field, direction];
  });
}

/** A stable sort, so rows that tie keep their natural order. */
function sortRows(rows: Row[], spec: SortSpec | null): Row[] {
  if (!spec) return rows;
  return [...rows].sort((a, b) => {
    for (const [field, direction] of spec) {
      const order = compareForSort(a[field], b[field]) * direction;
      if (order !== 0) return order;
    }
    return 0;
  });
}

/** A space-separated inclusion list (`'a b'`); `_id` always comes along. */
function parseProjection(spec: unknown): string[] {
  if (typeof spec !== 'string') {
    throw new Error('fake brand read store: a projection is a string here');
  }
  const fields = spec.split(/\s+/).filter(Boolean);
  if (fields.some((field) => field.startsWith('-'))) {
    throw new Error('fake brand read store: no exclusion projection');
  }
  return [...new Set(['_id', ...fields])];
}

function project(row: Row, fields: string[] | null): Row {
  if (!fields) return clone(row);
  const out: Row = {};
  for (const field of fields) {
    if (has(row, field)) out[field] = clone(row[field]);
  }
  return out;
}

/** What a query asked for, read when it runs. */
type QueryOptions = {
  fields: string[] | null;
  lean: boolean;
  session: FakeSession | undefined;
  sort: SortSpec | null;
  skip: number;
  limit: number | null;
};

/** Mongoose's lazy query: nothing runs until it is awaited. */
class FakeQuery<T> implements PromiseLike<T> {
  private fields: string[] | null = null;
  private lean_ = false;
  private session_: FakeSession | undefined;
  private sort_: SortSpec | null = null;
  private skip_ = 0;
  private limit_: number | null = null;

  constructor(private readonly execute: (query: QueryOptions) => T) {}

  sort(spec: Record<string, unknown>): this {
    if (this.sort_) throw new Error('fake brand read store: a second sort');
    this.sort_ = parseSort(spec);
    return this;
  }

  skip(count: number): this {
    if (!Number.isInteger(count) || count < 0) {
      throw new Error('fake brand read store: skip takes a count');
    }
    this.skip_ = count;
    return this;
  }

  limit(count: number): this {
    // MongoDB reads a limit of 0 as no limit; the fake does not model it.
    if (!Number.isInteger(count) || count < 1) {
      throw new Error('fake brand read store: limit takes a positive count');
    }
    this.limit_ = count;
    return this;
  }

  select(spec: string): this {
    if (this.fields) {
      throw new Error('fake brand read store: a second projection');
    }
    this.fields = parseProjection(spec);
    return this;
  }

  lean(): this {
    this.lean_ = true;
    return this;
  }

  session(session: ClientSession): this {
    const fake = session as unknown as FakeSession;
    if (!fake?.transaction?.isActive) {
      throw new Error('fake brand read store: a session with no transaction');
    }
    this.session_ = fake;
    return this;
  }

  exec(): Promise<T> {
    return this.then();
  }

  then<A = T, B = never>(
    onFulfilled?: ((value: T) => A | PromiseLike<A>) | null,
    onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    return Promise.resolve()
      .then(() =>
        this.execute({
          fields: this.fields,
          lean: this.lean_,
          session: this.session_,
          sort: this.sort_,
          skip: this.skip_,
          limit: this.limit_,
        }),
      )
      .then(onFulfilled, onRejected);
  }
}

/** A schema setter Mongoose also runs on a query value (`lowercase`, `trim`). */
type QuerySetter = (value: string) => unknown;

/** One collection, in insertion (natural) order. */
class FakeCollection {
  private rows: Row[] = [];
  /** Rows written inside a transaction that has not ended, by session. */
  private readonly pending = new Map<Row, FakeSession>();

  constructor(
    private readonly querySetters: Record<string, QuerySetter> = {},
    private readonly failing = false,
  ) {}

  /** The filter as Mongoose casts it: a path's setters run on its strings. */
  private cast(filter: Row): Row {
    const out: Row = {};
    for (const [field, clause] of Object.entries(filter)) {
      if (field === '$or' || field === '$and') {
        out[field] = (clause as Row[]).map((branch) => this.cast(branch));
        continue;
      }
      const set = this.querySetters[field];
      const value = (item: unknown) =>
        set && typeof item === 'string' ? set(item) : item;
      out[field] = !isOperatorClause(clause)
        ? value(clause)
        : Object.fromEntries(
            Object.entries(clause).map(([operator, operand]) => [
              operator,
              operator === '$in' || operator === '$nin'
                ? (operand as unknown[]).map(value)
                : operator === '$regex' || operator === '$options'
                  ? operand
                  : value(operand),
            ]),
          );
    }
    return out;
  }

  reset(): void {
    this.rows = [];
    this.pending.clear();
  }

  insert(rows: Row[]): void {
    this.rows.push(...rows.map(clone));
  }

  /** Stores `row` inside `session`'s transaction; `end` drops it (abort). */
  insertPending(row: Row, session: FakeSession): () => void {
    const stored = clone(row);
    this.rows.push(stored);
    this.pending.set(stored, session);
    return () => {
      this.pending.delete(stored);
      this.rows = this.rows.filter((candidate) => candidate !== stored);
    };
  }

  /** The failing twin: every query rejects, as a store that is down. */
  broken(): FakeCollection {
    return new FakeCollection(this.querySetters, true);
  }

  private visible(session: FakeSession | undefined): Row[] {
    if (this.failing) {
      throw new Error('fake brand read store: the store is down');
    }
    return this.rows.filter((row) => {
      const owner = this.pending.get(row);
      return owner === undefined || owner === session;
    });
  }

  private shape(row: Row, fields: string[] | null, lean: boolean): Row {
    const out = project(row, fields);
    return lean ? out : (new FakeDocument(out) as unknown as Row);
  }

  find(filter: Row, ...rest: unknown[]): FakeQuery<Row[]> {
    if (rest.length > 0) throw new Error('fake brand read store: find args');
    const cast = this.cast(filter);
    return new FakeQuery(({ fields, lean, session, sort, skip, limit }) => {
      const sorted = sortRows(
        this.visible(session).filter((row) => matches(row, cast)),
        sort,
      );
      return sorted
        .slice(skip, limit === null ? undefined : skip + limit)
        .map((row) => this.shape(row, fields, lean));
    });
  }

  countDocuments(filter: Row, ...rest: unknown[]): FakeQuery<number> {
    if (rest.length > 0) {
      throw new Error('fake brand read store: countDocuments args');
    }
    const cast = this.cast(filter);
    return new FakeQuery(
      ({ session }) =>
        this.visible(session).filter((row) => matches(row, cast)).length,
    );
  }

  /**
   * MongoDB's `distinct`: each value of `field` once, from the matching rows;
   * a row without the field gives nothing and a stored null gives null.
   */
  distinct(
    field: string,
    filter: Row,
    ...rest: unknown[]
  ): FakeQuery<unknown[]> {
    if (rest.length > 0)
      throw new Error('fake brand read store: distinct args');
    const cast = this.cast(filter);
    return new FakeQuery(({ session }) => {
      const values: unknown[] = [];
      for (const row of this.visible(session)) {
        if (!matches(row, cast) || !has(row, field)) continue;
        const stored = row[field];
        if (Array.isArray(stored)) {
          throw new Error('fake brand read store: no distinct over a list');
        }
        if (!values.some((seen) => valueEquals(seen, stored))) {
          values.push(clone(stored));
        }
      }
      return values;
    });
  }

  /** `Model.exists`: `{ _id }` of the first match, or null. */
  exists(filter: Row, ...rest: unknown[]): FakeQuery<Row | null> {
    if (rest.length > 0) throw new Error('fake brand read store: exists args');
    const cast = this.cast(filter);
    return new FakeQuery(({ fields, session }) => {
      if (fields) throw new Error('fake brand read store: exists projection');
      const row = this.visible(session).find((candidate) =>
        matches(candidate, cast),
      );
      return row ? { _id: clone(row._id) } : null;
    });
  }

  findOne(filter: Row = {}, ...rest: unknown[]): FakeQuery<Row | null> {
    if (rest.length > 0) {
      throw new Error('fake brand read store: findOne args');
    }
    const cast = this.cast(filter);
    return new FakeQuery(({ fields, lean, session }) => {
      const row = this.visible(session).find((candidate) =>
        matches(candidate, cast),
      );
      return row ? this.shape(row, fields, lean) : null;
    });
  }

  findById(id: unknown, ...rest: unknown[]): FakeQuery<Row | null> {
    if (rest.length > 0) {
      throw new Error('fake brand read store: findById args');
    }
    return this.findOne({ _id: id });
  }
}

const slugSetter: QuerySetter = (value) => value.trim().toLowerCase();

/** The four collections and the transactions the contract runs on. */
export class FakeBrandReadStore {
  // `brand_slug` and `shop_slug` are `trim` and `lowercase` paths and
  // `default_country` is a `trim` path; `former_slugs` has no setter.
  readonly brands = new FakeCollection({
    _id: (value) => new Types.ObjectId(value),
    brand_slug: slugSetter,
    shop_slug: slugSetter,
    default_country: (value) => value.trim(),
  });
  readonly offers = new FakeCollection();
  readonly feeRates = new FakeCollection();
  readonly routes = new FakeCollection();
  readonly brokenBrands = this.brands.broken();
  readonly brokenOffers = this.offers.broken();
  readonly brokenFeeRates = this.feeRates.broken();
  readonly brokenRoutes = this.routes.broken();

  reset(): void {
    this.brands.reset();
    this.offers.reset();
    this.feeRates.reset();
    this.routes.reset();
  }

  /**
   * One transaction that always ends in an abort: `brand` (when given) and
   * `programs` (#6464 Part K5) are stored inside it, `fn` gets a real MongoDB
   * token over the fake session, then those rows are dropped and the token
   * dies.
   */
  async inAbortedTransaction<T>(
    brand: Row | undefined,
    fn: (tx: TransactionToken) => Promise<T>,
    programs: Row[] = [],
  ): Promise<T> {
    const session: FakeSession = { transaction: { isActive: true } };
    const drops = [
      ...(brand ? [this.brands.insertPending(brand, session)] : []),
      ...programs.map((program) => this.offers.insertPending(program, session)),
    ];
    try {
      return await fn(mongoTokenFor(session as unknown as ClientSession));
    } finally {
      for (const drop of drops) drop();
      session.transaction.isActive = false;
    }
  }
}
