import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * In-memory collections for the rewards read port (#6405 Part 15c): the
 * REAL MongoDB adapter runs over them in CI, where the real-MongoDB specs
 * skip, so a mutant of an adapter's query changes what the fake answers as it
 * changes what MongoDB answers. Each model answers the reads the adapter
 * sends and nothing else:
 *
 * - `WalletAdjustment.aggregate(pipeline, options).exec()` runs `$match`
 *   (filters through `mongoFilterMatches`, which compares within one type and
 *   never casts, plus `$expr`, `$or` and `$and`), `$project` (inclusions,
 *   `_id: 0` and computed fields; a computed field that is missing is left
 *   out), `$unionWith`, `$lookup` (by a local and a foreign field, where a
 *   missing or null field matches a missing or null one, or by `let` with its
 *   own pipeline), `$unwind` (an empty or missing list drops the row unless
 *   `preserveNullAndEmptyArrays`), `$set`/`$addFields`, `$unset`, `$group`
 *   (`$sum` adds numbers and skips anything else, `$addToSet`), `$facet`,
 *   `$sort` (MongoDB's order across types, stable), `$skip`, `$limit` and
 *   `$count` (no row for no input, as on MongoDB);
 * - expressions: `$ifNull`, `$literal`, `$switch`, `$cond`, `$and`, `$in`,
 *   `$eq`, `$gt`, `$gte`, `$lt`, `$lte` (#8003: so a month bound made
 *   inclusive is answered, not refused), `$toLower`, `$toUpper`, `$trim`,
 *   `$strLenCP`, `$convert` (to a double, a string or an id), `$multiply`,
 *   `$round`, `$trunc`, `$size`, `$setDifference` and `$regexMatch`. `$round`
 *   at six places is `toFixed(6)`, which gives MongoDB's answer for every
 *   2-decimal money vector (checked on a real server in #6405 Part 15c);
 * - `User.findById(id)` casts the id as the schema does and, through
 *   `.lean().exec()`, answers a plain copy of the row or null; without
 *   `.lean()` it answers a document (a class instance). `findOne(filter)`
 *   answers the first row the filter matches.
 *
 * Any other stage, operator or value throws, so a pipeline that grows one
 * fails loudly instead of being answered wrong. Four inputs are answered
 * differently from MongoDB 8.3.7, silently (#8003 review N2, probed on a
 * real server): `$trim` is JavaScript's `.trim()`, so `'giveaway\u0000'`
 * keeps its NUL here (MongoDB trims it), while `'\u3000Giveaway'` and
 * `'\uFEFFreward'` lose their first character here (MongoDB keeps it); and
 * `$round` of `0.0078125` to six places is `0.007813` here (`toFixed`) but
 * `0.007812` on MongoDB (half to even). No contract row holds such a value. `down` makes every read
 * reject (a store that is down). `msPerRow` makes an aggregate whose
 * `maxTimeMS` is shorter than the reward credits' scan fail with MongoDB's
 * code 50; without `maxTimeMS` it answers.
 */
type Row = Record<string, unknown>;
type Vars = Record<string, unknown>;
type Stage = Record<string, unknown>;

export type FakeRewardsCollection =
  | 'walletadjustments'
  | 'conversions'
  | 'scheduled_rewards'
  | 'users'
  | 'useradmins';

export type FakeRewardsDb = Record<FakeRewardsCollection, Row[]>;

export function emptyRewardsDb(): FakeRewardsDb {
  return {
    walletadjustments: [],
    conversions: [],
    scheduled_rewards: [],
    users: [],
    useradmins: [],
  };
}

const isId = (value: unknown): value is Types.ObjectId =>
  value instanceof Types.ObjectId;

function isDocument(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !isId(value)
  );
}

function clone<T>(value: T): T {
  if (Array.isArray(value)) return value.map(clone) as T;
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (isId(value)) return new Types.ObjectId(value.toHexString()) as T;
  if (isDocument(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, clone(item)]),
    ) as T;
  }
  return value;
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
  throw new Error(`the fake rewards store orders no ${typeof value}`);
}

/** MongoDB's order for two values that are not documents or lists. */
function compareValues(left: unknown, right: unknown): number {
  const byRank = rank(left) - rank(right);
  if (byRank !== 0) return byRank;
  if (rank(left) === 1) return 0;
  if (isId(left) && isId(right)) {
    return left.toHexString().localeCompare(right.toHexString());
  }
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() - right.getTime();
  }
  if (typeof left === 'number' && typeof right === 'number') {
    return left - right;
  }
  if (typeof left === 'string' && typeof right === 'string') {
    return left < right ? -1 : left > right ? 1 : 0;
  }
  if (typeof left === 'boolean' && typeof right === 'boolean') {
    return Number(left) - Number(right);
  }
  throw new Error('the fake rewards store compares no documents or lists');
}

/** Equal as `$eq` and `$in` read two values: missing is not null. */
function sameValue(left: unknown, right: unknown): boolean {
  if (left === undefined || right === undefined) {
    return left === undefined && right === undefined;
  }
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
  return left === right;
}

/** A group key or a set member, as one text. */
function keyOf(value: unknown): string {
  if (value === undefined || value === null) return 'null';
  if (isId(value)) return `id:${value.toHexString()}`;
  if (value instanceof Date) return `date:${value.getTime()}`;
  if (Array.isArray(value)) return `[${value.map(keyOf).join(',')}]`;
  if (isDocument(value)) {
    return `{${Object.entries(value)
      .map(([key, item]) => `${key}:${keyOf(item)}`)
      .join(',')}}`;
  }
  return `${typeof value}:${String(value)}`;
}

function truthy(value: unknown): boolean {
  return (
    value !== undefined && value !== null && value !== false && value !== 0
  );
}

const NUMBER_TEXT = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

function convert(spec: Row, doc: Row, vars: Vars): unknown {
  const input = expr(spec.input, doc, vars);
  if (input === undefined || input === null) {
    return expr(spec.onNull, doc, vars);
  }
  const onError = () => expr(spec.onError, doc, vars);
  switch (spec.to) {
    case 'double':
      if (typeof input === 'number') return input;
      if (typeof input === 'string' && NUMBER_TEXT.test(input.trim())) {
        return Number(input);
      }
      return onError();
    case 'string':
      if (typeof input === 'string') return input;
      if (isId(input)) return input.toHexString();
      if (typeof input === 'number') return String(input);
      return onError();
    case 'objectId':
      if (isId(input)) return input;
      if (typeof input === 'string' && /^[0-9a-f]{24}$/i.test(input)) {
        return new Types.ObjectId(input);
      }
      return onError();
    default:
      throw new Error(
        `the fake rewards store converts to no ${String(spec.to)}`,
      );
  }
}

function numberOrNull(value: unknown, op: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number') throw new Error(`${op} takes numbers only`);
  return value;
}

function expr(e: unknown, doc: Row, vars: Vars): unknown {
  if (typeof e === 'string') {
    if (e.startsWith('$$')) {
      const [name, ...rest] = e.slice(2).split('.');
      if (!(name in vars)) throw new Error(`no variable ${name}`);
      return rest.length ? fieldOf(vars[name], rest.join('.')) : vars[name];
    }
    if (e.startsWith('$')) return fieldOf(doc, e.slice(1));
    return e;
  }
  if (Array.isArray(e)) return e.map((item) => expr(item, doc, vars));
  if (!isDocument(e)) return e;
  const keys = Object.keys(e);
  if (keys.length === 1 && keys[0].startsWith('$')) {
    return operator(keys[0], e[keys[0]], doc, vars);
  }
  const out: Row = {};
  for (const [key, item] of Object.entries(e)) {
    const value = expr(item, doc, vars);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function operator(op: string, arg: unknown, doc: Row, vars: Vars): unknown {
  const args = (): unknown[] => {
    if (!Array.isArray(arg)) throw new Error(`${op} takes a list`);
    return arg.map((item) => expr(item, doc, vars));
  };
  switch (op) {
    case '$literal':
      return arg;
    case '$ifNull': {
      const values = args();
      const found = values
        .slice(0, -1)
        .find((value) => value !== undefined && value !== null);
      return found ?? values[values.length - 1];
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
    case '$cond': {
      const [test, then, otherwise] = Array.isArray(arg)
        ? arg
        : [(arg as Row).if, (arg as Row).then, (arg as Row).else];
      return truthy(expr(test, doc, vars))
        ? expr(then, doc, vars)
        : expr(otherwise, doc, vars);
    }
    case '$and':
      return args().every(truthy);
    case '$in': {
      const [value, list] = args();
      if (!Array.isArray(list)) throw new Error('$in needs a list');
      return list.some((item) => sameValue(value, item));
    }
    case '$eq': {
      const [left, right] = args();
      return sameValue(left, right);
    }
    case '$gt':
    case '$gte':
    case '$lt':
    case '$lte': {
      const [left, right] = args();
      const order = compareValues(left, right);
      if (op === '$gt') return order > 0;
      if (op === '$gte') return order >= 0;
      if (op === '$lte') return order <= 0;
      return order < 0;
    }
    case '$toLower':
    case '$toUpper': {
      const value = expr(arg, doc, vars);
      if (value === undefined || value === null) return '';
      if (typeof value !== 'string') throw new Error(`${op} takes text only`);
      return op === '$toLower' ? value.toLowerCase() : value.toUpperCase();
    }
    case '$trim': {
      const value = expr((arg as Row).input, doc, vars);
      if (value === undefined || value === null) return null;
      if (typeof value !== 'string') throw new Error('$trim takes text only');
      return value.trim();
    }
    case '$strLenCP': {
      const value = expr(arg, doc, vars);
      if (typeof value !== 'string') throw new Error('$strLenCP needs text');
      return [...value].length;
    }
    case '$convert':
      return convert(arg as Row, doc, vars);
    case '$multiply': {
      const values = args().map((value) => numberOrNull(value, op));
      if (values.some((value) => value === null)) return null;
      return (values as number[]).reduce((product, value) => product * value);
    }
    case '$round': {
      const [value, place] = args();
      const number = numberOrNull(value, op);
      if (number === null) return null;
      if (place !== 6) throw new Error('the fake rounds at six places only');
      return Number(number.toFixed(6));
    }
    case '$trunc': {
      const number = numberOrNull(expr(arg, doc, vars), op);
      return number === null ? null : Math.trunc(number);
    }
    case '$size': {
      const value = expr(arg, doc, vars);
      if (!Array.isArray(value)) throw new Error('$size needs a list');
      return value.length;
    }
    case '$setDifference': {
      const [left, right] = args();
      if (!Array.isArray(left) || !Array.isArray(right)) {
        throw new Error('$setDifference needs two lists');
      }
      const seen = new Set<string>();
      return left.filter((item) => {
        const key = keyOf(item);
        if (seen.has(key) || right.some((other) => keyOf(other) === key)) {
          return false;
        }
        seen.add(key);
        return true;
      });
    }
    case '$regexMatch': {
      const spec = arg as Row;
      const input = expr(spec.input, doc, vars);
      if (input === undefined || input === null) return false;
      if (typeof input !== 'string') {
        throw new Error('$regexMatch needs text');
      }
      return new RegExp(String(spec.regex), String(spec.options ?? '')).test(
        input,
      );
    }
    default:
      throw new Error(`the fake rewards store reads no ${op}`);
  }
}

function matches(doc: Row, filter: Row, vars: Vars): boolean {
  return Object.entries(filter).every(([key, condition]) => {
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

function project(doc: Row, spec: Row, vars: Vars): Row {
  const out: Row = {};
  if (spec._id !== 0 && spec._id !== false && doc._id !== undefined) {
    out._id =
      spec._id === 1 || spec._id === true || spec._id === undefined
        ? doc._id
        : expr(spec._id, doc, vars);
  }
  for (const [key, value] of Object.entries(spec)) {
    if (key === '_id') continue;
    if (value === 0 || value === false) {
      throw new Error('the fake rewards store projects no exclusion');
    }
    const result =
      value === 1 || value === true ? doc[key] : expr(value, doc, vars);
    if (result !== undefined) out[key] = result;
  }
  return out;
}

/** A `$lookup` by fields: missing and null match each other. */
function sameJoinValue(left: unknown, right: unknown): boolean {
  const empty = (value: unknown) => value === undefined || value === null;
  if (empty(left) || empty(right)) return empty(left) && empty(right);
  return sameValue(left, right);
}

function group(docs: Row[], spec: Row, vars: Vars): Row[] {
  const groups = new Map<string, Row>();
  for (const doc of docs) {
    const id = expr(spec._id, doc, vars);
    const key = keyOf(id);
    let out = groups.get(key);
    if (!out) {
      out = { _id: id === undefined ? null : id };
      for (const [field, accumulator] of Object.entries(spec)) {
        if (field === '_id') continue;
        const [name] = Object.keys(accumulator as Row);
        out[field] = name === '$sum' ? 0 : [];
      }
      groups.set(key, out);
    }
    for (const [field, accumulator] of Object.entries(spec)) {
      if (field === '_id') continue;
      const [[name, argument]] = Object.entries(accumulator as Row);
      const value = expr(argument, doc, vars);
      if (name === '$sum') {
        if (typeof value === 'number')
          out[field] = (out[field] as number) + value;
      } else if (name === '$addToSet') {
        const set = out[field] as unknown[];
        if (
          value !== undefined &&
          !set.some((item) => keyOf(item) === keyOf(value))
        ) {
          set.push(value);
        }
      } else {
        throw new Error(`the fake rewards store accumulates no ${name}`);
      }
    }
  }
  return [...groups.values()];
}

function sortRows(docs: Row[], spec: Record<string, 1 | -1>): Row[] {
  return docs
    .map((doc, index) => ({ doc, index }))
    .sort((a, b) => {
      for (const [field, direction] of Object.entries(spec)) {
        const order = compareValues(
          fieldOf(a.doc, field),
          fieldOf(b.doc, field),
        );
        if (order !== 0) return order * direction;
      }
      return a.index - b.index;
    })
    .map(({ doc }) => doc);
}

function unwind(docs: Row[], spec: unknown): Row[] {
  const options = typeof spec === 'string' ? { path: spec } : (spec as Row);
  const field = String(options.path).replace(/^\$/, '');
  return docs.flatMap((doc) => {
    const value = doc[field];
    if (Array.isArray(value) && value.length > 0) {
      return value.map((item) => ({ ...doc, [field]: item }));
    }
    if (options.preserveNullAndEmptyArrays !== true) return [];
    if (Array.isArray(value)) {
      const rest = { ...doc };
      delete rest[field];
      return [rest];
    }
    return [doc];
  });
}

function runPipeline(
  db: FakeRewardsDb,
  input: Row[],
  pipeline: Stage[],
  vars: Vars,
): Row[] {
  let docs = input.map(clone);
  for (const stage of pipeline) {
    const [[name, spec]] = Object.entries(stage);
    switch (name) {
      case '$match':
        docs = docs.filter((doc) => matches(doc, spec as Row, vars));
        break;
      case '$project':
        docs = docs.map((doc) => project(doc, spec as Row, vars));
        break;
      case '$unionWith': {
        const union = spec as {
          coll: FakeRewardsCollection;
          pipeline: Stage[];
        };
        docs = docs.concat(
          runPipeline(db, collection(db, union.coll), union.pipeline, vars),
        );
        break;
      }
      case '$lookup': {
        const lookup = spec as Row;
        const from = collection(db, lookup.from as FakeRewardsCollection);
        docs = docs.map((doc) => {
          if (lookup.pipeline) {
            const letVars: Vars = { ...vars };
            for (const [key, value] of Object.entries(
              (lookup.let ?? {}) as Row,
            )) {
              letVars[key] = expr(value, doc, vars);
            }
            return {
              ...doc,
              [String(lookup.as)]: runPipeline(
                db,
                from,
                lookup.pipeline as Stage[],
                letVars,
              ),
            };
          }
          const local = fieldOf(doc, String(lookup.localField));
          return {
            ...doc,
            [String(lookup.as)]: from
              .filter((row) =>
                sameJoinValue(fieldOf(row, String(lookup.foreignField)), local),
              )
              .map(clone),
          };
        });
        break;
      }
      case '$unwind':
        docs = unwind(docs, spec);
        break;
      case '$set':
      case '$addFields':
        docs = docs.map((doc) => {
          const out = { ...doc };
          for (const [key, value] of Object.entries(spec as Row)) {
            const result = expr(value, doc, vars);
            if (result === undefined) delete out[key];
            else out[key] = result;
          }
          return out;
        });
        break;
      case '$unset': {
        const fields = Array.isArray(spec) ? spec : [spec];
        docs = docs.map((doc) => {
          const out = { ...doc };
          for (const field of fields) delete out[String(field)];
          return out;
        });
        break;
      }
      case '$group':
        docs = group(docs, spec as Row, vars);
        break;
      case '$facet':
        docs = [
          Object.fromEntries(
            Object.entries(spec as Record<string, Stage[]>).map(
              ([key, stages]) => [key, runPipeline(db, docs, stages, vars)],
            ),
          ),
        ];
        break;
      case '$sort':
        docs = sortRows(docs, spec as Record<string, 1 | -1>);
        break;
      case '$skip':
        docs = docs.slice(Number(spec));
        break;
      case '$limit':
        docs = docs.slice(0, Number(spec));
        break;
      case '$count':
        docs = docs.length ? [{ [String(spec)]: docs.length }] : [];
        break;
      default:
        throw new Error(`the fake rewards store runs no ${name}`);
    }
  }
  return docs;
}

function collection(db: FakeRewardsDb, name: FakeRewardsCollection): Row[] {
  const rows = db[name];
  if (!rows) throw new Error(`the fake rewards store has no ${String(name)}`);
  return rows;
}

export type FakeRewardsReadOptions = {
  /** Every read rejects, as a store that is down. */
  down?: boolean;
  /** Server time each reward credit takes to read, for `maxTimeMS`. */
  msPerRow?: number;
};

function unavailable(): Error {
  return new Error('database unavailable');
}

/** `WalletAdjustment.aggregate(pipeline, options).exec()` over `db`. */
export function fakeWalletAdjustmentModel(
  db: FakeRewardsDb,
  options: FakeRewardsReadOptions = {},
) {
  return {
    aggregate(pipeline: Stage[], aggregateOptions?: { maxTimeMS?: number }) {
      const run = async (): Promise<Row[]> => {
        if (options.down) throw unavailable();
        const limit = aggregateOptions?.maxTimeMS;
        if (
          options.msPerRow !== undefined &&
          limit !== undefined &&
          db.walletadjustments.length * options.msPerRow > limit
        ) {
          throw Object.assign(new Error('operation exceeded time limit'), {
            code: 50,
            codeName: 'MaxTimeMSExpired',
          });
        }
        return runPipeline(db, db.walletadjustments, pipeline, {});
      };
      return {
        exec: run,
        then: <T>(
          onFulfilled: (rows: Row[]) => T,
          onRejected?: (error: unknown) => T,
        ) => run().then(onFulfilled, onRejected),
      };
    },
  };
}

/** What a read answers without `.lean()`: a document, not a plain row. */
class FakeMemberDocument {
  constructor(row: Row) {
    Object.assign(this, row);
  }

  toObject(): Row {
    return { ...this } as Row;
  }
}

function castId(value: unknown): Types.ObjectId {
  if (isId(value)) return value;
  if (typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)) {
    return new Types.ObjectId(value);
  }
  throw Object.assign(
    new Error(`Cast to ObjectId failed for "${String(value)}"`),
    {
      name: 'CastError',
    },
  );
}

/** `User.findById(id)` and `findOne(filter)`, each with `.lean()`. */
export function fakeUserModel(
  db: FakeRewardsDb,
  options: FakeRewardsReadOptions = {},
) {
  const query = (find: () => Row | undefined) => {
    let lean = false;
    const run = async (): Promise<unknown> => {
      if (options.down) throw unavailable();
      const row = find();
      if (!row) return null;
      return lean ? clone(row) : new FakeMemberDocument(clone(row));
    };
    const chain = {
      lean() {
        lean = true;
        return chain;
      },
      exec: run,
      then: <T>(
        onFulfilled: (value: unknown) => T,
        onRejected?: (error: unknown) => T,
      ) => run().then(onFulfilled, onRejected),
    };
    return chain;
  };
  return {
    findById(id: unknown) {
      const cast = castId(id);
      return query(() =>
        db.users.find((row) => isId(row._id) && row._id.equals(cast)),
      );
    },
    findOne(filter: Row = {}) {
      return query(() => db.users.find((row) => matches(row, filter, {})));
    },
  };
}
