import { Types } from 'mongoose';

import { CategorySchema } from 'src/offer/schemas/category.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * An in-memory stand-in for the Category model `MongoCategoryOrderAdapter`
 * holds, for the port's contract on a store CI can run (#6402 Part 26). The
 * real MongoDB spec skips in CI.
 *
 * The model answers exactly the calls the adapter sends, the way Mongoose 9
 * answers them, and nothing else: a query method or an option outside that
 * list is missing or refused, so an adapter that adds a `sort`, a `limit`,
 * `maxTimeMS`, `upsert` or `ordered` fails instead of being ignored.
 *
 * - `find(filter?)` with `select(paths)`, `lean()` and `exec()`, also
 *   awaited (`then`, `catch`). `select` takes the space-separated paths of
 *   an inclusion; the id is always answered. Without `lean` it answers
 *   documents (their own state keys, a `_id` and a `toObject`). Rows come in
 *   the order they were stored. Filters run through `mongoFilterMatches`;
 *   an `_id` in a filter is cast as below.
 * - `bulkWrite(ops)` of `updateOne` with a `filter` and a `$set` and
 *   nothing else, cast first and written after, as Mongoose does for an
 *   ordered list: a 24-hex text `_id` (or one inside an operator) becomes
 *   its ObjectId, since the schema's `_id` is one, and any other id fails
 *   the whole call before anything is written; `sort_order` is cast to a
 *   number; a path the schema does not have is dropped (`strict`); and the
 *   time of the write is added as `updatedAt`, last, as the schema's
 *   timestamps add it. Each update then goes to the first stored row its
 *   filter matches. An empty list answers zeros and touches no store, even
 *   a broken one.
 *
 * Every call is kept in `calls`, with the model's name, in the order it was
 * made. A broken store fails every call that would reach the database, and
 * `refusePosition` makes the store refuse one `sort_order` (code 121, as a
 * validator does): the list stops there and the updates before it stay.
 */

type Row = Record<string, unknown>;

export type FakeCategoryCall = {
  model: string;
  method: string;
  args: unknown[];
  select?: string;
  lean?: boolean;
};

const STORE_DOWN = 'database unavailable';

/**
 * A rejected promise with a no-op `catch` already attached. Mongoose sends a
 * write when it is called, so the stand-in stays eager, but a rejection it
 * hands back is never left unhandled: a mutant that drops the `await` then
 * fails a named test instead of crashing the Jest worker (#6465 Part 5b's
 * lesson, for a write).
 */
function failed<T>(error: unknown): Promise<T> {
  const rejected = Promise.reject(error as Error) as Promise<T>;
  rejected.catch(() => undefined);
  return rejected;
}

/**
 * The schema's own paths, which `strict` keeps in an update. They are read
 * from `CategorySchema`, so the list cannot drift from it, and this file
 * names no media field: `policy/policy-media-writer-inventory.spec.ts` takes
 * any non-spec file under `admin/` that names one beside a write call for a
 * production media writer.
 */
const SCHEMA_PATHS = new Set(Object.keys(CategorySchema.paths));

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

function castError(path: string, value: unknown, kind: string): Error {
  return Object.assign(
    new Error(
      `Cast to ${kind} failed for value "${String(value)}" at path "${path}"`,
    ),
    { name: 'CastError', path },
  );
}

/** An id as Mongoose casts it for an ObjectId `_id`: an ObjectId, or its 24-hex text. */
function castObjectId(value: unknown): Types.ObjectId {
  if (value instanceof Types.ObjectId) return value;
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return new Types.ObjectId(value);
  }
  throw castError('_id', value, 'ObjectId');
}

/** A filter's `_id`, cast: a bare id, or each operand of an operator object. */
function castIdCondition(condition: unknown): unknown {
  if (
    condition !== null &&
    typeof condition === 'object' &&
    !(condition instanceof Types.ObjectId) &&
    Object.keys(condition).every((key) => key.startsWith('$'))
  ) {
    return Object.fromEntries(
      Object.entries(condition).map(([operator, operand]) => [
        operator,
        Array.isArray(operand)
          ? operand.map((each) => castObjectId(each))
          : castObjectId(operand),
      ]),
    );
  }
  return castObjectId(condition);
}

function castFilter(filter: Row): Row {
  return '_id' in filter
    ? { ...filter, _id: castIdCondition(filter._id) }
    : filter;
}

/** A `$set` value as the schema casts it: `sort_order` is a Number path. */
function castSetValue(path: string, value: unknown): unknown {
  if (path !== 'sort_order' || value === null || value === undefined) {
    return value;
  }
  const number =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;
  if (Number.isNaN(number)) throw castError(path, value, 'Number');
  return number;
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
  private paths?: string[];
  private isLean = false;

  constructor(
    private readonly call: FakeCategoryCall,
    private readonly run: () => Row[],
    private readonly broken: boolean,
  ) {}

  select(...args: unknown[]): this {
    if (this.paths) throw new Error('select is set twice');
    if (args.length !== 1 || typeof args[0] !== 'string') {
      throw new Error('select takes one text of paths here');
    }
    const paths = args[0].split(/\s+/).filter(Boolean);
    if (paths.some((path) => /^[-+]/.test(path))) {
      throw new Error(`select takes an inclusion only here: ${args[0]}`);
    }
    this.paths = paths;
    this.call.select = args[0];
    return this;
  }

  lean(...args: unknown[]): this {
    if (args.length > 0) throw new Error('lean takes no argument here');
    this.isLean = true;
    this.call.lean = true;
    return this;
  }

  private project(row: Row): Row {
    if (!this.paths) return copy(row);
    const kept: Row = {};
    for (const [key, value] of Object.entries(row)) {
      if (key === '_id' || this.paths.includes(key)) kept[key] = copy(value);
    }
    return kept;
  }

  exec(...args: unknown[]): Promise<unknown> {
    if (args.length > 0) {
      return failed(new Error('exec takes no argument here'));
    }
    if (this.broken) return failed(new Error(STORE_DOWN));
    try {
      const rows = this.run().map((row) => this.project(row));
      return Promise.resolve(
        rows.map((row) => (this.isLean ? row : new FakeDocument(row))),
      );
    } catch (error) {
      return failed(error);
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

type BulkWriteResult = {
  insertedCount: number;
  matchedCount: number;
  modifiedCount: number;
  deletedCount: number;
  upsertedCount: number;
};

/** One `updateOne`, cast and checked, ready to write. */
type CastUpdate = { filter: Row; set: Row };

class FakeCategoryModel {
  constructor(private readonly store: FakeCategoryStore) {}

  private log(method: string, args: unknown[]): FakeCategoryCall {
    const call: FakeCategoryCall = {
      model: this.store.modelName,
      method,
      args,
    };
    this.store.calls.push(call);
    return call;
  }

  find(...args: unknown[]): FakeQuery {
    if (args.length > 1) throw new Error('find takes at most a filter here');
    const call = this.log('find', args);
    return new FakeQuery(
      call,
      () => {
        // Cast when the read runs, as Mongoose casts a query's filter.
        const filter = castFilter((args[0] ?? {}) as Row);
        return this.store.rows.filter((row) => mongoFilterMatches(row, filter));
      },
      this.store.broken,
    );
  }

  bulkWrite(...args: unknown[]): Promise<BulkWriteResult> {
    if (args.length !== 1) {
      return failed(new Error('bulkWrite takes the operations alone here'));
    }
    this.log('bulkWrite', args);
    const ops = args[0] as unknown[];
    const result: BulkWriteResult = {
      insertedCount: 0,
      matchedCount: 0,
      modifiedCount: 0,
      deletedCount: 0,
      upsertedCount: 0,
    };
    if (!Array.isArray(ops)) {
      return failed(new Error('bulkWrite takes a list here'));
    }
    if (ops.length === 0) return Promise.resolve(result);
    if (this.store.broken) return failed(new Error(STORE_DOWN));
    let updates: CastUpdate[];
    try {
      // An ordered list is cast whole before any write, as Mongoose does.
      updates = ops.map((op) => this.castUpdateOne(op));
    } catch (error) {
      return failed(error);
    }
    for (const { filter, set } of updates) {
      const index = this.store.rows.findIndex((row) =>
        mongoFilterMatches(row, filter),
      );
      if (index < 0) continue;
      if (
        this.store.refusedPosition !== undefined &&
        set.sort_order === this.store.refusedPosition
      ) {
        // An ordered write stops at the refused one; the ones before stay.
        return failed(
          Object.assign(new Error('Document failed validation'), {
            code: 121,
          }),
        );
      }
      result.matchedCount += 1;
      const current = this.store.rows[index];
      if (
        Object.entries(set).some(([key, value]) => !same(current[key], value))
      ) {
        result.modifiedCount += 1;
      }
      this.store.rows[index] = { ...current, ...copy(set) };
    }
    return Promise.resolve(result);
  }

  private castUpdateOne(op: unknown): CastUpdate {
    const names = Object.keys((op ?? {}) as Row);
    if (names.length !== 1 || names[0] !== 'updateOne') {
      throw new Error(`bulkWrite operation not supported: ${names.join(', ')}`);
    }
    const { filter, update, ...rest } = (op as Record<string, Row>)
      .updateOne as { filter?: Row; update?: Row };
    if (Object.keys(rest).length > 0) {
      throw new Error(
        `updateOne key not supported here: ${Object.keys(rest).join(', ')}`,
      );
    }
    if (!filter || typeof filter !== 'object') {
      throw new Error('Must provide a filter object.');
    }
    if (!update || typeof update !== 'object') {
      throw new Error('Must provide an update object.');
    }
    const operators = Object.keys(update);
    if (operators.length !== 1 || operators[0] !== '$set') {
      throw new Error(
        `updateOne update not supported here: ${operators.join(', ')}`,
      );
    }
    const set: Row = {};
    for (const [path, value] of Object.entries(update.$set as Row)) {
      if (SCHEMA_PATHS.has(path)) set[path] = castSetValue(path, value);
    }
    set.updatedAt = new Date();
    return { filter: castFilter(filter), set };
  }
}

export class FakeCategoryStore {
  readonly calls: FakeCategoryCall[] = [];
  rows: Row[] = [];
  /** A `sort_order` the store refuses to store (`refusePosition`), if any. */
  refusedPosition?: number;
  readonly categoryModel = new FakeCategoryModel(this);

  constructor(
    readonly broken = false,
    readonly modelName = 'Category',
  ) {}

  /** A store whose every call that would reach the database fails. */
  static broken(): FakeCategoryStore {
    return new FakeCategoryStore(true);
  }

  reset(): void {
    this.rows = [];
    this.calls.length = 0;
    this.refusedPosition = undefined;
  }

  /** Refuses, until `reset`, any write that stores this `sort_order`. */
  refusePosition(position: number): void {
    this.refusedPosition = position;
  }

  /** Stores rows exactly as given, in order; a second row with a stored id is refused. */
  insert(rows: Row[]): void {
    for (const row of rows) {
      if (this.rows.some((stored) => same(stored._id, row._id))) {
        throw new Error(`a row with the id ${String(row._id)} is stored`);
      }
      this.rows.push(copy(row));
    }
  }

  /** Every stored row, copied, in the order stored. */
  rowsOf(): Row[] {
    return this.rows.map((row) => copy(row));
  }
}
