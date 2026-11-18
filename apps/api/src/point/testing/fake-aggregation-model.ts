import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * An in-memory stand-in for a model's `aggregate`, for the #6403 Part 2a
 * port contracts. CI has no MongoDB, so the contracts run the real adapters
 * over this fake, and a mutant of an adapter's pipeline changes what the fake
 * answers as it changes what MongoDB answers.
 *
 * It reads `$match` (with the shared `mongoFilterMatches`, which compares
 * within one type and never casts: an ObjectId matches only an equal
 * ObjectId), `$group`, `$sort` and `$limit`, with MongoDB's meaning as far as
 * the contracts reach:
 * - a `$group` key that is a field path reads a missing field as null; a key
 *   that is an object leaves a missing field out;
 * - `$sum` adds numbers and skips anything else, and a constant counts rows;
 * - `$first` and `$last` read a missing field as null; `$min` and `$max`
 *   skip null and missing values;
 * - `$sort` puts null and missing first, then numbers, then text, and keeps
 *   the input order of equal rows;
 * - group output comes in first-seen order, which MongoDB does not promise
 *   either.
 * Any other stage, accumulator or expression throws, so a pipeline that grows
 * one fails loudly instead of being answered wrong. It has `$last`, `$min`,
 * `$max` and `$cond` so that the mutants that swap them in run here as they
 * run on MongoDB.
 */
type Row = Record<string, unknown>;
type Stage = Record<string, unknown>;

export type FakeAggregationModel = {
  aggregate(pipeline: Stage[]): {
    exec(): Promise<Row[]>;
    then<T>(
      onFulfilled: (rows: Row[]) => T,
      onRejected?: (error: unknown) => T,
    ): Promise<T>;
    catch<T>(onRejected: (error: unknown) => T): Promise<Row[] | T>;
  };
};

/**
 * A model over `rows()`. With `down`, every aggregate rejects as a store
 * that cannot be reached does. The answer is a thenable with `exec` and
 * `catch`, as a Mongoose aggregate is.
 */
export function fakeAggregationModel(
  rows: () => Row[],
  options: { down?: boolean } = {},
): FakeAggregationModel {
  return {
    aggregate(pipeline: Stage[]) {
      const run = async (): Promise<Row[]> => {
        if (options.down) throw new Error('database unavailable');
        return runPipeline(rows(), pipeline);
      };
      return {
        exec: run,
        then: (onFulfilled, onRejected) => run().then(onFulfilled, onRejected),
        catch: (onRejected) => run().catch(onRejected),
      };
    },
  };
}

function runPipeline(input: Row[], pipeline: Stage[]): Row[] {
  let rows = input.map((row) => ({ ...row }));
  for (const stage of pipeline) {
    const [name, spec] = onlyEntry(stage, 'stage');
    switch (name) {
      case '$match':
        rows = rows.filter((row) =>
          mongoFilterMatches(row, spec as Record<string, unknown>),
        );
        break;
      case '$group':
        rows = group(rows, spec as Record<string, unknown>);
        break;
      case '$sort':
        rows = sort(rows, spec as Record<string, number>);
        break;
      case '$limit':
        rows = rows.slice(0, Number(spec));
        break;
      default:
        throw new Error(`the fake aggregation does not read ${name}`);
    }
  }
  return rows;
}

function onlyEntry(value: unknown, what: string): [string, unknown] {
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length !== 1) {
    throw new Error(`the fake aggregation expects one key per ${what}`);
  }
  return entries[0];
}

function fieldPath(row: Row, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (value, key) =>
        value !== null && typeof value === 'object'
          ? (value as Row)[key]
          : undefined,
      row,
    );
}

/** An expression's value for one row; undefined is a missing field. */
function evaluate(expression: unknown, row: Row): unknown {
  if (typeof expression === 'string') {
    if (expression.startsWith('$$')) {
      throw new Error(`the fake aggregation does not read ${expression}`);
    }
    return expression.startsWith('$')
      ? fieldPath(row, expression.slice(1))
      : expression;
  }
  if (
    expression === null ||
    typeof expression !== 'object' ||
    expression instanceof Date ||
    expression instanceof Types.ObjectId
  ) {
    return expression;
  }
  const keys = Object.keys(expression);
  if (keys.length === 1 && keys[0].startsWith('$')) {
    const [operator, args] = onlyEntry(expression, 'expression');
    const list = args as unknown[];
    switch (operator) {
      case '$cond':
        return evaluate(list[0], row)
          ? evaluate(list[1], row)
          : evaluate(list[2], row);
      case '$eq':
        return sameValue(evaluate(list[0], row), evaluate(list[1], row));
      default:
        throw new Error(`the fake aggregation does not read ${operator}`);
    }
  }
  const out: Row = {};
  for (const [key, inner] of Object.entries(expression)) {
    const value = evaluate(inner, row);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function sameValue(left: unknown, right: unknown): boolean {
  if (left instanceof Types.ObjectId || right instanceof Types.ObjectId) {
    return (
      left instanceof Types.ObjectId &&
      right instanceof Types.ObjectId &&
      left.equals(right)
    );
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

/** A group key as text, keeping types apart: 1 and '1' are two groups. */
function keyText(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) => {
    if (inner instanceof Types.ObjectId) return { $oid: inner.toHexString() };
    if (typeof inner === 'string') return `s:${inner}`;
    return inner;
  });
}

type Accumulator = { operator: string; argument: unknown };

function accumulators(
  spec: Record<string, unknown>,
): Array<[string, Accumulator]> {
  return Object.entries(spec)
    .filter(([field]) => field !== '_id')
    .map(([field, definition]) => {
      const [operator, argument] = onlyEntry(definition, 'accumulator');
      if (!['$sum', '$first', '$last', '$min', '$max'].includes(operator)) {
        throw new Error(`the fake aggregation does not read ${operator}`);
      }
      return [field, { operator, argument }];
    });
}

function group(rows: Row[], spec: Record<string, unknown>): Row[] {
  const fields = accumulators(spec);
  const groups = new Map<string, { id: unknown; members: Row[] }>();
  for (const row of rows) {
    let id = evaluate(spec._id, row);
    if (id === undefined) id = null;
    const text = keyText(id);
    const found = groups.get(text);
    if (found) found.members.push(row);
    else groups.set(text, { id, members: [row] });
  }
  return [...groups.values()].map(({ id, members }) => {
    const out: Row = { _id: id };
    for (const [field, { operator, argument }] of fields) {
      const values = members.map((member) => evaluate(argument, member));
      out[field] = accumulate(operator, values);
    }
    return out;
  });
}

function accumulate(operator: string, values: unknown[]): unknown {
  const present = values.filter(
    (value) => value !== undefined && value !== null,
  );
  switch (operator) {
    case '$sum':
      return values.reduce<number>(
        (total, value) => (typeof value === 'number' ? total + value : total),
        0,
      );
    case '$first':
      return values.length > 0 ? (values[0] ?? null) : null;
    case '$last':
      return values.length > 0 ? (values[values.length - 1] ?? null) : null;
    case '$min':
      return present.length > 0 ? [...present].sort(compare)[0] : null;
    case '$max':
      return present.length > 0
        ? [...present].sort(compare)[present.length - 1]
        : null;
    default:
      throw new Error(`the fake aggregation does not read ${operator}`);
  }
}

function typeRank(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number') return 1;
  if (typeof value === 'string') return 2;
  throw new Error(`the fake aggregation does not sort a ${typeof value}`);
}

function compare(left: unknown, right: unknown): number {
  const rankDifference = typeRank(left) - typeRank(right);
  if (rankDifference !== 0) return rankDifference;
  if (typeof left === 'number' && typeof right === 'number') {
    return left - right;
  }
  if (typeof left === 'string' && typeof right === 'string') {
    return left < right ? -1 : left > right ? 1 : 0;
  }
  return 0;
}

function sort(rows: Row[], spec: Record<string, number>): Row[] {
  const keys = Object.entries(spec);
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      for (const [path, direction] of keys) {
        const order = compare(
          fieldPath(left.row, path),
          fieldPath(right.row, path),
        );
        if (order !== 0) return direction < 0 ? -order : order;
      }
      return left.index - right.index;
    })
    .map(({ row }) => row);
}
