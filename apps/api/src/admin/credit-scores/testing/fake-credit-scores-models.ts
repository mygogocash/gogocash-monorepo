import { Types } from 'mongoose';

/**
 * #6402 Part 23a test support: the collections the credit-score port touches
 * (`users`, `creditscoreconfigs`, `creditscoreaudits`, `conversions` and,
 * since Part 23b, `memberships`), held in memory behind just enough of a
 * Mongoose model for `MongoCreditScoresAdapter` to run its real queries and
 * writes on them.
 *
 * Values compare as MongoDB compares them: an ObjectId equals only an
 * ObjectId, text only text, a Date only a Date. The one cast is Mongoose's
 * own: a 24-hex text sent for a path the schema declares a store id (`_id`,
 * and each model's `idPaths`) becomes that store id, in a filter and in a new
 * row, but never inside a pipeline, which Mongoose does not cast. The
 * evaluator is strict: an operator, option or stage the port does not build
 * throws, so a wrong query fails the test that runs it. A read that never
 * called `lean()` answers documents (not plain rows), and a query runs once,
 * as a Mongoose query does.
 *
 * Part 23b's writes do what Mongoose and MongoDB do for these schemas: a
 * write stamps `updatedAt` (and a new row `createdAt` and `__v: 0`), an
 * update writes the first row that matches in the order stored, an upsert
 * that matches nothing stores the schema's defaults beside the sent fields,
 * and a new audit row takes its defaults and leaves out an empty object.
 *
 * Used only by the specs in this folder; nothing in the API imports it.
 */

export type Doc = Record<string, unknown>;

/**
 * A stored row read without `lean()`: not a plain object, and, as in a
 * Mongoose document, its fields are not its own properties.
 */
class FakeDocument {
  constructor(private readonly _doc: Doc) {}

  toObject(): Doc {
    return structuredCopy(this._doc);
  }
}

/** What the fake knows of a model's schema: what Mongoose adds or casts. */
type FakeSchema = {
  /** Paths besides `_id` that the schema declares a store id. */
  idPaths?: readonly string[];
  /** `timestamps: true`: `updatedAt` on every write, `createdAt` on a new row. */
  timestamps?: boolean;
  /** The schema's defaults, in its order, for the paths a new row lacks. */
  defaults?: () => Doc;
};

const HEX_ID = /^[0-9a-f]{24}$/i;

/** Mongoose's cast of a value sent for a store-id path. */
function castId(value: unknown): unknown {
  if (typeof value === 'string' && HEX_ID.test(value)) {
    return new Types.ObjectId(value);
  }
  if (Array.isArray(value)) return value.map(castId);
  return value;
}

/** A filter with its store-id paths cast, as Mongoose sends it. */
function castFilter(filter: Doc, idPaths: readonly string[]): Doc {
  return Object.fromEntries(
    Object.entries(filter).map(([key, cond]) => {
      if (!idPaths.includes(key)) return [key, cond];
      if (
        cond !== null &&
        typeof cond === 'object' &&
        !Array.isArray(cond) &&
        !isObjectId(cond) &&
        !(cond instanceof Date)
      ) {
        return [
          key,
          Object.fromEntries(
            Object.entries(cond as Doc).map(([op, arg]) => [
              op,
              op === '$exists' ? arg : castId(arg),
            ]),
          ),
        ];
      }
      return [key, castId(cond)];
    }),
  );
}

/** Mongoose's `minimize`: an empty object is not stored. */
function minimized(doc: Doc): Doc {
  return Object.fromEntries(
    Object.entries(doc).filter(
      ([, value]) =>
        !(
          value !== null &&
          typeof value === 'object' &&
          Object.getPrototypeOf(value) === Object.prototype &&
          Object.keys(value).length === 0
        ),
    ),
  );
}

const isObjectId = (value: unknown): value is Types.ObjectId =>
  (value as { _bsontype?: unknown } | null)?._bsontype === 'ObjectId';

function same(a: unknown, b: unknown): boolean {
  if (isObjectId(a) || isObjectId(b)) {
    return isObjectId(a) && isObjectId(b) && a.equals(b);
  }
  if (a instanceof Date || b instanceof Date) {
    return (
      a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
    );
  }
  return a === b;
}

function valueAt(doc: Doc, path: string): unknown {
  let current: unknown = doc;
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    if (!Object.prototype.hasOwnProperty.call(current, part)) return undefined;
    current = (current as Doc)[part];
  }
  return current;
}

/** MongoDB's order of types: null and missing, numbers, text, objects, ids, booleans, dates. */
function typeRank(value: unknown): number {
  if (value === undefined || value === null) return 1;
  if (typeof value === 'number') return 2;
  if (typeof value === 'string') return 3;
  if (isObjectId(value)) return 7;
  if (typeof value === 'boolean') return 8;
  if (value instanceof Date) return 9;
  if (typeof value === 'object') return 4;
  throw new Error(`the fake does not order ${typeof value}`);
}

function compareValues(a: unknown, b: unknown): number {
  const rank = typeRank(a) - typeRank(b);
  if (rank !== 0) return rank;
  if (a === undefined || a === null) return 0;
  if (typeof a === 'number') return a - (b as number);
  if (typeof a === 'string') return a < (b as string) ? -1 : a > b ? 1 : 0;
  if (isObjectId(a)) {
    const x = a.toHexString();
    const y = (b as Types.ObjectId).toHexString();
    return x < y ? -1 : x > y ? 1 : 0;
  }
  if (typeof a === 'boolean') return Number(a) - Number(b);
  if (a instanceof Date) return a.getTime() - (b as Date).getTime();
  throw new Error('the fake does not order objects');
}

/** Same type, then ordered: what `$gte`, `$lte` and `$lt` compare. */
function comparable(value: unknown, bound: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeRank(value) !== typeRank(bound)) return null;
  return compareValues(value, bound);
}

function matchesCondition(value: unknown, cond: unknown): boolean {
  if (
    cond !== null &&
    typeof cond === 'object' &&
    !isObjectId(cond) &&
    !(cond instanceof Date) &&
    !Array.isArray(cond)
  ) {
    const ops = cond as Doc;
    if (!Object.keys(ops).every((key) => key.startsWith('$'))) {
      throw new Error(`the fake does not match an embedded document`);
    }
    return Object.entries(ops).every(([op, arg]) => {
      switch (op) {
        case '$eq':
          return arg === null ? value == null : same(value, arg);
        case '$in':
          if (!Array.isArray(arg)) throw new Error('$in takes a list');
          return arg.some((item) =>
            item === null ? value == null : same(value, item),
          );
        case '$gte': {
          const order = comparable(value, arg);
          return order !== null && order >= 0;
        }
        case '$gt': {
          const order = comparable(value, arg);
          return order !== null && order > 0;
        }
        case '$exists':
          if (typeof arg !== 'boolean')
            throw new Error('$exists takes a boolean');
          return (value !== undefined) === arg;
        case '$lte': {
          const order = comparable(value, arg);
          return order !== null && order <= 0;
        }
        case '$lt': {
          const order = comparable(value, arg);
          return order !== null && order < 0;
        }
        case '$regex': {
          const flags = ops.$options;
          if (flags !== undefined && flags !== 'i') {
            throw new Error(`the fake does not read $options ${String(flags)}`);
          }
          if (typeof value !== 'string') return false;
          return new RegExp(String(arg), flags === 'i' ? 'i' : '').test(value);
        }
        case '$options':
          if (!('$regex' in ops)) throw new Error('$options without $regex');
          return true;
        default:
          throw new Error(`the fake does not read ${op}`);
      }
    });
  }
  // A plain value: equality, and null also matches a missing field.
  return cond === null ? value == null : same(value, cond);
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '$or') {
      if (!Array.isArray(cond) || cond.length === 0) {
        throw new Error('$or takes a non-empty list');
      }
      return cond.some((branch) => matches(doc, branch as Doc));
    }
    if (key.startsWith('$')) throw new Error(`the fake does not read ${key}`);
    return matchesCondition(valueAt(doc, key), cond);
  });
}

type Projection = { include: string[]; withId: boolean } | null;

function projectionOf(arg: unknown): Projection {
  if (typeof arg === 'string') {
    const fields = arg.split(/\s+/).filter(Boolean);
    if (fields.some((field) => field.startsWith('-'))) {
      throw new Error('the fake does not read an exclusion');
    }
    return { include: fields.filter((f) => f !== '_id'), withId: true };
  }
  if (arg && typeof arg === 'object') {
    const entries = Object.entries(arg as Doc);
    const include = entries
      .filter(([key, flag]) => key !== '_id' && flag === 1)
      .map(([key]) => key);
    if (entries.some(([key, flag]) => key !== '_id' && flag !== 1)) {
      throw new Error('the fake reads an inclusion projection only');
    }
    const id = (arg as Doc)._id;
    if (id !== undefined && id !== 0 && id !== 1) {
      throw new Error('the fake reads _id as 0 or 1');
    }
    return { include, withId: id !== 0 };
  }
  throw new Error('the fake reads a projection as text or an object');
}

function project(doc: Doc, projection: Projection): Doc {
  if (!projection) return structuredCopy(doc);
  const out: Doc = {};
  if (projection.withId && '_id' in doc) out._id = doc._id;
  for (const field of Object.keys(doc)) {
    if (projection.include.includes(field)) out[field] = copyValue(doc[field]);
  }
  return out;
}

function copyValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copyValue);
  if (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    return structuredCopy(value as Doc);
  }
  return value;
}

function structuredCopy(doc: Doc): Doc {
  return Object.fromEntries(
    Object.entries(doc).map(([key, value]) => [key, copyValue(value)]),
  );
}

function sortRows(rows: Doc[], sort: Doc | undefined): Doc[] {
  if (!sort) return rows;
  const keys = Object.entries(sort);
  for (const [, direction] of keys) {
    if (direction !== 1 && direction !== -1) {
      throw new Error('the fake sorts by 1 or -1');
    }
  }
  return [...rows].sort((a, b) => {
    for (const [key, direction] of keys) {
      const order = compareValues(valueAt(a, key), valueAt(b, key));
      if (order !== 0) return order * (direction as number);
    }
    return 0;
  });
}

/** One collection: its rows, and a failure every read and write meets when set. */
class FakeCollection {
  docs: Doc[] = [];
  failWith: Error | null = null;
}

type ReadKind = 'many' | 'one' | 'count';

/** Just enough of a Mongoose query: built step by step, run once. */
class FakeQuery {
  private projection: Projection = null;
  private sortBy: Doc | undefined;
  private skipCount = 0;
  private limitCount: number | undefined;
  private isLean = false;
  private ran = false;

  constructor(
    private readonly collection: FakeCollection,
    private readonly filter: Doc,
    private readonly kind: ReadKind,
  ) {}

  select(arg: unknown): this {
    this.projection = projectionOf(arg);
    return this;
  }

  sort(arg: Doc): this {
    this.sortBy = arg;
    return this;
  }

  skip(count: number): this {
    if (!Number.isInteger(count) || count < 0) {
      throw new Error('skip takes a whole number');
    }
    this.skipCount = count;
    return this;
  }

  limit(count: number): this {
    if (!Number.isInteger(count) || count < 0) {
      throw new Error('limit takes a whole number');
    }
    this.limitCount = count;
    return this;
  }

  maxTimeMS(ms: number): this {
    if (!Number.isInteger(ms) || ms <= 0) {
      throw new Error('maxTimeMS takes a positive whole number');
    }
    return this;
  }

  lean(): this {
    this.isLean = true;
    return this;
  }

  exec(): Promise<unknown> {
    if (this.ran) {
      return Promise.reject(new Error('Query was already executed'));
    }
    this.ran = true;
    if (this.collection.failWith)
      return Promise.reject(this.collection.failWith);
    try {
      return Promise.resolve(this.answer());
    } catch (error) {
      return Promise.reject(error);
    }
  }

  then<A, B>(
    resolve?: (value: unknown) => A | PromiseLike<A>,
    reject?: (reason: unknown) => B | PromiseLike<B>,
  ): Promise<A | B> {
    return this.exec().then(resolve, reject);
  }

  private answer(): unknown {
    const found = this.collection.docs.filter((doc) =>
      matches(doc, this.filter),
    );
    if (this.kind === 'count') return found.length;
    const sorted = sortRows(found, this.sortBy);
    const windowed = sorted.slice(
      this.skipCount,
      this.limitCount === undefined || this.limitCount === 0
        ? undefined
        : this.skipCount + this.limitCount,
    );
    const rows = windowed.map((doc) => {
      const row = project(doc, this.projection);
      return this.isLean ? row : new FakeDocument(row);
    });
    if (this.kind === 'one') return rows[0] ?? null;
    return rows;
  }
}

/** One `$group` accumulator: `$sum` of a number or of a field. */
function accumulate(rows: Doc[], spec: unknown): number {
  const ops = Object.entries(spec as Doc);
  if (ops.length !== 1 || ops[0][0] !== '$sum') {
    throw new Error('the fake groups with $sum alone');
  }
  const arg = ops[0][1];
  if (typeof arg === 'number') return rows.length * arg;
  if (typeof arg === 'string' && arg.startsWith('$')) {
    return rows.reduce((total, row) => {
      const value = valueAt(row, arg.slice(1));
      return typeof value === 'number' ? total + value : total;
    }, 0);
  }
  throw new Error('the fake sums a number or a field');
}

function runPipeline(collection: FakeCollection, pipeline: unknown[]): Doc[] {
  let rows = [...collection.docs];
  for (const stage of pipeline) {
    const [name, ...extra] = Object.keys(stage as Doc);
    if (extra.length > 0) throw new Error('a stage has one operator');
    const arg = (stage as Doc)[name];
    if (name === '$match') {
      rows = rows.filter((doc) => matches(doc, arg as Doc));
    } else if (name === '$group') {
      const { _id: key, ...fields } = arg as Doc;
      if (key !== null && !(typeof key === 'string' && key.startsWith('$'))) {
        throw new Error('the fake groups by null or by one field');
      }
      const field = typeof key === 'string' ? key.slice(1) : null;
      const groups = new Map<unknown, { key: unknown; rows: Doc[] }>();
      for (const row of rows) {
        const value = field === null ? null : (valueAt(row, field) ?? null);
        const found = [...groups.values()].find((group) =>
          same(group.key, value),
        );
        if (found) found.rows.push(row);
        else groups.set(groups.size, { key: value, rows: [row] });
      }
      rows = [...groups.values()].map((group) => ({
        _id: group.key,
        ...Object.fromEntries(
          Object.entries(fields).map(([field, spec]) => [
            field,
            accumulate(group.rows, spec),
          ]),
        ),
      }));
    } else {
      throw new Error(`the fake does not run ${name}`);
    }
  }
  return rows;
}

/** A write Mongoose builds and runs once, on `exec()` or when awaited. */
class FakeWrite {
  private ran = false;

  constructor(
    private readonly collection: FakeCollection,
    private readonly write: () => unknown,
  ) {}

  lean(): this {
    return this;
  }

  exec(): Promise<unknown> {
    if (this.ran) {
      return Promise.reject(new Error('Query was already executed'));
    }
    this.ran = true;
    if (this.collection.failWith) {
      return Promise.reject(this.collection.failWith);
    }
    try {
      return Promise.resolve(this.write());
    } catch (error) {
      return Promise.reject(error);
    }
  }

  then<A, B>(
    resolve?: (value: unknown) => A | PromiseLike<A>,
    reject?: (reason: unknown) => B | PromiseLike<B>,
  ): Promise<A | B> {
    return this.exec().then(resolve, reject);
  }
}

/** The `$set` (and optional `$setOnInsert`) of an update. */
function updateOperators(update: Doc): { set: Doc; setOnInsert: Doc } {
  const operators = Object.keys(update);
  if (operators.length === 0) throw new Error('an update sets something');
  if (operators.every((key) => !key.startsWith('$'))) {
    // Mongoose sends an update with no operator as a `$set` of it.
    return { set: update, setOnInsert: {} };
  }
  const allowed = new Set(['$set', '$setOnInsert']);
  if (!operators.every((key) => allowed.has(key))) {
    throw new Error(
      `the fake updates with $set/$setOnInsert alone, not ${operators.join(', ')}`,
    );
  }
  return {
    set: (update.$set as Doc | undefined) ?? {},
    setOnInsert: (update.$setOnInsert as Doc | undefined) ?? {},
  };
}

function setOf(update: Doc): Doc {
  return updateOperators(update).set;
}

/** Just enough of a Mongoose model over one collection. */
class FakeModel {
  private readonly idPaths: readonly string[];

  constructor(
    readonly collection: FakeCollection,
    private readonly schema: FakeSchema = {},
  ) {
    this.idPaths = ['_id', ...(schema.idPaths ?? [])];
  }

  private cast(filter: Doc): Doc {
    return castFilter(filter, this.idPaths);
  }

  find(filter: Doc = {}): FakeQuery {
    return new FakeQuery(this.collection, this.cast(filter), 'many');
  }

  findOne(filter: Doc = {}): FakeQuery {
    return new FakeQuery(this.collection, this.cast(filter), 'one');
  }

  /** Mongoose casts the `_id` it is given, as the schema declares it. */
  findById(id: unknown): FakeQuery {
    return new FakeQuery(this.collection, this.cast({ _id: id }), 'one');
  }

  countDocuments(filter: Doc = {}): FakeQuery {
    return new FakeQuery(this.collection, this.cast(filter), 'count');
  }

  /** The stamps a write adds to the fields it sets. */
  private stamped(fields: Doc, now: Date): Doc {
    return this.schema.timestamps ? { ...fields, updatedAt: now } : fields;
  }

  /** `updateOne(filter, update)`: the first matching row, in the order stored. */
  updateOne(filter: Doc, update: Doc, ...options: unknown[]): FakeWrite {
    if (options.length > 0) throw new Error('the fake updates with no options');
    const cast = this.cast(filter);
    return new FakeWrite(this.collection, () => {
      const index = this.collection.docs.findIndex((doc) => matches(doc, cast));
      if (index < 0) {
        return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
      }
      const set = this.stamped(setOf(update), new Date());
      this.collection.docs[index] = {
        ...this.collection.docs[index],
        ...structuredCopy(set),
      };
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
    });
  }

  /**
   * `findOneAndUpdate(filter, update, { returnDocument, upsert })`: the first
   * matching row, or with `upsert` a new row of the schema's defaults and the
   * sent fields when none matches.
   */
  findOneAndUpdate(filter: Doc, update: Doc, options: Doc = {}): FakeWrite {
    const known = ['returnDocument', 'upsert'];
    for (const key of Object.keys(options)) {
      if (!known.includes(key))
        throw new Error(`the fake does not read ${key}`);
    }
    const returnDocument = options.returnDocument ?? 'before';
    if (returnDocument !== 'before' && returnDocument !== 'after') {
      throw new Error('returnDocument is before or after');
    }
    const cast = this.cast(filter);
    let isLean = false;
    const write = new FakeWrite(this.collection, () => {
      const now = new Date();
      const { set: rawSet, setOnInsert: explicitOnInsert } =
        updateOperators(update);
      const set = this.stamped(rawSet, now);
      const index = this.collection.docs.findIndex((doc) => matches(doc, cast));
      let before: Doc | null = null;
      let after: Doc | null = null;
      if (index >= 0) {
        before = structuredCopy(this.collection.docs[index]);
        after = { ...before, ...structuredCopy(set) };
        this.collection.docs[index] = after;
      } else if (options.upsert === true) {
        const defaults = this.schema.defaults?.() ?? {};
        const mergedDefaults = {
          ...defaults,
          ...structuredCopy(explicitOnInsert),
        };
        const onInsert = Object.fromEntries(
          Object.entries(mergedDefaults).filter(([key]) => !(key in set)),
        );
        after = {
          _id: new Types.ObjectId(),
          ...(this.schema.timestamps ? { createdAt: now } : {}),
          __v: 0,
          ...onInsert,
          ...structuredCopy(set),
        };
        this.collection.docs.push(after);
      }
      const answer = returnDocument === 'after' ? after : before;
      if (!answer) return null;
      const row = structuredCopy(answer);
      return isLean ? row : new FakeDocument(row);
    });
    write.lean = () => {
      isLean = true;
      return write;
    };
    return write;
  }

  /** `Model.create(doc)` of one row: a new id, the schema's defaults, the stamps. */
  create(doc: Doc, ...options: unknown[]): Promise<FakeDocument> {
    if (options.length > 0 || Array.isArray(doc)) {
      throw new Error('the fake creates one row with no options');
    }
    if (this.collection.failWith) {
      return Promise.reject(this.collection.failWith);
    }
    const now = new Date();
    const given = Object.fromEntries(
      Object.entries(doc).map(([key, value]) => [
        key,
        this.idPaths.includes(key) ? castId(value) : copyValue(value),
      ]),
    );
    const defaults = this.schema.defaults?.() ?? {};
    const row = minimized({
      ...Object.fromEntries(
        Object.entries(defaults).filter(([key]) => !(key in given)),
      ),
      ...given,
      _id: new Types.ObjectId(),
      ...(this.schema.timestamps ? { createdAt: now, updatedAt: now } : {}),
      __v: 0,
    });
    this.collection.docs.push(row);
    return Promise.resolve(new FakeDocument(structuredCopy(row)));
  }

  aggregate(pipeline: unknown[], options?: Doc): { exec(): Promise<Doc[]> } {
    if (options !== undefined) {
      const keys = Object.keys(options);
      if (keys.some((key) => key !== 'maxTimeMS')) {
        throw new Error('the fake reads maxTimeMS alone');
      }
    }
    let ran = false;
    return {
      exec: () => {
        if (ran) return Promise.reject(new Error('Aggregate already ran'));
        ran = true;
        if (this.collection.failWith) {
          return Promise.reject(this.collection.failWith);
        }
        try {
          return Promise.resolve(runPipeline(this.collection, pipeline));
        } catch (error) {
          return Promise.reject(error);
        }
      },
    };
  }
}

export type CreditScoresModels = {
  users: FakeModel;
  configs: FakeModel;
  audits: FakeModel;
  conversions: FakeModel;
  memberships: FakeModel;
};

/** The five collections, empty, each with what its schema adds and casts. */
export function creditScoresModels(): CreditScoresModels {
  return {
    users: new FakeModel(new FakeCollection(), { timestamps: true }),
    configs: new FakeModel(new FakeCollection(), {
      timestamps: true,
      // `CreditScoreConfigSchema`: no bands, every weight 0.25, 1000.
      defaults: () => ({
        tiers: [],
        weights: {
          conversion_count: 0.25,
          total_spend: 0.25,
          referral_count: 0.25,
          account_age_days: 0.25,
        },
        max_score: 1000,
      }),
    }),
    audits: new FakeModel(new FakeCollection(), {
      idPaths: ['user_id'],
      timestamps: true,
      // `CreditScoreAuditSchema`'s defaults.
      defaults: () => ({
        admin_id: null,
        admin_label: null,
        admin_role: null,
        score_breakdown: {},
      }),
    }),
    // `ConversionSchema` declares `user_id` with `type: Types.ObjectId`,
    // which compiles to Mixed: Mongoose casts nothing there.
    conversions: new FakeModel(new FakeCollection(), { timestamps: true }),
    memberships: new FakeModel(new FakeCollection(), {
      idPaths: ['user_id', 'tier_id'],
      timestamps: true,
    }),
  };
}
