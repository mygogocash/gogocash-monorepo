import { Mongoose, Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { ACTIVE_CART_INDEX } from '../cart-active-index.migration';
import { Cart, CartSchema } from '../schemas/cart.schema';

/**
 * An in-memory stand-in for the Cart model that `MongoCommerceCartAdapter`
 * holds, for the port's contract on a store CI can run (#6464 Part K6). The
 * real MongoDB spec skips in CI.
 *
 * It answers exactly the calls the adapter sends, the way Mongoose 9 and
 * MongoDB answer them, and nothing else:
 * - `findOne(filter)`, then `.lean()` and `.exec()`, and
 *   `findByIdAndUpdate(id, pipeline, options)`, then `.lean()` and `.exec()`.
 *   A query is run only by `.exec()` (it has no `then`), so an adapter that
 *   awaits a query without it fails. Without `.lean()` a read answers a
 *   Mongoose document, not a plain row.
 * - `new model(fields)` and `create(fields)` use the real cart schema on a
 *   Mongoose instance with no connection, so they cast, fill defaults and run
 *   the schema's checks exactly as Mongoose does. `create` then stamps equal
 *   `createdAt` and `updatedAt` and `__v` 0, and stores the row; a failed
 *   check rejects with Mongoose's own `ValidationError` and stores nothing.
 * - The one-active-cart index of `cart-active-index.migration.ts` is on: a
 *   create of an active cart for a member who already has one rejects with
 *   MongoDB's duplicate-key error (code 11000, `keyPattern { user_id: 1 }`)
 *   and stores nothing. So does a create whose `_id` is taken (`{ _id: 1 }`).
 * - `findByIdAndUpdate` takes an update pipeline only, with
 *   `updatePipeline: true` (Mongoose 9 refuses a pipeline without it) and
 *   `returnDocument`; any other option fails the call. It casts the id as
 *   Mongoose does, runs each `$set` stage on the row with the aggregation
 *   operators the adapter sends (`$filter`, `$or`, `$and`, `$ne`, `$eq`,
 *   `$toString`, `$literal`, `$concatArrays`, `$reduce`, `$add`,
 *   `$multiply`), then sets `updatedAt`, as Mongoose's timestamps add a last
 *   `$set` stage. Any other operator or stage fails the call. It answers the
 *   row after the write when `returnDocument` is `after`, the row before
 *   otherwise, and null when no row has the id; it never inserts.
 * - Values compare within one type, as MongoDB does: an ObjectId equals only
 *   an equal ObjectId, a string only an equal string.
 *
 * A broken store fails every call that would reach the database.
 */

type Row = Record<string, unknown>;

const STORE_DOWN = 'database unavailable';

/** The real cart schema with no connection: casts, defaults and checks only. */
const offline = new Mongoose();
const OfflineCart = offline.model(Cart.name, CartSchema);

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

/** The id as Mongoose casts it for an ObjectId `_id`. */
function castId(id: unknown): Types.ObjectId {
  if (id instanceof Types.ObjectId) return id;
  if (typeof id === 'string' && /^[0-9a-fA-F]{24}$/.test(id)) {
    return new Types.ObjectId(id);
  }
  throw Object.assign(
    new Error(`Cast to ObjectId failed for value "${String(id)}"`),
    { name: 'CastError' },
  );
}

/** MongoDB's equality within one BSON type. */
function same(a: unknown, b: unknown): boolean {
  if (a === undefined || a === null) return b === undefined || b === null;
  if (a instanceof Types.ObjectId) {
    return b instanceof Types.ObjectId && a.equals(b);
  }
  if (a instanceof Date) {
    return b instanceof Date && a.getTime() === b.getTime();
  }
  return a === b;
}

function duplicateKey(keyPattern: Row, keyValue: Row): Error {
  return Object.assign(
    new Error(
      `E11000 duplicate key error collection: commerce_carts dup key: ${JSON.stringify(keyValue)}`,
    ),
    { name: 'MongoServerError', code: 11000, keyPattern, keyValue },
  );
}

function truthy(value: unknown): boolean {
  return !(
    value === false ||
    value === null ||
    value === undefined ||
    value === 0
  );
}

/** A field or variable path's value: `$a.b` on the row, `$$v.b` on a variable. */
function pathValue(path: string, row: Row, vars: Row): unknown {
  const variable = path.startsWith('$$');
  const parts = path.slice(variable ? 2 : 1).split('.');
  let value: unknown = variable ? vars[parts.shift()!] : row;
  for (const part of parts) {
    if (value === null || typeof value !== 'object') return undefined;
    value = (value as Row)[part];
  }
  return value;
}

/** One aggregation expression, as MongoDB evaluates the operators the adapter sends. */
function evaluate(expression: unknown, row: Row, vars: Row): unknown {
  if (typeof expression === 'string' && expression.startsWith('$')) {
    return pathValue(expression, row, vars);
  }
  if (Array.isArray(expression)) {
    return expression.map((item) => evaluate(item, row, vars));
  }
  if (
    expression === null ||
    typeof expression !== 'object' ||
    expression instanceof Types.ObjectId ||
    expression instanceof Date
  ) {
    return expression;
  }
  const entries = Object.entries(expression as Row);
  const operator = entries.length === 1 ? entries[0]![0] : '';
  if (!operator.startsWith('$')) {
    return Object.fromEntries(
      entries.map(([key, inner]) => [key, evaluate(inner, row, vars)]),
    );
  }
  const argument = entries[0]![1];
  const args = () => (argument as unknown[]).map((a) => evaluate(a, row, vars));
  switch (operator) {
    case '$literal':
      return copy(argument);
    case '$filter': {
      const spec = argument as { input: unknown; as?: string; cond: unknown };
      const input = evaluate(spec.input, row, vars);
      if (input === null || input === undefined) return null;
      if (!Array.isArray(input))
        throw new Error('$filter input is not an array');
      const name = spec.as ?? 'this';
      return input.filter((item) =>
        truthy(evaluate(spec.cond, row, { ...vars, [name]: item })),
      );
    }
    case '$or':
      return args().some(truthy);
    case '$and':
      return args().every(truthy);
    case '$ne': {
      const [a, b] = args();
      return !same(a, b);
    }
    case '$eq': {
      const [a, b] = args();
      return same(a, b);
    }
    case '$toString': {
      const value = evaluate(argument, row, vars);
      if (value === null || value === undefined) return null;
      if (value instanceof Types.ObjectId) return value.toHexString();
      if (value instanceof Date) return value.toISOString();
      if (typeof value === 'string') return value;
      if (typeof value === 'number' || typeof value === 'boolean') {
        return String(value);
      }
      throw new Error('$toString cannot convert this value');
    }
    case '$concatArrays': {
      const arrays = args();
      if (arrays.some((a) => a === null || a === undefined)) return null;
      if (!arrays.every(Array.isArray)) {
        throw new Error('$concatArrays only takes arrays');
      }
      return (arrays as unknown[][]).flat(1);
    }
    case '$reduce': {
      const spec = argument as {
        input: unknown;
        initialValue: unknown;
        in: unknown;
      };
      const input = evaluate(spec.input, row, vars);
      if (input === null || input === undefined) return null;
      if (!Array.isArray(input))
        throw new Error('$reduce input is not an array');
      let value = evaluate(spec.initialValue, row, vars);
      for (const item of input) {
        value = evaluate(spec.in, row, { ...vars, value, this: item });
      }
      return value;
    }
    case '$add':
    case '$multiply': {
      const values = args();
      if (values.some((v) => v === null || v === undefined)) return null;
      if (!values.every((v) => typeof v === 'number')) {
        throw new Error(`${operator} only takes numbers here`);
      }
      return (values as number[]).reduce(
        (total, v) => (operator === '$add' ? total + v : total * v),
        operator === '$add' ? 0 : 1,
      );
    }
    default:
      throw new Error(
        `operator not supported by the fake cart store: ${operator}`,
      );
  }
}

/** One update pipeline on a copy of the row: `$set` stages only. */
function runPipeline(before: Row, pipeline: unknown[]): Row {
  let row = copy(before);
  for (const stage of pipeline) {
    const keys = Object.keys(stage as Row);
    if (keys.length !== 1 || keys[0] !== '$set') {
      throw new Error(`pipeline stage not supported: ${keys.join(', ')}`);
    }
    const set = (stage as { $set: Row }).$set;
    const next = { ...row };
    for (const [field, expression] of Object.entries(set)) {
      next[field] = evaluate(expression, row, {});
    }
    row = next;
  }
  return row;
}

/** A query the adapter finishes with `.lean()` and runs with `.exec()`. */
class FakeCartQuery {
  private leanRead = false;

  constructor(
    private readonly settle: () => Row | null,
    private readonly broken: boolean,
  ) {}

  lean(): this {
    this.leanRead = true;
    return this;
  }

  exec(): Promise<unknown> {
    if (this.broken) return Promise.reject(new Error(STORE_DOWN));
    try {
      const found = this.settle();
      if (!found) return Promise.resolve(null);
      return Promise.resolve(
        this.leanRead ? copy(found) : OfflineCart.hydrate(copy(found)),
      );
    } catch (error) {
      return Promise.reject(error);
    }
  }
}

/** The fake Cart model: `new model(fields)` builds an unsaved cart document. */
export type FakeCartModel = {
  new (fields: Row): InstanceType<typeof OfflineCart>;
  findOne(...args: unknown[]): FakeCartQuery;
  create(...args: unknown[]): Promise<InstanceType<typeof OfflineCart>>;
  findByIdAndUpdate(...args: unknown[]): FakeCartQuery;
};

function fakeModel(store: FakeCommerceCartStore): FakeCartModel {
  // A constructor that answers a real, unsaved Mongoose cart document.
  const model = function FakeCart(fields: Row) {
    return new OfflineCart(fields);
  } as unknown as FakeCartModel;

  model.findOne = (...args: unknown[]) => {
    if (args.length !== 1) throw new Error('findOne takes a filter only here');
    const filter = args[0] as Row;
    return new FakeCartQuery(
      () => store.rows.find((row) => mongoFilterMatches(row, filter)) ?? null,
      store.broken,
    );
  };

  model.create = async (...args: unknown[]) => {
    if (args.length !== 1 || Array.isArray(args[0])) {
      throw new Error('create takes one cart here');
    }
    if (store.broken) throw new Error(STORE_DOWN);
    const document = new OfflineCart(args[0] as Row);
    const invalid = document.validateSync();
    if (invalid) throw invalid;
    const now = new Date();
    document.set({ createdAt: now, updatedAt: now, __v: 0 });
    const row = document.toObject() as unknown as Row;
    if (store.rows.some((stored) => same(stored._id, row._id))) {
      throw duplicateKey({ _id: 1 }, { _id: row._id });
    }
    if (
      row.status === 'active' &&
      store.rows.some(
        (stored) =>
          stored.status === 'active' && same(stored.user_id, row.user_id),
      )
    ) {
      throw duplicateKey(
        { ...ACTIVE_CART_INDEX.key },
        { user_id: row.user_id },
      );
    }
    store.rows.push(copy(row));
    return document;
  };

  model.findByIdAndUpdate = (...args: unknown[]) => {
    const [idArg, update, options, ...rest] = args;
    if (rest.length > 0 || args.length !== 3) {
      throw new Error('findByIdAndUpdate takes an id, an update and options');
    }
    const given = (options ?? {}) as Row;
    const optionKeys = Object.keys(given);
    if (
      optionKeys.some(
        (key) => key !== 'returnDocument' && key !== 'updatePipeline',
      )
    ) {
      throw new Error(`option not supported: ${optionKeys.join(', ')}`);
    }
    if (!Array.isArray(update)) {
      throw new Error('the fake cart store takes an update pipeline only');
    }
    if (given.updatePipeline !== true) {
      throw new Error(
        'Cannot pass an array to query updates unless the `updatePipeline` option is set.',
      );
    }
    return new FakeCartQuery(() => {
      const id = castId(idArg);
      const index = store.rows.findIndex((row) => same(row._id, id));
      if (index < 0) return null;
      const before = store.rows[index]!;
      const after = { ...runPipeline(before, update), updatedAt: new Date() };
      store.rows[index] = after;
      return given.returnDocument === 'after' ? after : before;
    }, store.broken);
  };

  return model;
}

export class FakeCommerceCartStore {
  rows: Row[] = [];
  readonly model: FakeCartModel;

  private constructor(readonly broken: boolean) {
    this.model = fakeModel(this);
  }

  static working(): FakeCommerceCartStore {
    return new FakeCommerceCartStore(false);
  }

  /** A store that fails every call that would reach the database. */
  static broken(): FakeCommerceCartStore {
    return new FakeCommerceCartStore(true);
  }

  reset(): void {
    this.rows = [];
  }

  /** Stores rows exactly as given, in the order given. */
  insert(rows: readonly Row[]): void {
    for (const row of rows) this.rows.push(copy(row));
  }

  /** Every stored row, in ascending id order. */
  snapshot(): Row[] {
    return [...this.rows]
      .sort((a, b) =>
        String(a._id) < String(b._id)
          ? -1
          : String(a._id) > String(b._id)
            ? 1
            : 0,
      )
      .map((row) => copy(row));
  }
}
