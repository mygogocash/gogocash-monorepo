import { createConnection, mongo, Types, type Collection } from 'mongoose';

import { FeeRate, FeeRateSchema } from '../schemas/feeRate.schema';

type Row = Record<string, unknown>;

export const BROKEN_FEE_RATE_STORE_CODE = 2;

function copy(row: Row): Row {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row));
}

function refused(): Error {
  return Object.assign(new Error('fixture FeeRate store refused'), {
    code: BROKEN_FEE_RATE_STORE_CODE,
  });
}

/**
 * MongoDB equality by BSON type: an ObjectId matches only an equal ObjectId,
 * and anything else matches only a strictly equal value (a string never
 * matches an ObjectId with the same hex).
 */
function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId && b instanceof Types.ObjectId) {
    return a.equals(b);
  }
  return a === b;
}

/**
 * The filter shapes the seed's adapter sends, read narrowly: `_id` equality
 * and `withdraw_regions: { $not: { $elemMatch: { <field>: <value>, ... } } }`
 * with plain equality inside. Any other key or operator throws, so a filter
 * that grows a clause fails loudly instead of matching by accident.
 */
function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '_id') return sameValue(row._id, condition);
    if (key === 'withdraw_regions') {
      const operators = condition as Row;
      const keys = Object.keys(operators ?? {});
      const elemMatch = (operators?.$not as Row | undefined)?.$elemMatch as
        Row | undefined;
      if (keys.length !== 1 || keys[0] !== '$not' || !elemMatch) {
        throw new Error(`stand-in does not read ${JSON.stringify(condition)}`);
      }
      const regions = Array.isArray(row.withdraw_regions)
        ? (row.withdraw_regions as Row[])
        : [];
      return !regions.some((element) =>
        Object.entries(elemMatch).every(([field, value]) => {
          if (value !== null && typeof value === 'object') {
            throw new Error(`stand-in does not read ${field} operators`);
          }
          return sameValue(element?.[field], value);
        }),
      );
    }
    throw new Error(`stand-in does not read the filter key ${key}`);
  });
}

/** `$set` of top-level paths and `$push` of one value or `{ $each }`. */
function apply(row: Row, update: Row): void {
  for (const [operator, fields] of Object.entries(update)) {
    if (operator === '$set') {
      for (const [path, value] of Object.entries(fields as Row)) {
        if (path.includes('.')) {
          throw new Error(`stand-in does not set the path ${path}`);
        }
        row[path] = value;
      }
      continue;
    }
    if (operator === '$push') {
      for (const [path, value] of Object.entries(fields as Row)) {
        const each =
          value !== null &&
          typeof value === 'object' &&
          '$each' in (value as Row)
            ? ((value as Row).$each as unknown[])
            : [value];
        const list = Array.isArray(row[path]) ? (row[path] as unknown[]) : [];
        row[path] = [...list, ...each];
      }
      continue;
    }
    throw new Error(`stand-in does not apply ${operator}`);
  }
}

/**
 * A collection stand-in under the real Mongoose FeeRate model: the adapter's
 * read and write are built and cast by Mongoose as on MongoDB, and the rows
 * are read and written here without any cast. It answers `findOne` with no
 * sort (the first row in the order stored) and `updateOne` without upsert. A
 * broken stand-in refuses every read and write with code 2.
 */
function standIn(collection: Collection, broken: boolean) {
  const rows: Row[] = [];

  jest
    .spyOn(collection, 'findOne')
    .mockImplementation(async (filter, options) => {
      if (broken) throw refused();
      if ((options as { sort?: unknown } | undefined)?.sort) {
        throw new Error('stand-in serves unsorted reads only');
      }
      const found = rows.find((row) => matches(row, (filter ?? {}) as Row));
      return (found ? copy(found) : null) as never;
    });
  jest
    .spyOn(collection, 'updateOne')
    .mockImplementation(async (filter, update, options) => {
      if (broken) throw refused();
      if ((options as { upsert?: boolean } | undefined)?.upsert) {
        throw new Error('stand-in does not upsert');
      }
      const found = rows.find((row) => matches(row, filter as Row));
      if (found) apply(found, update as Row);
      return {
        acknowledged: true,
        matchedCount: found ? 1 : 0,
        modifiedCount: found ? 1 : 0,
        upsertedCount: 0,
        upsertedId: null,
      } as never;
    });
  return rows;
}

/** The FeeRate model over an in-memory collection. */
export function fakeStablecoinWithdrawFeeSeedStore(broken = false) {
  const connection = createConnection();
  const feeRate = connection.model(FeeRate.name, FeeRateSchema);
  const rows = standIn(feeRate.collection, broken);

  return {
    model: feeRate,
    close: () => connection.close(),
    async reset() {
      rows.length = 0;
    },
    async store(seed: Row[]) {
      rows.push(...seed.map(copy));
    },
    async stored() {
      return rows
        .map(copy)
        .sort((a, b) => String(a._id).localeCompare(String(b._id)));
    },
  };
}
