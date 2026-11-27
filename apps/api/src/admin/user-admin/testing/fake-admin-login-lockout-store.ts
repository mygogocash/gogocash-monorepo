/**
 * #6402 Part 16: an in-memory stand-in for the connection
 * `MongoAdminLoginLockoutAdapter` holds, so the sign-in lockout port's
 * contract runs on the real adapter in CI, where the real-MongoDB spec skips.
 *
 * `collection(name)` answers the calls the adapter makes on a raw collection,
 * the way the driver and MongoDB do:
 * - values compare without casts: a string only to an equal string, a number
 *   only to an equal number, a Date only to an equal Date;
 * - a filter value of null matches a null field and a missing one, and so
 *   does an undefined value, which the driver sends as null; an empty filter
 *   matches every row;
 * - `_id` is unique: inserting a stored id fails with MongoDB's duplicate-key
 *   error (11000);
 * - `updateOne` never inserts, `deleteOne` removes the first match in stored
 *   order, `deleteMany` every match;
 * - `createIndex` keeps each index once, in the order built, with its expiry,
 *   partial filter and `unique` options; a unique index refuses a second row
 *   with the same key value (11000), as MongoDB does.
 * A filter or an update operator the adapter never sends is refused with an
 * error, so a mutant that sends one fails here for that reason; the
 * real-MongoDB spec is the judge of such a mutant.
 */
type Row = Record<string, unknown>;

export type FakeStreakIndex = {
  key: Record<string, unknown>;
  expireAfterSeconds?: number;
  partialFilterExpression?: unknown;
  unique?: boolean;
};

export const BROKEN_ADMIN_LOGIN_LOCKOUT_STORE_MESSAGE =
  'the in-memory sign-in lockout store is down';

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Date || b instanceof Date) {
    return (
      a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
    );
  }
  return a === b;
}

function copy(row: Row): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] = value instanceof Date ? new Date(value.getTime()) : value;
  }
  return out;
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, wanted]) => {
    if (
      key.startsWith('$') ||
      (wanted !== null &&
        typeof wanted === 'object' &&
        !(wanted instanceof Date))
    ) {
      throw new Error(
        `the in-memory sign-in lockout store has no filter on ${key}`,
      );
    }
    const has = Object.prototype.hasOwnProperty.call(row, key);
    if (wanted === null || wanted === undefined) {
      return !has || row[key] === null;
    }
    return has && same(row[key], wanted);
  });
}

function duplicateId(id: unknown): Error {
  return Object.assign(
    new Error(
      `E11000 duplicate key error collection: admin_login_failures index: _id_ dup key: { _id: "${String(id)}" }`,
    ),
    { code: 11000 },
  );
}

function fakeCollection(rows: Row[], indexes: FakeStreakIndex[]) {
  return {
    async createIndex(key: Record<string, unknown>, options: Row = {}) {
      const name = Object.entries(key)
        .map(([field, direction]) => `${field}_${String(direction)}`)
        .join('_');
      const known = indexes.find(
        (index) => JSON.stringify(index.key) === JSON.stringify(key),
      );
      if (!known) {
        indexes.push({
          key: { ...key },
          ...(options.expireAfterSeconds === undefined
            ? {}
            : { expireAfterSeconds: options.expireAfterSeconds as number }),
          ...(options.partialFilterExpression === undefined
            ? {}
            : { partialFilterExpression: options.partialFilterExpression }),
          ...(options.unique === true ? { unique: true } : {}),
        });
      }
      return name;
    },
    async findOne(filter: Row) {
      const row = rows.find((candidate) => matches(candidate, filter));
      return row ? copy(row) : null;
    },
    async insertOne(document: Row) {
      if (rows.some((row) => same(row._id, document._id))) {
        throw duplicateId(document._id);
      }
      for (const index of indexes.filter((candidate) => candidate.unique)) {
        const fields = Object.keys(index.key);
        const taken = rows.some((row) =>
          fields.every(
            (field) => field in document && same(row[field], document[field]),
          ),
        );
        if (taken) throw duplicateId(document._id);
      }
      rows.push(copy(document));
      return { acknowledged: true, insertedId: document._id };
    },
    async updateOne(filter: Row, update: Row) {
      const operators = Object.keys(update);
      if (operators.length !== 1 || operators[0] !== '$set') {
        throw new Error(
          `the in-memory sign-in lockout store has no ${operators.join(',')}`,
        );
      }
      const row = rows.find((candidate) => matches(candidate, filter));
      if (!row) {
        return {
          acknowledged: true,
          matchedCount: 0,
          modifiedCount: 0,
          upsertedCount: 0,
          upsertedId: null,
        };
      }
      const set = update.$set as Row;
      const changed = Object.entries(set).some(
        ([field, value]) => !same(row[field], value),
      );
      Object.assign(row, copy(set));
      return {
        acknowledged: true,
        matchedCount: 1,
        modifiedCount: changed ? 1 : 0,
        upsertedCount: 0,
        upsertedId: null,
      };
    },
    async deleteOne(filter: Row) {
      const at = rows.findIndex((candidate) => matches(candidate, filter));
      if (at >= 0) rows.splice(at, 1);
      return { acknowledged: true, deletedCount: at >= 0 ? 1 : 0 };
    },
    async deleteMany(filter: Row) {
      let deletedCount = 0;
      for (let at = rows.length - 1; at >= 0; at -= 1) {
        if (matches(rows[at], filter)) {
          rows.splice(at, 1);
          deletedCount += 1;
        }
      }
      return { acknowledged: true, deletedCount };
    },
  };
}

/** An in-memory connection: one stand-in collection per name. */
export function fakeAdminLoginLockoutStore() {
  const rowsByName = new Map<string, Row[]>();
  const indexesByName = new Map<string, FakeStreakIndex[]>();
  const named = (name: string) => {
    if (!rowsByName.has(name)) {
      rowsByName.set(name, []);
      indexesByName.set(name, []);
    }
    return { rows: rowsByName.get(name)!, indexes: indexesByName.get(name)! };
  };
  const collectionCalls: string[] = [];
  const connection = {
    collection(name: string) {
      collectionCalls.push(name);
      const { rows, indexes } = named(name);
      return fakeCollection(rows, indexes);
    },
  };
  return {
    connection,
    /** Each collection name the adapter asked the connection for, in order. */
    collectionCalls,
    /** Stores rows outside the adapter, as given, in the order given. */
    insert(name: string, rows: Row[]) {
      named(name).rows.push(...rows.map(copy));
    },
    stored: (name: string) => named(name).rows.map(copy),
    indexes: (name: string) =>
      named(name).indexes.map((index) => ({ ...index })),
    clear() {
      rowsByName.clear();
      indexesByName.clear();
      collectionCalls.length = 0;
    },
  };
}

/** A connection whose every collection call fails as a store that is down does. */
export function brokenAdminLoginLockoutConnection() {
  const down = () =>
    Promise.reject(new Error(BROKEN_ADMIN_LOGIN_LOCKOUT_STORE_MESSAGE));
  return {
    collection: () => ({
      createIndex: down,
      findOne: down,
      insertOne: down,
      updateOne: down,
      deleteOne: down,
      deleteMany: down,
    }),
  };
}
