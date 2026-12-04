import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * An in-memory stand-in for the CatalogBanner model that
 * `MongoCatalogBannersAdapter` holds, for the port's contract on a store CI
 * can run (#6464 Part K1). The real MongoDB spec skips in CI.
 *
 * It answers exactly the calls the adapter sends, the way Mongoose 9 answers
 * them, and nothing else:
 * - `find(filter)`, then `.sort()`, `.limit()`, `.lean()` and `.exec()`, and
 *   `findByIdAndUpdate(id, { $set }, options)`, then `.lean()` and `.exec()`.
 *   A query is run only by `.exec()` (it has no `then`), so an adapter that
 *   awaits a query without it fails. An option other than `returnDocument`
 *   and `upsert`, or an update other than one `$set`, fails the call.
 * - `.lean()` answers the rows as stored. Without it, a read answers
 *   documents: the schema's defaults for the paths a row lacks, then every
 *   stored field, with `toObject()`.
 * - `create(fields)` resolves to a document, as Mongoose's `create` does:
 *   undefined fields and fields the schema lacks are dropped, text paths
 *   trimmed, defaults applied, then the schema's required, enum, length and
 *   minimum checks run; a failure rejects with a `ValidationError` and stores
 *   nothing. The row gets an id, equal `createdAt` and `updatedAt`, and
 *   `__v` 0.
 * - `findByIdAndUpdate` casts the id as Mongoose does, writes the defined
 *   fields of `$set` and `updatedAt`, answers the row before the write unless
 *   `returnDocument` is `after`, and null when no row matches; with `upsert`
 *   it inserts `_id`, the fields, `createdAt` and `updatedAt`, as Mongoose's
 *   `$setOnInsert` does.
 * - Values compare within one type, as MongoDB does (`mongoFilterMatches`),
 *   and a sort puts a missing or null field below every number and date.
 *
 * A broken store fails every call that would reach the database.
 */

type Row = Record<string, unknown>;

const STORE_DOWN = 'database unavailable';

/** The schema's paths, their defaults, and which are trimmed. */
const PATHS = [
  'title',
  'subtitle',
  'image_url',
  'image_alt',
  'placement',
  'locale',
  'device',
  'cta_type',
  'cta_value',
  'priority',
  'status',
  'starts_at',
  'ends_at',
  'created_by',
  'updated_by',
] as const;
const TRIMMED = new Set([
  'title',
  'subtitle',
  'image_url',
  'image_alt',
  'locale',
  'cta_value',
  'created_by',
  'updated_by',
]);
const DEFAULTS: Row = {
  locale: 'all',
  device: 'all',
  cta_type: 'none',
  priority: 0,
  status: 'draft',
};
const ENUMS: Record<string, readonly string[]> = {
  placement: ['home_hero', 'home_grid', 'shop_list', 'product_detail', 'modal'],
  device: ['all', 'mobile', 'tablet', 'desktop'],
  cta_type: ['none', 'shop', 'product', 'offer', 'url'],
  status: ['draft', 'published', 'archived'],
};
const MAX_LENGTH: Record<string, number> = { title: 140, subtitle: 280 };
const REQUIRED = ['title', 'image_url', 'placement'];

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

function validationError(path: string, problem: string): Error {
  return Object.assign(
    new Error(`CatalogBanner validation failed: ${path}: ${problem}`),
    { name: 'ValidationError' },
  );
}

/** MongoDB's sort order for the values a banner holds: missing and null first. */
function rank(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number') return 1;
  if (typeof value === 'string') return 2;
  if (value instanceof Types.ObjectId) return 3;
  if (typeof value === 'boolean') return 4;
  if (value instanceof Date) return 5;
  throw new Error(`the fake does not sort ${String(value)}`);
}

function compare(a: unknown, b: unknown): number {
  const byRank = rank(a) - rank(b);
  if (byRank !== 0 || rank(a) === 0) return byRank;
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  if (a instanceof Types.ObjectId && b instanceof Types.ObjectId) {
    return a.toHexString().localeCompare(b.toHexString());
  }
  if (a === b) return 0;
  return (a as number | string) < (b as number | string) ? -1 : 1;
}

/** What a Mongoose document has of its own: its fields and a `toObject`. */
class FakeCatalogBannerDocument {
  $__ = {};
  _doc: Row;
  $isNew = false;

  constructor(row: Row) {
    // Hydration applies the defaults of the paths the row lacks, first.
    const missing = Object.entries(DEFAULTS).filter(
      ([path]) => row[path] === undefined,
    );
    this._doc = { ...Object.fromEntries(missing), ...copy(row) };
  }

  get _id(): unknown {
    return this._doc._id;
  }

  toObject(): Row {
    return copy(this._doc);
  }
}

type Settle = () => Row[] | Row | null;

/** A query the adapter finishes with `.lean()` and runs with `.exec()`. */
class FakeCatalogBannerQuery {
  private sortSpec: Array<[string, 1 | -1]> | undefined;
  private limitTo: number | undefined;
  private leanRead = false;

  constructor(
    private readonly settle: Settle,
    private readonly broken: boolean,
    private readonly many: boolean,
  ) {}

  sort(spec: Record<string, 1 | -1>): this {
    if (!this.many)
      throw new Error('sort is not a call the adapter sends here');
    this.sortSpec = Object.entries(spec);
    return this;
  }

  limit(count: number): this {
    if (!this.many)
      throw new Error('limit is not a call the adapter sends here');
    this.limitTo = count;
    return this;
  }

  lean(): this {
    this.leanRead = true;
    return this;
  }

  exec(): Promise<unknown> {
    if (this.broken) return Promise.reject(new Error(STORE_DOWN));
    try {
      const found = this.settle();
      const answer = (row: Row) =>
        this.leanRead ? copy(row) : new FakeCatalogBannerDocument(row);
      if (!this.many) {
        return Promise.resolve(found ? answer(found as Row) : null);
      }
      let rows = [...(found as Row[])];
      if (this.sortSpec) {
        const spec = this.sortSpec;
        rows.sort((a, b) => {
          for (const [path, direction] of spec) {
            const order = compare(a[path], b[path]) * direction;
            if (order !== 0) return order;
          }
          return 0;
        });
      }
      if (this.limitTo !== undefined && this.limitTo > 0) {
        rows = rows.slice(0, this.limitTo);
      }
      return Promise.resolve(rows.map(answer));
    } catch (error) {
      return Promise.reject(error);
    }
  }
}

class FakeCatalogBannerModel {
  constructor(private readonly store: FakeCatalogBannerStore) {}

  find(...args: unknown[]): FakeCatalogBannerQuery {
    if (args.length !== 1) throw new Error('find takes a filter only here');
    const filter = args[0] as Row;
    return new FakeCatalogBannerQuery(
      () => this.store.rows.filter((row) => mongoFilterMatches(row, filter)),
      this.store.broken,
      true,
    );
  }

  async create(...args: unknown[]): Promise<FakeCatalogBannerDocument> {
    if (args.length !== 1 || Array.isArray(args[0])) {
      throw new Error('create takes one banner here');
    }
    if (this.store.broken) throw new Error(STORE_DOWN);
    const given = args[0] as Row;
    const row: Row = {};
    for (const path of PATHS) {
      const value = given[path];
      if (value === undefined) continue;
      row[path] =
        TRIMMED.has(path) && typeof value === 'string'
          ? value.trim()
          : copy(value);
    }
    for (const [path, value] of Object.entries(DEFAULTS)) {
      if (row[path] === undefined) row[path] = value;
    }
    for (const path of REQUIRED) {
      if (row[path] === undefined || row[path] === null || row[path] === '') {
        throw validationError(path, `Path \`${path}\` is required.`);
      }
    }
    for (const [path, allowed] of Object.entries(ENUMS)) {
      if (row[path] !== undefined && !allowed.includes(row[path] as string)) {
        throw validationError(path, 'is not a valid enum value');
      }
    }
    for (const [path, max] of Object.entries(MAX_LENGTH)) {
      const value = row[path];
      if (typeof value === 'string' && value.length > max) {
        throw validationError(path, `is longer than ${max}`);
      }
    }
    if (typeof row.priority === 'number' && row.priority < 0) {
      throw validationError(
        'priority',
        'is less than minimum allowed value (0)',
      );
    }
    const now = new Date();
    const stored: Row = {
      ...row,
      _id: new Types.ObjectId(),
      createdAt: now,
      updatedAt: now,
      __v: 0,
    };
    this.store.rows.push(copy(stored));
    return new FakeCatalogBannerDocument(stored);
  }

  findByIdAndUpdate(...args: unknown[]): FakeCatalogBannerQuery {
    const [idArg, update, options, ...rest] = args;
    if (rest.length > 0 || args.length !== 3) {
      throw new Error('findByIdAndUpdate takes an id, an update and options');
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
    const { upsert, returnDocument } = (options ?? {}) as {
      upsert?: boolean;
      returnDocument?: 'before' | 'after';
    };
    return new FakeCatalogBannerQuery(
      () => {
        const id = castId(idArg);
        const set = Object.fromEntries(
          Object.entries((update as { $set: Row }).$set).filter(
            ([, value]) => value !== undefined,
          ),
        );
        const now = new Date();
        const index = this.store.rows.findIndex(
          (row) => row._id instanceof Types.ObjectId && row._id.equals(id),
        );
        if (index >= 0) {
          const before = this.store.rows[index]!;
          const after = { ...copy(before), ...copy(set), updatedAt: now };
          this.store.rows[index] = after;
          return returnDocument === 'after' ? after : before;
        }
        if (!upsert) return null;
        const inserted: Row = {
          _id: id,
          ...copy(set),
          updatedAt: now,
          createdAt: now,
          __v: 0,
        };
        this.store.rows.push(inserted);
        return returnDocument === 'after' ? inserted : null;
      },
      this.store.broken,
      false,
    );
  }
}

export class FakeCatalogBannerStore {
  rows: Row[] = [];
  readonly model: FakeCatalogBannerModel;

  private constructor(readonly broken: boolean) {
    this.model = new FakeCatalogBannerModel(this);
  }

  static working(): FakeCatalogBannerStore {
    return new FakeCatalogBannerStore(false);
  }

  /** A store that fails every call that would reach the database. */
  static broken(): FakeCatalogBannerStore {
    return new FakeCatalogBannerStore(true);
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
      .sort((a, b) => compare(a._id, b._id))
      .map((row) => copy(row));
  }
}
