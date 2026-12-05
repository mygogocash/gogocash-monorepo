import { Types } from 'mongoose';

/**
 * In-memory collections for the person-profile sync's port (#6466 Part 12):
 * the REAL MongoDB adapter runs over them in CI, where the real-MongoDB specs
 * skip. The conversion model answers `aggregate(pipeline).allowDiskUse(flag)
 * .exec()` and nothing else, and reads only what that aggregation builds:
 *
 * - `$match` reads equality (null matches null and missing), `$type:
 *   'objectId'`, `$gte` (a value meets only one of its own kind: a date a
 *   date, a number a number, text text), `$in`, `$ne` (missing passes),
 *   `$elemMatch` over a list of documents (one element meets every
 *   condition), a dotted path through documents, and `$expr`;
 * - expressions: a field path (through a list it collects each element's
 *   field and skips a missing one), `$$` variables, `$eq` (no cast; missing
 *   equals only missing), `$and`, `$ifNull` (null and missing) and
 *   `$arrayElemAt` (out of range is missing, so `$addFields` sets nothing);
 * - stages: `$match`, `$group` (`$sum` of 1 or of an expression, which adds
 *   numbers and skips anything else; `$max`, which skips null and missing and
 *   orders across kinds as MongoDB does), `$lookup` (a local and a foreign
 *   field, or `let` with its own pipeline), `$sort`, `$limit`, `$addFields`
 *   and an inclusion `$project`.
 *
 * Any other stage, operator, accumulator or value it cannot model (a long or
 * a decimal, a path through a list in a query) makes the read fail. Every
 * call is logged. `failWith` makes every read reject (a store that is down).
 */
type Row = Record<string, unknown>;
type Vars = Record<string, unknown>;

/** The value a missing field reads as; distinct from null. */
const MISSING = undefined;

function bsonTag(value: unknown): string | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const tag = (value as { _bsontype?: unknown })._bsontype;
  return typeof tag === 'string' ? tag : undefined;
}

function refuse(what: string): never {
  throw new Error(`fake person-profile store: ${what} is not modelled`);
}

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

function checkValue(value: unknown): void {
  const tag = bsonTag(value);
  if (tag !== undefined && tag !== 'ObjectId') refuse(`a ${tag} value`);
}

/** MongoDB's order of kinds: null, numbers, text, documents, lists, ids, booleans, dates. */
function kindRank(value: unknown): number {
  checkValue(value);
  if (value === null || value === MISSING) return 1;
  if (typeof value === 'number') return 2;
  if (typeof value === 'string') return 3;
  if (Array.isArray(value)) return 5;
  if (isId(value)) return 7;
  if (typeof value === 'boolean') return 8;
  if (value instanceof Date) return 9;
  if (isDocument(value)) return 4;
  return refuse(`a value of kind ${typeof value}`);
}

/** Equal with no cast: an id only an id, a date only a date. */
function same(left: unknown, right: unknown): boolean {
  checkValue(left);
  checkValue(right);
  if (left === MISSING || right === MISSING) return left === right;
  if (left === null || right === null) return left === right;
  if (isId(left) || isId(right)) {
    return isId(left) && isId(right) && left.equals(right);
  }
  if (left instanceof Date || right instanceof Date) {
    return (
      left instanceof Date &&
      right instanceof Date &&
      left.getTime() === right.getTime()
    );
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, i) => same(item, right[i]))
    );
  }
  if (isDocument(left) || isDocument(right)) {
    if (!isDocument(left) || !isDocument(right)) return false;
    const a = Object.keys(left);
    const b = Object.keys(right);
    return (
      a.length === b.length &&
      a.every((key, i) => key === b[i] && same(left[key], right[key]))
    );
  }
  return left === right;
}

/** MongoDB's order: by kind first, then within the kind. */
function compare(left: unknown, right: unknown): number {
  const kinds = kindRank(left) - kindRank(right);
  if (kinds !== 0) return kinds;
  if (left === null || left === MISSING) return 0;
  if (typeof left === 'number' || typeof left === 'string') {
    return left < (right as typeof left)
      ? -1
      : left > (right as typeof left)
        ? 1
        : 0;
  }
  if (isId(left)) {
    const a = left.toHexString();
    const b = (right as Types.ObjectId).toHexString();
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (left instanceof Date) {
    return left.getTime() - (right as Date).getTime();
  }
  if (typeof left === 'boolean') return Number(left) - Number(right);
  return refuse('ordering documents or lists');
}

/** A dotted path in a query: through documents only. */
function queryPath(doc: Row, path: string): unknown {
  let value: unknown = doc;
  for (const key of path.split('.')) {
    if (Array.isArray(value)) refuse(`the query path ${path} through a list`);
    if (!isDocument(value)) return MISSING;
    value = value[key];
  }
  return value;
}

function sameKind(left: unknown, right: unknown): boolean {
  return kindRank(left) === kindRank(right);
}

function meetsCondition(value: unknown, condition: unknown): boolean {
  if (
    isDocument(condition) &&
    Object.keys(condition).some((key) => key.startsWith('$'))
  ) {
    return Object.entries(condition).every(([op, operand]) => {
      switch (op) {
        case '$type':
          if (operand !== 'objectId') refuse(`$type ${String(operand)}`);
          return isId(value);
        case '$gte':
          if (Array.isArray(value)) refuse('$gte on a list');
          return (
            value !== MISSING &&
            sameKind(value, operand) &&
            compare(value, operand) >= 0
          );
        case '$in':
          if (!Array.isArray(operand)) refuse('$in without a list');
          if (Array.isArray(value)) refuse('$in on a list');
          return operand.some((candidate) =>
            candidate === null
              ? value === null || value === MISSING
              : same(value, candidate),
          );
        case '$ne':
          if (Array.isArray(value)) refuse('$ne on a list');
          return !meetsCondition(value, operand);
        case '$elemMatch':
          if (!isDocument(operand)) refuse('$elemMatch without a document');
          return (
            Array.isArray(value) &&
            value.some(
              (element) => isDocument(element) && matches(element, operand),
            )
          );
        default:
          return refuse(`the query operator ${op}`);
      }
    });
  }
  if (Array.isArray(value)) refuse('equality on a list');
  if (condition === null) return value === null || value === MISSING;
  return same(value, condition);
}

function matches(doc: Row, query: Row, vars: Vars = {}): boolean {
  return Object.entries(query).every(([key, condition]) => {
    if (key === '$expr') return truthy(evaluate(condition, doc, vars));
    if (key.startsWith('$')) refuse(`the query operator ${key}`);
    return meetsCondition(queryPath(doc, key), condition);
  });
}

function truthy(value: unknown): boolean {
  return !(
    value === false ||
    value === null ||
    value === MISSING ||
    value === 0
  );
}

/** A field path in an expression: through a list it collects each element's field. */
function fieldPath(value: unknown, keys: string[]): unknown {
  if (keys.length === 0) return value;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const element of value) {
      const inner = fieldPath(element, keys);
      if (inner !== MISSING) out.push(inner);
    }
    return out;
  }
  if (!isDocument(value)) return MISSING;
  return fieldPath(value[keys[0]], keys.slice(1));
}

function evaluate(expression: unknown, doc: Row, vars: Vars): unknown {
  if (typeof expression === 'string' && expression.startsWith('$$')) {
    const [name, ...rest] = expression.slice(2).split('.');
    if (!(name in vars)) refuse(`the variable $$${name}`);
    return fieldPath(vars[name], rest);
  }
  if (typeof expression === 'string' && expression.startsWith('$')) {
    return fieldPath(doc, expression.slice(1).split('.'));
  }
  if (!isDocument(expression)) {
    checkValue(expression);
    return expression;
  }
  const keys = Object.keys(expression);
  if (keys.length !== 1 || !keys[0].startsWith('$')) {
    return refuse('an expression document');
  }
  const [op] = keys;
  const args = expression[op];
  if (!Array.isArray(args)) return refuse(`${op} without a list`);
  const values = args.map((arg: unknown) => evaluate(arg, doc, vars));
  switch (op) {
    case '$eq':
      if (values.length !== 2) refuse('$eq of other than two');
      return same(values[0], values[1]);
    case '$and':
      return values.every(truthy);
    case '$ifNull':
      if (values.length !== 2) refuse('$ifNull of other than two');
      return values[0] === null || values[0] === MISSING
        ? values[1]
        : values[0];
    case '$arrayElemAt': {
      const [list, at] = values;
      if (list === null || list === MISSING) return null;
      if (!Array.isArray(list)) refuse('$arrayElemAt on a non-list');
      if (typeof at !== 'number' || at < 0) refuse('$arrayElemAt place');
      return at < list.length ? list[at] : MISSING;
    }
    default:
      return refuse(`the expression operator ${op}`);
  }
}

type Accumulate = { op: '$sum' | '$max'; expression: unknown };

function group(rows: Row[], spec: Row, vars: Vars): Row[] {
  const { _id: key, ...fields } = spec;
  const accumulators: Array<[string, Accumulate]> = Object.entries(fields).map(
    ([name, accumulator]) => {
      if (!isDocument(accumulator)) refuse(`the accumulator of ${name}`);
      const [op, ...more] = Object.keys(accumulator);
      if (more.length > 0 || (op !== '$sum' && op !== '$max')) {
        refuse(`the accumulator ${op}`);
      }
      return [name, { op, expression: accumulator[op] }];
    },
  );
  const groups: Array<{ key: unknown; rows: Row[] }> = [];
  for (const row of rows) {
    const value = evaluate(key, row, vars);
    const groupKey = value === MISSING ? null : value;
    let found = groups.find((g) => same(g.key, groupKey));
    if (!found) {
      found = { key: groupKey, rows: [] };
      groups.push(found);
    }
    found.rows.push(row);
  }
  return groups.map(({ key: groupKey, rows: members }) => {
    const out: Row = { _id: groupKey };
    for (const [name, { op, expression }] of accumulators) {
      const values = members.map((row) => evaluate(expression, row, vars));
      if (op === '$sum') {
        out[name] = values.reduce<number>(
          (total, value) => (typeof value === 'number' ? total + value : total),
          0,
        );
      } else {
        const present = values.filter(
          (value) => value !== null && value !== MISSING,
        );
        out[name] = present.length
          ? present.reduce((best, value) =>
              compare(value, best) > 0 ? value : best,
            )
          : null;
      }
    }
    return out;
  });
}

function sortRows(rows: Row[], spec: Row): Row[] {
  const keys = Object.entries(spec).map(([path, direction]) => {
    if (direction !== 1 && direction !== -1) refuse(`the sort ${path}`);
    return [path, direction] as const;
  });
  return [...rows].sort((a, b) => {
    for (const [path, direction] of keys) {
      const order = compare(queryPath(a, path), queryPath(b, path));
      if (order !== 0) return order * direction;
    }
    return 0;
  });
}

function run(
  input: Row[],
  pipeline: unknown[],
  vars: Vars,
  collections: Record<string, Row[]>,
): Row[] {
  let rows = input;
  for (const stage of pipeline) {
    if (!isDocument(stage)) refuse('a stage that is not a document');
    const [name, ...more] = Object.keys(stage);
    if (more.length > 0) refuse('a stage with more than one key');
    const spec = stage[name];
    if (name === '$limit') {
      if (typeof spec !== 'number' || !Number.isInteger(spec) || spec < 1) {
        refuse('$limit');
      }
      rows = rows.slice(0, spec as number);
      continue;
    }
    if (!isDocument(spec)) refuse(`${name} without a document`);
    switch (name) {
      case '$match':
        rows = rows.filter((row) => matches(row, spec, vars));
        break;
      case '$group':
        rows = group(rows, spec, vars);
        break;
      case '$lookup':
        rows = rows.map((row) => lookup(row, spec, vars, collections));
        break;
      case '$sort':
        rows = sortRows(rows, spec);
        break;
      case '$addFields':
        rows = rows.map((row) => {
          const out: Row = { ...row };
          for (const [field, expression] of Object.entries(spec)) {
            const value = evaluate(expression, row, vars);
            if (value === MISSING) delete out[field];
            else out[field] = value;
          }
          return out;
        });
        break;
      case '$project':
        rows = rows.map((row) => {
          const out: Row = {};
          for (const [field, include] of Object.entries(spec)) {
            if (include !== 1) refuse(`$project ${field}: ${String(include)}`);
            if (row[field] !== MISSING) out[field] = row[field];
          }
          return out;
        });
        break;
      default:
        refuse(`the stage ${name}`);
    }
  }
  return rows;
}

function lookup(
  row: Row,
  spec: Row,
  vars: Vars,
  collections: Record<string, Row[]>,
): Row {
  const { from, as, localField, foreignField, let: letSpec, pipeline } = spec;
  if (typeof from !== 'string' || !(from in collections)) {
    refuse(`$lookup from ${String(from)}`);
  }
  if (typeof as !== 'string') refuse('$lookup without as');
  const foreign = collections[from as string];
  let joined: Row[];
  if (localField !== undefined) {
    if (typeof localField !== 'string' || typeof foreignField !== 'string') {
      refuse('$lookup fields');
    }
    if (letSpec !== undefined || pipeline !== undefined) {
      refuse('$lookup with fields and a pipeline');
    }
    const local = queryPath(row, localField as string);
    if (Array.isArray(local)) refuse('$lookup on a list');
    joined = foreign.filter((other) => {
      const value = queryPath(other, foreignField as string);
      return local === MISSING || local === null
        ? value === MISSING || value === null
        : same(value, local);
    });
  } else {
    if (!isDocument(letSpec) || !Array.isArray(pipeline)) {
      refuse('$lookup without let and a pipeline');
    }
    const inner: Vars = { ...vars };
    for (const [name, expression] of Object.entries(letSpec as Row)) {
      inner[name] = evaluate(expression, row, vars);
    }
    joined = run(foreign, pipeline as unknown[], inner, collections);
  }
  return { ...row, [as as string]: joined.map((other) => ({ ...other })) };
}

export type FakePersonProfileCall = {
  method: string;
  pipeline: unknown[];
  allowDiskUse: unknown[];
  exec: boolean;
};

export class FakeConversionModel {
  readonly calls: FakePersonProfileCall[] = [];
  failWith: Error | undefined;

  constructor(private readonly collections: Record<string, Row[]>) {}

  aggregate(pipeline: unknown[], ...rest: unknown[]) {
    if (rest.length > 0) refuse('aggregate options');
    if (!Array.isArray(pipeline)) refuse('aggregate without a pipeline');
    const call: FakePersonProfileCall = {
      method: 'aggregate',
      pipeline,
      allowDiskUse: [],
      exec: false,
    };
    this.calls.push(call);
    const query = {
      allowDiskUse: (...flag: unknown[]) => {
        call.allowDiskUse.push(...flag);
        return query;
      },
      exec: async (): Promise<Row[]> => {
        call.exec = true;
        if (this.failWith) throw this.failWith;
        return run(
          this.collections.conversions.map((row) => ({ ...row })),
          pipeline,
          {},
          this.collections,
        );
      },
    };
    return query;
  }
}

export type FakePersonProfileStore = {
  /** Rows by the collection name the aggregation reads. */
  collections: {
    conversions: Row[];
    points: Row[];
    users: Row[];
    'pdpa-consent': Row[];
  };
  conversions: FakeConversionModel;
};

export function fakePersonProfileStore(): FakePersonProfileStore {
  const collections = {
    conversions: [] as Row[],
    points: [] as Row[],
    users: [] as Row[],
    'pdpa-consent': [] as Row[],
  };
  return { collections, conversions: new FakeConversionModel(collections) };
}
