/**
 * #6402 Part 15: an in-memory stand-in for the connection
 * `MongoAdminGuardAccountsAdapter` holds, so the admin auth guard's port
 * contract runs on the real adapter in CI, where the real-MongoDB spec skips.
 *
 * `collection(name)` answers `findOne(filter, options)` the way the driver and
 * MongoDB do:
 * - rows are kept per collection name in stored order, and `findOne` answers
 *   the first that matches in that order (MongoDB's natural order for rows
 *   inserted one after another);
 * - values compare without casts: an ObjectId only to an equal ObjectId, a
 *   string only to an equal string, a number only to an equal number, a Date
 *   only to an equal Date;
 * - a filter value of null matches a null field and a missing one; an empty
 *   filter matches every row;
 * - `$eq`, `$ne`, `$gt`, `$gte`, `$lt` and `$lte` compare values of one kind
 *   only (MongoDB's type bracketing), ObjectIds by their bytes;
 * - `projection` keeps `_id` and the named fields the row holds, in stored
 *   order, or drops the fields named with 0; mixing the two is refused, as
 *   MongoDB refuses it;
 * - an answer is a deep copy, so changing it never changes the store.
 * Any other filter operator, a top-level operator, a nested path, an embedded
 * value to compare or an option other than `projection` is refused with an
 * error, so a mutant that sends one fails here for that reason; the
 * real-MongoDB spec is the judge of such a mutant.
 */
import { Types } from 'mongoose';

type Row = Record<string, unknown>;

export const BROKEN_ADMIN_GUARD_ACCOUNTS_STORE_MESSAGE =
  'the in-memory admin guard accounts store is down';

const refuse = (what: string): never => {
  throw new Error(`the in-memory admin guard accounts store has no ${what}`);
};

function isObjectId(value: unknown): value is Types.ObjectId {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId'
  );
}

function kindOf(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (isObjectId(value)) return 'objectId';
  if (value instanceof Date) return 'date';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function copyOf(value: unknown): unknown {
  if (isObjectId(value)) return new Types.ObjectId(value.toHexString());
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(copyOf);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, copyOf(inner)]),
    );
  }
  return value;
}

/** Equal within one kind; an embedded value is not compared. */
function same(a: unknown, b: unknown): boolean {
  const kind = kindOf(a);
  if (kind !== kindOf(b)) return false;
  if (kind === 'objectId') {
    return (
      (a as Types.ObjectId).toHexString() ===
      (b as Types.ObjectId).toHexString()
    );
  }
  if (kind === 'date') return (a as Date).getTime() === (b as Date).getTime();
  if (kind === 'object' || kind === 'array') return refuse('embedded match');
  return a === b;
}

/** The order of two values of one kind, or undefined across kinds. */
function orderOf(a: unknown, b: unknown): number | undefined {
  const kind = kindOf(a);
  if (kind !== kindOf(b)) return undefined;
  if (kind === 'objectId') {
    const x = (a as Types.ObjectId).toHexString();
    const y = (b as Types.ObjectId).toHexString();
    return x < y ? -1 : x > y ? 1 : 0;
  }
  if (kind === 'date') return (a as Date).getTime() - (b as Date).getTime();
  if (kind === 'number') return (a as number) - (b as number);
  if (kind === 'string') {
    return (a as string) < (b as string)
      ? -1
      : (a as string) > (b as string)
        ? 1
        : 0;
  }
  return undefined;
}

function isOperatorObject(value: unknown): value is Row {
  return (
    kindOf(value) === 'object' &&
    Object.keys(value as Row).length > 0 &&
    Object.keys(value as Row).every((key) => key.startsWith('$'))
  );
}

function fieldEquals(has: boolean, value: unknown, wanted: unknown): boolean {
  if (wanted === null || wanted === undefined) return !has || value === null;
  return has && same(value, wanted);
}

function fieldMatches(row: Row, key: string, wanted: unknown): boolean {
  const has = Object.prototype.hasOwnProperty.call(row, key);
  const value = row[key];
  if (!isOperatorObject(wanted)) return fieldEquals(has, value, wanted);
  return Object.entries(wanted).every(([operator, operand]) => {
    if (operator === '$eq') return fieldEquals(has, value, operand);
    if (operator === '$ne') return !fieldEquals(has, value, operand);
    const ranges: Record<string, (order: number) => boolean> = {
      $gt: (order) => order > 0,
      $gte: (order) => order >= 0,
      $lt: (order) => order < 0,
      $lte: (order) => order <= 0,
    };
    const inRange = ranges[operator];
    if (!inRange) return refuse(`filter operator ${operator}`);
    if (!has) return false;
    const order = orderOf(value, operand);
    return order !== undefined && inRange(order);
  });
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, wanted]) => {
    if (key.startsWith('$')) return refuse(`top-level operator ${key}`);
    if (key.includes('.')) return refuse(`nested path ${key}`);
    return fieldMatches(row, key, wanted);
  });
}

function project(row: Row, projection: unknown): Row {
  if (projection === undefined) return copyOf(row) as Row;
  if (kindOf(projection) !== 'object') return refuse('projection of this kind');
  const entries = Object.entries(projection as Row);
  for (const [field, flag] of entries) {
    if (field.startsWith('$') || field.includes('.')) {
      refuse(`projection of ${field}`);
    }
    if (![0, 1, false, true].includes(flag as never)) {
      refuse(`projection value for ${field}`);
    }
  }
  const named = entries.filter(([field]) => field !== '_id');
  const keep = new Set(
    named.filter(([, flag]) => flag === 1 || flag === true).map(([f]) => f),
  );
  const drop = new Set(
    named.filter(([, flag]) => flag === 0 || flag === false).map(([f]) => f),
  );
  if (keep.size > 0 && drop.size > 0) {
    throw new Error(
      'Cannot do exclusion on a field in an inclusion projection',
    );
  }
  const idFlag = (projection as Row)._id;
  const keepId = idFlag === undefined || idFlag === 1 || idFlag === true;
  const out: Row = {};
  for (const [field, value] of Object.entries(row)) {
    const wanted =
      field === '_id'
        ? keepId
        : keep.size > 0
          ? keep.has(field)
          : !drop.has(field);
    if (wanted) out[field] = copyOf(value);
  }
  return out;
}

/** An in-memory connection: one stand-in collection per name. */
export function fakeAdminGuardAccountsStore() {
  const rowsByName = new Map<string, Row[]>();
  const named = (name: string): Row[] => {
    if (!rowsByName.has(name)) rowsByName.set(name, []);
    return rowsByName.get(name)!;
  };
  const collectionCalls: string[] = [];
  let readCount = 0;
  const connection = {
    collection(name: string) {
      collectionCalls.push(name);
      const rows = named(name);
      return {
        async findOne(filter: Row = {}, options: Row = {}) {
          readCount += 1;
          for (const option of Object.keys(options)) {
            if (option !== 'projection') refuse(`option ${option}`);
          }
          const row = rows.find((candidate) => matches(candidate, filter));
          return row ? project(row, options.projection) : null;
        },
      };
    },
  };
  return {
    connection,
    /** Each collection name the adapter asked the connection for, in order. */
    collectionCalls,
    get readCount() {
      return readCount;
    },
    /** Stores rows outside the adapter, as given, in the order given. */
    insert(name: string, rows: Row[]) {
      named(name).push(...rows.map((row) => copyOf(row) as Row));
    },
    clear() {
      rowsByName.clear();
      collectionCalls.length = 0;
      readCount = 0;
    },
  };
}

/** A connection whose every collection read fails as a store that is down does. */
export function brokenAdminGuardAccountsConnection(error: Error) {
  return {
    collection: () => ({
      findOne: () => Promise.reject(error),
    }),
  };
}
