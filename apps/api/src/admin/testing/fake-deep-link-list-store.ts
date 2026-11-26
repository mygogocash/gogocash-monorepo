import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * An in-memory stand-in for the one model `MongoAdminDeepLinkListAdapter`
 * holds (Deeplink), with the offers and members its joins read, so the REAL
 * adapter runs the port's contract in CI, where the real-MongoDB spec skips
 * (#6402 Part 31).
 *
 * `aggregate(pipeline)` answers the pipeline the adapter sends, awaited as it
 * is (its `then` runs `exec`), the way MongoDB answers it. It reads these
 * stages and refuses any other:
 * - `$lookup` with `from`, `let`, `pipeline` and `as`, and with `from`,
 *   `localField`, `foreignField`, `pipeline` and `as` (an equality join on
 *   the two fields, then the pipeline on the rows it found; a missing local
 *   field is read as null);
 * - `$unwind` of a path: one row per element, none for an empty list or a
 *   missing field;
 * - `$match` with `$expr`, or with a filter (`mongoFilterMatches`);
 * - `$limit`, and `$project` of fields kept (`_id` always kept, a field the
 *   row lacks left absent).
 *
 * Expressions are a field path (`'$f'`), a variable (`'$$v'`), a literal,
 * `$ifNull` (a missing or null value takes the default), `$eq` and `$and`.
 * As on MongoDB, a missing value stays missing: a variable bound to a
 * missing field is missing, `$eq` of two missing values is true and of a
 * missing value and null is false, and values of two types are never equal
 * (an id equals only an equal id). Joined rows are read in stored order.
 * Rows come back as copies; a broken store fails when the pipeline runs.
 */
type Row = Record<string, unknown>;

const STORE_DOWN = 'deep links unavailable';

/** Whether `error` is the failure a broken store raises. */
export function isFakeDeepLinksDown(error: unknown): boolean {
  return error instanceof Error && error.message === STORE_DOWN;
}

function refuse(what: string): never {
  throw new Error(`the fake deep-link model does not take ${what}`);
}

function copy<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Types.ObjectId) return value;
  if (Array.isArray(value)) return value.map((item) => copy(item)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, copy(inner)]),
    ) as T;
  }
  return value;
}

/** `$eq` as MongoDB reads it: same type and value; two missing are equal. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a === null || b === null) return a === b;
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return (
      a instanceof Types.ObjectId && b instanceof Types.ObjectId && a.equals(b)
    );
  }
  if (a instanceof Date || b instanceof Date) {
    return (
      a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
    );
  }
  if (typeof a === 'object' || typeof b === 'object') {
    return refuse('an $eq over objects or lists');
  }
  return a === b;
}

function evaluate(
  expression: unknown,
  row: Row,
  variables: Record<string, unknown>,
): unknown {
  if (typeof expression === 'string') {
    if (expression.startsWith('$$')) {
      const name = expression.slice(2);
      if (!(name in variables)) refuse(`the variable ${name}`);
      return variables[name];
    }
    if (expression.startsWith('$')) {
      const path = expression.slice(1);
      if (path.includes('.')) refuse(`the path ${path}`);
      return row[path];
    }
    return expression;
  }
  if (expression === null || typeof expression !== 'object') return expression;
  const entries = Object.entries(expression);
  if (entries.length !== 1) refuse('an expression of several operators');
  const [operator, args] = entries[0];
  const list = args as unknown[];
  switch (operator) {
    case '$ifNull': {
      if (list.length !== 2) refuse('$ifNull of other than two');
      const value = evaluate(list[0], row, variables);
      return value === undefined || value === null
        ? evaluate(list[1], row, variables)
        : value;
    }
    case '$eq':
      if (list.length !== 2) refuse('$eq of other than two');
      return sameValue(
        evaluate(list[0], row, variables),
        evaluate(list[1], row, variables),
      );
    case '$and':
      return list.every((each) => evaluate(each, row, variables) === true);
    default:
      return refuse(`the operator ${operator}`);
  }
}

function runPipeline(
  rows: Row[],
  pipeline: unknown[],
  collections: Record<string, Row[]>,
  variables: Record<string, unknown> = {},
): Row[] {
  let out = rows;
  for (const stage of pipeline) {
    const entries = Object.entries(stage as Row);
    if (entries.length !== 1) refuse('a stage of several operators');
    const [name, spec] = entries[0] as [string, unknown];
    switch (name) {
      case '$lookup': {
        const lookup = spec as Row;
        const from = collections[lookup.from as string];
        if (!from) refuse(`a $lookup from ${String(lookup.from)}`);
        const as = lookup.as as string;
        const keys = Object.keys(lookup).sort().join();
        out = out.map((row) => {
          let found: Row[];
          if (keys === 'as,from,let,pipeline') {
            const bound = Object.fromEntries(
              Object.entries(lookup.let as Row).map(([key, value]) => [
                key,
                evaluate(value, row, variables),
              ]),
            );
            found = runPipeline(
              from.map((each) => copy(each)),
              lookup.pipeline as unknown[],
              collections,
              bound,
            );
          } else if (keys === 'as,foreignField,from,localField,pipeline') {
            const local = row[lookup.localField as string];
            const wanted = Array.isArray(local)
              ? local
              : [local === undefined ? null : local];
            found = runPipeline(
              from
                .filter((each) =>
                  wanted.some((value) =>
                    sameValue(
                      each[lookup.foreignField as string] ?? null,
                      value,
                    ),
                  ),
                )
                .map((each) => copy(each)),
              lookup.pipeline as unknown[],
              collections,
              variables,
            );
          } else {
            return refuse(`a $lookup of ${keys}`);
          }
          return { ...row, [as]: found };
        });
        break;
      }
      case '$unwind': {
        if (typeof spec !== 'string' || !spec.startsWith('$')) {
          refuse('an $unwind other than a path');
        }
        const path = (spec as string).slice(1);
        out = out.flatMap((row) => {
          const value = row[path];
          if (value === undefined || value === null) return [];
          if (!Array.isArray(value)) return [row];
          return value.map((element) => ({ ...row, [path]: element }));
        });
        break;
      }
      case '$match': {
        const match = spec as Row;
        if ('$expr' in match) {
          if (Object.keys(match).length !== 1) refuse('$expr beside a filter');
          out = out.filter(
            (row) => evaluate(match.$expr, row, variables) === true,
          );
        } else {
          out = out.filter((row) => mongoFilterMatches(row, match));
        }
        break;
      }
      case '$limit':
        if (typeof spec !== 'number') refuse('a $limit other than a number');
        out = out.slice(0, spec);
        break;
      case '$project': {
        const fields = Object.entries(spec as Row);
        if (fields.some(([, keep]) => keep !== 1)) {
          refuse('a $project other than fields kept');
        }
        out = out.map((row) => {
          const kept: Row = { _id: row._id };
          for (const [field] of fields) {
            if (field in row) kept[field] = row[field];
          }
          return kept;
        });
        break;
      }
      default:
        refuse(`the stage ${name}`);
    }
  }
  return out;
}

/** An aggregate awaited as it is: `then` runs `exec`, as Mongoose's does. */
function aggregate(run: () => Row[]): unknown {
  const query = {
    exec: async () => run(),
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => query.exec().then(onFulfilled, onRejected),
  };
  return query;
}

export function fakeDeepLinkListStores() {
  const collections: Record<string, Row[]> = {
    deeplinks: [],
    offers: [],
    users: [],
  };
  const calls: unknown[][] = [];
  return {
    linkModel: {
      aggregate: (...args: unknown[]) => {
        if (args.length !== 1 || !Array.isArray(args[0])) {
          refuse('an aggregate other than (pipeline)');
        }
        calls.push(args);
        return aggregate(() =>
          runPipeline(
            collections.deeplinks.map((row) => copy(row)),
            args[0] as unknown[],
            collections,
          ),
        );
      },
    },
    brokenModel: {
      aggregate: () =>
        aggregate(() => {
          throw new Error(STORE_DOWN);
        }),
    },
    calls,
    clear(): void {
      for (const name of Object.keys(collections)) collections[name] = [];
      calls.length = 0;
    },
    insert(rows: { links?: Row[]; offers?: Row[]; members?: Row[] }): void {
      for (const row of rows.links ?? []) collections.deeplinks.push(copy(row));
      for (const row of rows.offers ?? []) collections.offers.push(copy(row));
      for (const row of rows.members ?? []) collections.users.push(copy(row));
    },
  };
}
