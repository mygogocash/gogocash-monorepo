import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * An in-memory stand-in for the CatalogProduct model that
 * `MongoCatalogProductsAdapter` holds, for the port's contract on a store CI
 * can run (#6464 Part K2). The real MongoDB spec skips in CI.
 *
 * It answers exactly the reads the adapter sends, the way Mongoose 9 answers
 * them, and nothing else:
 * - `find(filter)`, then `.sort()`, `.limit()`, `.lean()` and `.exec()`, and
 *   `findOne(filter)`, then `.lean()` and `.exec()`. A query is run only by
 *   `.exec()` (it has no `then`), so an adapter that awaits a query without
 *   it fails. A projection or options argument fails the call.
 * - `.lean()` answers the rows as stored. Without it, a read answers
 *   documents: the schema's defaults for the paths a row lacks, then every
 *   stored field, with `toObject()`.
 * - `findOne` answers the first matching row in the order stored, as
 *   MongoDB's natural order does on a fresh collection.
 * - Values compare within one type, as MongoDB does (`mongoFilterMatches`,
 *   with `{ $eq: v }` read as an equality on `v`), and a sort puts a missing
 *   or null field below every number and date.
 *
 * A broken store fails every call that would reach the database.
 */

type Row = Record<string, unknown>;

const STORE_DOWN = 'database unavailable';

/** The schema's top-level defaults, which hydration fills in. */
const DEFAULTS: Row = {
  inventory_quantity: 0,
  reserved_quantity: 0,
  images: [],
  variants: [],
  tags: [],
  status: 'draft',
};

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

/**
 * The filter with every `{ $eq: v }` read as `{ $in: [v] }`, which MongoDB
 * matches the same way and `mongoFilterMatches` reads.
 */
function withEqAsIn(filter: unknown): unknown {
  if (Array.isArray(filter)) return filter.map(withEqAsIn);
  if (
    !filter ||
    typeof filter !== 'object' ||
    filter instanceof Date ||
    filter instanceof Types.ObjectId
  ) {
    return filter;
  }
  const entries = Object.entries(filter as Row);
  if (entries.length === 1 && entries[0]![0] === '$eq') {
    return { $in: [entries[0]![1]] };
  }
  return Object.fromEntries(
    entries.map(([key, value]) => [key, withEqAsIn(value)]),
  );
}

/** MongoDB's sort order for the values a product holds: missing and null first. */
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
class FakeCatalogProductDocument {
  $__ = {};
  _doc: Row;
  $isNew = false;

  constructor(row: Row) {
    // Hydration applies the defaults of the paths the row lacks, first.
    const missing = Object.entries(DEFAULTS).filter(
      ([path]) => row[path] === undefined,
    );
    this._doc = { ...copy(Object.fromEntries(missing)), ...copy(row) };
  }

  get _id(): unknown {
    return this._doc._id;
  }

  toObject(): Row {
    return copy(this._doc);
  }
}

/** A query the adapter finishes with `.lean()` and runs with `.exec()`. */
class FakeCatalogProductQuery {
  private sortSpec: Array<[string, 1 | -1]> | undefined;
  private limitTo: number | undefined;
  private leanRead = false;

  constructor(
    private readonly store: FakeCatalogProductStore,
    private readonly filter: Row,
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
    if (this.store.broken) return Promise.reject(new Error(STORE_DOWN));
    try {
      const filter = withEqAsIn(this.filter) as Row;
      const found = this.store.rows.filter((row) =>
        mongoFilterMatches(row, filter),
      );
      const answer = (row: Row) =>
        this.leanRead ? copy(row) : new FakeCatalogProductDocument(row);
      if (!this.many) {
        return Promise.resolve(found[0] ? answer(found[0]) : null);
      }
      let rows = [...found];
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

class FakeCatalogProductModel {
  constructor(private readonly store: FakeCatalogProductStore) {}

  find(...args: unknown[]): FakeCatalogProductQuery {
    if (args.length !== 1) throw new Error('find takes a filter only here');
    return new FakeCatalogProductQuery(this.store, args[0] as Row, true);
  }

  findOne(...args: unknown[]): FakeCatalogProductQuery {
    if (args.length !== 1) throw new Error('findOne takes a filter only here');
    return new FakeCatalogProductQuery(this.store, args[0] as Row, false);
  }
}

export class FakeCatalogProductStore {
  rows: Row[] = [];
  readonly model: FakeCatalogProductModel;

  private constructor(readonly broken: boolean) {
    this.model = new FakeCatalogProductModel(this);
  }

  static working(): FakeCatalogProductStore {
    return new FakeCatalogProductStore(false);
  }

  /** A store that fails every call that would reach the database. */
  static broken(): FakeCatalogProductStore {
    return new FakeCatalogProductStore(true);
  }

  reset(): void {
    this.rows = [];
  }

  /** Stores rows exactly as given, in the order given. */
  insert(rows: readonly Row[]): void {
    for (const row of rows) this.rows.push(copy(row));
  }
}
