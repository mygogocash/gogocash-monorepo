import { createConnection, mongo, type Collection } from 'mongoose';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { projectFields } from 'src/test-support/project-fields';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoLegacyPurchaseAdapter } from './legacy-purchase.mongo.adapter';
import { describeLegacyPurchasePortContract } from './legacy-purchase.port.contract';

type Row = Record<string, unknown>;

function bsonCopy<T extends Row>(row: T): T {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row)) as T;
}

function sameBson(left: Row, right: Row): boolean {
  return Buffer.from(mongo.BSON.serialize(left)).equals(
    Buffer.from(mongo.BSON.serialize(right)),
  );
}

function storeError(code: number, message: string) {
  return Object.assign(new Error(message), { code });
}

/** `$min` on one field: a missing field takes the value; otherwise the lower of two of one type. */
function minOf(stored: unknown, given: unknown): unknown {
  if (stored === undefined) return given;
  if (stored instanceof Date && given instanceof Date) {
    return given.getTime() < stored.getTime() ? given : stored;
  }
  if (typeof stored === 'number' && typeof given === 'number') {
    return Math.min(stored, given);
  }
  throw new Error('the stand-in compares $min within dates or numbers only');
}

/** `$inc` on one field: a missing field counts from 0; a non-number is refused, as MongoDB does. */
function incremented(stored: unknown, step: number): number {
  if (stored === undefined) return step;
  if (typeof stored !== 'number') {
    throw storeError(14, 'Cannot apply $inc to a value of non-numeric type');
  }
  return stored + step;
}

/**
 * Applies the update operators the adapter's writes send once Mongoose has
 * cast them: `$set`, `$min` and `$inc`, plus Mongoose's `$setOnInsert` for
 * `createdAt`, which only an upsert applies. A set field keeps its place and a
 * new one goes last, as MongoDB stores them. Any other operator throws.
 */
function applyUpdate(row: Row, update: Record<string, Row>): Row {
  const {
    $set = {},
    $min = {},
    $inc = {},
    $setOnInsert: _onInsert,
    ...others
  } = update;
  if (Object.keys(others).length > 0) {
    throw new Error(
      `the stand-in does not apply ${Object.keys(others).join(', ')}`,
    );
  }
  const next: Row = { ...row, ...$set };
  for (const [field, value] of Object.entries($min)) {
    next[field] = minOf(row[field], value);
  }
  for (const [field, step] of Object.entries($inc)) {
    next[field] = incremented(row[field], step as number);
  }
  return next;
}

// Keep Mongoose's casting, timestamps and hydration: the collection stand-in
// sees the filters and updates as the server would and never casts stored
// values.
function standIn(collection: Collection) {
  let rows: Row[] = [];

  jest.spyOn(collection, 'findOne').mockImplementation((async (
    filter: Row,
    options?: { projection?: Row },
  ) => {
    const row = rows.find((each) => mongoFilterMatches(each, filter));
    if (!row) return null;
    const projection = options?.projection;
    return bsonCopy(projection ? projectFields(row, projection)! : row);
  }) as never);

  jest.spyOn(collection, 'updateOne').mockImplementation((async (
    filter: Row,
    update: Record<string, Row>,
    options?: { upsert?: boolean },
  ) => {
    if (options?.upsert) throw new Error('the stand-in does not upsert');
    const index = rows.findIndex((each) => mongoFilterMatches(each, filter));
    if (index === -1) {
      return {
        acknowledged: true,
        matchedCount: 0,
        modifiedCount: 0,
        upsertedCount: 0,
        upsertedId: null,
      };
    }
    const before = rows[index];
    const after = bsonCopy(applyUpdate(before, update));
    const modified = !sameBson(before, after);
    if (modified) {
      rows = rows.map((each, at) => (at === index ? after : each));
    }
    return {
      acknowledged: true,
      matchedCount: 1,
      modifiedCount: modified ? 1 : 0,
      upsertedCount: 0,
      upsertedId: null,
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
  jest.spyOn(collection, 'updateOne').mockImplementation(failure as never);
}

const connection = createConnection();
const conversionModel = connection.model(Conversion.name, ConversionSchema);
const userModel = connection.model(User.name, UserSchema);
const brokenConversionModel = connection.model(
  'broken_conversions',
  ConversionSchema,
  'broken_conversions',
);
const brokenUserModel = connection.model(
  'broken_users',
  UserSchema,
  'broken_users',
);
const conversions = standIn(conversionModel.collection);
const users = standIn(userModel.collection);
failing(brokenConversionModel.collection);
failing(brokenUserModel.collection);

afterAll(async () => {
  await connection.close();
});

describeLegacyPurchasePortContract(
  'MongoLegacyPurchaseAdapter over collection stand-ins (CI)',
  () => ({
    port: () =>
      new MongoLegacyPurchaseAdapter(
        conversionModel as never,
        userModel as never,
      ),
    brokenPort: () =>
      new MongoLegacyPurchaseAdapter(
        brokenConversionModel as never,
        brokenUserModel as never,
      ),
    async reset() {
      conversions.reset();
      users.reset();
    },
    async storePurchases(...rows) {
      conversions.store(...rows);
    },
    async storeMembers(...rows) {
      users.store(...rows);
    },
    async storedPurchases() {
      return conversions.stored();
    },
  }),
);
