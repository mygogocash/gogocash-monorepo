import { isDeepStrictEqual } from 'node:util';
import mongoose, { Types } from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  TopBrandConfig,
  TopBrandConfigSchema,
} from 'src/offer/schemas/top-brand-config.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import type { TopBrandStore } from '../admin-top-brands.port.contract';

/**
 * In-memory stand-ins for the three models `MongoAdminTopBrandsAdapter` holds
 * (TopBrandConfig, Offer and Brand), for the port's contract on a store CI can
 * run (#6402 Part 27c). The real MongoDB specs skip in CI.
 *
 * Each model answers exactly the calls the adapter sends, the way Mongoose 9
 * answers them, and nothing else:
 * - Configs: `findOne(filter?)` (with `sort(spec)`, which orders as MongoDB
 *   orders: a missing or null value first, then numbers, then strings, and an
 *   id by its hex) and `findOneAndUpdate(filter, update, options)` (whose
 *   options may carry a `sort`), with `lean()` and `exec()`. Offers and
 *   brands: `find(filter)` with
 *   `select(fields)`, `lean()`, and `exec()` or, as a query awaited as it is,
 *   `then`. Any other method fails.
 * - A lean read answers rows as stored; any other read answers documents
 *   hydrated through the real schema (its defaults and casts), as Mongoose's
 *   own read does. A selected read keeps `_id` and the named fields.
 * - An offer or brand `_id` in a filter is cast as Mongoose casts it: an
 *   ObjectId, or 24 hex characters in either case; any other id fails the call
 *   when it runs. Ids and strings order as MongoDB orders them.
 * - A config write takes the first stored config the filter matches (stored
 *   order: no index serves its filter), sets `$set` and stamps `updatedAt`;
 *   with no match and `upsert`, it inserts the filter's equalities, `$set`,
 *   the schema's market default (`TH`) when nothing names a market,
 *   `createdAt`, `updatedAt` and `__v` 0. It answers the config as it was
 *   before the write (`returnDocument: 'before'`, which is also Mongoose's
 *   default) or after it (`'after'`), and `null` for the 'before' answer of an
 *   insert. An option it does not know fails the call.
 *
 * Every call is kept in `calls`, in the order made. A broken store fails
 * every call when it runs. The membership bridge also uses config
 * `updateOne` with a list replacement or pull and offer `updateMany` to set
 * the membership flag.
 */

type Row = Record<string, unknown>;
type WriteResult = {
  acknowledged: true;
  matchedCount: number;
  modifiedCount: number;
  upsertedCount: number;
  upsertedId: Types.ObjectId | null;
};

export type FakeTopBrandCall = {
  model: string;
  method: string;
  args: unknown[];
};

const STORE_DOWN = 'database unavailable';
const RANGES = new Set(['$gt', '$gte', '$lt', '$lte']);

/** A row made a document, as a Mongoose read makes it (its defaults and casts). */
type Hydrate = (row: Row, projection?: Row) => { toObject(): unknown };

/** Models on a connection that never connects: they only hydrate rows. */
let hydrators: Record<TopBrandStore, Hydrate> | undefined;
function hydrator(kind: TopBrandStore): Hydrate {
  if (!hydrators) {
    const connection = mongoose.createConnection();
    const configs = connection.model(TopBrandConfig.name, TopBrandConfigSchema);
    const offers = connection.model(Offer.name, OfferSchema);
    const brands = connection.model(Brand.name, BrandSchema);
    hydrators = {
      configs: (row, projection) => configs.hydrate(row, projection),
      offers: (row, projection) => offers.hydrate(row, projection),
      brands: (row, projection) => brands.hydrate(row, projection),
    };
  }
  return hydrators[kind];
}

/** A deep copy: plain objects and arrays copied, ObjectIds and dates kept as such. */
function copy<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Types.ObjectId) return value;
  if (Array.isArray(value)) return value.map((item) => copy(item)) as T;
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, copy(inner)]),
    ) as T;
  }
  return value;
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

/** The id as Mongoose casts it for an ObjectId `_id`. */
function castId(id: unknown): Types.ObjectId {
  if (id instanceof Types.ObjectId) return id;
  if (typeof id === 'string' && /^[0-9a-fA-F]{24}$/.test(id)) {
    return new Types.ObjectId(id.toLowerCase());
  }
  throw new Error(`Cast to ObjectId failed for value "${String(id)}"`);
}

/** An `_id` condition with every operand cast, as Mongoose casts it before it sends. */
function castIdCondition(condition: unknown): unknown {
  if (!isOperators(condition)) return castId(condition);
  return Object.fromEntries(
    Object.entries(condition).map(([op, operand]) => [
      op,
      Array.isArray(operand) ? operand.map(castId) : castId(operand),
    ]),
  );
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
 * A filter over one row. String and id ranges are read here, as MongoDB
 * reads them (the shared matcher compares ranges of numbers and dates only);
 * an `_id` is compared as an id; the rest is the shared matcher's.
 */
function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '_id') {
      const id = row._id;
      if (!isOperators(condition)) {
        return id instanceof Types.ObjectId && id.equals(condition as never);
      }
      return Object.entries(condition).every(([op, operand]) => {
        const has = (each: unknown) =>
          id instanceof Types.ObjectId && id.equals(each as never);
        if (op === '$in') return (operand as unknown[]).some(has);
        if (op === '$nin') return !(operand as unknown[]).some(has);
        if (op === '$ne') return !has(operand);
        if (RANGES.has(op)) return inStringOrIdRange(id, op, operand);
        throw new Error(`the fake does not read ${op} on _id`);
      });
    }
    if (
      isOperators(condition) &&
      Object.entries(condition).some(
        ([op, operand]) => RANGES.has(op) && typeof operand === 'string',
      )
    ) {
      const value = row[key];
      return Object.entries(condition).every(([op, operand]) =>
        RANGES.has(op)
          ? inStringOrIdRange(value, op, operand)
          : mongoFilterMatches(row, { [key]: { [op]: operand } }),
      );
    }
    return mongoFilterMatches(row, { [key]: condition });
  });
}

/** The fields of a filter an upsert copies into the row it inserts: its equalities. */
function equalitiesOf(filter: Row): Row {
  return Object.fromEntries(
    Object.entries(filter).filter(
      ([key, condition]) => !key.startsWith('$') && !isOperators(condition),
    ),
  );
}

/** Keeps `_id` and the named fields of a row: `select` with an inclusion list. */
function project(row: Row, fields: readonly string[] | undefined): Row {
  if (!fields) return row;
  return Object.fromEntries(
    Object.entries(row).filter(
      ([key]) => key === '_id' || fields.includes(key),
    ),
  );
}

/** MongoDB's order of values of different types: null (or missing), numbers, strings, ids. */
function rankOf(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number') return 1;
  if (typeof value === 'string') return 2;
  if (value instanceof Types.ObjectId) return 3;
  throw new Error('the fake cannot order this sort key');
}

function compareValues(a: unknown, b: unknown): number {
  const byRank = rankOf(a) - rankOf(b);
  if (byRank !== 0) return byRank;
  if (rankOf(a) === 0) return 0;
  const left =
    a instanceof Types.ObjectId ? a.toHexString() : (a as string | number);
  const right =
    b instanceof Types.ObjectId ? b.toHexString() : (b as string | number);
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** Rows ordered by a sort spec (`{ key: 1 | -1 }`), ties kept in stored order. */
function sortRows(rows: readonly Row[], spec: Row | undefined): Row[] {
  if (!spec) return [...rows];
  const keys = Object.entries(spec);
  return [...rows].sort((x, y) => {
    for (const [key, direction] of keys) {
      const order = compareValues(x[key], y[key]);
      if (order !== 0) return direction === -1 ? -order : order;
    }
    return 0;
  });
}

/** What a query is allowed to do: the chain methods the adapter sends, and whether it answers one row. */
type Shape = { select: boolean; single: boolean; sort: boolean };

class FakeQuery implements PromiseLike<unknown> {
  private isLean = false;
  private fields: string[] | undefined;
  private order: Row | undefined;

  constructor(
    private readonly kind: TopBrandStore,
    private readonly run: (order: Row | undefined) => Row[],
    private readonly broken: boolean,
    private readonly shape: Shape,
  ) {}

  lean(): this {
    this.isLean = true;
    return this;
  }

  sort(spec: Row): this {
    if (!this.shape.sort) throw new Error('this query has no sort here');
    this.order = spec;
    return this;
  }

  select(spec: string): this {
    if (!this.shape.select) throw new Error('this query has no select here');
    const fields = spec.split(/\s+/).filter(Boolean);
    if (fields.some((field) => field.startsWith('-'))) {
      throw new Error('the fake reads an inclusion select only');
    }
    this.fields = fields;
    return this;
  }

  exec(): Promise<unknown> {
    if (this.broken) return Promise.reject(new Error(STORE_DOWN));
    try {
      const rows = this.run(this.order).map((row) =>
        project(copy(row), this.fields),
      );
      const projection = this.fields
        ? Object.fromEntries(this.fields.map((field) => [field, 1]))
        : undefined;
      const answered = this.isLean
        ? rows
        : rows.map((row) => hydrator(this.kind)(row, projection));
      return Promise.resolve(
        this.shape.single ? (answered[0] ?? null) : answered,
      );
    } catch (error) {
      return Promise.reject(error);
    }
  }

  /** A query awaited as it is runs on `then`, as Mongoose's does. */
  then<A = unknown, B = never>(
    onFulfilled?: ((value: unknown) => A | PromiseLike<A>) | null,
    onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    return this.exec().then(onFulfilled, onRejected);
  }
}

class FakeConfigModel {
  constructor(private readonly store: FakeTopBrandStore) {}

  private log(method: string, args: unknown[]): void {
    this.store.calls.push({ model: TopBrandConfig.name, method, args });
  }

  findOne(...args: unknown[]): FakeQuery {
    if (args.length > 1) throw new Error('findOne takes at most a filter here');
    this.log('findOne', args);
    const filter = (args[0] ?? {}) as Row;
    return new FakeQuery(
      'configs',
      (order) =>
        sortRows(
          this.store.configs.filter((row) => matches(row, filter)),
          order,
        ).slice(0, 1),
      this.store.broken,
      { select: false, single: true, sort: true },
    );
  }

  findOneAndUpdate(...args: unknown[]): FakeQuery {
    const [filterArg, update, options, ...rest] = args;
    if (rest.length > 0 || args.length !== 3) {
      throw new Error('findOneAndUpdate takes a filter, an update and options');
    }
    const optionKeys = Object.keys((options ?? {}) as Row);
    if (
      optionKeys.some(
        (key) => key !== 'upsert' && key !== 'returnDocument' && key !== 'sort',
      )
    ) {
      throw new Error(`option not supported: ${optionKeys.join(', ')}`);
    }
    const returnDocument = (options as { returnDocument?: string })
      .returnDocument;
    if (
      returnDocument !== undefined &&
      returnDocument !== 'before' &&
      returnDocument !== 'after'
    ) {
      throw new Error(
        `returnDocument not supported: ${String(returnDocument)}`,
      );
    }
    const updateKeys = Object.keys((update ?? {}) as Row);
    if (updateKeys.length === 0 || updateKeys.some((key) => key !== '$set')) {
      throw new Error(`update not supported: ${updateKeys.join(', ')}`);
    }
    this.log('findOneAndUpdate', args);
    const filter = filterArg as Row;
    const { $set } = update as { $set: Row };
    const upsert = (options as { upsert?: boolean }).upsert === true;
    const order = (options as { sort?: Row }).sort;
    return new FakeQuery(
      'configs',
      () => {
        const now = new Date();
        const configs = this.store.configs;
        const target = sortRows(
          configs.filter((row) => matches(row, filter)),
          order,
        )[0];
        if (target) {
          const index = configs.indexOf(target);
          const before = copy(target);
          const after = { ...copy(target), ...copy($set), updatedAt: now };
          configs[index] = after;
          return [returnDocument === 'after' ? after : before];
        }
        if (!upsert) return [];
        const inserted: Row = { ...copy(equalitiesOf(filter)), ...copy($set) };
        if (!('market' in inserted)) inserted.market = 'TH';
        Object.assign(inserted, {
          createdAt: now,
          updatedAt: now,
          __v: 0,
          _id: new Types.ObjectId(),
        });
        configs.push(inserted);
        return returnDocument === 'after' ? [inserted] : [];
      },
      this.store.broken,
      { select: false, single: true, sort: false },
    );
  }

  async updateOne(
    filter: Row,
    update: { $set?: Row; $pull?: Record<string, Row> },
    options?: { upsert?: boolean },
  ): Promise<WriteResult> {
    this.log(
      'updateOne',
      options ? [filter, update, options] : [filter, update],
    );
    if (this.store.broken) throw new Error(STORE_DOWN);
    const row = this.store.configs.find((config) => matches(config, filter));
    let upsertedId: Types.ObjectId | null = null;
    const now = new Date();
    if (row) {
      Object.assign(row, copy(update.$set ?? {}), { updatedAt: now });
      for (const [field, condition] of Object.entries(update.$pull ?? {})) {
        const list = row[field];
        if (Array.isArray(list)) {
          row[field] = list.filter((entry) => !matches(entry, condition));
        }
      }
    } else if (options?.upsert) {
      upsertedId = new Types.ObjectId();
      this.store.insert('configs', [
        {
          market: 'TH',
          ...copy(equalitiesOf(filter)),
          ...copy(update.$set ?? {}),
          _id: upsertedId,
          createdAt: now,
          updatedAt: now,
          __v: 0,
        },
      ]);
    }
    return {
      acknowledged: true,
      matchedCount: row ? 1 : 0,
      modifiedCount: row ? 1 : 0,
      upsertedId,
      upsertedCount: upsertedId ? 1 : 0,
    };
  }
}

/** A model over offers or brands, with flag writes supported for offers. */
class FakeFindModel {
  constructor(
    private readonly store: FakeTopBrandStore,
    private readonly kind: 'offers' | 'brands',
    private readonly name: string,
  ) {}

  find(...args: unknown[]): FakeQuery {
    if (args.length !== 1) throw new Error('find takes one filter here');
    this.store.calls.push({ model: this.name, method: 'find', args });
    const filter = args[0] as Row;
    return new FakeQuery(
      this.kind,
      () => {
        const cast =
          '_id' in filter
            ? { ...filter, _id: castIdCondition(filter._id) }
            : filter;
        return this.store[this.kind].filter((row) => matches(row, cast));
      },
      this.store.broken,
      { select: true, single: false, sort: false },
    );
  }

  updateMany(filter: Row, update: { $set: { extra_store: boolean } }) {
    if (this.kind !== 'offers') throw new Error('only offers have extra_store');
    this.store.calls.push({
      model: this.name,
      method: 'updateMany',
      args: [filter, update],
    });
    return {
      exec: async (): Promise<WriteResult> => {
        if (this.store.broken) throw new Error(STORE_DOWN);
        const cast =
          '_id' in filter
            ? { ...filter, _id: castIdCondition(filter._id) }
            : filter;
        const rows = this.store.offers.filter((row) => matches(row, cast));
        const updatedAt = new Date();
        for (const row of rows) {
          Object.assign(row, update.$set, { updatedAt });
        }
        return {
          acknowledged: true,
          matchedCount: rows.length,
          modifiedCount: rows.length,
          upsertedId: null,
          upsertedCount: 0,
        };
      },
    };
  }
}

export class FakeTopBrandStore {
  readonly calls: FakeTopBrandCall[] = [];
  readonly configs: Row[] = [];
  readonly offers: Row[] = [];
  readonly brands: Row[] = [];
  readonly configModel: FakeConfigModel;
  readonly offerModel: FakeFindModel;
  readonly brandModel: FakeFindModel;

  private constructor(readonly broken: boolean) {
    this.configModel = new FakeConfigModel(this);
    this.offerModel = new FakeFindModel(this, 'offers', Offer.name);
    this.brandModel = new FakeFindModel(this, 'brands', Brand.name);
  }

  static working(): FakeTopBrandStore {
    return new FakeTopBrandStore(false);
  }

  /** A store that fails every call when it runs. */
  static broken(): FakeTopBrandStore {
    return new FakeTopBrandStore(true);
  }

  reset(): void {
    this.configs.length = 0;
    this.offers.length = 0;
    this.brands.length = 0;
    this.calls.length = 0;
  }

  /** Stores rows exactly as given, in the order given. */
  insert(kind: TopBrandStore, rows: readonly Row[]): void {
    for (const row of rows) {
      const same = (existing: Row, key: string) =>
        isDeepStrictEqual(existing[key] ?? null, row[key] ?? null);
      const duplicate = this[kind].some((existing) => {
        if (same(existing, '_id')) return true;
        if (kind === 'offers') {
          return (
            same(existing, 'source') &&
            (same(existing, 'offer_id') ||
              (typeof row.provider_external_id === 'string' &&
                same(existing, 'provider_external_id')))
          );
        }
        return (
          kind === 'brands' &&
          ['brand_slug', 'shop_slug'].some(
            (key) => key in row && key in existing && same(existing, key),
          )
        );
      });
      if (duplicate) throw new Error(`Duplicate seed key in ${kind}`);
      this[kind].push(copy(row));
    }
  }
}
