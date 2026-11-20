import { Types } from 'mongoose';

/**
 * #6402 Part 23a test support: the four collections the credit-score reads
 * touch (`users`, `creditscoreconfigs`, `creditscoreaudits`, `conversions`),
 * held in memory behind just enough of a Mongoose model for
 * `MongoCreditScoresAdapter` to run its real queries on them.
 *
 * Values compare as MongoDB compares them and nothing is cast: an ObjectId
 * equals only an ObjectId, text only text, a Date only a Date. The one cast is
 * Mongoose's own: `findById` turns a 24-hex text into the ObjectId the schema
 * declares for `_id`. The evaluator is strict: an operator, option or stage
 * the reads do not build throws, so a wrong query fails the test that runs it.
 * A read that never called `lean()` answers documents (not plain rows), and a
 * query runs once, as a Mongoose query does.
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
    return { ...this._doc };
  }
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

/** One collection: its rows, and a failure every read meets when set. */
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

/** Just enough of a Mongoose model over one collection. */
class FakeModel {
  constructor(readonly collection: FakeCollection) {}

  find(filter: Doc = {}): FakeQuery {
    return new FakeQuery(this.collection, filter, 'many');
  }

  findOne(filter: Doc = {}): FakeQuery {
    return new FakeQuery(this.collection, filter, 'one');
  }

  /** Mongoose casts the `_id` it is given, as the schema declares it. */
  findById(id: unknown): FakeQuery {
    const cast =
      typeof id === 'string' && /^[0-9a-f]{24}$/i.test(id)
        ? new Types.ObjectId(id)
        : id;
    return new FakeQuery(this.collection, { _id: cast }, 'one');
  }

  countDocuments(filter: Doc = {}): FakeQuery {
    return new FakeQuery(this.collection, filter, 'count');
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
};

/** The four collections, empty. */
export function creditScoresModels(): CreditScoresModels {
  return {
    users: new FakeModel(new FakeCollection()),
    configs: new FakeModel(new FakeCollection()),
    audits: new FakeModel(new FakeCollection()),
    conversions: new FakeModel(new FakeCollection()),
  };
}
