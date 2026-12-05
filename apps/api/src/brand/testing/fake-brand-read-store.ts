import { Types, type ClientSession } from 'mongoose';

import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * The brands, offers and feerates collections in memory, for the brand read
 * port contract's plain-spec leg (#6464 Parts 4 and K4). The real
 * `MongoBrandReadAdapter` runs over them, so CI checks the adapter's queries
 * as well as the contract.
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
 * MongoDB compares only within a type), `$regex` with `$options: 'i'` (on
 * strings only), `.sort()` (a missing or null field sorts below every value)
 * and `.limit()` on a find, `exists(filter)` (answers `{ _id }` or null, and
 * runs when awaited) and `distinct(field, filter)` (each stored value once;
 * a row without the field adds none).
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

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([field, clause]) => {
    if (field === '$or') {
      return (clause as Row[]).some((branch) => matches(row, branch));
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
      if (operator === '$regex') {
        const options = (clause as Row).$options;
        if (options !== 'i' || typeof operand !== 'string') {
          throw new Error("fake brand read store: $regex with $options 'i'");
        }
        const stored = row[field];
        return (
          typeof stored === 'string' && new RegExp(operand, 'i').test(stored)
        );
      }
      if (operator === '$options') return true;
      if (operator === '$in') {
        return (operand as unknown[]).some((item) =>
          fieldEquals(row, field, item),
        );
      }
      if (operator === '$ne') return !fieldEquals(row, field, operand);
      throw new Error(`fake brand read store: no ${operator} operator`);
    });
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

/** MongoDB's order for the values sorted here; missing and null lowest. */
function compareValues(a: unknown, b: unknown): number {
  const rank = (value: unknown) =>
    value === undefined || value === null ? 0 : 1;
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (rank(a) === 0) return 0;
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() - b.getTime();
  }
  if (typeof a === 'string' && typeof b === 'string') {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  throw new Error('fake brand read store: sorts dates or strings only');
}

/** Mongoose's lazy query: nothing runs until it is awaited. */
class FakeQuery<T> implements PromiseLike<T> {
  private fields: string[] | null = null;
  private lean_ = false;
  private session_: FakeSession | undefined;
  private sort_: Array<[string, 1 | -1]> | null = null;
  private limit_: number | null = null;

  constructor(
    private readonly execute: (query: {
      fields: string[] | null;
      lean: boolean;
      session: FakeSession | undefined;
      sort: Array<[string, 1 | -1]> | null;
      limit: number | null;
    }) => T,
    private readonly many = false,
  ) {}

  sort(spec: Record<string, 1 | -1>): this {
    if (!this.many || this.sort_) {
      throw new Error('fake brand read store: sort is for one find');
    }
    this.sort_ = Object.entries(spec);
    return this;
  }

  limit(count: number): this {
    if (!this.many || this.limit_ !== null) {
      throw new Error('fake brand read store: limit is for one find');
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
      if (field === '$or') {
        out.$or = (clause as Row[]).map((branch) => this.cast(branch));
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
              operator === '$in'
                ? (operand as unknown[]).map(value)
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
    return new FakeQuery(({ fields, lean, session, sort, limit }) => {
      let rows = this.visible(session).filter((row) => matches(row, cast));
      if (sort) {
        rows = [...rows].sort((a, b) => {
          for (const [field, direction] of sort) {
            const order = compareValues(a[field], b[field]) * direction;
            if (order !== 0) return order;
          }
          return 0;
        });
      }
      if (limit !== null && limit > 0) rows = rows.slice(0, limit);
      return rows.map((row) => this.shape(row, fields, lean));
    }, true);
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

  /** `Model.distinct`: each stored value of `field` once, in store order. */
  distinct(
    field: string,
    filter: Row,
    ...rest: unknown[]
  ): FakeQuery<unknown[]> {
    if (rest.length > 0 || typeof field !== 'string') {
      throw new Error('fake brand read store: distinct args');
    }
    const cast = this.cast(filter);
    return new FakeQuery(({ fields, session }) => {
      if (fields) throw new Error('fake brand read store: distinct projection');
      const values: unknown[] = [];
      for (const row of this.visible(session)) {
        if (!matches(row, cast) || !has(row, field)) continue;
        const value = row[field];
        if (!values.some((seen) => valueEquals(seen, value))) {
          values.push(clone(value));
        }
      }
      return values;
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

/** The three collections and the transactions the contract runs on. */
export class FakeBrandReadStore {
  // `brand_slug` and `shop_slug` are `trim` and `lowercase` paths;
  // `former_slugs` has no setter.
  readonly brands = new FakeCollection({
    _id: (value) => new Types.ObjectId(value),
    brand_slug: slugSetter,
    shop_slug: slugSetter,
  });
  readonly offers = new FakeCollection();
  readonly feeRates = new FakeCollection();
  readonly brokenBrands = this.brands.broken();
  readonly brokenOffers = this.offers.broken();
  readonly brokenFeeRates = this.feeRates.broken();

  reset(): void {
    this.brands.reset();
    this.offers.reset();
    this.feeRates.reset();
  }

  /**
   * One transaction that always ends in an abort: `brand` (when given) is
   * stored inside it, `fn` gets a real MongoDB token over the fake session,
   * then the brand is dropped and the token dies.
   */
  async inAbortedTransaction<T>(
    brand: Row | undefined,
    fn: (tx: TransactionToken) => Promise<T>,
  ): Promise<T> {
    const session: FakeSession = { transaction: { isActive: true } };
    const drop = brand
      ? this.brands.insertPending(brand, session)
      : () => undefined;
    try {
      return await fn(mongoTokenFor(session as unknown as ClientSession));
    } finally {
      drop();
      session.transaction.isActive = false;
    }
  }
}
