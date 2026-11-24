import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import type { BannerStore } from '../admin-banners.port.contract';

/**
 * In-memory stand-ins for the three banner models `MongoAdminBannersAdapter`
 * holds (Banner, SpecificPageBanner and the legacy AllBrandBanner), for the
 * port's contract on a store CI can run (#6402 Part 27). The real MongoDB
 * specs skip in CI.
 *
 * Each model answers exactly the calls the adapter sends, the way Mongoose 9
 * answers them, and nothing else:
 * - `findOne(filter?)` and `findOneAndUpdate(filter, { $set }, options)`,
 *   each run by `.exec()` only. A query has no `lean`, `select`, `sort` or
 *   `then`, so an adapter that adds one, or awaits a query without `.exec()`,
 *   fails instead of being ignored. An option other than `upsert` and
 *   `returnDocument`, or an update other than one `$set`, fails the call.
 * - A read answers a document: the schema's defaults for the links and kinds
 *   a row lacks first, then every stored field, as Mongoose's hydration
 *   gives them, with `toObject()` and `_id`. Several matches answer the first
 *   one stored.
 * - An `_id` in a filter is cast as Mongoose casts it for an ObjectId `_id`:
 *   an ObjectId, or 24 hex characters in either case; any other id fails the
 *   call when it runs.
 * - A write sets the defined fields of `$set` (Mongoose drops an undefined
 *   one) and `updatedAt`. With no match and `upsert`, it inserts the filter's
 *   equality fields (a cast `_id` included; `$exists` is not an equality),
 *   the fields, `createdAt` and `updatedAt`, `__v` 0, and the defaults of the
 *   links and kinds it does not set, as Mongoose's `$setOnInsert` does.
 * - The unique indexes hold: one row per `market` in the home and legacy
 *   stores (a missing market is not indexed, a null one is), and one row per
 *   `{ target, market }` in the page store (a row is indexed unless both are
 *   missing; a missing market reads as null). A write that would break one
 *   fails the call with MongoDB's duplicate-key code and changes nothing.
 *
 * Every call is kept in `calls`, in the order made. A broken store fails
 * every call that would reach the database.
 */

type Row = Record<string, unknown>;

export type FakeBannerCall = {
  model: string;
  method: string;
  args: unknown[];
};

const MODEL_OF: Record<BannerStore, string> = {
  home: 'Banner',
  page: 'SpecificPageBanner',
  legacy: 'AllBrandBanner',
};

const STORE_DOWN = 'database unavailable';

const LINK_DEFAULTS: Array<[string, string]> = [1, 2, 3, 4, 5].flatMap(
  (slot): Array<[string, string]> => [
    [`link_${slot}`, ''],
    [`link_kind_${slot}`, 'external'],
  ],
);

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
  throw new Error(`Cast to ObjectId failed for value "${String(id)}"`);
}

/** A filter with its `_id` cast; an operator on `_id` is not a call the adapter sends. */
function castFilter(filter: Row): Row {
  if (!('_id' in filter)) return filter;
  const condition = filter._id;
  if (
    condition &&
    typeof condition === 'object' &&
    !(condition instanceof Types.ObjectId)
  ) {
    throw new Error('an _id operator is not a call the adapter sends');
  }
  return { ...filter, _id: castId(condition) };
}

function isPlainObject(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

/** The fields of a filter an upsert copies into the row it inserts: its equalities. */
function equalitiesOf(filter: Row): Row {
  return Object.fromEntries(
    Object.entries(filter).filter(
      ([key, condition]) =>
        !key.startsWith('$') &&
        !(
          isPlainObject(condition) &&
          Object.keys(condition).some((op) => op.startsWith('$'))
        ),
    ),
  );
}

function duplicateKey(collection: string, index: string): Error {
  return Object.assign(
    new Error(
      `E11000 duplicate key error collection: ${collection} index: ${index}`,
    ),
    { code: 11000 },
  );
}

/** What a Mongoose document has of its own: its state, its fields and a `toObject`. */
class FakeBannerDocument {
  $__ = {};
  _doc: Row;
  $isNew = false;

  constructor(row: Row) {
    // Hydration applies the defaults of the paths the row lacks, first.
    const missing = LINK_DEFAULTS.filter(([path]) => row[path] === undefined);
    this._doc = { ...Object.fromEntries(missing), ...copy(row) };
  }

  get _id(): unknown {
    return this._doc._id;
  }

  toObject(): Row {
    return copy(this._doc);
  }
}

/** A query the adapter runs with `.exec()` and nothing else. */
class FakeBannerQuery {
  constructor(
    private readonly run: () => Row | null,
    private readonly broken: boolean,
  ) {}

  exec(): Promise<FakeBannerDocument | null> {
    if (this.broken) return Promise.reject(new Error(STORE_DOWN));
    try {
      const found = this.run();
      return Promise.resolve(found ? new FakeBannerDocument(found) : null);
    } catch (error) {
      return Promise.reject(error);
    }
  }
}

class FakeBannerModel {
  constructor(
    private readonly store: FakeBannerStore,
    private readonly kind: BannerStore,
  ) {}

  private get rows(): Row[] {
    return this.store.rowsOf(this.kind);
  }

  private log(method: string, args: unknown[]): void {
    this.store.calls.push({ model: MODEL_OF[this.kind], method, args });
  }

  findOne(...args: unknown[]): FakeBannerQuery {
    if (args.length > 1) throw new Error('findOne takes at most a filter here');
    this.log('findOne', args);
    return new FakeBannerQuery(() => {
      const filter = castFilter((args[0] ?? {}) as Row);
      return this.rows.find((row) => mongoFilterMatches(row, filter)) ?? null;
    }, this.store.broken);
  }

  findOneAndUpdate(...args: unknown[]): FakeBannerQuery {
    const [filterArg, update, options, ...rest] = args;
    if (rest.length > 0 || args.length !== 3) {
      throw new Error('findOneAndUpdate takes a filter, an update and options');
    }
    const optionKeys = Object.keys((options ?? {}) as Row);
    if (
      optionKeys.some((key) => key !== 'upsert' && key !== 'returnDocument')
    ) {
      throw new Error(`option not supported: ${optionKeys.join(', ')}`);
    }
    const updateKeys = Object.keys((update ?? {}) as Row);
    if (updateKeys.length !== 1 || updateKeys[0] !== '$set') {
      throw new Error(`update not supported: ${updateKeys.join(', ')}`);
    }
    this.log('findOneAndUpdate', args);
    const { upsert, returnDocument } = (options ?? {}) as {
      upsert?: boolean;
      returnDocument?: 'before' | 'after';
    };
    return new FakeBannerQuery(() => {
      const filter = castFilter(filterArg as Row);
      const set = Object.fromEntries(
        Object.entries((update as { $set: Row }).$set).filter(
          ([, value]) => value !== undefined,
        ),
      );
      const now = new Date();
      const index = this.rows.findIndex((row) =>
        mongoFilterMatches(row, filter),
      );
      if (index >= 0) {
        const before = this.rows[index];
        const after = { ...copy(before), ...copy(set), updatedAt: now };
        this.store.assertUnique(this.kind, after, index);
        this.rows[index] = after;
        return returnDocument === 'after' ? after : before;
      }
      if (!upsert) return null;
      const setOnInsertDefaults = LINK_DEFAULTS.filter(
        ([path]) => !(path in set),
      );
      const inserted: Row = {
        ...copy(equalitiesOf(filter)),
        ...copy(set),
        updatedAt: now,
        createdAt: now,
        __v: 0,
        ...Object.fromEntries(setOnInsertDefaults),
      };
      if (!('_id' in inserted)) {
        inserted._id = new Types.ObjectId();
      }
      this.store.assertUnique(this.kind, inserted, -1);
      this.rows.push(inserted);
      return returnDocument === 'after' ? inserted : null;
    }, this.store.broken);
  }
}

export class FakeBannerStore {
  readonly calls: FakeBannerCall[] = [];
  private readonly data: Record<BannerStore, Row[]> = {
    home: [],
    page: [],
    legacy: [],
  };
  readonly homeModel: FakeBannerModel;
  readonly pageModel: FakeBannerModel;
  readonly legacyModel: FakeBannerModel;

  private constructor(readonly broken: boolean) {
    this.homeModel = new FakeBannerModel(this, 'home');
    this.pageModel = new FakeBannerModel(this, 'page');
    this.legacyModel = new FakeBannerModel(this, 'legacy');
  }

  static working(): FakeBannerStore {
    return new FakeBannerStore(false);
  }

  /** A store that fails every call that would reach the database. */
  static broken(): FakeBannerStore {
    return new FakeBannerStore(true);
  }

  reset(): void {
    this.data.home = [];
    this.data.page = [];
    this.data.legacy = [];
    this.calls.length = 0;
  }

  rowsOf(kind: BannerStore): Row[] {
    return this.data[kind];
  }

  /** Stores rows exactly as given, in the order given, checking the unique indexes. */
  insert(kind: BannerStore, rows: readonly Row[]): void {
    for (const row of rows) {
      this.assertUnique(kind, row, -1);
      this.data[kind].push(copy(row));
    }
  }

  /** Throws MongoDB's duplicate key when `row`, at `position` (-1: a new row), breaks a unique index. */
  assertUnique(kind: BannerStore, row: Row, position: number): void {
    const others = this.data[kind].filter((_, index) => index !== position);
    const key = (each: Row): string | undefined => {
      if (kind === 'page') {
        if (each.target === undefined && each.market === undefined) {
          return undefined;
        }
        return JSON.stringify([each.target ?? null, each.market ?? null]);
      }
      return each.market === undefined
        ? undefined
        : JSON.stringify(each.market);
    };
    const own = key(row);
    if (own !== undefined && others.some((each) => key(each) === own)) {
      throw duplicateKey(
        kind === 'page' ? 'specific_page_banners' : kind,
        kind === 'page'
          ? 'uniq_specific_page_banner_target_market'
          : 'uniq_banner_home_market',
      );
    }
    const id = row._id;
    if (
      id !== undefined &&
      others.some(
        (each) =>
          each._id instanceof Types.ObjectId &&
          id instanceof Types.ObjectId &&
          each._id.equals(id),
      )
    ) {
      throw duplicateKey(kind, '_id_');
    }
  }
}
