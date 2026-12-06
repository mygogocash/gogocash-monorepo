import { createConnection, mongo, type Collection } from 'mongoose';

import {
  PartnerRereadHealthRecord,
  PartnerRereadHealthSchema,
} from 'src/withdraw/schemas/partner-reread-health.schema';

type Row = Record<string, unknown>;

export const BROKEN_HEALTH_STORE_CODE = 2;

function copy(row: Row): Row {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row));
}

function refused(): Error {
  return Object.assign(new Error('fixture health store refused'), {
    code: BROKEN_HEALTH_STORE_CODE,
  });
}

/** `_id` equality only; any other key throws. */
function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter ?? {}).every(([key, value]) => {
    if (key !== '_id' || (value !== null && typeof value === 'object')) {
      throw new Error(`stand-in reads _id equality only, got ${key}`);
    }
    return row._id === value;
  });
}

/** `$set` and `$setOnInsert` of top-level paths; anything else throws. */
function apply(row: Row, update: Row, inserting: boolean): void {
  for (const [operator, fields] of Object.entries(update)) {
    if (operator !== '$set' && operator !== '$setOnInsert') {
      throw new Error(`stand-in does not apply ${operator}`);
    }
    if (operator === '$setOnInsert' && !inserting) continue;
    for (const [path, value] of Object.entries(fields as Row)) {
      if (path.includes('.')) {
        throw new Error(`stand-in does not set the path ${path}`);
      }
      row[path] = value;
    }
  }
}

/**
 * A collection stand-in under the real Mongoose PartnerRereadHealthRecord
 * model: the adapter's read and write are built and cast by Mongoose as on
 * MongoDB (its timestamps included), and the rows are kept here without any
 * cast. It answers `findOne` and `updateOne` (with upsert); a broken
 * stand-in refuses both with code 2.
 */
function standIn(collection: Collection, rows: Row[], broken: boolean): void {
  jest.spyOn(collection, 'findOne').mockImplementation((async (filter: Row) => {
    if (broken) throw refused();
    const found = rows.find((row) => matches(row, filter));
    return found ? copy(found) : null;
  }) as never);
  jest.spyOn(collection, 'updateOne').mockImplementation((async (
    filter: Row,
    update: Row,
    options?: { upsert?: boolean },
  ) => {
    if (broken) throw refused();
    const found = rows.find((row) => matches(row, filter));
    if (found) {
      apply(found, copy(update), false);
    } else if (options?.upsert) {
      const row: Row = { ...copy(filter) };
      apply(row, copy(update), true);
      rows.push(row);
    }
    return {
      acknowledged: true,
      matchedCount: found ? 1 : 0,
      modifiedCount: found ? 1 : 0,
      upsertedCount: !found && options?.upsert ? 1 : 0,
      upsertedId: null,
    };
  }) as never);
}

/** The PartnerRereadHealthRecord model over an in-memory collection. */
export function fakePartnerRereadHealthStore(broken = false) {
  const connection = createConnection();
  const model = connection.model(
    PartnerRereadHealthRecord.name,
    PartnerRereadHealthSchema,
  );
  const rows: Row[] = [];
  standIn(model.collection, rows, broken);

  return {
    model,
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
