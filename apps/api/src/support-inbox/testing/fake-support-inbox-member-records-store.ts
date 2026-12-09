import { Types } from 'mongoose';

import type { StoredMemberRecordFixture } from '../support-inbox-member-records.port.contract';

/**
 * An in-memory stand-in for the `missingorders`, `withdraws` and
 * `conversions` collections the member-records port reads, for the #6468
 * Part 10b port contract. CI has no MongoDB, so it runs the real
 * `MongoSupportInboxMemberRecordsAdapter` over the models this hands out,
 * and a mutant of an adapter's query changes what this answers as it
 * changes what MongoDB answers.
 *
 * It compares as MongoDB does and never casts a stored value: an ObjectId
 * equals only an equal ObjectId, text only equal text, and `null` in a
 * filter matches a missing field. The one cast is Mongoose's own on an
 * `_id` in a filter: 24 hex characters (in capitals too) become an
 * ObjectId, and other text throws, as a cast error does. `user_id` is not
 * cast: the three schemas declare it with `type: Types.ObjectId`, and on a
 * real replica set a text value in the filter reaches MongoDB as text (the
 * contract's link cases pin that on both stores).
 *
 * It sorts in MongoDB's order of types (a missing or null value lowest,
 * then numbers, text, ObjectIds, and dates highest), keeping the stored
 * order on a tie. It reads only what the adapter sends: equality and `$in`
 * in a filter, an inclusive projection (a dotted path reads one field of a
 * stored sub-document), a sort, and `lean`. Anything else throws, so a query
 * that grows an operator or an option fails loudly. A read that is not lean
 * answers a `FakeRecordDocument`, not a plain row.
 */

type Row = Record<string, unknown>;

/** A hydrated record, as a read without `lean` answers it. */
class FakeRecordDocument {
  constructor(row: Row) {
    Object.assign(this, row);
  }
}

function isObjectId(value: unknown): value is Types.ObjectId {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId'
  );
}

function isPlainObject(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    !isObjectId(value) &&
    !(value instanceof Date) &&
    !Array.isArray(value)
  );
}

function clone(value: unknown): unknown {
  if (isObjectId(value)) return new Types.ObjectId(value.toHexString());
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(clone);
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, clone(inner)]),
    );
  }
  return value;
}

function sameValue(value: unknown, operand: unknown): boolean {
  if (operand === null) return value === null || value === undefined;
  if (isObjectId(operand)) return isObjectId(value) && value.equals(operand);
  if (operand instanceof Date) {
    return value instanceof Date && value.getTime() === operand.getTime();
  }
  if (typeof operand === 'object') {
    throw new Error('fake member records store: cannot match a whole object');
  }
  return value === operand;
}

const isOperatorObject = (value: unknown): value is Row =>
  isPlainObject(value) &&
  Object.keys(value).length > 0 &&
  Object.keys(value).every((key) => key.startsWith('$'));

function fieldMatches(value: unknown, condition: unknown): boolean {
  if (!isOperatorObject(condition)) return sameValue(value, condition);
  return Object.entries(condition).every(([operator, operand]) => {
    if (operator === '$in') {
      if (!Array.isArray(operand)) {
        throw new Error('fake member records store: $in needs a list');
      }
      return operand.some((each) => sameValue(value, each));
    }
    throw new Error(`fake member records store: does not read ${operator}`);
  });
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key.startsWith('$') || key.includes('.')) {
      throw new Error(`fake member records store: does not read ${key}`);
    }
    return fieldMatches(row[key], condition);
  });
}

const HEX_ID = /^[0-9a-f]{24}$/i;
/** The fields Mongoose casts to an ObjectId in these filters. */
const OBJECT_ID_FIELDS = new Set(['_id']);

/** Mongoose's cast of one value on a field the schema declares an ObjectId. */
function castOne(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (!HEX_ID.test(value)) {
    throw Object.assign(
      new Error(`Cast to ObjectId failed for value "${value}" (type string)`),
      { name: 'CastError' },
    );
  }
  return new Types.ObjectId(value);
}

function castFilter(filter: Row): Row {
  return Object.fromEntries(
    Object.entries(filter).map(([key, condition]) => {
      if (!OBJECT_ID_FIELDS.has(key)) return [key, condition];
      if (!isOperatorObject(condition)) return [key, castOne(condition)];
      return [
        key,
        Object.fromEntries(
          Object.entries(condition).map(([op, operand]) => [
            op,
            Array.isArray(operand) ? operand.map(castOne) : castOne(operand),
          ]),
        ),
      ];
    }),
  );
}

/** MongoDB's order of the BSON types this store holds. */
function typeRank(value: unknown): number {
  if (value === undefined || value === null) return 1;
  if (typeof value === 'number') return 2;
  if (typeof value === 'string') return 3;
  if (isObjectId(value)) return 7;
  if (typeof value === 'boolean') return 8;
  if (value instanceof Date) return 9;
  throw new Error('fake member records store: cannot sort on this value');
}

function compareValues(left: unknown, right: unknown): number {
  const rank = typeRank(left) - typeRank(right);
  if (rank !== 0) return rank;
  const key = (value: unknown): number | string | boolean | null => {
    if (value === undefined || value === null) return null;
    if (value instanceof Date) return value.getTime();
    if (isObjectId(value)) return value.toHexString();
    return value as number | string | boolean;
  };
  const a = key(left);
  const b = key(right);
  if (a === null || b === null || a === b) return 0;
  return a < b ? -1 : 1;
}

function sortRows(rows: Row[], sort: Row): Row[] {
  return [...rows].sort((a, b) => {
    for (const [key, direction] of Object.entries(sort)) {
      if (direction !== 1 && direction !== -1) {
        throw new Error('fake member records store: sorts by 1 or -1 only');
      }
      const order = compareValues(a[key], b[key]);
      if (order !== 0) return order * direction;
    }
    return 0;
  });
}

function project(row: Row, select: Row): Row {
  const out: Row = {};
  for (const [path, on] of Object.entries(select)) {
    if (on !== 1) {
      throw new Error(
        'fake member records store: reads inclusive projections only',
      );
    }
    const [head, inner, ...rest] = path.split('.');
    if (rest.length > 0) {
      throw new Error('fake member records store: one level of path only');
    }
    if (inner === undefined) {
      if (head in row) out[head] = clone(row[head]);
      continue;
    }
    const parent = row[head];
    if (Array.isArray(parent)) {
      throw new Error('fake member records store: does not project arrays');
    }
    if (!isPlainObject(parent)) continue;
    const shaped = isPlainObject(out[head]) ? (out[head] as Row) : {};
    if (inner in parent) shaped[inner] = clone(parent[inner]);
    out[head] = shaped;
  }
  if (!('_id' in select) && '_id' in row) out._id = clone(row._id);
  return out;
}

function noOptions(method: string, extra: unknown[]): void {
  if (extra.some((value) => value !== undefined)) {
    throw new Error(`fake member records store: ${method} takes no options`);
  }
}

export type FakeSupportInboxMemberRecordsStore = {
  /** The three models the adapter is given. */
  missingOrders: unknown;
  withdraws: unknown;
  conversions: unknown;
  /** The stored rows of each collection, in the order they were stored in. */
  claims: Row[];
  withdrawals: Row[];
  conversionRows: Row[];
  reset(): void;
};

/** A model over `rows` with the reads the adapter sends. */
function fakeModel(rows: Row[], down: boolean) {
  const refuse = (): never => {
    throw new Error('fake member records store: the database is down');
  };

  /** A query that runs when it is awaited, as a Mongoose query does. */
  const query = (many: boolean, filter: Row) => {
    const state: { select?: Row; sort?: Row; lean: boolean } = {
      lean: false,
    };
    const run = () => {
      if (down) refuse();
      const cast = castFilter(filter);
      let found = rows.filter((row) => matches(row, cast));
      if (state.sort) found = sortRows(found, state.sort);
      const answer = found.map((row) => {
        const shaped = state.select
          ? project(row, state.select)
          : (clone(row) as Row);
        return state.lean ? shaped : new FakeRecordDocument(shaped);
      });
      return many ? answer : (answer[0] ?? null);
    };
    const chain = {
      select(spec: Row) {
        state.select = spec;
        return chain;
      },
      sort(spec: Row) {
        state.sort = spec;
        return chain;
      },
      lean() {
        state.lean = true;
        return chain;
      },
      then(
        onFulfilled?: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) {
        return Promise.resolve().then(run).then(onFulfilled, onRejected);
      },
    };
    return chain;
  };

  return {
    findOne: (filter: Row, ...extra: unknown[]) => {
      noOptions('findOne', extra);
      return query(false, filter);
    },
    find: (filter: Row, ...extra: unknown[]) => {
      noOptions('find', extra);
      return query(true, filter);
    },
    countDocuments: async (filter: Row, ...extra: unknown[]) => {
      noOptions('countDocuments', extra);
      if (down) refuse();
      const cast = castFilter(filter);
      return rows.filter((row) => matches(row, cast)).length;
    },
  };
}

export function fakeSupportInboxMemberRecordsStore(
  options: { down?: boolean } = {},
): FakeSupportInboxMemberRecordsStore {
  const claims: Row[] = [];
  const withdrawals: Row[] = [];
  const conversionRows: Row[] = [];
  const down = options.down === true;
  return {
    missingOrders: fakeModel(claims, down),
    withdraws: fakeModel(withdrawals, down),
    conversions: fakeModel(conversionRows, down),
    claims,
    withdrawals,
    conversionRows,
    reset() {
      claims.length = 0;
      withdrawals.length = 0;
      conversionRows.length = 0;
    },
  };
}

/** A stored value: `{ id }` as an ObjectId. */
function storedValue(value: unknown): unknown {
  if (isPlainObject(value) && Object.keys(value).join() === 'id') {
    return new Types.ObjectId((value as { id: string }).id);
  }
  return value;
}

/** A record fixture as MongoDB stores it: ids as ObjectIds, no `undefined` field. */
export function storedMemberRecordRow(fixture: StoredMemberRecordFixture): Row {
  return Object.fromEntries(
    Object.entries({ ...fixture, _id: new Types.ObjectId(fixture._id) })
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, key === '_id' ? value : storedValue(value)]),
  );
}
