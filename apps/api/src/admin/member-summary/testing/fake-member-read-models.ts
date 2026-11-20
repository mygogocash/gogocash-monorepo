import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { CONVERSION_ORDER_NUMBER_KEYS_INDEX } from 'src/withdraw/schemas/conversion.schema';

/**
 * In-memory stand-ins for the models behind the admin member reads of #6402
 * Part 6 (`admin/member-summary`, `admin/lookup`, `admin/withdrawal-detail`),
 * for the ports' contracts on a store CI can run. The real MongoDB specs skip
 * in CI.
 *
 * Each model answers exactly the calls the adapters send: `find` then
 * `select`, `sort`, `limit`, `maxTimeMS`, `hint`, `lean` and `exec`;
 * `findOne` then `select`, `lean` and `exec`; `aggregate` then `option` and
 * `exec`. Any other method is missing, so an adapter that adds one fails
 * instead of being ignored. Every call is kept in `calls`, in the order it was
 * built, with its chain in the order it was called.
 *
 * - `find` and `findOne` cast their filter as the Mongoose schema does, for the
 *   paths a model declares (`casts`): a 24-hex text on an ObjectId path
 *   becomes an ObjectId, and a text of digits on a Number path a number. A
 *   value that does not cast fails the read when it runs, as a CastError does.
 *   Every other value is compared as MongoDB compares it (`mongoFilterMatches`:
 *   an ObjectId matches only an equal ObjectId, a null matches a missing field)
 *   and nothing else is cast.
 * - `aggregate` is never cast, as Mongoose sends a pipeline as written. It reads
 *   `$match` and `$group` only, with the expressions `'$field'`, a literal and
 *   `$ifNull`, and the accumulators `$sum`, `$min`, `$max`, `$first` and
 *   `$last`, with MongoDB's meaning (`$sum` adds numbers and skips anything
 *   else). Groups come out in the order they were first met.
 * - A projection is a space-separated list or `{ field: 1 }` entries, dotted
 *   fields included; `_id` comes too. A dotted field keeps its parent object,
 *   emptied of the fields not asked for, as MongoDB does.
 * - A sort is one field, either way. A missing or null value sorts lowest, as
 *   in MongoDB.
 * - A hint must name an index the collection has, or the read fails as
 *   MongoDB's planner does.
 * - A read that is not lean answers documents, not plain rows.
 * - `failWith` makes every read fail with that value when it runs;
 *   `throwAtBuild` makes the model method throw as it is called.
 */
type Row = Record<string, unknown>;
type Sort = Record<string, 1 | -1>;
type Cast = (value: unknown) => unknown;

export type FakeReadCall = {
  model: string;
  method: 'find' | 'findOne' | 'aggregate';
  /** The query or pipeline method calls after the model call, in order. */
  chain: string[];
  filter?: Row;
  pipeline?: Row[];
  options?: Row;
  select?: unknown;
  sort?: Sort;
  limit?: number;
  maxTimeMS?: number;
  hint?: unknown;
  lean?: boolean;
};

/** What a read that is not lean answers: a document, not a plain row. */
class FakeReadDocument {
  constructor(fields: Row) {
    Object.assign(this, fields);
  }
}

const HEX_ID = /^[0-9a-f]{24}$/i;

/** Mongoose's ObjectId cast: an ObjectId stays, a 24-hex text becomes one. */
const castObjectId: Cast = (value) => {
  if (value instanceof Types.ObjectId) return value;
  if (typeof value === 'string' && HEX_ID.test(value)) {
    return new Types.ObjectId(value);
  }
  throw Object.assign(
    new Error(`Cast to ObjectId failed for ${String(value)}`),
    {
      name: 'CastError',
    },
  );
};

/** Mongoose's Number cast: a number stays, a text of a number becomes one. */
const castNumber: Cast = (value) => {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  throw Object.assign(new Error(`Cast to Number failed for ${String(value)}`), {
    name: 'CastError',
  });
};

/** A deep copy of plain data; ObjectIds and dates are kept as such. */
function copy<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Types.ObjectId) return value;
  if (Array.isArray(value)) return value.map(copy) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Row).map(([key, inner]) => [key, copy(inner)]),
    ) as T;
  }
  return value;
}

function isPlainObject(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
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

function castValue(value: unknown, cast: Cast): unknown {
  return value === null || value === undefined ? value : cast(value);
}

function castCondition(condition: unknown, cast: Cast): unknown {
  if (!isOperatorObject(condition)) return castValue(condition, cast);
  return Object.fromEntries(
    Object.entries(condition).map(([operator, operand]) => {
      if (operator === '$in' || operator === '$nin') {
        return [
          operator,
          (operand as unknown[]).map((each) => castValue(each, cast)),
        ];
      }
      if (operator === '$exists') return [operator, operand];
      return [operator, castValue(operand, cast)];
    }),
  );
}

/** The filter as Mongoose sends it: each declared path cast, `$and`/`$or` too. */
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

function fieldsOf(projection: unknown): string[] {
  if (typeof projection === 'string') {
    return projection.split(/\s+/).filter(Boolean);
  }
  if (
    isPlainObject(projection) &&
    Object.values(projection).every((value) => value === 1)
  ) {
    return Object.keys(projection);
  }
  throw new Error(`the fake reads no projection like ${String(projection)}`);
}

/** An inclusion projection, as MongoDB answers it, `_id` first. */
function project(doc: Row, fields: readonly string[]): Row {
  const out: Row = {};
  if (doc._id !== undefined) out._id = doc._id;
  for (const field of fields) {
    const [head, tail, ...rest] = field.split('.');
    if (rest.length > 0) throw new Error(`the fake reads no path ${field}`);
    const value = doc[head];
    if (value === undefined) continue;
    if (tail === undefined) {
      out[head] = value;
      continue;
    }
    if (!isPlainObject(value)) continue;
    const parent = (out[head] ?? {}) as Row;
    if (value[tail] !== undefined) parent[tail] = value[tail];
    out[head] = parent;
  }
  return out;
}

function sortValue(value: unknown): number | string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.getTime();
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'number' || typeof value === 'string') return value;
  throw new Error(`the fake sorts no value like ${String(value)}`);
}

function sorted(rows: Row[], sort: Sort | undefined): Row[] {
  if (!sort) return rows;
  const entries = Object.entries(sort);
  if (entries.length !== 1) {
    throw new Error(`the fake sorts one field, not ${JSON.stringify(sort)}`);
  }
  const [field, direction] = entries[0];
  // Stable: rows that tie keep the order they were stored in.
  return [...rows].sort((a, b) => {
    const left = sortValue(a[field]);
    const right = sortValue(b[field]);
    if (left === right) return 0;
    if (left === null) return -direction;
    if (right === null) return direction;
    return left < right ? -direction : direction;
  });
}

// ---- the aggregation stages ---------------------------------------------------

function valueAt(doc: Row, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (value, key) => (isPlainObject(value) ? value[key] : undefined),
      doc,
    );
}

function evaluate(doc: Row, expression: unknown): unknown {
  if (typeof expression === 'string' && expression.startsWith('$')) {
    return valueAt(doc, expression.slice(1));
  }
  if (isOperatorObject(expression)) {
    const [[operator, operand]] = Object.entries(expression);
    if (operator === '$ifNull' && Array.isArray(operand)) {
      for (const each of operand) {
        const value = evaluate(doc, each);
        if (value !== null && value !== undefined) return value;
      }
      return null;
    }
    throw new Error(`the fake evaluates no expression ${operator}`);
  }
  if (isPlainObject(expression)) {
    throw new Error('the fake evaluates no object expression');
  }
  return expression;
}

/** The key one group is filed under: a missing value groups as null. */
function groupKey(value: unknown): string {
  if (value === undefined || value === null) return 'null';
  if (value instanceof Types.ObjectId) return `oid:${value.toHexString()}`;
  if (value instanceof Date) return `date:${value.getTime()}`;
  return `${typeof value}:${String(value)}`;
}

function accumulate(operator: string, values: unknown[]): unknown {
  switch (operator) {
    case '$sum':
      return values.reduce<number>(
        (sum, value) => (typeof value === 'number' ? sum + value : sum),
        0,
      );
    case '$min':
    case '$max': {
      const present = values.filter(
        (value) => value !== null && value !== undefined,
      );
      if (present.length === 0) return null;
      return present.reduce((best, value) =>
        (operator === '$min' ? value! < best! : value! > best!) ? value : best,
      );
    }
    case '$first':
      return values.length > 0 ? (values[0] ?? null) : null;
    case '$last':
      return values.length > 0 ? (values[values.length - 1] ?? null) : null;
    default:
      throw new Error(`the fake accumulates no ${operator}`);
  }
}

function group(rows: Row[], spec: Row): Row[] {
  const { _id: idExpression, ...fields } = spec;
  const groups = new Map<string, { id: unknown; rows: Row[] }>();
  for (const row of rows) {
    const value = evaluate(row, idExpression);
    const id = value === undefined ? null : value;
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
    if (name === '$match') {
      rows = rows.filter((row) => mongoFilterMatches(row, spec as Row));
    } else if (name === '$group') {
      rows = group(rows, spec as Row);
    } else {
      throw new Error(`the fake runs no stage ${name}`);
    }
  }
  return rows;
}

const PLANNER_ERROR = () =>
  Object.assign(
    new Error(
      'error processing query: planner returned error :: caused by :: hint provided does not correspond to an existing index',
    ),
    { name: 'MongoServerError', code: 2 },
  );

export class FakeReadModel {
  docs: Row[] = [];
  /** When set, every read fails with it when it runs. */
  failWith: unknown = undefined;
  /** When set, the model method throws it as it is called. */
  throwAtBuild: unknown = undefined;

  constructor(
    readonly name: string,
    private readonly casts: Record<string, Cast>,
    private readonly indexes: readonly string[],
    readonly calls: FakeReadCall[],
  ) {}

  private readRows(call: FakeReadCall): Row[] {
    if (this.failWith !== undefined) throw this.failWith;
    if (call.hint !== undefined && !this.indexes.includes(String(call.hint))) {
      throw PLANNER_ERROR();
    }
    const filter = castFilter(call.filter ?? {}, this.casts);
    const fields = call.select === undefined ? null : fieldsOf(call.select);
    const rows = sorted(
      this.docs.filter((doc) => mongoFilterMatches(doc, filter)),
      call.sort,
    ).slice(0, call.limit ?? undefined);
    return rows.map((doc) => {
      const row = copy(fields ? project(doc, fields) : doc);
      return call.lean ? row : (new FakeReadDocument(row) as unknown as Row);
    });
  }

  find(filter: Row) {
    if (this.throwAtBuild !== undefined) throw this.throwAtBuild;
    const call: FakeReadCall = {
      model: this.name,
      method: 'find',
      chain: [],
      filter,
      lean: false,
    };
    this.calls.push(call);
    const step = <T>(name: string, apply: () => void, then: T): T => {
      call.chain.push(name);
      apply();
      return then;
    };
    const query = {
      select: (projection: unknown) =>
        step('select', () => (call.select = projection), query),
      sort: (sort: Sort) => step('sort', () => (call.sort = sort), query),
      limit: (limit: number) =>
        step('limit', () => (call.limit = limit), query),
      maxTimeMS: (ms: number) =>
        step('maxTimeMS', () => (call.maxTimeMS = ms), query),
      hint: (hint: unknown) => step('hint', () => (call.hint = hint), query),
      lean: () => step('lean', () => (call.lean = true), query),
      exec: async (): Promise<Row[]> => {
        call.chain.push('exec');
        return this.readRows(call);
      },
    };
    return query;
  }

  findOne(filter: Row) {
    if (this.throwAtBuild !== undefined) throw this.throwAtBuild;
    const call: FakeReadCall = {
      model: this.name,
      method: 'findOne',
      chain: [],
      filter,
      lean: false,
    };
    this.calls.push(call);
    const query = {
      select: (projection: unknown) => {
        call.chain.push('select');
        call.select = projection;
        return query;
      },
      lean: () => {
        call.chain.push('lean');
        call.lean = true;
        return query;
      },
      exec: async (): Promise<Row | null> => {
        call.chain.push('exec');
        return this.readRows({ ...call, limit: 1 })[0] ?? null;
      },
    };
    return query;
  }

  aggregate(pipeline: Row[]) {
    if (this.throwAtBuild !== undefined) throw this.throwAtBuild;
    const call: FakeReadCall = {
      model: this.name,
      method: 'aggregate',
      chain: [],
      pipeline,
    };
    this.calls.push(call);
    const query = {
      option: (options: Row) => {
        call.chain.push('option');
        call.options = { ...(call.options ?? {}), ...options };
        return query;
      },
      exec: async (): Promise<Row[]> => {
        call.chain.push('exec');
        if (this.failWith !== undefined) throw this.failWith;
        return copy(runPipeline(this.docs, pipeline));
      },
    };
    return query;
  }
}

export type FakeMemberReadModels = {
  conversions: FakeReadModel;
  withdraws: FakeReadModel;
  claims: FakeReadModel;
  /** Every read of every model, in the order it was built. */
  calls: FakeReadCall[];
};

/**
 * Three empty models sharing one call log, with the casts their schemas make
 * on the paths the reads filter: `_id` is an ObjectId and `conversion_id` a
 * Number. `user_id` and `parent_withdraw_id` are declared with
 * `type: Types.ObjectId`, which Mongoose reads as a Mixed path: it casts
 * nothing there, so neither does the fake, and a text id matches only text.
 */
export function fakeMemberReadModels(): FakeMemberReadModels {
  const calls: FakeReadCall[] = [];
  const ids = { _id: castObjectId };
  return {
    conversions: new FakeReadModel(
      'Conversion',
      { ...ids, conversion_id: castNumber },
      ['_id_', CONVERSION_ORDER_NUMBER_KEYS_INDEX],
      calls,
    ),
    withdraws: new FakeReadModel('Withdraw', ids, ['_id_'], calls),
    claims: new FakeReadModel('MissionOrder', ids, ['_id_'], calls),
    calls,
  };
}
