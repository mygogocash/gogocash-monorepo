import { isDeepStrictEqual } from 'node:util';
import { createConnection, mongo, Types, type Collection } from 'mongoose';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import type { PointLedgerSeed } from '../point-ledger-read.port.contract';
import { Point, PointSchema } from '../schemas/point.schema';
import { Quest, QuestSchema } from '../schemas/quest.schema';
import {
  ReferralPayout,
  ReferralPayoutSchema,
} from '../schemas/referral-payout.schema';

/**
 * In-memory collections for the PointLedgerReadPort contract's CI leg
 * (#6403 Part 11c-1). The shipped `MongoPointLedgerReadAdapter` runs over
 * Mongoose models on a connection that never opens, whose driver collections
 * are replaced by these stand-ins, so Mongoose builds, casts, hydrates and
 * populates each query as it does on MongoDB.
 *
 * Each stand-in reads what the adapter sends and nothing more: `findOne` and
 * `find` with an inclusion projection (an `_id: 0` exclusion beside it), a
 * one-key sort and `maxTimeMS`; `distinct`; and `aggregate` with `$match`,
 * `$lookup` (equality on one field), `$unwind`, `$group` (`_id: null`, `$sum`
 * and `$push`) and `$project`. Anything else throws, so a query that grows a
 * stage or an option fails loudly instead of being answered wrong. Filters
 * are read with the shared `mongoFilterMatches`, which never casts.
 */

type Row = Record<string, unknown>;

function copy<T extends Row>(row: T): T {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row)) as T;
}

const refused = () =>
  Object.assign(new Error('fixture read refused'), { code: 2 });
const timedOut = () =>
  Object.assign(new Error('operation exceeded time limit'), {
    code: 50,
    codeName: 'MaxTimeMSExpired',
  });

/** `{ f: { $eq: v } }` reads as `{ f: v }`; the shared matcher has no `$eq`. */
function withoutEq(filter: unknown): unknown {
  if (Array.isArray(filter)) return filter.map(withoutEq);
  if (
    filter === null ||
    typeof filter !== 'object' ||
    filter instanceof Date ||
    filter instanceof RegExp ||
    filter instanceof Types.ObjectId
  ) {
    return filter;
  }
  const keys = Object.keys(filter);
  if (keys.length === 1 && keys[0] === '$eq') {
    return (filter as Row).$eq;
  }
  return Object.fromEntries(
    Object.entries(filter).map(([key, value]) => [key, withoutEq(value)]),
  );
}

function matches(row: Row, filter: unknown): boolean {
  return mongoFilterMatches(row, (withoutEq(filter) ?? {}) as Row);
}

function valueAt(row: Row, path: string): unknown {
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

/** BSON equality as `$lookup` and `distinct` read it (no cross-type match). */
function sameValue(left: unknown, right: unknown): boolean {
  if (left instanceof Types.ObjectId || right instanceof Types.ObjectId) {
    return (
      left instanceof Types.ObjectId &&
      right instanceof Types.ObjectId &&
      left.equals(right)
    );
  }
  return isDeepStrictEqual(left, right);
}

/** An inclusion projection, with `_id` kept unless it is `0`. */
function project(row: Row, projection: unknown): Row {
  if (projection === undefined) return row;
  const spec = projection as Record<string, unknown>;
  const included = Object.entries(spec).filter(([key]) => key !== '_id');
  if (!included.every(([, value]) => value === 1 || value === true)) {
    throw new Error('the stand-in reads only an inclusion projection');
  }
  if (spec._id !== undefined && spec._id !== 0 && spec._id !== 1) {
    throw new Error('the stand-in reads _id as 0 or 1 only');
  }
  const keep = new Set(included.map(([key]) => key));
  if (spec._id !== 0) keep.add('_id');
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => keep.has(key)),
  );
}

const SORT_RANK = { null: 1, number: 2, string: 3, objectId: 4, date: 5 };

function sortRank(value: unknown): number {
  if (value == null) return SORT_RANK.null;
  if (typeof value === 'number') return SORT_RANK.number;
  if (typeof value === 'string') return SORT_RANK.string;
  if (value instanceof Types.ObjectId) return SORT_RANK.objectId;
  if (value instanceof Date) return SORT_RANK.date;
  throw new Error('the stand-in does not sort this value');
}

function compare(left: unknown, right: unknown): number {
  const rank = sortRank(left) - sortRank(right);
  if (rank !== 0) return rank;
  if (left == null) return 0;
  const a =
    left instanceof Date
      ? left.getTime()
      : left instanceof Types.ObjectId
        ? left.toHexString()
        : left;
  const b =
    right instanceof Date
      ? right.getTime()
      : right instanceof Types.ObjectId
        ? right.toHexString()
        : right;
  return (a as number | string) < (b as number | string)
    ? -1
    : (a as number | string) > (b as number | string)
      ? 1
      : 0;
}

type ReadOptions = {
  projection?: unknown;
  sort?: Record<string, number>;
  maxTimeMS?: number;
  limit?: number;
};

const KNOWN_OPTIONS = new Set(['projection', 'sort', 'maxTimeMS', 'limit']);

type Tables = Record<string, Row[]>;

type StoreState = {
  broken: boolean;
  /** Server time each stored row of `points` costs a read, as the slow view. */
  msPerPointRow: number;
};

function readRows(
  rows: Row[],
  filter: unknown,
  options: ReadOptions | undefined,
  state: StoreState,
  name: string,
): Row[] {
  if (state.broken) throw refused();
  for (const key of Object.keys(options ?? {})) {
    if (!KNOWN_OPTIONS.has(key)) {
      throw new Error(`the stand-in does not read the option ${key}`);
    }
  }
  if (name === 'points' && state.msPerPointRow > 0) {
    const cost = rows.length * state.msPerPointRow;
    if (options?.maxTimeMS !== undefined && cost > options.maxTimeMS) {
      throw timedOut();
    }
  }
  let found = rows.filter((row) => matches(row, filter));
  const sort = Object.entries(options?.sort ?? {});
  if (sort.length > 1) throw new Error('the stand-in sorts by one key');
  if (sort.length === 1) {
    const [key, direction] = sort[0];
    if (direction !== 1 && direction !== -1) {
      throw new Error('the stand-in sorts by 1 or -1');
    }
    found = found
      .map((row, index) => ({ row, index }))
      .sort(
        (left, right) =>
          direction *
            compare(valueAt(left.row, key), valueAt(right.row, key)) ||
          left.index - right.index,
      )
      .map(({ row }) => row);
  }
  if (options?.limit) found = found.slice(0, options.limit);
  return found.map((row) => copy(project(row, options?.projection)));
}

function lookup(rows: Row[], spec: Row, tables: Tables): Row[] {
  const { from, localField, foreignField, as, ...rest } = spec as Record<
    string,
    string
  >;
  if (Object.keys(rest).length > 0) {
    throw new Error('the stand-in reads a $lookup on one field only');
  }
  const foreign = tables[from] ?? [];
  return rows.map((row) => {
    // A missing local value matches a foreign row whose field is missing or null.
    const local = valueAt(row, localField) ?? null;
    const joined = foreign.filter((other) => {
      const value = valueAt(other, foreignField) ?? null;
      return Array.isArray(local)
        ? local.some((each) => sameValue(value, each))
        : sameValue(value, local);
    });
    return { ...row, [as]: joined.map((other) => copy(other)) };
  });
}

function unwind(rows: Row[], spec: Row): Row[] {
  const { path, preserveNullAndEmptyArrays, ...rest } = spec as {
    path: string;
    preserveNullAndEmptyArrays?: boolean;
  };
  if (Object.keys(rest).length > 0 || !path.startsWith('$')) {
    throw new Error('the stand-in reads $unwind with a path only');
  }
  const field = path.slice(1);
  return rows.flatMap((row) => {
    const value = row[field];
    if (Array.isArray(value) && value.length > 0) {
      return value.map((each) => ({ ...row, [field]: each }));
    }
    if (!preserveNullAndEmptyArrays) return [];
    if (Array.isArray(value) || value === undefined) {
      const { [field]: _dropped, ...kept } = row;
      void _dropped;
      return [kept];
    }
    return [row];
  });
}

function evaluate(expression: unknown, row: Row): unknown {
  if (typeof expression === 'string' && expression.startsWith('$')) {
    return valueAt(row, expression.slice(1));
  }
  if (
    expression !== null &&
    typeof expression === 'object' &&
    !(expression instanceof Date) &&
    !(expression instanceof Types.ObjectId)
  ) {
    const out: Row = {};
    for (const [key, inner] of Object.entries(expression)) {
      if (key.startsWith('$')) {
        throw new Error(`the stand-in does not read ${key}`);
      }
      const value = evaluate(inner, row);
      if (value !== undefined) out[key] = value;
    }
    return out;
  }
  return expression;
}

function group(rows: Row[], spec: Row): Row[] {
  if (spec._id !== null) throw new Error('the stand-in groups by null only');
  if (rows.length === 0) return [];
  const out: Row = { _id: null };
  for (const [field, definition] of Object.entries(spec)) {
    if (field === '_id') continue;
    const [[operator, argument], ...more] = Object.entries(definition as Row);
    if (more.length > 0) throw new Error('one accumulator per field');
    const values = rows.map((row) => evaluate(argument, row));
    if (operator === '$sum') {
      out[field] = values.reduce<number>(
        (total, value) => (typeof value === 'number' ? total + value : total),
        0,
      );
    } else if (operator === '$push') {
      out[field] = values.map((value) => (value === undefined ? null : value));
    } else {
      throw new Error(`the stand-in does not read ${operator}`);
    }
  }
  return [out];
}

function runPipeline(input: Row[], pipeline: Row[], tables: Tables): Row[] {
  let rows = input.map((row) => copy(row));
  for (const stage of pipeline) {
    const [[name, spec], ...more] = Object.entries(stage);
    if (more.length > 0) throw new Error('one key per stage');
    switch (name) {
      case '$match':
        rows = rows.filter((row) => matches(row, spec));
        break;
      case '$lookup':
        rows = lookup(rows, spec as Row, tables);
        break;
      case '$unwind':
        rows = unwind(rows, spec as Row);
        break;
      case '$group':
        rows = group(rows, spec as Row);
        break;
      case '$project':
        rows = rows.map((row) => project(row, spec));
        break;
      default:
        throw new Error(`the stand-in does not read ${name}`);
    }
  }
  return rows;
}

function standIn(
  collection: Collection,
  name: string,
  tables: Tables,
  state: StoreState,
) {
  const rows = () => tables[name];
  jest
    .spyOn(collection, 'findOne')
    .mockImplementation(
      async (filter, options) =>
        readRows(rows(), filter, options as ReadOptions, state, name)[0] ??
        null,
    );
  jest.spyOn(collection, 'find').mockImplementation(
    (filter, options) =>
      ({
        toArray: async () =>
          readRows(rows(), filter, options as ReadOptions, state, name),
      }) as never,
  );
  jest.spyOn(collection, 'distinct').mockImplementation((async (
    field: string,
    filter: unknown,
  ) => {
    const found = readRows(rows(), filter, undefined, state, name);
    const values: unknown[] = [];
    for (const row of found) {
      const value = valueAt(row, field);
      for (const each of Array.isArray(value) ? value : [value]) {
        if (each === undefined) continue;
        if (!values.some((seen) => sameValue(seen, each))) values.push(each);
      }
    }
    return values;
  }) as never);
  jest.spyOn(collection, 'aggregate').mockImplementation(((
    pipeline: Row[],
  ) => ({
    toArray: async () => {
      if (state.broken) throw refused();
      return runPipeline(rows(), pipeline, tables);
    },
  })) as never);
}

/** The collections the port reads, by their MongoDB names. */
const COLLECTIONS = [
  'users',
  'points',
  'conversions',
  'conversion',
  'referralpayouts',
  'quests',
] as const;

export function fakePointLedgerReadStore(
  options: { broken?: boolean; msPerPointRow?: number } = {},
) {
  const state: StoreState = {
    broken: options.broken ?? false,
    msPerPointRow: options.msPerPointRow ?? 0,
  };
  const connection = createConnection();
  const models = {
    user: connection.model(User.name, UserSchema),
    point: connection.model(Point.name, PointSchema),
    conversion: connection.model(Conversion.name, ConversionSchema),
    referralPayout: connection.model(ReferralPayout.name, ReferralPayoutSchema),
    quest: connection.model(Quest.name, QuestSchema),
  };
  const tables: Tables = Object.fromEntries(
    COLLECTIONS.map((name) => [name, [] as Row[]]),
  );
  for (const model of Object.values(models)) {
    standIn(model.collection, model.collection.name, tables, state);
  }

  return {
    models,
    close: () => connection.close(),
    async reset() {
      for (const name of COLLECTIONS) tables[name].length = 0;
    },
    async seed(seed: PointLedgerSeed) {
      for (const name of COLLECTIONS) {
        tables[name].push(...(seed[name] ?? []).map((row) => copy(row)));
      }
    },
  };
}
