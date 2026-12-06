import { isDeepStrictEqual } from 'node:util';

import { createConnection, mongo, type Collection, type Types } from 'mongoose';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { projectFields } from 'src/test-support/project-fields';

import type { SentOrderNumberKeysFind } from '../conversion-order-number-keys.port.contract';
import { Conversion, ConversionSchema } from '../schemas/conversion.schema';

type Row = Record<string, unknown>;

function copy<T extends Row>(row: T): T {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row)) as T;
}

const sameBson = (left: Row, right: Row) =>
  isDeepStrictEqual(mongo.BSON.serialize(left), mongo.BSON.serialize(right));

/**
 * A conversions collection stand-in under the real Mongoose model (#6405
 * Part 34c): the adapter's queries are built and cast by Mongoose as on
 * MongoDB, and the rows are read here with no cast.
 *
 * - `find` answers a driver-like cursor that reads the matching rows on its
 *   first `next()`, as one batch, honours an inclusion projection and
 *   refuses any sort, limit or skip (the backfill read has none): an option
 *   that changes the rows a read selects fails here, not silently.
 * - `updateOne` takes `$set` (and ignores `$setOnInsert`, which applies only
 *   to an upsert it refuses), changes the first matching row, and answers
 *   `modifiedCount: 1` only when the row's stored bytes changed, as MongoDB
 *   does. A row named by `refuseKeyWrites` refuses a write that would leave
 *   it keyed, with MongoDB's code 121, as the server's validator does.
 * - A broken stand-in fails every read and refuses every write.
 */
function standIn(collection: Collection, broken: Error | undefined) {
  const rows: Row[] = [];
  const refused = new Set<string>();
  const finds: SentOrderNumberKeysFind[] = [];

  jest.spyOn(collection, 'find').mockImplementation(((
    filter: Row,
    options?: { projection?: Row; sort?: Row; limit?: number; skip?: number },
  ) => {
    finds.push({ projection: options?.projection, sort: options?.sort });
    if (options?.sort && Object.keys(options.sort).length) {
      throw new Error('stand-in serves unsorted reads only');
    }
    if (options?.limit || options?.skip) {
      throw new Error('stand-in serves whole reads only (no limit or skip)');
    }
    let batch: Row[] | undefined;
    const next = async () => {
      if (broken) throw broken;
      batch ??= rows
        .filter((row) => mongoFilterMatches(row, filter ?? {}))
        .map((row) =>
          copy(
            options?.projection
              ? (projectFields(row, options.projection) as Row)
              : row,
          ),
        );
      return batch.shift() ?? null;
    };
    return { next, close: async () => undefined };
  }) as never);

  jest.spyOn(collection, 'updateOne').mockImplementation((async (
    filter: Row,
    update: Row,
    options?: { upsert?: boolean },
  ) => {
    if (broken) throw broken;
    if (options?.upsert) throw new Error('stand-in takes no upsert');
    for (const operator of Object.keys(update)) {
      if (operator !== '$set' && operator !== '$setOnInsert') {
        throw new Error(`stand-in does not apply ${operator}`);
      }
    }
    const index = rows.findIndex((row) => mongoFilterMatches(row, filter));
    if (index < 0) {
      return {
        acknowledged: true,
        matchedCount: 0,
        modifiedCount: 0,
        upsertedCount: 0,
        upsertedId: null,
      };
    }
    const before = rows[index];
    const after = { ...before, ...copy((update.$set ?? {}) as Row) };
    if (
      refused.has(String(after._id)) &&
      after.order_number_keys !== undefined
    ) {
      throw Object.assign(new Error('Document failed validation'), {
        code: 121,
      });
    }
    const changed = !sameBson(before, after);
    if (changed) rows[index] = after;
    return {
      acknowledged: true,
      matchedCount: 1,
      modifiedCount: changed ? 1 : 0,
      upsertedCount: 0,
      upsertedId: null,
    };
  }) as never);

  return { rows, refused, finds };
}

/** The Conversion model over an in-memory conversions collection. */
export function fakeConversionOrderNumberKeysStore(broken?: Error) {
  const connection = createConnection();
  const schema = ConversionSchema.clone();
  schema.set('bufferCommands', false);
  schema.set('autoCreate', false);
  schema.set('autoIndex', false);
  const conversionModel = connection.model(Conversion.name, schema);
  const store = standIn(conversionModel.collection, broken);

  return {
    conversionModel,
    close: () => connection.close(),
    async reset() {
      store.rows.length = 0;
      store.refused.clear();
      store.finds.length = 0;
    },
    async seed(rows: Row[]) {
      store.rows.push(...rows.map(copy));
    },
    async stored(): Promise<Row[]> {
      return store.rows
        .map(copy)
        .sort((left, right) =>
          String(left._id).localeCompare(String(right._id)),
        );
    },
    async keyMeanwhile(id: Types.ObjectId, keys: string[]) {
      const row = store.rows.find(
        (stored) => String(stored._id) === String(id),
      );
      if (!row) throw new Error(`no stored row ${String(id)}`);
      row.order_number_keys = [...keys];
    },
    async refuseKeyWrites(id: Types.ObjectId) {
      store.refused.add(String(id));
    },
    sentFinds: () => [...store.finds],
  };
}
