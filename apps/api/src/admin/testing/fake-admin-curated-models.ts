import mongoose, { Types } from 'mongoose';

import {
  LandingRailConfig,
  LandingRailConfigSchema,
} from 'src/offer/schemas/landing-rail-config.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import type { CuratedStore } from '../admin-curated-lists.port.contract';

/**
 * In-memory stand-ins for the two models `MongoAdminCuratedListsAdapter` holds
 * (LandingRailConfig and Offer), for the port's contract on a store CI can
 * run (#6402 Part 27b). The real MongoDB specs skip in CI.
 *
 * Each model answers exactly the calls the adapter sends, the way Mongoose 9
 * answers them, and nothing else:
 * - Rails: `find(filter?)` with `lean()` and `exec()`; `deleteMany(filter)`
 *   with `exec()`; `updateOne(filter, update, options?)`, awaited as it is
 *   (it has no `exec`). Offers: `find(filter)` with `select(fields)`,
 *   `lean()` and `exec()`. Any other method fails.
 * - A lean read answers rows as stored; any other read answers documents
 *   hydrated through the real schema (its defaults and casts), as Mongoose's
 *   own read does. A selected read keeps `_id` and the named fields.
 * - An offer `_id` in a filter is cast as Mongoose casts it: an ObjectId, or
 *   24 hex characters in either case; any other id fails the call when it
 *   runs. Ids and strings order as MongoDB orders them.
 * - A rail write sets `$set` and stamps `updatedAt`; with no match and
 *   `upsert`, it inserts the filter's equalities, `$set`, `$setOnInsert`,
 *   the schema's market default (`TH`) when nothing names a market,
 *   `createdAt`, `updatedAt` and `__v` 0. Where the filter names a rail id,
 *   the rail it takes is the first in the `{ railId, market }` index's order
 *   (no market first); otherwise the first stored.
 * - The rails' unique `{ railId, market }` index holds (a missing market
 *   indexes as null): a write that would break it fails with MongoDB's
 *   duplicate-key code and changes nothing.
 *
 * Every call is kept in `calls`, in the order made. A broken store fails
 * every call when it runs.
 */

type Row = Record<string, unknown>;

export type FakeCuratedCall = {
  model: string;
  method: string;
  args: unknown[];
};

const STORE_DOWN = 'database unavailable';
const RANGES = new Set(['$gt', '$gte', '$lt', '$lte']);

/** A row made a document, as a Mongoose read makes it (its defaults and casts). */
type Hydrate = (row: Row, projection?: Row) => { toObject(): unknown };

/** Models on a connection that never connects: they only hydrate rows. */
let hydrators: Record<CuratedStore, Hydrate> | undefined;
function hydrator(kind: CuratedStore): Hydrate {
  if (!hydrators) {
    const connection = mongoose.createConnection();
    const rails = connection.model(
      LandingRailConfig.name,
      LandingRailConfigSchema,
    );
    const offers = connection.model(Offer.name, OfferSchema);
    hydrators = {
      rails: (row, projection) => rails.hydrate(row, projection),
      offers: (row, projection) => offers.hydrate(row, projection),
    };
  }
  return hydrators[kind];
}

/** A stored offer as Mongoose's read gives it: a hydrated document's `toObject()`. */
export function hydratedOffer(row: Row): Row {
  return hydrator('offers')(copy(row)).toObject() as Row;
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

/** MongoDB's order of index keys: null (or missing) first, then numbers, then strings. */
function compareKeys(a: unknown, b: unknown): number {
  const rank = (value: unknown) => {
    if (value === undefined || value === null) return 0;
    if (typeof value === 'number') return 1;
    if (typeof value === 'string') return 2;
    throw new Error(`the fake cannot order the index key ${String(value)}`);
  };
  const byRank = rank(a) - rank(b);
  if (byRank !== 0) return byRank;
  if (rank(a) === 0) return 0;
  if (a === b) return 0;
  return (a as string | number) < (b as string | number) ? -1 : 1;
}

/** The `{ railId, market }` index's order. */
const byRailIndex = (a: Row, b: Row) =>
  compareKeys(a.railId, b.railId) || compareKeys(a.market, b.market);

/** The fields of a filter an upsert copies into the row it inserts: its equalities. */
function equalitiesOf(filter: Row): Row {
  return Object.fromEntries(
    Object.entries(filter).filter(
      ([key, condition]) => !key.startsWith('$') && !isOperators(condition),
    ),
  );
}

function duplicateKey(): Error {
  return Object.assign(
    new Error(
      'E11000 duplicate key error collection: landingrailconfigs index: uniq_railid_market',
    ),
    { code: 11000 },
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

class FakeQuery {
  private isLean = false;
  private fields: string[] | undefined;

  constructor(
    private readonly kind: CuratedStore,
    private readonly run: () => Row[],
    private readonly broken: boolean,
    private readonly offers: { lean: boolean; select: boolean },
  ) {}

  lean(): this {
    if (!this.offers.lean) throw new Error('this query has no lean here');
    this.isLean = true;
    return this;
  }

  select(spec: string): this {
    if (!this.offers.select) throw new Error('this query has no select here');
    const fields = spec.split(/\s+/).filter(Boolean);
    if (fields.some((field) => field.startsWith('-'))) {
      throw new Error('the fake reads an inclusion select only');
    }
    this.fields = fields;
    return this;
  }

  exec(): Promise<unknown[]> {
    if (this.broken) return Promise.reject(new Error(STORE_DOWN));
    try {
      const rows = this.run().map((row) => project(copy(row), this.fields));
      if (this.isLean) return Promise.resolve(rows);
      const projection = this.fields
        ? Object.fromEntries(this.fields.map((field) => [field, 1]))
        : undefined;
      return Promise.resolve(
        rows.map((row) => hydrator(this.kind)(row, projection)),
      );
    } catch (error) {
      return Promise.reject(error);
    }
  }
}

/** A write query, awaited as it is: it runs on `then` and has no `exec`. */
class FakeWrite implements PromiseLike<unknown> {
  constructor(
    private readonly run: () => unknown,
    private readonly broken: boolean,
  ) {}

  then<A = unknown, B = never>(
    onFulfilled?: ((value: unknown) => A | PromiseLike<A>) | null,
    onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    const settled = this.broken
      ? Promise.reject(new Error(STORE_DOWN))
      : new Promise<unknown>((resolve) => resolve(this.run()));
    return settled.then(onFulfilled, onRejected);
  }
}

class FakeRailModel {
  constructor(private readonly store: FakeCuratedStore) {}

  private log(method: string, args: unknown[]): void {
    this.store.calls.push({ model: LandingRailConfig.name, method, args });
  }

  find(...args: unknown[]): FakeQuery {
    if (args.length > 1) throw new Error('find takes at most a filter here');
    this.log('find', args);
    const filter = (args[0] ?? {}) as Row;
    return new FakeQuery(
      'rails',
      () => this.store.rails.filter((row) => matches(row, filter)),
      this.store.broken,
      { lean: true, select: false },
    );
  }

  deleteMany(...args: unknown[]): FakeQuery {
    if (args.length !== 1) throw new Error('deleteMany takes a filter here');
    this.log('deleteMany', args);
    const filter = args[0] as Row;
    return new FakeQuery(
      'rails',
      () => {
        const kept = this.store.rails.filter((row) => !matches(row, filter));
        this.store.rails.splice(0, this.store.rails.length, ...kept);
        return [];
      },
      this.store.broken,
      { lean: false, select: false },
    );
  }

  updateOne(...args: unknown[]): FakeWrite {
    const [filterArg, update, options, ...rest] = args;
    if (rest.length > 0 || args.length < 2) {
      throw new Error('updateOne takes a filter, an update and options');
    }
    const optionKeys = Object.keys((options ?? {}) as Row);
    if (optionKeys.some((key) => key !== 'upsert')) {
      throw new Error(`option not supported: ${optionKeys.join(', ')}`);
    }
    const updateKeys = Object.keys((update ?? {}) as Row);
    if (
      updateKeys.length === 0 ||
      updateKeys.some((key) => key !== '$set' && key !== '$setOnInsert')
    ) {
      throw new Error(`update not supported: ${updateKeys.join(', ')}`);
    }
    this.log('updateOne', args);
    const filter = filterArg as Row;
    const { $set = {}, $setOnInsert = {} } = update as {
      $set?: Row;
      $setOnInsert?: Row;
    };
    const upsert = (options as { upsert?: boolean } | undefined)?.upsert;
    return new FakeWrite(() => {
      const now = new Date();
      const rails = this.store.rails;
      const candidates = rails.filter((row) => matches(row, filter));
      if ('railId' in filter) candidates.sort(byRailIndex);
      const target = candidates[0];
      if (target) {
        const index = rails.indexOf(target);
        const after = { ...copy(target), ...copy($set), updatedAt: now };
        this.store.assertUnique(after, index);
        rails[index] = after;
        return { acknowledged: true, matchedCount: 1, upsertedCount: 0 };
      }
      if (!upsert) {
        return { acknowledged: true, matchedCount: 0, upsertedCount: 0 };
      }
      const inserted: Row = {
        ...copy(equalitiesOf(filter)),
        ...copy($set),
        ...copy($setOnInsert),
      };
      if (!('market' in inserted)) inserted.market = 'TH';
      Object.assign(inserted, {
        createdAt: now,
        updatedAt: now,
        __v: 0,
        _id: new Types.ObjectId(),
      });
      this.store.assertUnique(inserted, -1);
      rails.push(inserted);
      return { acknowledged: true, matchedCount: 0, upsertedCount: 1 };
    }, this.store.broken);
  }
}

class FakeOfferModel {
  constructor(private readonly store: FakeCuratedStore) {}

  find(...args: unknown[]): FakeQuery {
    if (args.length !== 1) throw new Error('find takes one filter here');
    this.store.calls.push({ model: Offer.name, method: 'find', args });
    const filter = args[0] as Row;
    return new FakeQuery(
      'offers',
      () => {
        const cast =
          '_id' in filter
            ? { ...filter, _id: castIdCondition(filter._id) }
            : filter;
        return this.store.offers.filter((row) => matches(row, cast));
      },
      this.store.broken,
      { lean: true, select: true },
    );
  }
}

export class FakeCuratedStore {
  readonly calls: FakeCuratedCall[] = [];
  readonly rails: Row[] = [];
  readonly offers: Row[] = [];
  /** Titles a test-only unique rule holds to one rail each (see the contract's harness). */
  readonly uniqueTitles = new Set<string>();
  readonly railModel: FakeRailModel;
  readonly offerModel: FakeOfferModel;

  private constructor(readonly broken: boolean) {
    this.railModel = new FakeRailModel(this);
    this.offerModel = new FakeOfferModel(this);
  }

  static working(): FakeCuratedStore {
    return new FakeCuratedStore(false);
  }

  /** A store that fails every call when it runs. */
  static broken(): FakeCuratedStore {
    return new FakeCuratedStore(true);
  }

  reset(): void {
    this.rails.length = 0;
    this.offers.length = 0;
    this.calls.length = 0;
    this.uniqueTitles.clear();
  }

  /** Stores rows exactly as given, in the order given, checking the rails' unique index. */
  insert(kind: CuratedStore, rows: readonly Row[]): void {
    for (const row of rows) {
      if (kind === 'rails') this.assertUnique(row, -1);
      this[kind].push(copy(row));
    }
  }

  /**
   * Throws MongoDB's duplicate key when `row`, at `position` (-1: a new row),
   * breaks the rails' unique index, or a test-only unique title rule.
   */
  assertUnique(row: Row, position: number): void {
    const key = (each: Row) =>
      JSON.stringify([each.railId ?? null, each.market ?? null]);
    const own = key(row);
    const others = this.rails.filter((_, index) => index !== position);
    if (others.some((each) => key(each) === own)) throw duplicateKey();
    if (
      typeof row.title === 'string' &&
      this.uniqueTitles.has(row.title) &&
      others.some((each) => each.title === row.title)
    ) {
      throw duplicateKey();
    }
  }
}
