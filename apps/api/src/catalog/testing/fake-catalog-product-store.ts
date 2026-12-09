import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * An in-memory stand-in for the CatalogProduct model that
 * `MongoCatalogProductsAdapter` holds, for the port's contract on a store CI
 * can run (#6464 Parts K2 and K3). The real MongoDB spec skips in CI.
 *
 * It answers exactly the calls the adapter sends, the way Mongoose 9 answers
 * them, and nothing else:
 * - `create(row)` and `create([row], { session })`: the schema applied (the
 *   trimmed, lower-cased and upper-cased paths, the defaults, no path the
 *   schema lacks), the answer's keys in the order Mongoose builds them (the
 *   schema's paths, then `_id`, a `variants` the fields do not name, the
 *   timestamps and `__v`), and the stored
 *   row with `_id` first, as MongoDB stores it. A slug already stored, or
 *   written in an open session, is refused with MongoDB's duplicate error
 *   (11000). A second argument beside a single row fails the call, since
 *   Mongoose 9 would read it as a second row. A write with a session is
 *   stored only when the session commits (`inSession`).
 * - `findById(id)` and `findOneAndUpdate(filter, { $set }, { returnDocument:
 *   'after' })`, then `.lean()` and `.exec()`. The update sets the fields and
 *   moves `updatedAt`, as the schema's timestamps do, and runs no validator;
 *   any other update shape or option fails the call.
 * - `find(filter)`, then `.sort()`, `.limit()`, `.lean()` and `.exec()`, and
 *   `findOne(filter)`, then `.session()` (K4's slug check), `.lean()` and
 *   `.exec()`. A read with a session also sees that session's uncommitted
 *   rows; one without sees committed rows only. A query is run only by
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

/** The schema's paths, in the order the schema declares them. */
const SCHEMA_PATHS = [
  'title',
  'slug',
  'description',
  'brand_id',
  'offer_id',
  'shop_slug',
  'default_sku',
  'price_amount',
  'currency',
  'inventory_quantity',
  'reserved_quantity',
  'images',
  'variants',
  'tags',
  'status',
  'published_at',
  'scheduled_start_at',
  'scheduled_end_at',
  'seo_title',
  'seo_description',
  'created_by',
  'updated_by',
] as const;

/** The paths the schema trims, and the ones it lower- or upper-cases. */
const TRIMMED = new Set([
  'title',
  'slug',
  'description',
  'shop_slug',
  'default_sku',
  'seo_title',
  'seo_description',
  'created_by',
  'updated_by',
]);
const LOWER_CASED = new Set(['slug']);
const UPPER_CASED = new Set(['currency']);

/** MongoDB's refusal of a second product with a taken slug. */
function duplicateSlug(slug: unknown): Error {
  return Object.assign(
    new Error(
      `E11000 duplicate key error collection: catalog_products index: slug_1 dup key: { slug: ${JSON.stringify(slug)} }`,
    ),
    { code: 11000 },
  );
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

  constructor(row: Row, built = false) {
    if (built) {
      // A created document: already built in the create's own order.
      this._doc = copy(row);
      return;
    }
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
  private inSession: FakeCatalogProductSession | undefined;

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

  session(session: unknown): this {
    if (this.many || !(session instanceof FakeCatalogProductSession)) {
      throw new Error('session is a findOne call with a harness session here');
    }
    this.inSession = session;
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
      const visible = [...this.store.rows, ...(this.inSession?.pending ?? [])];
      const found = visible.filter((row) => mongoFilterMatches(row, filter));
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

/** A `findOneAndUpdate` the adapter finishes with `.lean()` and `.exec()`. */
class FakeCatalogProductUpdate {
  private leanRead = false;

  constructor(
    private readonly store: FakeCatalogProductStore,
    private readonly filter: Row,
    private readonly fields: Row,
  ) {}

  lean(): this {
    this.leanRead = true;
    return this;
  }

  exec(): Promise<unknown> {
    if (this.store.broken) return Promise.reject(new Error(STORE_DOWN));
    try {
      const filter = withEqAsIn(this.filter) as Row;
      const row = this.store.rows.find((stored) =>
        mongoFilterMatches(stored, filter),
      );
      if (!row) return Promise.resolve(null);
      for (const [path, value] of Object.entries(this.fields)) {
        if (value !== undefined) row[path] = copy(value);
      }
      // The schema's timestamps move updatedAt on every update.
      row.updatedAt = new Date();
      return Promise.resolve(
        this.leanRead ? copy(row) : new FakeCatalogProductDocument(row),
      );
    } catch (error) {
      return Promise.reject(error);
    }
  }
}

/** A session the harness opens; its writes are stored when it commits. */
export class FakeCatalogProductSession {
  readonly pending: Row[] = [];
  /**
   * The open transaction that `mongoTokenFor` reads off a session (K4: the
   * Brand check before a write joins it through the brand read port); it
   * ends with the session.
   */
  readonly transaction = { isActive: true };
}

class FakeCatalogProductModel {
  constructor(private readonly store: FakeCatalogProductStore) {}

  create(...args: unknown[]): Promise<unknown> {
    const many = Array.isArray(args[0]);
    if (!many && args.length !== 1) {
      throw new Error(
        'create(row, options) stores options as a second row in Mongoose 9',
      );
    }
    const options = args[1] as Row | undefined;
    if (
      options !== undefined &&
      (Object.keys(options).join() !== 'session' ||
        !(options.session instanceof FakeCatalogProductSession))
    ) {
      throw new Error('create takes a session option only here');
    }
    if (this.store.broken) return Promise.reject(new Error(STORE_DOWN));
    const session = options?.session as FakeCatalogProductSession | undefined;
    const given = (many ? args[0] : [args[0]]) as Row[];
    const created: FakeCatalogProductDocument[] = [];
    for (const row of given) {
      const built = this.store.build(row);
      const taken = [...this.store.rows, ...this.store.openSessionRows()].some(
        (stored) => stored.slug === built.slug,
      );
      if (taken) return Promise.reject(duplicateSlug(built.slug));
      // MongoDB stores _id first, whatever order the document was sent in.
      const stored = { _id: built._id, ...copy(built) };
      if (session) session.pending.push(stored);
      else this.store.rows.push(stored);
      created.push(new FakeCatalogProductDocument(built, true));
    }
    return Promise.resolve(many ? created : created[0]);
  }

  findById(...args: unknown[]): FakeCatalogProductQuery {
    if (args.length !== 1) throw new Error('findById takes an id only here');
    return new FakeCatalogProductQuery(this.store, { _id: args[0] }, false);
  }

  findOneAndUpdate(...args: unknown[]): FakeCatalogProductUpdate {
    const [filter, update, options] = args as [Row, Row, Row];
    if (args.length !== 3) {
      throw new Error('findOneAndUpdate takes a filter, an update and options');
    }
    if (Object.keys(update).join() !== '$set') {
      throw new Error('the adapter sends a $set update only here');
    }
    if (
      Object.keys(options).join() !== 'returnDocument' ||
      options.returnDocument !== 'after'
    ) {
      throw new Error(
        "findOneAndUpdate takes { returnDocument: 'after' } only",
      );
    }
    return new FakeCatalogProductUpdate(this.store, filter, update.$set as Row);
  }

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

  private readonly sessions = new Set<FakeCatalogProductSession>();

  reset(): void {
    this.rows = [];
    this.sessions.clear();
  }

  /**
   * Runs `work` with a session, then stores its writes when `outcome` is
   * commit and drops them when it is abort.
   */
  async inSession<T>(
    outcome: 'commit' | 'abort',
    work: (session: FakeCatalogProductSession) => Promise<T>,
  ): Promise<T> {
    const session = new FakeCatalogProductSession();
    this.sessions.add(session);
    try {
      const answer = await work(session);
      if (outcome === 'commit') this.rows.push(...session.pending);
      return answer;
    } finally {
      this.sessions.delete(session);
      session.transaction.isActive = false;
    }
  }

  /** The rows written in sessions that have not ended. */
  openSessionRows(): Row[] {
    return [...this.sessions].flatMap((session) => session.pending);
  }

  /** A new row as a Mongoose 9 create builds it from these fields. */
  build(given: Row): Row {
    const built: Row = {};
    for (const path of SCHEMA_PATHS) {
      let value = given[path];
      if (value === undefined) {
        // Mongoose fills a list of subdocuments the fields do not name at
        // all after the _id; one they name as undefined stays in place.
        if (path in DEFAULTS && (path !== 'variants' || path in given)) {
          built[path] = copy(DEFAULTS[path]);
        }
        continue;
      }
      if (typeof value === 'string') {
        if (TRIMMED.has(path)) value = value.trim();
        if (LOWER_CASED.has(path)) value = (value as string).toLowerCase();
        if (UPPER_CASED.has(path)) value = (value as string).toUpperCase();
      }
      built[path] = copy(value);
    }
    const now = new Date();
    built._id = given._id ?? new Types.ObjectId();
    if (!('variants' in given)) built.variants = copy(DEFAULTS.variants);
    built.createdAt = now;
    built.updatedAt = new Date(now.getTime());
    built.__v = 0;
    return built;
  }

  /** Every stored row, copied, in the order stored. */
  stored(): Row[] {
    return this.rows.map((row) => copy(row));
  }

  /** Stores rows exactly as given, in the order given. */
  insert(rows: readonly Row[]): void {
    for (const row of rows) this.rows.push(copy(row));
  }
}
