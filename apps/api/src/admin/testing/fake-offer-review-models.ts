import mongoose, { Types } from 'mongoose';

import {
  InvolveShop,
  InvolveShopSchema,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import {
  BrandTermsVersion,
  BrandTermsVersionSchema,
} from 'src/withdraw/schemas/brand-terms-version.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import type { OfferReviewStore } from '../admin-offer-review.port.contract';

/**
 * In-memory stand-ins for the four models `MongoAdminOfferReviewAdapter`
 * holds (Offer, FeeRate, InvolveShop and BrandTermsVersion), so the REAL
 * adapter runs the port's contract in CI, where the real-MongoDB specs skip
 * (#6402 Part 42).
 *
 * Each model answers exactly the calls the adapter sends, the way Mongoose 9
 * answers them, and refuses any other method and any argument more than the
 * adapter passes (a filter, an update and an options object at most), so an
 * options argument a read or write grows fails here rather than passing:
 * - Offer: `findById(id)` with `select`, `lean` and `exec`;
 *   `findByIdAndUpdate(id, update, options)` and
 *   `findOneAndUpdate(filter, update, options)`, each with `select`, `lean`
 *   and `exec`. An update may hold `$set`, `$unset`, `$addToSet` and `$pull`;
 *   the options only `returnDocument`. A write stamps `updatedAt`, as the
 *   schema's timestamps do.
 * - FeeRate: `findOne(filter?)` with `exec` (any model's `findOne` also
 *   takes `select` and `lean`, so a by-id read rewritten as a `findOne`
 *   with a range is answered, not refused).
 * - InvolveShop: `find(filter)` with `select`, `lean` and `exec`.
 * - BrandTermsVersion: `find(filter)` with `sort` and `lean`, awaited as it
 *   is or by `exec`.
 * - A lean read answers rows as stored; any other read answers documents
 *   hydrated through the real schema (its defaults and casts), whose fields
 *   are not their own properties, as Mongoose's are.
 * - A filter is cast as the schema casts it on the paths these calls filter
 *   (`_id` and `offerId` are ObjectIds, 24 hex characters in either case;
 *   `offer_id` a number); a value that does not cast fails the call when it
 *   runs. `offer_ref` is declared `type: Types.ObjectId`, which Mongoose reads
 *   as a Mixed path and does not cast, so it is compared as given: a text id
 *   finds no stored ObjectId, as on MongoDB. Every other value is compared as
 *   MongoDB compares it, ranges included (within one type: numbers, text,
 *   ObjectIds, dates).
 * - A read or write by one row takes the first match in the order rows were
 *   stored, or, for a range on `_id`, in `_id` order (the `_id` index). A
 *   sort is BSON's order of types, then values, and stable.
 * - `$addToSet` and `$pull` on a stored value that is not a list fail with
 *   MongoDB's write error and change nothing.
 *
 * Every call is kept in `calls`, in the order made. A broken store fails
 * every call when it runs.
 */

type Row = Record<string, unknown>;

export type FakeOfferReviewCall = {
  model: string;
  method: string;
  args: unknown[];
  chain: string[];
};

const STORE_DOWN = 'database unavailable';
const RANGES = new Set(['$gt', '$gte', '$lt', '$lte']);

/** Rows made documents, as a Mongoose read makes them (their defaults and casts). */
type Hydrate = (row: Row) => { toObject(): unknown };
let hydrators: Record<OfferReviewStore, Hydrate> | undefined;
function hydrator(kind: OfferReviewStore): Hydrate {
  if (!hydrators) {
    const connection = mongoose.createConnection();
    const offers = connection.model(Offer.name, OfferSchema);
    const fees = connection.model(FeeRate.name, FeeRateSchema);
    const shops = connection.model(InvolveShop.name, InvolveShopSchema);
    const terms = connection.model(
      BrandTermsVersion.name,
      BrandTermsVersionSchema,
    );
    hydrators = {
      offers: (row) => offers.hydrate(row),
      fees: (row) => fees.hydrate(row),
      shops: (row) => shops.hydrate(row),
      terms: (row) => terms.hydrate(row),
    };
  }
  return hydrators[kind];
}

/** A stored row as the schema's read gives it: a hydrated document's `toObject()`. */
export function hydratedRow(kind: OfferReviewStore, row: Row): Row {
  return hydrator(kind)(copy(row)).toObject() as Row;
}

/** A deep copy: plain objects and lists copied, ObjectIds and dates kept as such. */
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

const castError = (to: string, value: unknown) =>
  Object.assign(
    new Error(`Cast to ${to} failed for value "${String(value)}"`),
    {
      name: 'CastError',
    },
  );

/** Mongoose's ObjectId cast: an ObjectId stays, 24 hex characters become one. */
function castObjectId(value: unknown): Types.ObjectId {
  if (value instanceof Types.ObjectId) return value;
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return new Types.ObjectId(value.toLowerCase());
  }
  throw castError('ObjectId', value);
}

/** Mongoose's Number cast: a number stays, a text of a number becomes one. */
function castNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  throw castError('Number', value);
}

type Cast = (value: unknown) => unknown;

/** One condition with each operand cast; null and undefined stay. */
function castCondition(condition: unknown, cast: Cast): unknown {
  const one = (value: unknown) =>
    value === null || value === undefined ? value : cast(value);
  if (!isOperators(condition)) return one(condition);
  return Object.fromEntries(
    Object.entries(condition).map(([op, operand]) => {
      if (op === '$exists' || op === '$type') return [op, operand];
      return [op, Array.isArray(operand) ? operand.map(one) : one(operand)];
    }),
  );
}

function castFilter(filter: Row, casts: Record<string, Cast>): Row {
  return Object.fromEntries(
    Object.entries(filter).map(([key, condition]) => {
      if (key === '$and' || key === '$or') {
        return [
          key,
          (condition as Row[]).map((branch) => castFilter(branch, casts)),
        ];
      }
      const cast = casts[key];
      return [key, cast ? castCondition(condition, cast) : condition];
    }),
  );
}

/** BSON's order of types: missing or null, numbers, text, documents, ObjectIds, booleans, dates. */
function typeRank(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number') return 1;
  if (typeof value === 'string') return 2;
  if (value instanceof Types.ObjectId) return 7;
  if (typeof value === 'boolean') return 8;
  if (value instanceof Date) return 9;
  if (Array.isArray(value)) throw new Error('the fake orders no lists');
  if (typeof value === 'object') return 3;
  throw new Error(`the fake orders no value like ${String(value)}`);
}

function compareValues(left: unknown, right: unknown): number {
  const rank = typeRank(left) - typeRank(right);
  if (rank !== 0) return rank;
  const plain = (value: unknown) =>
    value instanceof Date
      ? value.getTime()
      : value instanceof Types.ObjectId
        ? value.toHexString()
        : value;
  const a = plain(left);
  const b = plain(right);
  if (a === b || a === null || a === undefined) return 0;
  if (typeof a === 'object') throw new Error('the fake orders no documents');
  return (a as number | string | boolean) < (b as number | string | boolean)
    ? -1
    : 1;
}

/** A range over two values of one type (numbers, text, ObjectIds, dates), as MongoDB compares. */
function inRange(value: unknown, op: string, operand: unknown): boolean {
  if (value === undefined || value === null || operand === null) return false;
  if (typeRank(value) !== typeRank(operand)) return false;
  const order = compareValues(value, operand);
  if (op === '$gt') return order > 0;
  if (op === '$gte') return order >= 0;
  if (op === '$lt') return order < 0;
  return order <= 0;
}

/** A cast filter over one row: ranges read here, an ObjectId compared as an id, the rest by the shared matcher. */
function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Row[]).some((branch) => matches(row, branch));
    }
    if (key === '$and') {
      return (condition as Row[]).every((branch) => matches(row, branch));
    }
    if (
      isOperators(condition) &&
      Object.keys(condition).some((op) => RANGES.has(op))
    ) {
      return Object.entries(condition).every(([op, operand]) =>
        RANGES.has(op)
          ? inRange(row[key], op, operand)
          : mongoFilterMatches(row, { [key]: { [op]: operand } }),
      );
    }
    return mongoFilterMatches(row, { [key]: condition });
  });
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

function selected(spec: unknown): string[] {
  if (typeof spec !== 'string') throw new Error('the fake reads a text select');
  const fields = spec.split(/\s+/).filter(Boolean);
  if (fields.some((field) => field.startsWith('-') || field.includes('.'))) {
    throw new Error('the fake reads an inclusion select of top-level fields');
  }
  return fields;
}

function sorted(rows: Row[], sort: Record<string, unknown> | undefined): Row[] {
  if (!sort) return rows;
  const keys = Object.entries(sort);
  if (keys.some(([, way]) => way !== 1 && way !== -1)) {
    throw new Error('the fake sorts by 1 or -1');
  }
  return [...rows].sort((a, b) => {
    for (const [field, way] of keys) {
      const order = compareValues(a[field], b[field]);
      if (order !== 0) return order * (way as number);
    }
    return 0;
  });
}

/** Two list elements BSON calls equal (one type, one value); a document is never equal here. */
function sameElement(a: unknown, b: unknown): boolean {
  if (typeRank(a) !== typeRank(b)) return false;
  if (typeRank(a) === 3) throw new Error('the fake compares no documents');
  return compareValues(a, b) === 0;
}

/** MongoDB's write error for a list operator on a stored value that is not a list. */
function notAList(op: string, field: string): Error {
  return Object.assign(
    new Error(`Cannot apply ${op} to a non-array field: ${field}`),
    { code: 2, codeName: 'BadValue' },
  );
}

/** The row an update leaves, or a throw where MongoDB refuses it. */
function updated(before: Row, update: Row): Row {
  const after = copy(before);
  for (const [op, fields] of Object.entries(update)) {
    for (const [field, value] of Object.entries(fields as Row)) {
      if (op === '$set') {
        after[field] = copy(value);
      } else if (op === '$unset') {
        delete after[field];
      } else if (op === '$addToSet') {
        const list = after[field];
        if (list === undefined) after[field] = [copy(value)];
        else if (!Array.isArray(list)) throw notAList(op, field);
        else if (!list.some((each) => sameElement(each, value))) {
          list.push(copy(value));
        }
      } else if (op === '$pull') {
        const list = after[field];
        if (list === undefined) continue;
        if (!Array.isArray(list)) throw notAList(op, field);
        after[field] = list.filter((each) => !sameElement(each, value));
      } else {
        throw new Error(`the fake updates with no ${op}`);
      }
    }
  }
  after.updatedAt = new Date();
  return after;
}

class FakeQuery implements PromiseLike<unknown> {
  private isLean = false;
  private fields: string[] | undefined;
  private order: Record<string, unknown> | undefined;

  constructor(
    private readonly call: FakeOfferReviewCall,
    private readonly kind: OfferReviewStore,
    private readonly broken: boolean,
    private readonly takes: ReadonlySet<'select' | 'lean' | 'sort'>,
    private readonly run: () => Row | Row[] | null,
  ) {}

  private step(name: 'select' | 'lean' | 'sort'): void {
    if (!this.takes.has(name))
      throw new Error(`this query has no ${name} here`);
    this.call.chain.push(name);
  }

  select(spec: unknown, ...rest: unknown[]): this {
    if (rest.length > 0) throw new Error('select takes one argument here');
    this.step('select');
    this.fields = selected(spec);
    return this;
  }

  lean(...rest: unknown[]): this {
    if (rest.length > 0) throw new Error('lean takes no argument here');
    this.step('lean');
    this.isLean = true;
    return this;
  }

  sort(spec: Record<string, unknown>, ...rest: unknown[]): this {
    if (rest.length > 0) throw new Error('sort takes one argument here');
    this.step('sort');
    this.order = spec;
    return this;
  }

  private answer(): Promise<unknown> {
    if (this.broken) return Promise.reject(new Error(STORE_DOWN));
    try {
      const shape = (row: Row) => {
        const kept = project(copy(row), this.fields);
        return this.isLean ? kept : hydrator(this.kind)(kept);
      };
      const result = this.run();
      if (result === null) return Promise.resolve(null);
      if (Array.isArray(result)) {
        return Promise.resolve(sorted(result, this.order).map(shape));
      }
      return Promise.resolve(shape(result));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  exec(...rest: unknown[]): Promise<unknown> {
    if (rest.length > 0) throw new Error('exec takes no argument here');
    this.call.chain.push('exec');
    return this.answer();
  }

  then<A = unknown, B = never>(
    onFulfilled?: ((value: unknown) => A | PromiseLike<A>) | null,
    onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    this.call.chain.push('then');
    return this.answer().then(onFulfilled, onRejected);
  }
}

type ModelSpec = {
  name: string;
  kind: OfferReviewStore;
  casts: Record<string, Cast>;
};

const SPECS: Record<OfferReviewStore, ModelSpec> = {
  offers: { name: Offer.name, kind: 'offers', casts: { _id: castObjectId } },
  fees: { name: FeeRate.name, kind: 'fees', casts: { _id: castObjectId } },
  shops: {
    name: InvolveShop.name,
    kind: 'shops',
    casts: { _id: castObjectId, offerId: castObjectId },
  },
  terms: {
    name: BrandTermsVersion.name,
    kind: 'terms',
    casts: { _id: castObjectId, offer_id: castNumber },
  },
};

const READ_ONLY = new Set<'select' | 'lean' | 'sort'>(['select', 'lean']);

class FakeModel {
  constructor(
    private readonly store: FakeOfferReviewStore,
    private readonly spec: ModelSpec,
  ) {}

  private rows(): Row[] {
    return this.store[this.spec.kind];
  }

  private log(method: string, args: unknown[]): FakeOfferReviewCall {
    const call = { model: this.spec.name, method, args, chain: [] };
    this.store.calls.push(call);
    return call;
  }

  /** The rows a filter matches, cast first; `_id` order for a range on `_id`. */
  private matching(filter: Row): Row[] {
    const cast = castFilter(filter, this.spec.casts);
    const found = this.rows().filter((row) => matches(row, cast));
    const idRange =
      isOperators(cast._id) &&
      Object.keys(cast._id).some((op) => RANGES.has(op));
    return idRange ? sorted(found, { _id: 1 }) : found;
  }

  private query(
    call: FakeOfferReviewCall,
    takes: ReadonlySet<'select' | 'lean' | 'sort'>,
    run: () => Row | Row[] | null,
  ): FakeQuery {
    return new FakeQuery(call, this.spec.kind, this.store.broken, takes, run);
  }

  find(...args: unknown[]): FakeQuery {
    if (args.length !== 1) throw new Error('find takes one filter here');
    const call = this.log('find', args);
    const takes =
      this.spec.kind === 'terms'
        ? new Set<'select' | 'lean' | 'sort'>(['sort', 'lean'])
        : READ_ONLY;
    return this.query(call, takes, () => this.matching(args[0] as Row));
  }

  findOne(...args: unknown[]): FakeQuery {
    if (args.length > 1) throw new Error('findOne takes a filter at most here');
    const call = this.log('findOne', args);
    return this.query(
      call,
      READ_ONLY,
      () => this.matching((args[0] ?? {}) as Row)[0] ?? null,
    );
  }

  findById(...args: unknown[]): FakeQuery {
    if (args.length !== 1) throw new Error('findById takes one id here');
    const call = this.log('findById', args);
    return this.query(
      call,
      READ_ONLY,
      () => this.matching({ _id: args[0] })[0] ?? null,
    );
  }

  private write(
    method: string,
    args: unknown[],
    filterOf: (first: unknown) => Row,
  ): FakeQuery {
    if (args.length !== 3) {
      throw new Error(`${method} takes a filter, an update and options here`);
    }
    const [first, update, options] = args as [unknown, Row, Row];
    const optionKeys = Object.keys(options ?? {});
    if (optionKeys.some((key) => key !== 'returnDocument')) {
      throw new Error(`option not supported: ${optionKeys.join(', ')}`);
    }
    const call = this.log(method, args);
    return this.query(call, READ_ONLY, () => {
      const target = this.matching(filterOf(first))[0];
      if (!target) return null;
      const after = updated(target, update);
      const rows = this.rows();
      rows[rows.indexOf(target)] = after;
      return options.returnDocument === 'after' ? after : target;
    });
  }

  findByIdAndUpdate(...args: unknown[]): FakeQuery {
    return this.write('findByIdAndUpdate', args, (id) => ({ _id: id }));
  }

  findOneAndUpdate(...args: unknown[]): FakeQuery {
    return this.write('findOneAndUpdate', args, (filter) => filter as Row);
  }
}

export class FakeOfferReviewStore {
  readonly calls: FakeOfferReviewCall[] = [];
  readonly offers: Row[] = [];
  readonly fees: Row[] = [];
  readonly shops: Row[] = [];
  readonly terms: Row[] = [];
  readonly offerModel: FakeModel;
  readonly feeRateModel: FakeModel;
  readonly involveShopModel: FakeModel;
  readonly termsModel: FakeModel;

  private constructor(readonly broken: boolean) {
    this.offerModel = new FakeModel(this, SPECS.offers);
    this.feeRateModel = new FakeModel(this, SPECS.fees);
    this.involveShopModel = new FakeModel(this, SPECS.shops);
    this.termsModel = new FakeModel(this, SPECS.terms);
  }

  static working(): FakeOfferReviewStore {
    return new FakeOfferReviewStore(false);
  }

  /** A store that fails every call when it runs. */
  static broken(): FakeOfferReviewStore {
    return new FakeOfferReviewStore(true);
  }

  reset(): void {
    for (const kind of ['offers', 'fees', 'shops', 'terms'] as const) {
      this[kind].length = 0;
    }
    this.calls.length = 0;
  }

  /**
   * Stores rows exactly as given, in the order given, holding the unique
   * indexes the real collections hold (offers' `{ source, offer_id }`, the
   * shops' `{ source, shopId }`; a missing field indexes as null), so a
   * fixture the real store refuses is refused here too.
   */
  insert(kind: OfferReviewStore, rows: readonly Row[]): void {
    const unique = UNIQUE_KEYS[kind];
    const keyOf = (row: Row) =>
      unique ? JSON.stringify(unique.map((field) => row[field] ?? null)) : '';
    for (const row of rows) {
      if (unique && this[kind].some((each) => keyOf(each) === keyOf(row))) {
        throw Object.assign(new Error(`E11000 duplicate key: ${keyOf(row)}`), {
          code: 11000,
        });
      }
      this[kind].push(copy(row));
    }
  }
}

const UNIQUE_KEYS: Record<OfferReviewStore, readonly string[] | null> = {
  offers: ['source', 'offer_id'],
  shops: ['source', 'shopId'],
  fees: null,
  terms: null,
};
