import { Types } from 'mongoose';

/**
 * An in-memory stand-in for the three collections the inbox list reads
 * (`support_threads`, `support_messages`, `users`), for the #6468 Part 7a
 * port contract and adapter spec. CI has no MongoDB, so they run the real
 * `MongoSupportInboxListAdapter` over the two models this hands out, and a
 * mutant of an adapter's query changes what this answers as it changes what
 * MongoDB answers.
 *
 * It compares as MongoDB does and never casts: an ObjectId equals only an
 * equal ObjectId, a Date only an equal Date, a string only an equal string,
 * and a range operator compares within one type only. A `null` in a query
 * matches a missing field. The one cast is Mongoose's own on a `find`: an
 * `_id` given as 24 hex characters becomes an ObjectId, and anything else
 * there throws, as a cast error does. An aggregate is not cast, as Mongoose
 * does not cast a pipeline.
 *
 * It reads only what the list's reads send: `$match` (equality, `$ne`,
 * `$in`, `$nin`, `$lt`, `$elemMatch`, `$regex` with `$options`, `$or`),
 * `$lookup` with a pipeline, `$unionWith`, `$addFields` (`$ifNull`,
 * `$toString`), `$project`, `$sort` (MongoDB's order across types, stable
 * within a tie) and `$limit`; for the side-menu counts (#6468 Part 7b)
 * `$count` (no row at all for no input, as MongoDB answers), `$group` by one
 * field (null and missing one group, an id and its hex text two, groups in
 * the order first seen, which MongoDB does not promise) and `$facet` (one row
 * even for no input); `find` with `sort`, `limit`, `select` and `lean`; and
 * the option `maxTimeMS`. Anything else throws, so a read that grows an
 * operator fails loudly instead of being answered wrong.
 *
 * Every read is logged as it is sent (`calls`), with its filter or pipeline,
 * options, projection, sort, limit and whether it was lean, so a spec can
 * pin what no answer shows. A read that never called `lean()` answers
 * documents, not plain rows.
 */

type Row = Record<string, unknown>;

export type FakeInboxCall = {
  collection: 'support_threads' | 'users';
  op: 'find' | 'aggregate';
  filter?: Row;
  select?: Row;
  sort?: Row;
  limit?: number;
  lean?: boolean;
  pipeline?: Row[];
  options?: Row;
};

export type FakeSupportInboxListStore = {
  /** The thread model: `find(...).sort().limit().lean()` and `aggregate`. */
  threads: unknown;
  /** The member model: `find(...).select().lean()`. */
  users: unknown;
  /** The stored rows of each collection, writable by a test. */
  collections: Record<'support_threads' | 'support_messages' | 'users', Row[]>;
  /** Every read sent, in order. */
  calls: FakeInboxCall[];
  /** Empties the collections and the call log. */
  reset(): void;
};

/** A document as a read without `lean()` answers it: not a plain object. */
class FakeDocument {
  constructor(fields: Row) {
    Object.assign(this, fields);
  }
  toObject(): Row {
    return { ...(this as unknown as Row) };
  }
}

const isObjectId = (value: unknown): value is Types.ObjectId =>
  value instanceof Types.ObjectId;

const isMissing = (value: unknown) => value === undefined || value === null;

/** MongoDB's order of types: null and missing, numbers, text, objects, arrays, ids, booleans, dates. */
function typeRank(value: unknown): number {
  if (isMissing(value)) return 1;
  if (typeof value === 'number') return 2;
  if (typeof value === 'string') return 3;
  if (isObjectId(value)) return 7;
  if (typeof value === 'boolean') return 8;
  if (value instanceof Date) return 9;
  if (Array.isArray(value)) return 5;
  if (typeof value === 'object') return 4;
  throw new Error(`fake: cannot order a ${typeof value}`);
}

function compareValues(left: unknown, right: unknown): number {
  const rank = typeRank(left) - typeRank(right);
  if (rank !== 0) return rank;
  if (isMissing(left)) return 0;
  if (isObjectId(left)) {
    const [a, b] = [
      left.toHexString(),
      (right as Types.ObjectId).toHexString(),
    ];
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (left instanceof Date) {
    return left.getTime() - (right as Date).getTime();
  }
  if (typeof left === 'number' || typeof left === 'string') {
    const b = right as number | string;
    return left < b ? -1 : left > b ? 1 : 0;
  }
  if (typeof left === 'boolean') return Number(left) - Number(right);
  throw new Error('fake: cannot order objects or arrays');
}

/** A `$group` key's equality: null and missing are one key, else one type and one value. */
function sameGroupKey(left: unknown, right: unknown): boolean {
  if (isMissing(left) || isMissing(right)) {
    return isMissing(left) && isMissing(right);
  }
  return typeRank(left) === typeRank(right) && compareValues(left, right) === 0;
}

/** Equality within one type; `null` equals only null or missing. */
function sameValue(value: unknown, operand: unknown): boolean {
  if (isMissing(operand)) return isMissing(value);
  if (isMissing(value)) return false;
  if (typeRank(value) !== typeRank(operand)) return false;
  if (
    typeof operand === 'object' &&
    !isObjectId(operand) &&
    !(operand instanceof Date)
  ) {
    throw new Error('fake: equality on an object or array is not read');
  }
  return compareValues(value, operand) === 0;
}

/**
 * The values a dotted path reaches, as MongoDB walks it: through each element
 * of an array on the way, and an array at the end stands for itself and for
 * each of its elements. Nothing reached is one missing value.
 */
function valuesAt(row: Row, path: string): unknown[] {
  let current: unknown[] = [row];
  for (const key of path.split('.')) {
    const next: unknown[] = [];
    for (const value of current) {
      const items = Array.isArray(value) ? value : [value];
      for (const item of items) {
        if (
          item !== null &&
          typeof item === 'object' &&
          !isObjectId(item) &&
          !(item instanceof Date)
        ) {
          if (key in (item as Row)) next.push((item as Row)[key]);
        }
      }
    }
    current = next;
  }
  if (current.length === 0) return [undefined];
  return current.flatMap((value) =>
    Array.isArray(value) ? [value, ...value] : [value],
  );
}

function isOperatorObject(condition: unknown): condition is Row {
  return (
    condition !== null &&
    typeof condition === 'object' &&
    !Array.isArray(condition) &&
    !isObjectId(condition) &&
    !(condition instanceof Date) &&
    Object.keys(condition).some((key) => key.startsWith('$'))
  );
}

function fieldMatches(row: Row, path: string, condition: unknown): boolean {
  const values = valuesAt(row, path);
  if (!isOperatorObject(condition)) {
    return values.some((value) => sameValue(value, condition));
  }
  return Object.entries(condition).every(([operator, operand]) => {
    switch (operator) {
      case '$ne':
        return !values.some((value) => sameValue(value, operand));
      case '$in':
        return (operand as unknown[]).some((option) =>
          values.some((value) => sameValue(value, option)),
        );
      case '$nin':
        return !(operand as unknown[]).some((option) =>
          values.some((value) => sameValue(value, option)),
        );
      case '$lt':
        return values.some(
          (value) =>
            !isMissing(value) &&
            typeRank(value) === typeRank(operand) &&
            compareValues(value, operand) < 0,
        );
      case '$elemMatch': {
        const own = valuesAt(row, path).filter(Array.isArray);
        return own.some((array) =>
          (array as unknown[]).some(
            (item) =>
              item !== null &&
              typeof item === 'object' &&
              matches(item as Row, operand as Row),
          ),
        );
      }
      case '$regex': {
        const pattern = new RegExp(
          String(operand),
          String((condition as Row).$options ?? ''),
        );
        return values.some(
          (value) => typeof value === 'string' && pattern.test(value),
        );
      }
      case '$options':
        if (!('$regex' in condition)) throw new Error('fake: $options alone');
        return true;
      default:
        throw new Error(`fake: unsupported operator ${operator}`);
    }
  });
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Row[]).some((branch) => matches(row, branch));
    }
    if (key.startsWith('$')) throw new Error(`fake: unsupported ${key}`);
    return fieldMatches(row, key, condition);
  });
}

function evaluate(row: Row, expression: unknown): unknown {
  if (typeof expression === 'string' && expression.startsWith('$')) {
    const [value] = valuesAt(row, expression.slice(1));
    return value;
  }
  if (isOperatorObject(expression)) {
    const [[operator, argument], ...rest] = Object.entries(expression);
    if (rest.length > 0) throw new Error('fake: one operator per expression');
    if (operator === '$ifNull') {
      const parts = argument as unknown[];
      for (const part of parts.slice(0, -1)) {
        const value = evaluate(row, part);
        if (!isMissing(value)) return value;
      }
      return evaluate(row, parts[parts.length - 1]);
    }
    if (operator === '$toString') {
      const value = evaluate(row, argument);
      if (isMissing(value)) return null;
      if (isObjectId(value)) return value.toHexString();
      if (typeof value === 'string') return value;
      throw new Error('fake: $toString reads ids and text only');
    }
    throw new Error(`fake: unsupported expression ${operator}`);
  }
  throw new Error('fake: only field paths and operators are evaluated');
}

function project(row: Row, spec: Row): Row {
  const values = Object.entries(spec);
  if (values.some(([, value]) => value !== 0 && value !== 1)) {
    throw new Error('fake: $project takes 0 and 1 only');
  }
  const including = values.some(([key, value]) => key !== '_id' && value === 1);
  if (!including) {
    const out = { ...row };
    for (const [key] of values) delete out[key];
    return out;
  }
  const out: Row = {};
  if (spec._id !== 0 && '_id' in row) out._id = row._id;
  for (const [key, value] of values) {
    if (key !== '_id' && value === 1 && key in row) out[key] = row[key];
  }
  return out;
}

function sortRows(rows: Row[], spec: Row): Row[] {
  const keys = Object.entries(spec);
  for (const [, direction] of keys) {
    if (direction !== 1 && direction !== -1) {
      throw new Error('fake: a sort direction is 1 or -1');
    }
  }
  // Array.prototype.sort is stable: a tie keeps the order it came in.
  return [...rows].sort((a, b) => {
    for (const [key, direction] of keys) {
      const [left] = valuesAt(a, key);
      const [right] = valuesAt(b, key);
      const order = compareValues(left, right);
      if (order !== 0) return order * (direction as number);
    }
    return 0;
  });
}

const ALLOWED_AGGREGATE_OPTIONS = new Set(['maxTimeMS']);

/** Mongoose's cast of an `_id` in a `find` filter: hex becomes an ObjectId. */
function castId(value: unknown): unknown {
  if (isObjectId(value)) return value;
  if (typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)) {
    return new Types.ObjectId(value);
  }
  throw Object.assign(
    new Error(`Cast to ObjectId failed for value "${String(value)}"`),
    { name: 'CastError' },
  );
}

function castFindFilter(filter: Row): Row {
  const out: Row = { ...filter };
  const id = filter._id;
  if (id === undefined) return out;
  if (isOperatorObject(id)) {
    const cast: Row = {};
    for (const [operator, operand] of Object.entries(id)) {
      if (operator !== '$in') {
        throw new Error(`fake: the _id cast reads $in only, not ${operator}`);
      }
      cast.$in = (operand as unknown[]).map(castId);
    }
    out._id = cast;
  } else {
    out._id = castId(id);
  }
  return out;
}

export function fakeSupportInboxListStore(
  options: { down?: boolean } = {},
): FakeSupportInboxListStore {
  const collections: FakeSupportInboxListStore['collections'] = {
    support_threads: [],
    support_messages: [],
    users: [],
  };
  const calls: FakeInboxCall[] = [];
  const down = () => {
    if (options.down) throw new Error('fake: the database is down');
  };

  const collection = (name: string): Row[] => {
    if (!(name in collections)) throw new Error(`fake: no collection ${name}`);
    return collections[name as keyof typeof collections];
  };

  function runPipeline(input: Row[], pipeline: Row[]): Row[] {
    let rows = input.map((row) => ({ ...row }));
    for (const stage of pipeline) {
      const entries = Object.entries(stage);
      if (entries.length !== 1) throw new Error('fake: one key per stage');
      const [[name, spec]] = entries;
      switch (name) {
        case '$match':
          rows = rows.filter((row) => matches(row, spec as Row));
          break;
        case '$sort':
          rows = sortRows(rows, spec as Row);
          break;
        case '$limit':
          if (!Number.isInteger(spec) || (spec as number) < 1) {
            throw new Error('fake: $limit takes a positive whole number');
          }
          rows = rows.slice(0, spec as number);
          break;
        case '$project':
          rows = rows.map((row) => project(row, spec as Row));
          break;
        case '$addFields':
          rows = rows.map((row) => {
            const next = { ...row };
            for (const [key, expression] of Object.entries(spec as Row)) {
              next[key] = evaluate(row, expression);
            }
            return next;
          });
          break;
        case '$lookup': {
          const lookup = spec as Row;
          const known = [
            'from',
            'localField',
            'foreignField',
            'pipeline',
            'as',
          ];
          for (const key of Object.keys(lookup)) {
            if (!known.includes(key)) throw new Error(`fake: $lookup ${key}`);
          }
          const foreign = collection(String(lookup.from));
          const inner = (lookup.pipeline as Row[] | undefined) ?? [];
          rows = rows.map((row) => {
            const [local] = valuesAt(row, String(lookup.localField));
            const joined = foreign.filter((other) => {
              const [value] = valuesAt(other, String(lookup.foreignField));
              return isMissing(local)
                ? isMissing(value)
                : sameValue(value, local);
            });
            return {
              ...row,
              [String(lookup.as)]: runPipeline(joined, inner),
            };
          });
          break;
        }
        case '$unionWith': {
          const union = spec as Row;
          for (const key of Object.keys(union)) {
            if (key !== 'coll' && key !== 'pipeline') {
              throw new Error(`fake: $unionWith ${key}`);
            }
          }
          rows = [
            ...rows,
            ...runPipeline(
              collection(String(union.coll)),
              (union.pipeline as Row[] | undefined) ?? [],
            ),
          ];
          break;
        }
        case '$count': {
          if (
            typeof spec !== 'string' ||
            spec === '' ||
            spec.startsWith('$') ||
            spec.includes('.')
          ) {
            throw new Error('fake: $count takes a field name');
          }
          // MongoDB answers no row at all when nothing reaches a $count.
          rows = rows.length === 0 ? [] : [{ [spec]: rows.length }];
          break;
        }
        case '$group': {
          const group = spec as Row;
          const by = group._id;
          if (
            Object.keys(group).length !== 1 ||
            typeof by !== 'string' ||
            !by.startsWith('$')
          ) {
            throw new Error('fake: $group by one field path only');
          }
          const keys: unknown[] = [];
          for (const row of rows) {
            const [value] = valuesAt(row, by.slice(1));
            const key = isMissing(value) ? null : value;
            if (!keys.some((seen) => sameGroupKey(seen, key))) keys.push(key);
          }
          rows = keys.map((key) => ({ _id: key }));
          break;
        }
        case '$facet': {
          const facets = spec as Row;
          const out: Row = {};
          for (const [name, inner] of Object.entries(facets)) {
            if (!Array.isArray(inner)) {
              throw new Error(`fake: $facet ${name} is not a pipeline`);
            }
            out[name] = runPipeline(rows, inner as Row[]);
          }
          // One row, even when no row came in.
          rows = [out];
          break;
        }
        default:
          throw new Error(`fake: unsupported stage ${name}`);
      }
    }
    return rows;
  }

  /** A `find` query: its chain is recorded, and it runs when awaited. */
  function findQuery(
    name: 'support_threads' | 'users',
    filter: Row,
    allowed: ReadonlySet<string>,
  ) {
    const call: FakeInboxCall = {
      collection: name,
      op: 'find',
      filter,
      lean: false,
    };
    const run = async (): Promise<unknown> => {
      calls.push(call);
      down();
      let rows = collection(name).filter((row) =>
        matches(row, castFindFilter(filter)),
      );
      if (call.sort) rows = sortRows(rows, call.sort);
      if (call.limit !== undefined) {
        if (!Number.isInteger(call.limit) || call.limit < 1) {
          throw new Error('fake: limit takes a positive whole number');
        }
        rows = rows.slice(0, call.limit);
      }
      if (call.select) rows = rows.map((row) => project(row, call.select!));
      return rows.map((row) =>
        call.lean ? { ...row } : new FakeDocument(row),
      );
    };
    const query = {
      sort(spec: Row) {
        if (!allowed.has('sort')) throw new Error('fake: no sort here');
        call.sort = spec;
        return query;
      },
      limit(n: number) {
        if (!allowed.has('limit')) throw new Error('fake: no limit here');
        call.limit = n;
        return query;
      },
      select(spec: Row) {
        if (!allowed.has('select')) throw new Error('fake: no select here');
        call.select = spec;
        return query;
      },
      lean(...rest: unknown[]) {
        if (rest.length > 0) throw new Error('fake: lean takes no options');
        call.lean = true;
        return query;
      },
      then<T, E>(
        onFulfilled?: (value: unknown) => T | PromiseLike<T>,
        onRejected?: (reason: unknown) => E | PromiseLike<E>,
      ) {
        return run().then(onFulfilled, onRejected);
      },
    };
    return query;
  }

  const threads = {
    find(filter: Row, ...rest: unknown[]) {
      if (rest.length > 0) throw new Error('fake: find takes a filter only');
      return findQuery('support_threads', filter, new Set(['sort', 'limit']));
    },
    aggregate(pipeline: Row[], ...rest: unknown[]) {
      if (rest.length > 1) throw new Error('fake: aggregate takes one options');
      const [aggregateOptions] = rest as [Row | undefined];
      for (const key of Object.keys(aggregateOptions ?? {})) {
        if (!ALLOWED_AGGREGATE_OPTIONS.has(key)) {
          throw new Error(`fake: aggregate option ${key}`);
        }
      }
      const call: FakeInboxCall = {
        collection: 'support_threads',
        op: 'aggregate',
        pipeline,
        ...(rest.length > 0 ? { options: aggregateOptions } : {}),
      };
      const run = async (): Promise<Row[]> => {
        calls.push(call);
        down();
        return runPipeline(collection('support_threads'), pipeline);
      };
      return {
        then<T, E>(
          onFulfilled?: (value: Row[]) => T | PromiseLike<T>,
          onRejected?: (reason: unknown) => E | PromiseLike<E>,
        ) {
          return run().then(onFulfilled, onRejected);
        },
      };
    },
  };

  const users = {
    find(filter: Row, ...rest: unknown[]) {
      if (rest.length > 0) throw new Error('fake: find takes a filter only');
      return findQuery('users', filter, new Set(['select']));
    },
  };

  return {
    threads,
    users,
    collections,
    calls,
    reset() {
      for (const rows of Object.values(collections)) rows.length = 0;
      calls.length = 0;
    },
  };
}
