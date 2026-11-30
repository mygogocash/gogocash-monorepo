import { Types, type ClientSession } from 'mongoose';

import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * The brands and offers collections in memory, for the brand countries port
 * contract's plain-spec leg (#6464 Part 3). The real
 * `MongoBrandCountriesAdapter` runs over them, so CI checks the adapter's
 * queries as well as the contract.
 *
 * Values compare as MongoDB compares them, never across types: an ObjectId
 * only equals an ObjectId, a list equals a list with the same items in the
 * same order (or a stored list holding it as an item), and `null` matches a
 * stored null, a missing field and a list holding null. A query shape the
 * fake does not know (an operator, an option, a method) throws, so an adapter
 * that changes its query fails here instead of passing by accident.
 */
type Row = Record<string, unknown>;

/** A transaction the fake takes: `mongoTokenFor` reads `transaction.isActive`. */
type FakeSession = {
  transaction: { isActive: boolean };
  undo: Array<() => void>;
};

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
  if (isPlainObject(a) || isPlainObject(b)) {
    if (!isPlainObject(a) || !isPlainObject(b)) return false;
    const keys = Object.keys(a);
    const other = Object.keys(b);
    return (
      keys.length === other.length &&
      keys.every(
        (key, index) => key === other[index] && valueEquals(a[key], b[key]),
      )
    );
  }
  return a === b;
}

const has = (row: Row, field: string) =>
  Object.prototype.hasOwnProperty.call(row, field);

/** `{ field: operand }`, MongoDB's equality. */
function fieldEquals(row: Row, field: string, operand: unknown): boolean {
  const stored = row[field];
  if (operand === null) {
    return (
      !has(row, field) ||
      stored === null ||
      (Array.isArray(stored) && stored.some((item) => item === null))
    );
  }
  if (!has(row, field)) return false;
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
    if (!isOperatorClause(clause)) return fieldEquals(row, field, clause);
    return Object.entries(clause).every(([operator, operand]) => {
      switch (operator) {
        case '$exists':
          return has(row, field) === Boolean(operand);
        case '$ne':
          return !fieldEquals(row, field, operand);
        case '$in':
          return (operand as unknown[]).some((item) =>
            fieldEquals(row, field, item),
          );
        case '$gt': {
          const stored = row[field];
          return (
            stored instanceof Types.ObjectId &&
            operand instanceof Types.ObjectId &&
            stored.toHexString() > operand.toHexString()
          );
        }
        default:
          throw new Error(`fake brand store: no ${operator} operator`);
      }
    });
  });
}

/** A space-separated inclusion list (`'a b'`); `_id` always comes along. */
function parseProjection(spec: unknown): string[] | null {
  if (spec === undefined) return null;
  if (typeof spec !== 'string') {
    throw new Error('fake brand store: a projection is a string here');
  }
  const fields = spec.split(/\s+/).filter(Boolean);
  if (fields.some((field) => field.startsWith('-'))) {
    throw new Error('fake brand store: no exclusion projection');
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

function assertOptions(options: Row | undefined, allowed: string[]): void {
  for (const key of Object.keys(options ?? {})) {
    if (!allowed.includes(key)) {
      throw new Error(`fake brand store: no ${key} option`);
    }
  }
}

/** A write's session: an open fake transaction, or none at all. */
function sessionOf(options: Row | undefined): FakeSession | undefined {
  if (options?.session === undefined) return undefined;
  const session = options.session as FakeSession;
  if (!session?.transaction?.isActive || !Array.isArray(session.undo)) {
    throw new Error('fake brand store: a session with no open transaction');
  }
  return session;
}

function applySet(row: Row, update: Row): boolean {
  if (Object.keys(update).some((key) => key !== '$set')) {
    throw new Error('fake brand store: only $set is supported');
  }
  const set = update.$set as Row;
  let changed = false;
  for (const [field, value] of Object.entries(set)) {
    if (!has(row, field) || !valueEquals(row[field], value)) changed = true;
    row[field] = clone(value);
  }
  return changed;
}

/** Mongoose's lazy query: nothing runs until `exec()` or `await`. */
class FakeQuery<T> implements PromiseLike<T> {
  private fields: string[] | null;
  private sortSpec: Row | undefined;
  private limitTo: number | undefined;
  private lean_ = false;

  constructor(
    private readonly execute: (query: {
      fields: string[] | null;
      sort: Row | undefined;
      limit: number | undefined;
      lean: boolean;
    }) => T,
    projection?: unknown,
  ) {
    this.fields = parseProjection(projection);
  }

  select(spec: string): this {
    if (this.fields) throw new Error('fake brand store: a second projection');
    this.fields = parseProjection(spec);
    return this;
  }

  sort(spec: Row): this {
    this.sortSpec = spec;
    return this;
  }

  limit(n: number): this {
    this.limitTo = n;
    return this;
  }

  lean(): this {
    this.lean_ = true;
    return this;
  }

  exec(): Promise<T> {
    return Promise.resolve().then(() =>
      this.execute({
        fields: this.fields,
        sort: this.sortSpec,
        limit: this.limitTo,
        lean: this.lean_,
      }),
    );
  }

  then<A = T, B = never>(
    onFulfilled?: ((value: T) => A | PromiseLike<A>) | null,
    onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    return this.exec().then(onFulfilled, onRejected);
  }
}

/** A schema setter Mongoose also runs on a query value (`lowercase`, `trim`). */
type QuerySetter = (value: string) => string;

/** One collection, in insertion (natural) order. */
class FakeCollection {
  private rows: Row[] = [];

  constructor(
    private readonly querySetters: Record<string, QuerySetter> = {},
    private readonly failing = false,
  ) {}

  /** The filter as Mongoose casts it: a path's setters run on its strings. */
  private cast(filter: Row): Row {
    const out: Row = {};
    for (const [field, clause] of Object.entries(filter)) {
      const set = this.querySetters[field];
      const value = (item: unknown) =>
        set && typeof item === 'string' ? set(item) : item;
      out[field] = !isOperatorClause(clause)
        ? value(clause)
        : Object.fromEntries(
            Object.entries(clause).map(([operator, operand]) => [
              operator,
              operator === '$in' && Array.isArray(operand)
                ? operand.map(value)
                : value(operand),
            ]),
          );
    }
    return out;
  }

  reset(rows: Row[] = []): void {
    this.rows = rows.map(clone);
  }

  insert(rows: Row[]): void {
    this.rows.push(...rows.map(clone));
  }

  /** Every row as stored, in ascending `_id` order. */
  snapshot(): Row[] {
    return [...this.rows]
      .sort((a, b) => String(a._id).localeCompare(String(b._id)))
      .map(clone);
  }

  /** The failing twin: every query rejects, as a store that is down. */
  broken(): FakeCollection {
    return new FakeCollection(this.querySetters, true);
  }

  private guard(): void {
    if (this.failing) throw new Error('fake brand store: the store is down');
  }

  private shape(rows: Row[], fields: string[] | null, lean: boolean): Row[] {
    return rows.map((row) => {
      const out = project(row, fields);
      return lean ? out : (new FakeDocument(out) as unknown as Row);
    });
  }

  find(filter: Row, projection?: unknown): FakeQuery<Row[]> {
    const cast = this.cast(filter);
    return new FakeQuery(({ fields, sort, limit, lean }) => {
      this.guard();
      let found = this.rows.filter((row) => matches(row, cast));
      if (sort) {
        const entries = Object.entries(sort);
        if (entries.length !== 1 || entries[0][0] !== '_id') {
          throw new Error('fake brand store: only an _id sort');
        }
        const direction = entries[0][1] === -1 ? -1 : 1;
        found = [...found].sort(
          (a, b) => direction * String(a._id).localeCompare(String(b._id)),
        );
      }
      if (limit !== undefined) found = found.slice(0, limit);
      return this.shape(found, fields, lean);
    }, projection);
  }

  findOne(filter: Row, projection?: unknown): FakeQuery<Row | null> {
    const cast = this.cast(filter);
    return new FakeQuery(({ fields, sort, limit, lean }) => {
      this.guard();
      if (sort || limit !== undefined) {
        throw new Error('fake brand store: findOne takes no sort or limit');
      }
      const row = this.rows.find((candidate) => matches(candidate, cast));
      return row ? this.shape([row], fields, lean)[0] : null;
    }, projection);
  }

  findById(id: unknown, projection?: unknown): FakeQuery<Row | null> {
    return this.findOne({ _id: id }, projection);
  }

  findOneAndUpdate(
    filter: Row,
    update: Row,
    options?: Row,
  ): FakeQuery<Row | null> {
    assertOptions(options, ['returnDocument', 'session']);
    const cast = this.cast(filter);
    return new FakeQuery(({ fields, lean }) => {
      this.guard();
      const session = sessionOf(options);
      const row = this.rows.find((candidate) => matches(candidate, cast));
      if (!row) return null;
      const before = clone(row);
      applySet(row, update);
      session?.undo.push(() => {
        for (const key of Object.keys(row)) delete row[key];
        Object.assign(row, before);
      });
      const answer = options?.returnDocument === 'after' ? row : before;
      return this.shape([answer], fields, lean)[0];
    });
  }

  updateOne(
    filter: Row,
    update: Row,
    options?: Row,
  ): FakeQuery<{ matchedCount: number; modifiedCount: number }> {
    assertOptions(options, ['session']);
    const cast = this.cast(filter);
    return new FakeQuery(() => {
      this.guard();
      const session = sessionOf(options);
      const row = this.rows.find((candidate) => matches(candidate, cast));
      if (!row) return { matchedCount: 0, modifiedCount: 0 };
      const before = clone(row);
      const changed = applySet(row, update);
      session?.undo.push(() => {
        for (const key of Object.keys(row)) delete row[key];
        Object.assign(row, before);
      });
      return { matchedCount: 1, modifiedCount: changed ? 1 : 0 };
    });
  }
}

const slugSetter: QuerySetter = (value) => value.trim().toLowerCase();

/** The two collections and the transaction the contract runs on. */
export class FakeBrandCountriesStore {
  // `brand_slug` and `shop_slug` are `trim` and `lowercase` paths.
  readonly brands = new FakeCollection({
    brand_slug: slugSetter,
    shop_slug: slugSetter,
  });
  readonly offers = new FakeCollection();
  readonly brokenBrands = this.brands.broken();
  readonly brokenOffers = this.offers.broken();

  reset(): void {
    this.brands.reset();
    this.offers.reset();
  }

  /**
   * One transaction: `fn` gets a real MongoDB token over a fake session, so
   * the adapter's `mongoSessionOf` works as on MongoDB. A throw undoes every
   * write made with that session (newest first); a write made without it
   * stays. The token dies when the run ends.
   */
  async run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> {
    const session: FakeSession = {
      transaction: { isActive: true },
      undo: [],
    };
    const tx = mongoTokenFor(session as unknown as ClientSession);
    try {
      return await fn(tx);
    } catch (error) {
      for (const undo of [...session.undo].reverse()) undo();
      throw error;
    } finally {
      session.transaction.isActive = false;
    }
  }
}
