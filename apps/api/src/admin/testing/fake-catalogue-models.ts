import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * In-memory stand-ins for the Offer, Brand and FeeRate models behind the
 * four ports of #6402 Part 41 (`admin/brand-match`, `admin/find-campaign`,
 * `admin/affiliate-catalog`, `admin/commission-management`), so the REAL
 * MongoDB adapters run their contracts in CI, where the real-MongoDB specs
 * skip.
 *
 * Each model answers exactly the calls the adapters send, and nothing else:
 * `find` then `select`, `sort`, `limit`, `lean`, and `exec` or `await`;
 * `findOne` then `select`, `lean`, and `exec` or `await`; `findById`, which
 * is `findOne({ _id })` as in Mongoose; `updateOne` with `$set`, awaited;
 * `aggregate` with a `$group`, awaited. Every call is kept in `calls`, in the
 * order it was built, with its chain in the order it was called.
 *
 * - A filter is cast as the Mongoose schema casts it, for the paths a model
 *   declares (`casts`): a 24-hex text on an ObjectId path becomes an
 *   ObjectId, a text of digits on a Number path a number. A value that does
 *   not cast fails the call when it runs, as a CastError does. Every other
 *   value is compared as MongoDB compares it (`mongoFilterMatches`), plus
 *   `$type: 'object'` (an embedded document) and a text `$regex`, which is
 *   read with Unicode classes (`\p{L}`), as MongoDB's PCRE reads it.
 * - A projection is a space-separated list; `_id` comes too.
 * - A sort is one or more fields, either way, in BSON order: a missing or
 *   null value lowest, then numbers, text, ObjectIds, booleans and dates.
 *   Text is compared by UTF-16 unit, which is MongoDB's binary order for
 *   every character the contracts use.
 * - A read that is not lean answers documents, not plain rows.
 * - `updateOne` sets the `$set` keys on the first matching row and, for a
 *   model with timestamps, `updatedAt`, as Mongoose adds it.
 * - `aggregate` runs `$group` only, with field paths, literals, `$cond`,
 *   `$or`, `$and`, `$eq` and `$ne` (a missing field equals nothing, not even
 *   null, as in MongoDB), and the accumulators `$sum`, `$min`, `$max`,
 *   `$first` and `$last`. Groups come out in the order they were first met.
 * - `failWith` makes every call of a model reject with that value when it
 *   runs; `throwAtBuild` makes the model method throw as it is called.
 * - A read handed a second argument, or `updateOne` a third (an options
 *   object, a projection, an upsert), throws as it is called: no adapter
 *   sends one, and the recordings drop options (#6850 review L2).
 */
type Row = Record<string, unknown>;
type Cast = (value: unknown) => unknown;

export type FakeCatalogueCall = {
  model: string;
  method: 'find' | 'findOne' | 'findById' | 'updateOne' | 'aggregate';
  /** The query method calls after the model call, in order. */
  chain: string[];
  filter?: Row;
  update?: Row;
  pipeline?: Row[];
  select?: unknown;
  sort?: Record<string, 1 | -1>;
  limit?: number;
  lean?: boolean;
};

/** What a read that is not lean answers: a document, not a plain row. */
class FakeCatalogueDocument {
  constructor(fields: Row) {
    Object.assign(this, fields);
  }
}

const HEX_ID = /^[0-9a-f]{24}$/i;

const castError = (to: string, value: unknown) =>
  Object.assign(new Error(`Cast to ${to} failed for value ${String(value)}`), {
    name: 'CastError',
  });

/** Mongoose's ObjectId cast: an ObjectId stays, a 24-hex text becomes one. */
const castObjectId: Cast = (value) => {
  if (value instanceof Types.ObjectId) return value;
  if (typeof value === 'string' && HEX_ID.test(value)) {
    return new Types.ObjectId(value);
  }
  throw castError('ObjectId', value);
};

/** Mongoose's Number cast: a number stays, a text of a number becomes one. */
const castNumber: Cast = (value) => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  throw castError('Number', value);
};

function isPlainObject(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !(value instanceof RegExp) &&
    !(value instanceof Types.ObjectId)
  );
}

function isOperatorObject(value: unknown): value is Row {
  return (
    isPlainObject(value) &&
    Object.keys(value).length > 0 &&
    Object.keys(value).every((key) => key.startsWith('$'))
  );
}

/** A deep copy of stored data; ObjectIds and dates stay what they are. */
function copy<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Types.ObjectId) return value;
  if (Array.isArray(value)) return value.map(copy) as T;
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, copy(inner)]),
    ) as T;
  }
  return value;
}

const UNCAST_OPERATORS = new Set(['$type', '$regex', '$options', '$exists']);

function castValue(value: unknown, cast: Cast): unknown {
  return value === null || value === undefined ? value : cast(value);
}

function castCondition(condition: unknown, cast: Cast): unknown {
  if (!isOperatorObject(condition)) return castValue(condition, cast);
  return Object.fromEntries(
    Object.entries(condition).map(([operator, operand]) => {
      if (UNCAST_OPERATORS.has(operator)) return [operator, operand];
      if (operator === '$in' || operator === '$nin') {
        return [
          operator,
          (operand as unknown[]).map((each) => castValue(each, cast)),
        ];
      }
      return [operator, castValue(operand, cast)];
    }),
  );
}

/** The filter as Mongoose sends it: each declared path cast, `$or` too. */
function castFilter(filter: Row, casts: Record<string, Cast>): Row {
  return Object.fromEntries(
    Object.entries(filter).map(([key, condition]) => {
      if (key === '$and' || key === '$or' || key === '$nor') {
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

/** One field condition the fake reads itself, else null. */
function ownCondition(condition: unknown): 'object-type' | 'text-regex' | null {
  if (!isOperatorObject(condition)) return null;
  if (condition.$type === 'object') {
    if (Object.keys(condition).length !== 1) {
      throw new Error('the fake reads $type: object alone');
    }
    return 'object-type';
  }
  if (typeof condition.$regex === 'string') return 'text-regex';
  return null;
}

function filterMatches(doc: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Row[]).some((branch) => filterMatches(doc, branch));
    }
    if (key === '$and') {
      return (condition as Row[]).every((branch) => filterMatches(doc, branch));
    }
    const own = ownCondition(condition);
    if (own === 'object-type') return isPlainObject(doc[key]);
    if (own === 'text-regex') {
      const { $regex, $options, ...rest } = condition as Row;
      const pattern = new RegExp(String($regex), `${String($options ?? '')}u`);
      const value = doc[key];
      return (
        typeof value === 'string' &&
        pattern.test(value) &&
        mongoFilterMatches(doc, Object.keys(rest).length ? { [key]: rest } : {})
      );
    }
    return mongoFilterMatches(doc, { [key]: condition });
  });
}

function fieldsOf(projection: unknown): string[] {
  if (typeof projection === 'string') {
    return projection.split(/\s+/).filter(Boolean);
  }
  throw new Error(`the fake reads no projection like ${String(projection)}`);
}

/** An inclusion projection, as MongoDB answers it, `_id` first. */
function project(doc: Row, fields: readonly string[]): Row {
  const out: Row = {};
  if (doc._id !== undefined) out._id = doc._id;
  for (const field of fields) {
    if (field.includes('.')) throw new Error(`the fake reads no path ${field}`);
    if (doc[field] !== undefined) out[field] = doc[field];
  }
  return out;
}

/** BSON's order of types, for a sort and for `$min` and `$max`. */
function typeRank(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number') return 1;
  if (typeof value === 'string') return 2;
  if (isPlainObject(value)) return 3;
  if (value instanceof Types.ObjectId) return 7;
  if (typeof value === 'boolean') return 8;
  if (value instanceof Date) return 9;
  throw new Error(`the fake orders no value like ${String(value)}`);
}

function compareValues(left: unknown, right: unknown): number {
  const rank = typeRank(left) - typeRank(right);
  if (rank !== 0) return rank;
  if (left === undefined || left === null) return 0;
  const a =
    left instanceof Date
      ? left.getTime()
      : left instanceof Types.ObjectId
        ? left.toHexString()
        : left;
  const b =
    right instanceof Date
      ? (right as Date).getTime()
      : right instanceof Types.ObjectId
        ? right.toHexString()
        : right;
  if (isPlainObject(a)) throw new Error('the fake orders no documents');
  if (a === b) return 0;
  return (a as number | string | boolean) < (b as number | string | boolean)
    ? -1
    : 1;
}

function sorted(rows: Row[], sort: Record<string, 1 | -1> | undefined): Row[] {
  if (!sort) return rows;
  const keys = Object.entries(sort);
  // Stable: rows that tie on every key keep the order they were stored in.
  return [...rows].sort((a, b) => {
    for (const [field, direction] of keys) {
      if (Array.isArray(a[field]) || Array.isArray(b[field])) {
        throw new Error(`the fake sorts no list field ${field}`);
      }
      const order = compareValues(a[field], b[field]);
      if (order !== 0) return order * direction;
    }
    return 0;
  });
}

// ---- the aggregation ---------------------------------------------------------

/** A missing value, kept apart from null as MongoDB keeps it. */
const MISSING = Symbol('missing');

function evaluate(doc: Row, expression: unknown): unknown {
  if (typeof expression === 'string' && expression.startsWith('$')) {
    const value = expression
      .slice(1)
      .split('.')
      .reduce<unknown>(
        (inner, key) => (isPlainObject(inner) ? inner[key] : undefined),
        doc,
      );
    return value === undefined ? MISSING : value;
  }
  if (isOperatorObject(expression)) {
    const [[operator, operand], ...extra] = Object.entries(expression);
    if (extra.length > 0) throw new Error('the fake reads one operator');
    const args = operand as unknown[];
    switch (operator) {
      case '$cond':
        return truthy(evaluate(doc, args[0]))
          ? evaluate(doc, args[1])
          : evaluate(doc, args[2]);
      case '$or':
        return args.some((each) => truthy(evaluate(doc, each)));
      case '$and':
        return args.every((each) => truthy(evaluate(doc, each)));
      case '$eq':
        return sameValue(evaluate(doc, args[0]), evaluate(doc, args[1]));
      case '$ne':
        return !sameValue(evaluate(doc, args[0]), evaluate(doc, args[1]));
      case '$ifNull': {
        const value = evaluate(doc, args[0]);
        return value === MISSING || value === null
          ? evaluate(doc, args[1])
          : value;
      }
      default:
        throw new Error(`the fake evaluates no expression ${operator}`);
    }
  }
  if (isPlainObject(expression)) {
    throw new Error('the fake evaluates no object expression');
  }
  return expression;
}

function truthy(value: unknown): boolean {
  return !(
    value === MISSING ||
    value === null ||
    value === undefined ||
    value === false ||
    value === 0
  );
}

/** MongoDB's `$eq` on two values: a missing value equals only a missing one. */
function sameValue(left: unknown, right: unknown): boolean {
  if (left === MISSING || right === MISSING) return left === right;
  if (left === null || right === null) return left === right;
  return compareValues(left, right) === 0;
}

function groupKey(value: unknown): string {
  if (value === MISSING || value === null || value === undefined) return 'null';
  if (value instanceof Types.ObjectId) return `oid:${value.toHexString()}`;
  if (value instanceof Date) return `date:${value.getTime()}`;
  return `${typeof value}:${String(value)}`;
}

function accumulate(operator: string, values: unknown[]): unknown {
  const present = values.filter(
    (value) => value !== MISSING && value !== null && value !== undefined,
  );
  switch (operator) {
    case '$sum':
      return values.reduce<number>(
        (sum, value) => (typeof value === 'number' ? sum + value : sum),
        0,
      );
    case '$min':
    case '$max':
      if (present.length === 0) return null;
      return present.reduce((best, value) =>
        (
          operator === '$min'
            ? compareValues(value, best) < 0
            : compareValues(value, best) > 0
        )
          ? value
          : best,
      );
    case '$first':
    case '$last': {
      const value =
        operator === '$first' ? values[0] : values[values.length - 1];
      return value === MISSING || value === undefined ? null : value;
    }
    default:
      throw new Error(`the fake accumulates no ${operator}`);
  }
}

function group(rows: Row[], spec: Row): Row[] {
  const { _id: idExpression, ...fields } = spec;
  const groups = new Map<string, { id: unknown; rows: Row[] }>();
  for (const row of rows) {
    const value = evaluate(row, idExpression);
    const id = value === MISSING ? null : value;
    const key = groupKey(id);
    const found = groups.get(key) ?? { id, rows: [] };
    found.rows.push(row);
    groups.set(key, found);
  }
  return [...groups.values()].map(({ id, rows: members }) => {
    const out: Row = { _id: id };
    for (const [name, accumulator] of Object.entries(fields)) {
      if (!isOperatorObject(accumulator)) {
        throw new Error(`the fake reads no accumulator for ${name}`);
      }
      const [[operator, expression]] = Object.entries(accumulator);
      out[name] = accumulate(
        operator,
        members.map((member) => evaluate(member, expression)),
      );
    }
    return out;
  });
}

function runPipeline(docs: Row[], pipeline: Row[]): Row[] {
  let rows = docs;
  for (const stage of pipeline) {
    const [[name, spec], ...extra] = Object.entries(stage);
    if (extra.length > 0) throw new Error('the fake reads one key per stage');
    if (name !== '$group') throw new Error(`the fake runs no stage ${name}`);
    rows = group(rows, spec as Row);
  }
  return rows;
}

// ---- the models -----------------------------------------------------------

/**
 * #6850 review L2: no adapter on these models passes a read a second argument
 * or `updateOne` a third (a projection, `null, { maxTimeMS }`, `{ upsert }`
 * or a `collation`), and the recordings drop such options, so the fake
 * refuses one as it is called rather than dropping it unseen.
 */
function refuseMore(method: string, more: readonly unknown[]): void {
  if (more.length > 0) {
    throw new Error(
      `the fake's ${method} takes no further argument; it was given ${JSON.stringify(more)}`,
    );
  }
}

export class FakeCatalogueModel {
  docs: Row[] = [];
  /** When set, every call fails with it when it runs. */
  failWith: unknown = undefined;
  /** When set, the model method throws it as it is called. */
  throwAtBuild: unknown = undefined;

  constructor(
    readonly name: string,
    private readonly casts: Record<string, Cast>,
    private readonly timestamps: boolean,
    readonly calls: FakeCatalogueCall[],
  ) {}

  private matching(filter: Row): Row[] {
    const cast = castFilter(filter, this.casts);
    return this.docs.filter((doc) => filterMatches(doc, cast));
  }

  private read(call: FakeCatalogueCall): Row[] {
    if (this.failWith !== undefined) throw this.failWith;
    const fields = call.select === undefined ? null : fieldsOf(call.select);
    const rows = sorted(this.matching(call.filter ?? {}), call.sort).slice(
      0,
      call.limit ?? undefined,
    );
    return rows.map((doc) => {
      const row = copy(fields ? project(doc, fields) : doc);
      return call.lean
        ? row
        : (new FakeCatalogueDocument(row) as unknown as Row);
    });
  }

  private build(call: FakeCatalogueCall): void {
    if (this.throwAtBuild !== undefined) throw this.throwAtBuild;
    this.calls.push(call);
  }

  private query<T>(call: FakeCatalogueCall, answer: () => T) {
    const step = <Q>(name: string, apply: () => void, then: Q): Q => {
      call.chain.push(name);
      apply();
      return then;
    };
    const run = async (): Promise<T> => answer();
    const query = {
      select: (projection: unknown) =>
        step('select', () => (call.select = projection), query),
      sort: (sort: Record<string, 1 | -1>) =>
        step('sort', () => (call.sort = sort), query),
      limit: (limit: number) =>
        step('limit', () => (call.limit = limit), query),
      lean: () => step('lean', () => (call.lean = true), query),
      exec: () => {
        call.chain.push('exec');
        return run();
      },
      then: <A, B>(
        resolve?: (value: T) => A | PromiseLike<A>,
        reject?: (reason: unknown) => B | PromiseLike<B>,
      ) => {
        call.chain.push('then');
        return run().then(resolve, reject);
      },
    };
    return query;
  }

  find(filter: Row, ...more: unknown[]) {
    refuseMore('find', more);
    const call: FakeCatalogueCall = {
      model: this.name,
      method: 'find',
      chain: [],
      filter,
      lean: false,
    };
    this.build(call);
    return this.query(call, () => this.read(call));
  }

  findOne(filter?: Row, ...more: unknown[]) {
    refuseMore('findOne', more);
    const call: FakeCatalogueCall = {
      model: this.name,
      method: 'findOne',
      chain: [],
      filter: filter ?? {},
      lean: false,
    };
    this.build(call);
    return this.query(call, () => this.read({ ...call, limit: 1 })[0] ?? null);
  }

  findById(id: unknown, ...more: unknown[]) {
    refuseMore('findById', more);
    const call: FakeCatalogueCall = {
      model: this.name,
      method: 'findById',
      chain: [],
      filter: { _id: id },
      lean: false,
    };
    this.build(call);
    return this.query(call, () => this.read({ ...call, limit: 1 })[0] ?? null);
  }

  updateOne(filter: Row, update: Row, ...more: unknown[]) {
    refuseMore('updateOne', more);
    const call: FakeCatalogueCall = {
      model: this.name,
      method: 'updateOne',
      chain: [],
      filter,
      update,
    };
    this.build(call);
    return this.query(call, () => {
      if (this.failWith !== undefined) throw this.failWith;
      const keys = Object.keys(update);
      if (keys.length !== 1 || keys[0] !== '$set') {
        throw new Error(`the fake updates with $set only, not ${keys}`);
      }
      const target = this.matching(filter)[0];
      if (!target) {
        return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
      }
      Object.assign(target, copy(update.$set as Row));
      if (this.timestamps) target.updatedAt = new Date();
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
    });
  }

  aggregate(pipeline: Row[], ...more: unknown[]) {
    refuseMore('aggregate', more);
    const call: FakeCatalogueCall = {
      model: this.name,
      method: 'aggregate',
      chain: [],
      pipeline,
    };
    this.build(call);
    return this.query(call, () => {
      if (this.failWith !== undefined) throw this.failWith;
      return copy(runPipeline(this.docs, pipeline));
    });
  }
}

export type FakeCatalogueModels = {
  offers: FakeCatalogueModel;
  brands: FakeCatalogueModel;
  feeRates: FakeCatalogueModel;
  /** Every call of every model, in the order it was built. */
  calls: FakeCatalogueCall[];
};

/**
 * Three empty models sharing one call log, with the casts their schemas make
 * on the paths the calls filter: `_id` and the programme's `brand_id` are
 * ObjectIds, `offer_id` a Number. Offer and FeeRate keep timestamps.
 */
export function fakeCatalogueModels(): FakeCatalogueModels {
  const calls: FakeCatalogueCall[] = [];
  return {
    offers: new FakeCatalogueModel(
      'Offer',
      { _id: castObjectId, brand_id: castObjectId, offer_id: castNumber },
      true,
      calls,
    ),
    brands: new FakeCatalogueModel('Brand', { _id: castObjectId }, true, calls),
    feeRates: new FakeCatalogueModel(
      'FeeRate',
      { _id: castObjectId },
      true,
      calls,
    ),
    calls,
  };
}
