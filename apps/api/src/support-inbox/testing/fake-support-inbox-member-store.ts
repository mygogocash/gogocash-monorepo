import { Types } from 'mongoose';

import type { StoredMemberFixture } from '../support-inbox-member.port.contract';

/**
 * An in-memory stand-in for the `users` collection the member port reads,
 * for the #6468 Part 10a port contract. CI has no MongoDB, so it runs the
 * real `MongoSupportInboxMemberAdapter` over the model this hands out, and a
 * mutant of an adapter's query changes what this answers as it changes what
 * MongoDB answers.
 *
 * It compares as MongoDB does and never casts a stored value: an ObjectId
 * equals only an equal ObjectId, text only equal text, and `null` in a
 * filter matches a missing field. The one cast is Mongoose's own on an
 * `_id` in a filter: 24 hex characters (in capitals too) become an
 * ObjectId, and other text throws, as a cast error does.
 *
 * It reads only what the adapter sends: equality and `$in` in a filter, an
 * inclusive projection (as `select` or as the second argument) and `lean`
 * (as a call or as the option). Anything else throws, so a query that grows
 * an operator or an option fails loudly. A read that is not lean answers a
 * `FakeMemberDocument`, not a plain row. Rows come back in the order they
 * were stored in.
 */

type Row = Record<string, unknown>;

/** A hydrated member, as a read without `lean` answers it. */
class FakeMemberDocument {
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

function clone(value: unknown): unknown {
  if (isObjectId(value)) return new Types.ObjectId(value.toHexString());
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(clone);
  if (value !== null && typeof value === 'object') {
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
    throw new Error('fake member store: cannot match on a whole object');
  }
  return value === operand;
}

const isOperatorObject = (value: unknown): value is Row =>
  value !== null &&
  typeof value === 'object' &&
  !isObjectId(value) &&
  !(value instanceof Date) &&
  !Array.isArray(value) &&
  Object.keys(value).length > 0 &&
  Object.keys(value).every((key) => key.startsWith('$'));

function fieldMatches(value: unknown, condition: unknown): boolean {
  if (!isOperatorObject(condition)) return sameValue(value, condition);
  return Object.entries(condition).every(([operator, operand]) => {
    if (operator === '$in') {
      return (operand as unknown[]).some((each) => sameValue(value, each));
    }
    throw new Error(`fake member store: does not read ${operator}`);
  });
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key.startsWith('$')) {
      throw new Error(`fake member store: does not read ${key}`);
    }
    return fieldMatches(row[key], condition);
  });
}

const HEX_ID = /^[0-9a-f]{24}$/i;

/** Mongoose's cast of one `_id` value the schema declares an ObjectId. */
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
  if (!('_id' in filter)) return filter;
  const id = filter._id;
  if (isOperatorObject(id)) {
    return {
      ...filter,
      _id: Object.fromEntries(
        Object.entries(id).map(([op, operand]) => [
          op,
          Array.isArray(operand) ? operand.map(castOne) : castOne(operand),
        ]),
      ),
    };
  }
  return { ...filter, _id: castOne(id) };
}

function project(row: Row, select: Row): Row {
  const out: Row = {};
  for (const [key, on] of Object.entries(select)) {
    if (on !== 1) {
      throw new Error('fake member store: reads inclusive projections only');
    }
    if (key in row) out[key] = clone(row[key]);
  }
  if (!('_id' in select) && '_id' in row) out._id = clone(row._id);
  return out;
}

function allowOptions(options: Row | undefined): void {
  for (const key of Object.keys(options ?? {})) {
    if (key !== 'lean') {
      throw new Error(`fake member store: does not take the option ${key}`);
    }
  }
}

export type FakeSupportInboxMemberStore = {
  /** The model the adapter is given. */
  users: unknown;
  /** The stored rows, in the order they were stored in. */
  rows: Row[];
  reset(): void;
};

export function fakeSupportInboxMemberStore(
  options: { down?: boolean } = {},
): FakeSupportInboxMemberStore {
  const rows: Row[] = [];

  /** A query that runs when it is awaited, as a Mongoose query does. */
  const query = (
    many: boolean,
    filter: Row,
    projection?: Row | null,
    queryOptions?: Row,
  ) => {
    allowOptions(queryOptions);
    const state = {
      select: projection ?? undefined,
      lean: queryOptions?.lean === true,
    };
    const run = () => {
      if (options.down)
        throw new Error('fake member store: the database is down');
      const cast = castFilter(filter);
      const found = rows.filter((row) => matches(row, cast));
      const answer = found.map((row) => {
        const shaped = state.select
          ? project(row, state.select)
          : (clone(row) as Row);
        return state.lean ? shaped : new FakeMemberDocument(shaped);
      });
      return many ? answer : (answer[0] ?? null);
    };
    const chain = {
      select(spec: Row) {
        state.select = spec;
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
    users: {
      findOne: (filter: Row, projection?: Row, queryOptions?: Row) =>
        query(false, filter, projection, queryOptions),
      findById: (id: unknown, projection?: Row, queryOptions?: Row) =>
        query(false, { _id: id }, projection, queryOptions),
      find: (filter: Row, projection?: Row, queryOptions?: Row) =>
        query(true, filter, projection, queryOptions),
    },
    rows,
    reset() {
      rows.length = 0;
    },
  };
}

/** A stored value: `{ id }` as an ObjectId, a list of them as a list. */
function storedValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(storedValue);
  if (
    value !== null &&
    typeof value === 'object' &&
    !(value instanceof Date) &&
    'id' in value
  ) {
    return new Types.ObjectId((value as { id: string }).id);
  }
  return value;
}

/** A member fixture as MongoDB stores it: ids as ObjectIds, no `undefined` field. */
export function storedMemberRow(fixture: StoredMemberFixture): Row {
  return Object.fromEntries(
    Object.entries({ ...fixture, _id: new Types.ObjectId(fixture._id) })
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, key === '_id' ? value : storedValue(value)]),
  );
}
