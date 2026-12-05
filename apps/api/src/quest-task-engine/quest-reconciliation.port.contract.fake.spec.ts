import { isDeepStrictEqual } from 'node:util';

import { createConnection, mongo, Types, type Collection } from 'mongoose';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { projectFields } from 'src/test-support/project-fields';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoQuestReconciliationAdapter } from './quest-reconciliation.mongo.adapter';
import { describeQuestReconciliationPortContract } from './quest-reconciliation.port.contract';
import {
  QuestAccountTransition,
  QuestAccountTransitionSchema,
} from './schemas/quest-account-transition.schema';
import {
  QuestConversionQuarantine,
  QuestConversionQuarantineSchema,
} from './schemas/quest-conversion-quarantine.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from './schemas/quest-conversion-transition.schema';

type Row = Record<string, unknown>;

const CURSORS = 'quest_reconciliation_cursors';

/** What the broken store raises for every read and write. */
class StoreDown extends Error {
  override readonly name = 'StoreDown';
}

function bsonCopy<T extends Row>(row: T): T {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row)) as T;
}

function isPlainObject(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !(value instanceof Types.ObjectId)
  );
}

/**
 * `$type: 'object'` as MongoDB reads it: an embedded document, or an array
 * holding one (an array field matches when one of its elements does).
 */
function isObjectType(value: unknown): boolean {
  return Array.isArray(value)
    ? value.some(isPlainObject)
    : isPlainObject(value);
}

/** `$gt` and `$lt` over two ObjectIds, which `mongoFilterMatches` does not read. */
function inIdRange(value: unknown, operators: Row): boolean {
  if (!(value instanceof Types.ObjectId)) return false;
  return Object.entries(operators).every(([operator, operand]) => {
    if (!(operand instanceof Types.ObjectId)) {
      throw new Error(`stand-in reads ${operator} over ObjectIds only`);
    }
    const left = value.toHexString();
    const right = operand.toHexString();
    switch (operator) {
      case '$gt':
        return left > right;
      case '$lt':
        return left < right;
      default:
        throw new Error(`stand-in does not read ${operator} on an ObjectId`);
    }
  });
}

/**
 * `mongoFilterMatches`, plus the two forms the reconciliation sends that it
 * does not read: `$type: 'object'` and an `_id` range. Never casts.
 */
function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Row[]).some((branch) => matches(row, branch));
    }
    if (
      isPlainObject(condition) &&
      Object.keys(condition as Row).every((op) => op.startsWith('$'))
    ) {
      const operators = condition as Row;
      if (operators.$type === 'object') {
        if (Object.keys(operators).length !== 1) {
          throw new Error('stand-in reads $type object alone');
        }
        return isObjectType(row[key]);
      }
      const first = Object.values(operators)[0];
      if (first instanceof Types.ObjectId && !('$in' in operators)) {
        return inIdRange(row[key], operators);
      }
    }
    return mongoFilterMatches(row, { [key]: condition });
  });
}

/** MongoDB's ascending order for the values these rows sort on: missing and null first. */
function compare(left: unknown, right: unknown): number {
  const rank = (value: unknown) =>
    value === undefined || value === null ? 0 : 1;
  if (rank(left) !== rank(right)) return rank(left) - rank(right);
  if (rank(left) === 0) return 0;
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() - right.getTime();
  }
  if (left instanceof Types.ObjectId && right instanceof Types.ObjectId) {
    return left.toHexString().localeCompare(right.toHexString());
  }
  throw new Error('stand-in sorts dates and ObjectIds only');
}

function sorted(rows: Row[], sort?: Row): Row[] {
  if (!sort) return rows;
  const keys = Object.entries(sort);
  return [...rows].sort((a, b) => {
    for (const [key, direction] of keys) {
      const order = compare(a[key], b[key]) * (direction === -1 ? -1 : 1);
      if (order !== 0) return order;
    }
    return 0;
  });
}

function applyUpdate(row: Row, update: Row): Row {
  const allowed = ['$set', '$unset'];
  if (Object.keys(update).some((op) => !allowed.includes(op))) {
    throw new Error('stand-in applies $set and $unset only');
  }
  const next: Row = { ...row, ...(update.$set as Row | undefined) };
  for (const key of Object.keys((update.$unset as Row | undefined) ?? {})) {
    delete next[key];
  }
  return next;
}

/**
 * A collection stand-in under the real Mongoose model: the adapter's
 * queries are built and hydrated by Mongoose as on MongoDB, and the rows are
 * read and written here without any cast.
 */
function standIn(collection: Collection) {
  let rows: Row[] = [];

  jest.spyOn(collection, 'find').mockImplementation(
    (filter, options) =>
      ({
        toArray: async () => {
          const found = sorted(
            rows.filter((row) => matches(row, filter as Row)),
            options?.sort as Row | undefined,
          );
          const limit = options?.limit ?? 0;
          return (limit > 0 ? found.slice(0, limit) : found).map((row) =>
            bsonCopy(
              options?.projection
                ? projectFields(row, options.projection as Row)!
                : row,
            ),
          );
        },
      }) as never,
  );
  jest
    .spyOn(collection, 'findOne')
    .mockImplementation(async (filter, options) => {
      const row = rows.find((each) => matches(each, (filter ?? {}) as Row));
      if (!row) return null;
      return bsonCopy(
        options?.projection
          ? projectFields(row, options.projection as Row)!
          : row,
      ) as never;
    });
  jest
    .spyOn(collection, 'updateOne')
    .mockImplementation(async (filter, update, options) => {
      if (options?.upsert || Array.isArray(update)) {
        throw new Error('stand-in supports only non-upserting updates');
      }
      const index = rows.findIndex((row) => matches(row, filter as Row));
      const result = { acknowledged: true, upsertedCount: 0, upsertedId: null };
      if (index < 0) return { ...result, matchedCount: 0, modifiedCount: 0 };
      const before = rows[index];
      const next = applyUpdate(before, update as Row);
      rows[index] = next;
      return {
        ...result,
        matchedCount: 1,
        modifiedCount: Number(!isDeepStrictEqual(before, next)),
      };
    });

  return {
    reset: () => {
      rows = [];
    },
    insert: (added: Row[]) => {
      rows.push(...added.map(bsonCopy));
    },
    rows: () => rows.map(bsonCopy),
  };
}

/**
 * The raw driver collection the cursor lives in: `findOneAndUpdate` with
 * `upsert` inserts the filter's `_id` and the `$set` fields when no row
 * matches, and a row already under that `_id` makes it a duplicate key, as
 * on MongoDB.
 */
function cursorStandIn() {
  let rows: Row[] = [];
  return {
    store: {
      async findOneAndUpdate(filter: Row, update: Row, options: Row) {
        if (options.returnDocument !== 'after' || options.upsert !== true) {
          throw new Error('stand-in leases with an upsert answering after');
        }
        const index = rows.findIndex((row) => matches(row, filter));
        if (index >= 0) {
          rows[index] = applyUpdate(rows[index], update);
          return bsonCopy(rows[index]);
        }
        if (rows.some((row) => row._id === filter._id)) {
          throw new mongo.MongoServerError({
            message: `E11000 duplicate key error collection: ${CURSORS}`,
            code: 11000,
          });
        }
        const inserted = applyUpdate({ _id: filter._id }, update);
        rows.push(inserted);
        return bsonCopy(inserted);
      },
      async updateOne(filter: Row, update: Row, options?: Row) {
        if (options !== undefined) {
          throw new Error('stand-in cursor writes take no options');
        }
        const index = rows.findIndex((row) => matches(row, filter));
        if (index < 0) return { acknowledged: true, matchedCount: 0 };
        rows[index] = applyUpdate(rows[index], update);
        return { acknowledged: true, matchedCount: 1 };
      },
    },
    reset: () => {
      rows = [];
    },
    insert: (added: Row[]) => {
      rows.push(...added.map(bsonCopy));
    },
    rows: () =>
      rows
        .map(bsonCopy)
        .sort((a, b) => String(a._id).localeCompare(String(b._id))),
  };
}

function connectionOver(store: unknown) {
  return {
    db: {
      collection(name: string) {
        if (name !== CURSORS) {
          throw new Error(`the cursor lives in ${CURSORS}, not ${name}`);
        }
        return store;
      },
    },
  };
}

function models(connection: ReturnType<typeof createConnection>) {
  return {
    accounts: connection.model(
      QuestAccountTransition.name,
      QuestAccountTransitionSchema,
    ),
    conversions: connection.model(
      QuestConversionTransition.name,
      QuestConversionTransitionSchema,
    ),
    quarantine: connection.model(
      QuestConversionQuarantine.name,
      QuestConversionQuarantineSchema,
    ),
    orders: connection.model(Conversion.name, ConversionSchema),
    fees: connection.model(FeeRate.name, FeeRateSchema),
  };
}

const connection = createConnection();
const brokenConnection = createConnection();
const working = models(connection);
const broken = models(brokenConnection);

const accounts = standIn(working.accounts.collection);
const conversions = standIn(working.conversions.collection);
const quarantine = standIn(working.quarantine.collection);
const orders = standIn(working.orders.collection);
const fees = standIn(working.fees.collection);
const cursors = cursorStandIn();

for (const model of Object.values(broken)) {
  for (const method of ['find', 'findOne', 'updateOne'] as const) {
    jest.spyOn(model.collection, method).mockImplementation(() => {
      throw new StoreDown(`${model.collection.name} is down`);
    });
  }
}
const brokenCursors = {
  findOneAndUpdate: () => Promise.reject(new StoreDown(`${CURSORS} is down`)),
  updateOne: () => Promise.reject(new StoreDown(`${CURSORS} is down`)),
};

const port = new MongoQuestReconciliationAdapter(
  connectionOver(cursors.store) as never,
  working.accounts as never,
  working.conversions as never,
  working.quarantine as never,
  working.orders as never,
  working.fees,
);
const brokenPort = new MongoQuestReconciliationAdapter(
  connectionOver(brokenCursors) as never,
  broken.accounts as never,
  broken.conversions as never,
  broken.quarantine as never,
  broken.orders as never,
  broken.fees,
);

function byId(rows: Row[]): Row[] {
  return rows
    .map((row) => {
      const copy = { ...row };
      delete copy.updatedAt;
      return copy;
    })
    .sort((a, b) =>
      (a._id as Types.ObjectId)
        .toHexString()
        .localeCompare((b._id as Types.ObjectId).toHexString()),
    );
}

afterAll(async () => {
  await connection.close();
  await brokenConnection.close();
});

describeQuestReconciliationPortContract(
  'MongoQuestReconciliationAdapter over collection stand-ins (CI)',
  () => ({
    port: () => port,
    brokenPort: () => brokenPort,
    isStoreFailure: (error) => error instanceof StoreDown,
    async reset() {
      for (const store of [accounts, conversions, quarantine, orders, fees]) {
        store.reset();
      }
      cursors.reset();
    },
    insertQuarantine: async (rows) => quarantine.insert(rows),
    insertAccountTransitions: async (rows) => accounts.insert(rows),
    insertConversionTransitions: async (rows) => conversions.insert(rows),
    insertCursors: async (rows) => cursors.insert(rows),
    insertOrders: async (rows) => orders.insert(rows),
    insertFeeStructures: async (rows) => fees.insert(rows),
    storedQuarantine: async () => byId(quarantine.rows()),
    storedCursors: async () => cursors.rows(),
    storedOrders: async () => byId(orders.rows()),
  }),
);
