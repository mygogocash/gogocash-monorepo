import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * In-memory collections for the dashboard's money port (#6402 Part 11): the
 * REAL MongoDB adapter runs over them in CI, where the real-MongoDB specs
 * skip. Each model answers the reads the adapter builds and nothing else:
 *
 * - a `$match` reads its filter with `mongoFilterMatches` (values compared
 *   as MongoDB compares them), plus `$expr`, `$or` and `$and`;
 * - expressions are read as MongoDB reads them, for the operators these
 *   reads and the wallet's payout stages build: arithmetic takes numbers
 *   only (null and missing give null, text throws, as MongoDB refuses it),
 *   comparisons follow MongoDB's order across types, `$cond`, `$and` and
 *   `$or` treat false, null, missing and 0 as false, `$trim` takes text only,
 *   `$$name.field` reads a variable's field, `$dateToString` works at a fixed
 *   offset (UTC when none is given), a `$regexMatch` pattern ending in `$`
 *   also matches before a final newline (as PCRE reads it), and a document of
 *   expressions leaves out a key whose value is missing;
 * - a pipeline runs `$match`, `$project` (inclusions, `_id: 0`),
 *   `$addFields`, `$lookup` (by a local and a foreign field, or by `let`,
 *   each with its own pipeline), `$unwind`, `$group` (`$sum`, `$top`,
 *   `$addToSet`, `$min`, `$max`), `$sort`, `$limit` and `$facet`;
 * - `findOne(filter)` answers the first stored row the filter matches,
 *   through `.lean().exec()` only, and refuses a projection.
 *
 * Any other stage, accumulator, operator or value the fake cannot model
 * throws. Values are ordered as MongoDB orders them across types (missing
 * and null, numbers, text, documents, lists, ids, booleans, dates). Every call
 * is logged. `failWith` makes every read of a model reject (a store that is
 * down).
 */
type Row = Record<string, unknown>;
type Vars = Record<string, unknown>;

export type FakeMoneyModelCall = {
  method: string;
  args: unknown[];
  chain: string[];
};

function isId(value: unknown): value is Types.ObjectId {
  return value instanceof Types.ObjectId;
}

function isDocument(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !isId(value)
  );
}

function fieldOf(doc: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => {
    if (!isDocument(value)) return undefined;
    return value[key];
  }, doc);
}

function rank(value: unknown): number {
  if (value === undefined || value === null) return 1;
  if (typeof value === 'number') return 2;
  if (typeof value === 'string') return 3;
  if (Array.isArray(value)) return 5;
  if (isId(value)) return 7;
  if (typeof value === 'boolean') return 8;
  if (value instanceof Date) return 9;
  if (isDocument(value)) return 4;
  throw new Error(`the fake store orders no ${typeof value}`);
}

/** MongoDB's order for two values that are not documents or lists. */
function compareValues(left: unknown, right: unknown): number {
  const byRank = rank(left) - rank(right);
  if (byRank !== 0) return byRank;
  if (rank(left) === 1) return 0;
  if (rank(left) === 4 || rank(left) === 5) {
    throw new Error('the fake store orders no documents or lists');
  }
  const a = isId(left)
    ? left.toHexString()
    : left instanceof Date
      ? left.getTime()
      : (left as number | string | boolean);
  const b = isId(right)
    ? right.toHexString()
    : right instanceof Date
      ? right.getTime()
      : (right as number | string | boolean);
  return a === b ? 0 : a < b ? -1 : 1;
}

/** Equal as MongoDB's `$group` and `$addToSet` see it (key order counts). */
function sameValue(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, n) => sameValue(item, right[n]))
    );
  }
  if (isDocument(left) || isDocument(right)) {
    if (!isDocument(left) || !isDocument(right)) return false;
    const keys = Object.keys(left);
    return (
      keys.join('\u0000') === Object.keys(right).join('\u0000') &&
      keys.every((key) => sameValue(left[key], right[key]))
    );
  }
  // A missing and a null value group together.
  if (rank(left) === 1 && rank(right) === 1) return true;
  return rank(left) === rank(right) && compareValues(left, right) === 0;
}

function clone<T>(value: T): T {
  if (Array.isArray(value)) return value.map(clone) as T;
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (isDocument(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, clone(inner)]),
    ) as T;
  }
  return value;
}

function offsetMs(timezone: unknown): number {
  if (timezone === undefined) return 0;
  const match = /^([+-])(\d{2}):(\d{2})$/.exec(String(timezone));
  if (!match) throw new Error(`the fake store reads no timezone ${timezone}`);
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return (match[1] === '-' ? -minutes : minutes) * 60_000;
}

/** MongoDB's truthiness in an expression: false, null, missing and 0 are false. */
function truthy(value: unknown): boolean {
  return (
    value !== false && value !== null && value !== undefined && value !== 0
  );
}

/** A field path, read through documents only (a list on the way throws). */
function pathValue(start: unknown, path: string[]): unknown {
  let value = start;
  for (const key of path) {
    if (Array.isArray(value)) {
      throw new Error('the fake store reads no path through a list');
    }
    if (!isDocument(value)) return undefined;
    value = value[key];
  }
  return value;
}

/** `$type`: a whole number reads as an int, any other as a double. */
function bsonType(value: unknown): string {
  if (value === undefined) return 'missing';
  if (value === null) return 'null';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'boolean') return 'bool';
  if (typeof value === 'number') {
    return Number.isInteger(value) ? 'int' : 'double';
  }
  if (value instanceof Date) return 'date';
  if (Array.isArray(value)) return 'array';
  if (isId(value)) return 'objectId';
  return 'object';
}

/** Arithmetic operands: null or missing gives null; anything but a number throws. */
function numbers(values: unknown[], what: string): number[] | null {
  if (values.some((value) => value === null || value === undefined)) {
    return null;
  }
  if (values.some((value) => typeof value !== 'number')) {
    throw new Error(`the fake store does ${what} on numbers only`);
  }
  return values as number[];
}

/**
 * A `$regexMatch` pattern as MongoDB's PCRE reads its end: a `$` that ends the
 * pattern, unescaped, also matches before a final newline, where JavaScript's
 * `$` matches only at the very end. A multiline pattern is left as it is.
 */
function pcreEnd(regex: string, options: string): string {
  if (options.includes('m') || !regex.endsWith('$')) return regex;
  let slashes = 0;
  for (let at = regex.length - 2; at >= 0 && regex[at] === '\\'; at -= 1) {
    slashes += 1;
  }
  return slashes % 2 === 0 ? `${regex.slice(0, -1)}(?=\\n?$)` : regex;
}

function convert(spec: Row, doc: Row, vars: Vars): unknown {
  const input = expr(spec.input, doc, vars);
  if (input === null || input === undefined) {
    return expr(spec.onNull, doc, vars);
  }
  const failed = () => expr(spec.onError, doc, vars);
  switch (spec.to) {
    case 'double': {
      if (typeof input === 'number') return input;
      const number =
        typeof input === 'string' && input.trim() ? Number(input) : Number.NaN;
      return Number.isNaN(number) ? failed() : number;
    }
    case 'string':
      return typeof input === 'string' || typeof input === 'number'
        ? String(input)
        : failed();
    case 'date': {
      if (input instanceof Date) return input;
      if (typeof input !== 'string' && typeof input !== 'number') {
        return failed();
      }
      const parsed = new Date(input);
      return Number.isFinite(parsed.getTime()) ? parsed : failed();
    }
    default:
      throw new Error(`the fake store converts to no ${String(spec.to)}`);
  }
}

/** One aggregation expression over one row, as MongoDB reads it. */
function expr(e: unknown, doc: Row, vars: Vars): unknown {
  if (typeof e === 'string') {
    if (e.startsWith('$$')) {
      const [name, ...path] = e.slice(2).split('.');
      if (!(name in vars)) {
        throw new Error(`the fake store has no variable ${name}`);
      }
      return pathValue(vars[name], path);
    }
    return e.startsWith('$') ? pathValue(doc, e.slice(1).split('.')) : e;
  }
  if (Array.isArray(e)) return e.map((item) => expr(item, doc, vars));
  if (!isDocument(e)) return e;
  const keys = Object.keys(e);
  if (keys.length !== 1 || !keys[0].startsWith('$')) {
    if (keys.some((key) => key.startsWith('$'))) {
      throw new Error(`the fake store reads no expression ${keys.join(' ')}`);
    }
    const out: Row = {};
    for (const [key, value] of Object.entries(e)) {
      const result = expr(value, doc, vars);
      if (result !== undefined) out[key] = result;
    }
    return out;
  }
  const op = keys[0];
  const arg = e[op];
  const all = () => (arg as unknown[]).map((item) => expr(item, doc, vars));
  const one = () => expr(Array.isArray(arg) ? arg[0] : arg, doc, vars);
  switch (op) {
    case '$literal':
      return arg;
    case '$cond': {
      const [test, then, otherwise] = Array.isArray(arg)
        ? arg
        : [(arg as Row).if, (arg as Row).then, (arg as Row).else];
      return truthy(expr(test, doc, vars))
        ? expr(then, doc, vars)
        : expr(otherwise, doc, vars);
    }
    case '$and':
      return (arg as unknown[]).every((item) => truthy(expr(item, doc, vars)));
    case '$or':
      return (arg as unknown[]).some((item) => truthy(expr(item, doc, vars)));
    case '$eq':
    case '$ne': {
      const [left, right] = all();
      return sameValue(left, right) === (op === '$eq');
    }
    case '$gt':
    case '$gte':
    case '$lt':
    case '$lte': {
      const [left, right] = all();
      const order = compareValues(left, right);
      if (op === '$gt') return order > 0;
      if (op === '$gte') return order >= 0;
      return op === '$lt' ? order < 0 : order <= 0;
    }
    case '$in': {
      const [needle, list] = all();
      if (!Array.isArray(list)) throw new Error('$in needs a list');
      return list.some((item) => sameValue(item, needle));
    }
    case '$ifNull': {
      const items = arg as unknown[];
      for (const item of items.slice(0, -1)) {
        const value = expr(item, doc, vars);
        if (value !== null && value !== undefined) return value;
      }
      return expr(items[items.length - 1], doc, vars);
    }
    case '$add':
    case '$subtract':
    case '$multiply':
    case '$divide': {
      const values = numbers(all(), op.slice(1));
      if (values === null) return null;
      if (op === '$add') return values.reduce((sum, value) => sum + value, 0);
      if (op === '$multiply') {
        return values.reduce((product, value) => product * value, 1);
      }
      if (op === '$subtract') return values[0] - values[1];
      if (values[1] === 0) throw new Error('the fake store divides by no 0');
      return values[0] / values[1];
    }
    case '$round': {
      const [value, place = 0] = Array.isArray(arg) ? all() : [one()];
      const values = numbers([value], 'rounding');
      return values === null
        ? null
        : Number(values[0].toFixed(place as number));
    }
    case '$trunc': {
      const values = numbers([one()], 'truncation');
      return values === null ? null : Math.trunc(values[0]);
    }
    case '$toUpper':
    case '$toLower': {
      const value = one();
      if (isDocument(value) || Array.isArray(value)) {
        throw new Error(`the fake store cases no ${bsonType(value)}`);
      }
      const text = String(value ?? '');
      return op === '$toUpper' ? text.toUpperCase() : text.toLowerCase();
    }
    case '$trim': {
      const input = expr((arg as Row).input, doc, vars);
      if (input === null || input === undefined) return null;
      if (typeof input !== 'string') {
        throw new Error('the fake store trims text only');
      }
      return input.trim();
    }
    case '$let': {
      const spec = arg as { vars: Row; in: unknown };
      const bound: Vars = { ...vars };
      for (const [name, value] of Object.entries(spec.vars)) {
        bound[name] = expr(value, doc, vars);
      }
      return expr(spec.in, doc, bound);
    }
    case '$type':
      return bsonType(one());
    case '$isNumber':
      return typeof one() === 'number';
    case '$regexMatch': {
      const spec = arg as Row;
      const input = expr(spec.input, doc, vars);
      if (input === null || input === undefined) return false;
      if (typeof input !== 'string') {
        throw new Error('$regexMatch needs text');
      }
      const options = String(spec.options ?? '');
      return new RegExp(pcreEnd(String(spec.regex), options), options).test(
        input,
      );
    }
    case '$convert':
      return convert(arg as Row, doc, vars);
    case '$map': {
      const spec = arg as { input: unknown; as: string; in: unknown };
      const input = expr(spec.input, doc, vars);
      if (input === null || input === undefined) return null;
      if (!Array.isArray(input)) throw new Error('$map needs a list');
      return input.map((item) =>
        expr(spec.in, doc, { ...vars, [spec.as]: item }),
      );
    }
    case '$sum': {
      const value = Array.isArray(arg) ? all() : expr(arg, doc, vars);
      const values = Array.isArray(value) ? value : [value];
      return values.reduce<number>(
        (sum, item) => (typeof item === 'number' ? sum + item : sum),
        0,
      );
    }
    case '$dateToString': {
      const spec = arg as Row;
      if (spec.format !== '%Y-%m-%d') {
        throw new Error(`the fake store formats no ${String(spec.format)}`);
      }
      const date = expr(spec.date, doc, vars);
      if (date === null || date === undefined) return null;
      if (!(date instanceof Date)) {
        throw new Error('$dateToString needs a date');
      }
      return new Date(date.getTime() + offsetMs(spec.timezone))
        .toISOString()
        .slice(0, 10);
    }
    default:
      throw new Error(`the fake store reads no operator ${op}`);
  }
}

function matches(doc: Row, query: Row, vars: Vars): boolean {
  return Object.entries(query).every(([key, condition]) => {
    if (key === '$expr') return truthy(expr(condition, doc, vars));
    if (key === '$or') {
      return (condition as Row[]).some((branch) => matches(doc, branch, vars));
    }
    if (key === '$and') {
      return (condition as Row[]).every((branch) => matches(doc, branch, vars));
    }
    return mongoFilterMatches(doc, { [key]: condition });
  });
}

function project(doc: Row, spec: Row): Row {
  const out: Row = {};
  const keepId = spec._id !== 0;
  for (const [field, value] of Object.entries(spec)) {
    if (field.includes('.'))
      throw new Error('the fake store projects no paths');
    if (field === '_id') continue;
    if (value !== 1 && value !== true) {
      throw new Error(`the fake store projects ${field} by inclusion only`);
    }
  }
  for (const [field, value] of Object.entries(doc)) {
    if (field === '_id' ? keepId : spec[field] === 1 || spec[field] === true) {
      out[field] = value;
    }
  }
  return out;
}

function unwind(doc: Row, spec: unknown): Row[] {
  const { path, preserveNullAndEmptyArrays } = (
    typeof spec === 'string' ? { path: spec } : spec
  ) as { path: string; preserveNullAndEmptyArrays?: boolean };
  const field = path.slice(1);
  if (field.includes('.')) throw new Error('the fake store unwinds no paths');
  const value = doc[field];
  if (value === null || value === undefined) {
    return preserveNullAndEmptyArrays ? [doc] : [];
  }
  if (!Array.isArray(value)) return [doc];
  if (value.length === 0) {
    if (!preserveNullAndEmptyArrays) return [];
    const rest = { ...doc };
    delete rest[field];
    return [rest];
  }
  return value.map((item) => ({ ...doc, [field]: item }));
}

function sortRows(rows: Row[], spec: Row): Row[] {
  const keys = Object.entries(spec);
  for (const [, direction] of keys) {
    if (direction !== 1 && direction !== -1) {
      throw new Error('the fake store sorts by 1 or -1 only');
    }
  }
  return [...rows].sort((a, b) => {
    for (const [path, direction] of keys) {
      const order = compareValues(fieldOf(a, path), fieldOf(b, path));
      if (order !== 0) return order * (direction as number);
    }
    return 0;
  });
}

function accumulate(spec: unknown, docs: Row[]): unknown {
  if (!isDocument(spec) || Object.keys(spec).length !== 1) {
    throw new Error('the fake store reads one accumulator per field');
  }
  const [op, arg] = Object.entries(spec)[0];
  switch (op) {
    case '$sum':
      return docs.reduce<number>((sum, doc) => {
        const value = expr(arg, doc, {});
        return typeof value === 'number' ? sum + value : sum;
      }, 0);
    case '$top': {
      const { sortBy, output } = arg as { sortBy: Row; output: unknown };
      return expr(output, sortRows(docs, sortBy)[0], {});
    }
    case '$addToSet': {
      const set: unknown[] = [];
      for (const doc of docs) {
        const value = expr(arg, doc, {});
        if (value === undefined) continue;
        if (!set.some((item) => sameValue(item, value))) set.push(value);
      }
      return set;
    }
    case '$min':
    case '$max': {
      let best: unknown = null;
      for (const doc of docs) {
        const value = expr(arg, doc, {});
        if (value === null || value === undefined) continue;
        if (best === null) best = value;
        else {
          const order = compareValues(value, best);
          if (op === '$min' ? order < 0 : order > 0) best = value;
        }
      }
      return best;
    }
    default:
      throw new Error(`the fake store reads no accumulator ${op}`);
  }
}

function group(rows: Row[], spec: Row): Row[] {
  const groups: Array<{ id: unknown; docs: Row[] }> = [];
  for (const doc of rows) {
    const id = expr(spec._id, doc, {});
    const found = groups.find((entry) => sameValue(entry.id, id));
    if (found) found.docs.push(doc);
    else groups.push({ id, docs: [doc] });
  }
  return groups.map(({ id, docs }) => {
    const out: Row = { _id: id === undefined ? null : id };
    for (const [field, accumulator] of Object.entries(spec)) {
      if (field !== '_id') out[field] = accumulate(accumulator, docs);
    }
    return out;
  });
}

type Collections = () => Record<string, Row[]>;

function lookup(doc: Row, spec: Row, vars: Vars, collections: Collections) {
  const foreign = collections()[String(spec.from)];
  if (!foreign) throw new Error(`the fake store has no ${String(spec.from)}`);
  let candidates = foreign;
  if (spec.localField !== undefined) {
    const local = fieldOf(doc, String(spec.localField));
    candidates = foreign.filter((row) =>
      sameValue(fieldOf(row, String(spec.foreignField)), local),
    );
  }
  const bound: Vars = { ...vars };
  for (const [name, value] of Object.entries((spec.let ?? {}) as Row)) {
    bound[name] = expr(value, doc, vars);
  }
  const joined = runPipeline(
    candidates.map(clone),
    (spec.pipeline ?? []) as Row[],
    bound,
    collections,
  );
  return { ...doc, [String(spec.as)]: joined };
}

function runPipeline(
  input: Row[],
  pipeline: Row[],
  vars: Vars,
  collections: Collections,
): Row[] {
  let rows = input;
  for (const stage of pipeline) {
    const [name, spec] = Object.entries(stage)[0];
    if (Object.keys(stage).length !== 1) {
      throw new Error('the fake store reads one stage per object');
    }
    switch (name) {
      case '$match':
        rows = rows.filter((doc) => matches(doc, spec as Row, vars));
        break;
      case '$project':
        rows = rows.map((doc) => project(doc, spec as Row));
        break;
      case '$addFields':
        rows = rows.map((doc) => {
          const next: Row = { ...doc };
          for (const [field, value] of Object.entries(spec as Row)) {
            const result = expr(value, doc, vars);
            if (result === undefined) delete next[field];
            else next[field] = result;
          }
          return next;
        });
        break;
      case '$lookup':
        rows = rows.map((doc) => lookup(doc, spec as Row, vars, collections));
        break;
      case '$unwind':
        rows = rows.flatMap((doc) => unwind(doc, spec));
        break;
      case '$group':
        rows = group(rows, spec as Row);
        break;
      case '$sort':
        rows = sortRows(rows, spec as Row);
        break;
      case '$limit':
        rows = rows.slice(0, spec as number);
        break;
      case '$facet':
        rows = [
          Object.fromEntries(
            Object.entries(spec as Record<string, Row[]>).map(
              ([key, inner]) => [
                key,
                runPipeline(rows, inner, vars, collections),
              ],
            ),
          ),
        ];
        break;
      default:
        throw new Error(`the fake store reads no stage ${name}`);
    }
  }
  return rows;
}

export class FakeDashboardMoneyModel {
  docs: Row[] = [];
  calls: FakeMoneyModelCall[] = [];
  failWith?: unknown;

  constructor(private readonly collections: Collections = () => ({})) {}

  aggregate(...args: unknown[]): Promise<Row[]> {
    this.calls.push({ method: 'aggregate', args, chain: [] });
    if (this.failWith !== undefined) return Promise.reject(this.failWith);
    // MongoDB's `$$NOW`: the wallet's stages read it for an undated order.
    const rows = runPipeline(
      this.docs.map(clone),
      args[0] as Row[],
      { NOW: new Date() },
      this.collections,
    );
    return Promise.resolve(rows);
  }

  findOne(...args: unknown[]) {
    const call: FakeMoneyModelCall = { method: 'findOne', args, chain: [] };
    this.calls.push(call);
    const [filter = {}, ...rest] = args;
    if (rest.length > 0 || !isDocument(filter)) {
      throw new Error('the fake store finds by a filter, with no projection');
    }
    const query = {
      lean: () => {
        call.chain.push('lean');
        return query;
      },
      exec: () => {
        call.chain.push('exec');
        if (this.failWith !== undefined) return Promise.reject(this.failWith);
        const found = this.docs.find((doc) => matches(doc, filter, {}));
        return Promise.resolve(found ? clone(found) : null);
      },
    };
    return query;
  }
}

export type FakeDashboardMoneyStore = {
  conversions: FakeDashboardMoneyModel;
  withdraws: FakeDashboardMoneyModel;
  offers: FakeDashboardMoneyModel;
  feeRates: FakeDashboardMoneyModel;
};

export function fakeDashboardMoneyStore(): FakeDashboardMoneyStore {
  const collections: Collections = () => ({
    conversions: store.conversions.docs,
    withdraws: store.withdraws.docs,
    offers: store.offers.docs,
    feerates: store.feeRates.docs,
  });
  const store: FakeDashboardMoneyStore = {
    conversions: new FakeDashboardMoneyModel(collections),
    withdraws: new FakeDashboardMoneyModel(collections),
    offers: new FakeDashboardMoneyModel(collections),
    feeRates: new FakeDashboardMoneyModel(collections),
  };
  return store;
}
