import { Types } from 'mongoose';

/**
 * In-memory collections for the dashboard's engagement port (#6402 Part
 * 11b): the REAL MongoDB adapter runs over them in CI, where the real-MongoDB
 * specs skip. Each model answers the reads the adapter builds and nothing
 * else:
 *
 * - a `$match` reads equality, `$ne`, `$gt`, `$gte`, `$lt` and `$lte` (a value
 *   is compared only with one of its own kind, so text never meets a date; a
 *   list matches when one element does, each operator on its own), and
 *   `$elemMatch` over a list (one element meets every condition), plus
 *   `$expr`;
 * - expressions are read as MongoDB reads them, for the operators these reads
 *   build: comparisons follow MongoDB's order across types (a missing value
 *   equals only a missing one); `$cond`, `$and`, `$or` and `$not` treat false,
 *   null, missing and 0 as false; `$type` names an int, a long, a double and a
 *   decimal apart; `$strLenCP`, `$trim`, `$size`, `$filter` and `$regexMatch`
 *   refuse a value of the wrong kind, as MongoDB fails the read; `$convert` to
 *   a double reads a number, a long, a decimal, a boolean, number text and a
 *   date (its milliseconds), gives `onError` for words, an id, a list and a
 *   document and `onNull` for null or missing, and refuses any other text; a
 *   path through a list collects each element's field;
 *   `$dateToString` works at a fixed offset; and a document of expressions
 *   leaves out a key whose value is missing;
 * - a pipeline runs `$match`, `$project` (inclusions, `_id: 0` and computed
 *   fields), `$unwind`, `$group` (`$sum`, `$addToSet`, `$push`, `$min`,
 *   `$max`), `$sort`,
 *   `$limit`, `$count`, `$lookup` (by a local and a foreign field, or by
 *   `let` with its own pipeline) and `$facet`.
 *
 * Any other stage, accumulator, operator, option or value the fake cannot
 * model makes the read fail. Values are ordered as MongoDB orders them across
 * types (missing and null, numbers, text, documents, lists, ids, booleans,
 * dates). Every call is logged. `failWith` makes every read of a model reject
 * (a store that is down).
 */
type Row = Record<string, unknown>;
type Vars = Record<string, unknown>;

export type FakeEngagementModelCall = { method: string; args: unknown[] };

/** A value the store keeps as a long or a decimal (both are bson classes). */
function bsonTag(value: unknown): string | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const tag = (value as { _bsontype?: unknown })._bsontype;
  return typeof tag === 'string' ? tag : undefined;
}

function isId(value: unknown): value is Types.ObjectId {
  return value instanceof Types.ObjectId;
}

function isNumeric(value: unknown): boolean {
  return (
    typeof value === 'number' ||
    bsonTag(value) === 'Long' ||
    bsonTag(value) === 'Decimal128'
  );
}

function numberOf(value: unknown): number {
  return typeof value === 'number' ? value : Number(String(value));
}

function isDocument(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !isId(value) &&
    bsonTag(value) === undefined
  );
}

function rank(value: unknown): number {
  if (value === undefined || value === null) return 1;
  if (isNumeric(value)) return 2;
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
  const key = (value: unknown) =>
    isId(value)
      ? value.toHexString()
      : value instanceof Date
        ? value.getTime()
        : isNumeric(value)
          ? numberOf(value)
          : (value as string | boolean);
  const a = key(left);
  const b = key(right);
  return a === b ? 0 : a < b ? -1 : 1;
}

/**
 * Equal as MongoDB's `$group` and `$addToSet` see it: numbers by value, a
 * document's keys in order, and a missing value grouped with null.
 */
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
  if (rank(left) === 1 && rank(right) === 1) return true;
  return rank(left) === rank(right) && compareValues(left, right) === 0;
}

/** Equal in an expression (`$eq`, `$ne`, `$in`): missing is not null. */
function sameInExpression(left: unknown, right: unknown): boolean {
  if (left === undefined || right === undefined) {
    return left === undefined && right === undefined;
  }
  return sameValue(left, right);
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
    value !== false &&
    value !== null &&
    value !== undefined &&
    !(isNumeric(value) && numberOf(value) === 0)
  );
}

/** A field path: through a list, each element's field (missing ones left out). */
function pathValue(start: unknown, path: string[]): unknown {
  if (path.length === 0) return start;
  if (Array.isArray(start)) {
    return start
      .map((item) => (isDocument(item) ? pathValue(item, path) : undefined))
      .filter((value) => value !== undefined);
  }
  if (!isDocument(start)) return undefined;
  return pathValue(start[path[0]], path.slice(1));
}

function bsonType(value: unknown): string {
  if (value === undefined) return 'missing';
  if (value === null) return 'null';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'boolean') return 'bool';
  if (typeof value === 'number') {
    // The driver stores a whole number in the int32 range as an int.
    return Number.isInteger(value) && value >= -(2 ** 31) && value < 2 ** 31
      ? 'int'
      : 'double';
  }
  if (bsonTag(value) === 'Long') return 'long';
  if (bsonTag(value) === 'Decimal128') return 'decimal';
  if (value instanceof Date) return 'date';
  if (Array.isArray(value)) return 'array';
  if (isId(value)) return 'objectId';
  if (isDocument(value)) return 'object';
  throw new Error(`the fake store types no ${String(bsonTag(value))}`);
}

/** Text the store reads as a number when it converts it to a double. */
const NUMBER_TEXT = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
/** Text the store cannot read as a number at all. */
const WORD_TEXT = /^[A-Za-z]+$/;

function convert(spec: Row, doc: Row, vars: Vars): unknown {
  if (spec.to !== 'double') {
    throw new Error(`the fake store converts to no ${String(spec.to)}`);
  }
  const input = expr(spec.input, doc, vars);
  if (input === null || input === undefined) {
    return expr(spec.onNull, doc, vars);
  }
  if (isNumeric(input)) return numberOf(input);
  if (typeof input === 'boolean') return input ? 1 : 0;
  if (input instanceof Date) return input.getTime();
  if (isId(input) || Array.isArray(input) || isDocument(input)) {
    return expr(spec.onError, doc, vars);
  }
  if (typeof input === 'string' && NUMBER_TEXT.test(input)) {
    return Number(input);
  }
  if (typeof input === 'string' && WORD_TEXT.test(input)) {
    return expr(spec.onError, doc, vars);
  }
  throw new Error(`the fake store converts no ${bsonType(input)} to a double`);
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
    case '$switch': {
      const spec = arg as { branches: Row[]; default?: unknown };
      for (const branch of spec.branches) {
        if (truthy(expr(branch.case, doc, vars))) {
          return expr(branch.then, doc, vars);
        }
      }
      if (!('default' in spec)) {
        throw new Error('$switch found no branch and has no default');
      }
      return expr(spec.default, doc, vars);
    }
    case '$and':
      return (arg as unknown[]).every((item) => truthy(expr(item, doc, vars)));
    case '$or':
      return (arg as unknown[]).some((item) => truthy(expr(item, doc, vars)));
    case '$not':
      return !truthy(one());
    case '$eq':
    case '$ne': {
      const [left, right] = all();
      return sameInExpression(left, right) === (op === '$eq');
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
      return list.some((item) => sameInExpression(item, needle));
    }
    case '$ifNull': {
      const items = arg as unknown[];
      for (const item of items.slice(0, -1)) {
        const value = expr(item, doc, vars);
        if (value !== null && value !== undefined) return value;
      }
      return expr(items[items.length - 1], doc, vars);
    }
    case '$toLower': {
      const value = one();
      if (value === null || value === undefined) return '';
      if (typeof value !== 'string') {
        throw new Error(`the fake store cases no ${bsonType(value)}`);
      }
      return value.toLowerCase();
    }
    case '$trim': {
      const input = expr((arg as Row).input, doc, vars);
      if (input === null || input === undefined) return null;
      if (typeof input !== 'string') {
        throw new Error('$trim needs text');
      }
      return input.trim();
    }
    case '$strLenCP': {
      const value = one();
      if (typeof value !== 'string') {
        throw new Error('$strLenCP needs text');
      }
      return [...value].length;
    }
    case '$size': {
      const value = one();
      if (!Array.isArray(value)) throw new Error('$size needs a list');
      return value.length;
    }
    case '$isArray':
      return Array.isArray(one());
    case '$filter': {
      const spec = arg as { input: unknown; as: string; cond: unknown };
      const input = expr(spec.input, doc, vars);
      if (input === null || input === undefined) return null;
      if (!Array.isArray(input)) throw new Error('$filter needs a list');
      return input.filter((item) =>
        truthy(expr(spec.cond, doc, { ...vars, [spec.as]: item })),
      );
    }
    case '$arrayElemAt': {
      const [list, at] = all();
      if (list === null || list === undefined) return null;
      if (!Array.isArray(list)) throw new Error('$arrayElemAt needs a list');
      if (typeof at !== 'number') throw new Error('$arrayElemAt needs a place');
      return at < 0 ? list[list.length + at] : list[at];
    }
    case '$type':
      return bsonType(one());
    case '$regexMatch': {
      const spec = arg as Row;
      const input = expr(spec.input, doc, vars);
      if (input === null || input === undefined) return false;
      if (typeof input !== 'string') {
        throw new Error('$regexMatch needs text');
      }
      const options = String(spec.options ?? '');
      if (String(spec.regex).endsWith('$')) {
        throw new Error('the fake store reads no pattern that ends in $');
      }
      return new RegExp(String(spec.regex), options).test(input);
    }
    case '$convert':
      return convert(arg as Row, doc, vars);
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

const RANGE = ['$gt', '$gte', '$lt', '$lte'] as const;

/** One query operator on one value (never a list: the caller walks lists). */
function meets(value: unknown, op: string, operand: unknown): boolean {
  if (value === undefined) return false;
  if (rank(value) !== rank(operand)) return false;
  const order = compareValues(value, operand);
  if (op === '$gt') return order > 0;
  if (op === '$gte') return order >= 0;
  if (op === '$lt') return order < 0;
  return order <= 0;
}

/** Query equality: a list matches when one element, or the list, is equal. */
function queryEquals(value: unknown, operand: unknown): boolean {
  if (operand === null) return value === null || value === undefined;
  if (Array.isArray(value)) {
    return (
      value.some((item) => sameInExpression(item, operand)) ||
      sameValue(value, operand)
    );
  }
  return sameInExpression(value, operand);
}

function isOperatorDocument(condition: unknown): condition is Row {
  return (
    isDocument(condition) &&
    Object.keys(condition).length > 0 &&
    Object.keys(condition).every((key) => key.startsWith('$'))
  );
}

/** One field's query condition, as MongoDB's `find` reads it. */
function fieldMatches(value: unknown, condition: unknown): boolean {
  if (!isOperatorDocument(condition)) return queryEquals(value, condition);
  return Object.entries(condition).every(([op, operand]) => {
    if (op === '$elemMatch') {
      if (!Array.isArray(value)) return false;
      return value.some((item) => fieldMatches(item, operand));
    }
    if (op === '$ne') return !queryEquals(value, operand);
    if ((RANGE as readonly string[]).includes(op)) {
      return Array.isArray(value)
        ? value.some((item) => meets(item, op, operand))
        : meets(value, op, operand);
    }
    throw new Error(`the fake store matches no ${op}`);
  });
}

function matches(doc: Row, query: Row, vars: Vars): boolean {
  return Object.entries(query).every(([key, condition]) => {
    if (key === '$expr') return truthy(expr(condition, doc, vars));
    if (key.startsWith('$')) {
      throw new Error(`the fake store matches no ${key}`);
    }
    if (key.includes('.')) throw new Error('the fake store matches no paths');
    return fieldMatches(doc[key], condition);
  });
}

function project(doc: Row, spec: Row, vars: Vars): Row {
  const out: Row = {};
  if (spec._id === undefined || spec._id === 1 || spec._id === true) {
    if (doc._id !== undefined) out._id = doc._id;
  } else if (spec._id !== 0 && spec._id !== false) {
    const value = expr(spec._id, doc, vars);
    if (value !== undefined) out._id = value;
  }
  for (const [field, value] of Object.entries(spec)) {
    if (field === '_id') continue;
    if (field.includes('.')) {
      throw new Error('the fake store projects no paths');
    }
    if (value === 0 || value === false) {
      throw new Error(`the fake store leaves out no ${field}`);
    }
    if (value === 1 || value === true) {
      if (doc[field] !== undefined) out[field] = doc[field];
      continue;
    }
    const result = expr(value, doc, vars);
    if (result !== undefined) out[field] = result;
  }
  return out;
}

function unwind(doc: Row, spec: unknown): Row[] {
  if (typeof spec !== 'string' || !spec.startsWith('$')) {
    throw new Error('the fake store unwinds a path only');
  }
  const field = spec.slice(1);
  if (field.includes('.')) throw new Error('the fake store unwinds no paths');
  const value = doc[field];
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) return [doc];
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
      const order = compareValues(
        pathValue(a, path.split('.')),
        pathValue(b, path.split('.')),
      );
      if (order !== 0) return order * (direction as number);
    }
    return 0;
  });
}

function accumulate(spec: unknown, docs: Row[], vars: Vars): unknown {
  if (!isDocument(spec) || Object.keys(spec).length !== 1) {
    throw new Error('the fake store reads one accumulator per field');
  }
  const [op, arg] = Object.entries(spec)[0];
  switch (op) {
    case '$sum':
      return docs.reduce<number>((sum, doc) => {
        const value = expr(arg, doc, vars);
        if (bsonTag(value) !== undefined) {
          throw new Error('the fake store adds no long or decimal');
        }
        return typeof value === 'number' ? sum + value : sum;
      }, 0);
    case '$addToSet': {
      const set: unknown[] = [];
      for (const doc of docs) {
        const value = expr(arg, doc, vars);
        if (value === undefined) continue;
        if (!set.some((item) => sameValue(item, value))) set.push(value);
      }
      return set;
    }
    case '$push':
      return docs
        .map((doc) => expr(arg, doc, vars))
        .filter((value) => value !== undefined);
    case '$min':
    case '$max': {
      let best: unknown = null;
      for (const doc of docs) {
        const value = expr(arg, doc, vars);
        if (value === null || value === undefined) continue;
        const order = best === null ? 0 : compareValues(value, best);
        if (best === null || (op === '$min' ? order < 0 : order > 0)) {
          best = value;
        }
      }
      return best;
    }
    default:
      throw new Error(`the fake store reads no accumulator ${op}`);
  }
}

function group(rows: Row[], spec: Row, vars: Vars): Row[] {
  const groups: Array<{ id: unknown; docs: Row[] }> = [];
  for (const doc of rows) {
    const id = expr(spec._id, doc, vars);
    const found = groups.find((entry) => sameValue(entry.id, id));
    if (found) found.docs.push(doc);
    else groups.push({ id, docs: [doc] });
  }
  return groups.map(({ id, docs }) => {
    const out: Row = { _id: id === undefined ? null : id };
    for (const [field, accumulator] of Object.entries(spec)) {
      if (field !== '_id') out[field] = accumulate(accumulator, docs, vars);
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
    if (spec.pipeline !== undefined || spec.let !== undefined) {
      throw new Error('the fake store joins by fields or by a pipeline');
    }
    const local = pathValue(doc, String(spec.localField).split('.'));
    if (Array.isArray(local)) {
      throw new Error('the fake store joins on no list');
    }
    candidates = foreign.filter((row) => {
      const value = pathValue(row, String(spec.foreignField).split('.'));
      return local === null || local === undefined
        ? value === null || value === undefined
        : sameValue(value, local);
    });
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
    if (Object.keys(stage).length !== 1) {
      throw new Error('the fake store reads one stage per object');
    }
    const [name, spec] = Object.entries(stage)[0];
    switch (name) {
      case '$match':
        rows = rows.filter((doc) => matches(doc, spec as Row, vars));
        break;
      case '$project':
        rows = rows.map((doc) => project(doc, spec as Row, vars));
        break;
      case '$lookup':
        rows = rows.map((doc) => lookup(doc, spec as Row, vars, collections));
        break;
      case '$unwind':
        rows = rows.flatMap((doc) => unwind(doc, spec));
        break;
      case '$group':
        rows = group(rows, spec as Row, vars);
        break;
      case '$sort':
        rows = sortRows(rows, spec as Row);
        break;
      case '$limit':
        rows = rows.slice(0, spec as number);
        break;
      case '$count':
        rows = rows.length === 0 ? [] : [{ [String(spec)]: rows.length }];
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

export class FakeDashboardEngagementModel {
  docs: Row[] = [];
  calls: FakeEngagementModelCall[] = [];
  failWith?: unknown;

  constructor(private readonly collections: Collections = () => ({})) {}

  /** Answers as a read the store ran: a refusal rejects, as a failed read does. */
  aggregate(...args: unknown[]): Promise<Row[]> {
    this.calls.push({ method: 'aggregate', args });
    if (this.failWith !== undefined) return Promise.reject(this.failWith);
    try {
      if (args.length !== 1 || !Array.isArray(args[0])) {
        throw new Error('the fake store takes a pipeline and no option');
      }
      return Promise.resolve(
        runPipeline(
          this.docs.map(clone),
          args[0] as Row[],
          {},
          this.collections,
        ),
      );
    } catch (error) {
      return Promise.reject(error);
    }
  }
}

export type FakeDashboardEngagementStore = {
  quests: FakeDashboardEngagementModel;
  deeplinks: FakeDashboardEngagementModel;
  offers: FakeDashboardEngagementModel;
  favoriteOffers: FakeDashboardEngagementModel;
  points: FakeDashboardEngagementModel;
};

export function fakeDashboardEngagementStore(): FakeDashboardEngagementStore {
  const collections: Collections = () => ({
    quests: store.quests.docs,
    deeplinks: store.deeplinks.docs,
    offers: store.offers.docs,
    favoriteoffers: store.favoriteOffers.docs,
    points: store.points.docs,
  });
  const store: FakeDashboardEngagementStore = {
    quests: new FakeDashboardEngagementModel(collections),
    deeplinks: new FakeDashboardEngagementModel(collections),
    offers: new FakeDashboardEngagementModel(collections),
    favoriteOffers: new FakeDashboardEngagementModel(collections),
    points: new FakeDashboardEngagementModel(collections),
  };
  return store;
}
