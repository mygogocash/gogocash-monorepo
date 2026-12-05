import { isDeepStrictEqual } from 'node:util';

import { createConnection, mongo, Types, type Collection } from 'mongoose';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { projectFields } from 'src/test-support/project-fields';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoConversionLifecycleAdapter } from './conversion-lifecycle.mongo.adapter';
import { describeConversionLifecyclePortContract } from './conversion-lifecycle.port.contract';

type Row = Record<string, unknown>;

function bsonCopy<T extends Row>(row: T): T {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row)) as T;
}

function storeError(code: number, message: string) {
  return Object.assign(new Error(message), { code });
}

function isPlainObject(value: unknown): value is Row {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Two BSON values as aggregation `$eq` compares them: by type and value, and
 * an embedded document field by field in stored order, so `{ a, b }` and
 * `{ b, a }` differ (`isDeepStrictEqual` ignores key order).
 */
function sameValue(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((each, index) => sameValue(each, right[index]))
    );
  }
  if (isPlainObject(left) || isPlainObject(right)) {
    if (!isPlainObject(left) || !isPlainObject(right)) return false;
    const leftFields = Object.entries(left);
    const rightFields = Object.entries(right);
    return (
      leftFields.length === rightFields.length &&
      leftFields.every(
        ([field, value], index) =>
          field === rightFields[index][0] &&
          sameValue(value, rightFields[index][1]),
      )
    );
  }
  if (left instanceof Date || right instanceof Date) {
    return (
      left instanceof Date &&
      right instanceof Date &&
      left.getTime() === right.getTime()
    );
  }
  if (left instanceof Types.ObjectId || right instanceof Types.ObjectId) {
    return (
      left instanceof Types.ObjectId &&
      right instanceof Types.ObjectId &&
      left.equals(right)
    );
  }
  return isDeepStrictEqual(left, right);
}

/**
 * The aggregation expressions the guard sends, and no other: `$and`, `$eq`,
 * `$ifNull`, `$literal` and `'$field'`. Any other operator throws, so a
 * guard that grows one fails loudly here instead of matching by accident.
 */
function evaluate(row: Row, expression: unknown): unknown {
  if (typeof expression === 'string' && expression.startsWith('$')) {
    return row[expression.slice(1)];
  }
  if (
    expression === null ||
    typeof expression !== 'object' ||
    expression instanceof Date ||
    expression instanceof Types.ObjectId ||
    Array.isArray(expression)
  ) {
    return expression;
  }
  const [[operator, operand], ...rest] = Object.entries(expression);
  if (rest.length > 0) throw new Error('one operator per expression');
  switch (operator) {
    case '$literal':
      return operand;
    case '$and':
      return (operand as unknown[]).every((each) =>
        Boolean(evaluate(row, each)),
      );
    case '$eq': {
      const [left, right] = operand as unknown[];
      return sameValue(evaluate(row, left), evaluate(row, right));
    }
    case '$ifNull': {
      const [value, fallback] = operand as unknown[];
      return evaluate(row, value) ?? evaluate(row, fallback);
    }
    default:
      throw new Error(`the stand-in does not evaluate ${operator}`);
  }
}

/** `mongoFilterMatches`, plus `$expr` at any `$and` depth. */
function matches(row: Row, filter: Row): boolean {
  const { $and, $expr, ...rest } = filter;
  if ($expr !== undefined && !evaluate(row, $expr)) return false;
  if (
    $and !== undefined &&
    !($and as Row[]).every((branch) => matches(row, branch))
  ) {
    return false;
  }
  return mongoFilterMatches(row, rest);
}

/**
 * The fields an upsert inserts from its filter: each equality at the top and
 * inside a top-level `$and`. Like MongoDB, a path matched twice is refused
 * (code 54), which is what main's first write meets on a provider key (#6501).
 */
function insertedFromFilter(filter: Row): Row {
  const inferred: Row = {};
  const branches = [filter, ...((filter.$and as Row[] | undefined) ?? [])];
  for (const branch of branches) {
    for (const [path, value] of Object.entries(branch)) {
      if (path.startsWith('$')) continue;
      if (path in inferred) {
        throw storeError(
          54,
          `cannot infer query fields to set, path '${path}' is matched twice`,
        );
      }
      inferred[path] = value;
    }
  }
  return inferred;
}

/** `uniq_conversion_provider_identity`, partial on string account and id. */
function assertProviderIdentityUnique(rows: Row[]) {
  const seen = new Set<string>();
  for (const row of rows) {
    if (
      typeof row.provider_account !== 'string' ||
      typeof row.provider_conversion_id !== 'string'
    ) {
      continue;
    }
    const key = JSON.stringify([
      row.source ?? null,
      row.provider_account,
      row.provider_conversion_id,
    ]);
    if (seen.has(key)) {
      throw storeError(
        11000,
        'E11000 duplicate key error index: uniq_conversion_provider_identity',
      );
    }
    seen.add(key);
  }
}

/**
 * `conversion_id_1`, unique as on production (and in the next store's
 * migration): a missing value counts as one value, as MongoDB indexes it.
 */
function assertConversionIdUnique(rows: Row[]) {
  const seen = new Set<string>();
  for (const row of rows) {
    const key = JSON.stringify(row.conversion_id ?? null);
    if (seen.has(key)) {
      throw storeError(
        11000,
        `E11000 duplicate key error index: conversion_id_1 dup key: { conversion_id: ${key} }`,
      );
    }
    seen.add(key);
  }
}

function assertUniqueKeys(rows: Row[]) {
  assertProviderIdentityUnique(rows);
  assertConversionIdUnique(rows);
}

type FindOneAndUpdateOptions = {
  upsert?: boolean;
  returnDocument?: 'before' | 'after';
  includeResultMetadata?: boolean;
  projection?: Row;
};

// Keep Mongoose's query casting and hydration: the collection stand-in sees
// the filters and updates as the server would and never casts stored values.
function standIn(collection: Collection) {
  let rows: Row[] = [];

  jest
    .spyOn(collection, 'findOne')
    .mockImplementation(async (filter, options) => {
      const row = rows.find((each) => matches(each, filter));
      if (!row) return null;
      const projection = (options as { projection?: Row } | undefined)
        ?.projection;
      return bsonCopy(
        projection ? projectFields(row, projection)! : row,
      ) as never;
    });

  jest.spyOn(collection, 'findOneAndUpdate').mockImplementation((async (
    filter: Row,
    update: Record<string, Row>,
    rawOptions?: FindOneAndUpdateOptions,
  ) => {
    const options = rawOptions ?? {};
    const { $set = {}, $setOnInsert = {}, ...others } = update;
    if (Object.keys(others).length > 0) {
      throw new Error('the stand-in supports only $set and $setOnInsert');
    }
    const index = rows.findIndex((each) => matches(each, filter));
    const before = rows[index];
    let after: Row | undefined;
    if (before) {
      after = { ...before, ...$set };
      const next = [...rows];
      next[index] = after;
      assertUniqueKeys(next);
      rows = next;
    } else if (options.upsert) {
      after = bsonCopy({
        ...insertedFromFilter(filter),
        ...$setOnInsert,
        ...$set,
      });
      after._id ??= new Types.ObjectId();
      const next = [...rows, after];
      assertUniqueKeys(next);
      rows = next;
    }
    const answered = options.returnDocument === 'after' ? after : before;
    const value = answered ? bsonCopy(answered) : null;
    if (!options.includeResultMetadata) return value;
    return {
      value,
      lastErrorObject: {
        n: after ? 1 : 0,
        updatedExisting: Boolean(before),
        ...(after && !before ? { upserted: after._id } : {}),
      },
      ok: 1,
    };
  }) as never);

  return {
    reset() {
      rows = [];
    },
    store(...stored: Row[]) {
      rows.push(...stored.map(bsonCopy));
    },
    stored() {
      return rows
        .map(bsonCopy)
        .sort((a, b) => String(a._id).localeCompare(String(b._id)));
    },
  };
}

/** A database that fails every read and refuses every write. */
function failing(collection: Collection) {
  const failure = () =>
    Promise.reject(storeError(166, 'the stand-in database is down'));
  jest.spyOn(collection, 'findOne').mockImplementation(failure as never);
  jest
    .spyOn(collection, 'findOneAndUpdate')
    .mockImplementation(failure as never);
}

const connection = createConnection();
const conversionModel = connection.model(Conversion.name, ConversionSchema);
const brokenModel = connection.model(
  'broken_conversions',
  ConversionSchema,
  'broken_conversions',
);
const conversions = standIn(conversionModel.collection);
failing(brokenModel.collection);

afterAll(async () => {
  await connection.close();
});

describeConversionLifecyclePortContract(
  'MongoConversionLifecycleAdapter over collection stand-ins (CI)',
  () => ({
    port: () => new MongoConversionLifecycleAdapter(conversionModel as never),
    brokenPort: () => new MongoConversionLifecycleAdapter(brokenModel as never),
    async reset() {
      conversions.reset();
    },
    async store(...rows) {
      conversions.store(...rows);
    },
    async stored() {
      return conversions.stored();
    },
  }),
);
