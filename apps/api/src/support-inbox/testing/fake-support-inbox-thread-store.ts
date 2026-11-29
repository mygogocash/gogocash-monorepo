import { Types } from 'mongoose';

import type {
  StoredMemberFixture,
  StoredMessageFixture,
  StoredThreadFixture,
} from '../support-inbox-thread.port.contract';

/**
 * An in-memory stand-in for the three collections the thread port reads and
 * writes (`support_threads`, `support_messages`, `users`), for the #6468 Part
 * 8 port contract and adapter spec. CI has no MongoDB, so they run the real
 * `MongoSupportInboxThreadAdapter` over the three models this hands out, and
 * a mutant of an adapter's query changes what this answers as it changes what
 * MongoDB answers.
 *
 * It compares as MongoDB does and never casts: an ObjectId equals only an
 * equal ObjectId, a Date only an equal Date, text only equal text, a range
 * compares within one type, and `null` in a filter matches a missing field.
 * The one cast is Mongoose's own on a member read: an `_id` given as 24 hex
 * characters becomes an ObjectId, and other text throws, as a cast error
 * does. It sorts in MongoDB's order across types (missing and null first,
 * dates last) and keeps the order rows were stored in within a tie, which
 * MongoDB does not promise, so a dropped tie-break shows.
 *
 * It reads only what the adapter sends: equality, `$ne`, `$in`, `$nin`, `$lt`
 * and `$or` in a filter; `$set`, `$setOnInsert` and `$max` in an update; the
 * options `upsert`, `returnDocument` and a count's `limit`; `sort`, `limit`,
 * `select` and `lean` on a read. Anything else throws, so a query that grows
 * an operator fails loudly. Each write runs whole before the next starts, as
 * one document's write does on MongoDB, and an update stamps `updatedAt` (an
 * insert `createdAt` too), as the schemas' timestamps do. The messages refuse
 * a second `(channel, provider_message_id)` with MongoDB's own duplicate-key
 * error, and the chats a second `(channel, channel_user_id)`.
 *
 * Every call is logged as it is sent (`calls`), so a spec can pin what no
 * answer shows: a lean flag, a projection, a sort, an option.
 */

type Row = Record<string, unknown>;

export type FakeThreadStoreCall = {
  model: 'threads' | 'messages' | 'users';
  op: string;
  filter?: Row;
  update?: Row;
  options?: Row;
  sort?: Row;
  limit?: number;
  select?: Row;
  lean?: boolean;
  doc?: Row;
};

export type FakeSupportInboxThreadStore = {
  threads: unknown;
  messages: unknown;
  users: unknown;
  collections: Record<'support_threads' | 'support_messages' | 'users', Row[]>;
  calls: FakeThreadStoreCall[];
  /** While true, a message whose kind is `system` is refused with code 121, before its key is checked. */
  refuseSystemLines: boolean;
  reset(): void;
};

/** A document as a read without `lean()` answers it: not a plain object. */
class FakeDocument {
  constructor(fields: Row) {
    Object.assign(this, fields);
  }
  toObject(): Row {
    return clone({ ...(this as unknown as Row) }) as Row;
  }
}

const isObjectId = (value: unknown): value is Types.ObjectId =>
  value instanceof Types.ObjectId;

/** A copy that keeps ObjectIds and Dates as they are. */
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

/** MongoDB's order of types: null and missing, numbers, text, objects, arrays, ids, booleans, dates. */
function typeRank(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number') return 1;
  if (typeof value === 'string') return 2;
  if (isObjectId(value)) return 7;
  if (typeof value === 'boolean') return 8;
  if (value instanceof Date) return 9;
  if (Array.isArray(value)) return 4;
  return 3;
}

function compareValues(left: unknown, right: unknown): number {
  const rank = typeRank(left) - typeRank(right);
  if (rank !== 0) return rank;
  if (left === undefined || left === null) return 0;
  if (isObjectId(left) && isObjectId(right)) {
    return left.toHexString().localeCompare(right.toHexString());
  }
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() - right.getTime();
  }
  if (typeof left === 'number' && typeof right === 'number') {
    return left - right;
  }
  if (typeof left === 'string' && typeof right === 'string') {
    return left < right ? -1 : left > right ? 1 : 0;
  }
  if (typeof left === 'boolean' && typeof right === 'boolean') {
    return Number(left) - Number(right);
  }
  throw new Error('fake store: cannot order these values');
}

function sameValue(value: unknown, operand: unknown): boolean {
  if (operand === null) return value === null || value === undefined;
  if (isObjectId(operand)) return isObjectId(value) && value.equals(operand);
  if (operand instanceof Date) {
    return value instanceof Date && value.getTime() === operand.getTime();
  }
  if (operand !== null && typeof operand === 'object') {
    throw new Error('fake store: cannot match on a whole object');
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
    switch (operator) {
      case '$ne':
        return !sameValue(value, operand);
      case '$in':
        return (operand as unknown[]).some((each) => sameValue(value, each));
      case '$nin':
        return !(operand as unknown[]).some((each) => sameValue(value, each));
      case '$lt':
        return (
          typeRank(value) === typeRank(operand) &&
          value !== null &&
          value !== undefined &&
          compareValues(value, operand) < 0
        );
      default:
        throw new Error(`fake store: does not read ${operator}`);
    }
  });
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Row[]).some((branch) => matches(row, branch));
    }
    if (key.startsWith('$'))
      throw new Error(`fake store: does not read ${key}`);
    return fieldMatches(row[key], condition);
  });
}

function sortRows(rows: Row[], spec: Row): Row[] {
  const keys = Object.entries(spec) as Array<[string, 1 | -1]>;
  return [...rows]
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      for (const [key, direction] of keys) {
        const order = compareValues(left.row[key], right.row[key]);
        if (order !== 0) return direction === -1 ? -order : order;
      }
      return left.index - right.index;
    })
    .map(({ row }) => row);
}

const UPDATE_OPERATORS = new Set(['$set', '$setOnInsert', '$max']);

function applyUpdate(row: Row, update: Row, inserting: boolean): void {
  for (const operator of Object.keys(update)) {
    if (!UPDATE_OPERATORS.has(operator)) {
      throw new Error(`fake store: does not write ${operator}`);
    }
  }
  if (inserting) Object.assign(row, clone(update.$setOnInsert ?? {}));
  Object.assign(row, clone(update.$set ?? {}));
  for (const [key, value] of Object.entries((update.$max ?? {}) as Row)) {
    const stored = row[key];
    if (stored === undefined || compareValues(value, stored) > 0) {
      row[key] = clone(value);
    }
  }
}

function duplicateKeyError(keys: string): Error {
  return Object.assign(
    new Error(`E11000 duplicate key error collection: fake index: ${keys}`),
    { code: 11000 },
  );
}

/** Mongoose's cast of an `_id` the schema declares an ObjectId. */
function castId(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (!Types.ObjectId.isValid(value)) {
    throw Object.assign(
      new Error(`Cast to ObjectId failed for value "${value}" (type string)`),
      { name: 'CastError' },
    );
  }
  return new Types.ObjectId(value);
}

function project(row: Row, select: Row): Row {
  const out: Row = {};
  for (const [key, on] of Object.entries(select)) {
    if (on !== 1)
      throw new Error('fake store: reads inclusive projections only');
    if (key in row) out[key] = clone(row[key]);
  }
  if (!('_id' in select) && '_id' in row) out._id = clone(row._id);
  return out;
}

/** A query that runs when it is awaited, as a Mongoose query does. */
function deferred<T>(run: () => T): PromiseLike<T> {
  return {
    then: (onFulfilled, onRejected) =>
      Promise.resolve().then(run).then(onFulfilled, onRejected),
  };
}

const allowed = (options: Row | undefined, names: string[]) => {
  for (const key of Object.keys(options ?? {})) {
    if (!names.includes(key)) {
      throw new Error(`fake store: does not take the option ${key}`);
    }
  }
};

export function fakeSupportInboxThreadStore(
  options: { down?: boolean } = {},
): FakeSupportInboxThreadStore {
  const collections: FakeSupportInboxThreadStore['collections'] = {
    support_threads: [],
    support_messages: [],
    users: [],
  };
  const calls: FakeThreadStoreCall[] = [];
  const failIfDown = () => {
    if (options.down) throw new Error('fake store: the database is down');
  };
  const store: FakeSupportInboxThreadStore = {
    threads: undefined,
    messages: undefined,
    users: undefined,
    collections,
    calls,
    refuseSystemLines: false,
    reset() {
      collections.support_threads.length = 0;
      collections.support_messages.length = 0;
      collections.users.length = 0;
      calls.length = 0;
      store.refuseSystemLines = false;
    },
  };

  const threadRows = () => collections.support_threads;

  store.threads = {
    findOneAndUpdate(filter: Row, update: Row, opts?: Row) {
      allowed(opts, ['upsert', 'returnDocument']);
      calls.push({
        model: 'threads',
        op: 'findOneAndUpdate',
        filter,
        update,
        options: opts,
      });
      return deferred(() => {
        failIfDown();
        const now = new Date();
        const found = threadRows().find((row) => matches(row, filter));
        if (found) {
          const before = clone(found) as Row;
          applyUpdate(found, update, false);
          found.updatedAt = now;
          const answer = opts?.returnDocument === 'after' ? found : before;
          return new FakeDocument(clone(answer) as Row);
        }
        if (!opts?.upsert) return null;
        const row: Row = { _id: new Types.ObjectId() };
        for (const [key, value] of Object.entries(filter)) {
          if (!isOperatorObject(value)) row[key] = clone(value);
        }
        applyUpdate(row, update, true);
        if (
          threadRows().some(
            (other) =>
              other.channel === row.channel &&
              other.channel_user_id === row.channel_user_id,
          )
        ) {
          throw duplicateKeyError('channel_1_channel_user_id_1');
        }
        row.createdAt = now;
        row.updatedAt = now;
        threadRows().push(row);
        return opts?.returnDocument === 'after'
          ? new FakeDocument(clone(row) as Row)
          : null;
      });
    },
    find(filter: Row) {
      const call: FakeThreadStoreCall = {
        model: 'threads',
        op: 'find',
        filter,
        lean: false,
      };
      calls.push(call);
      const run = () => {
        failIfDown();
        let rows = threadRows().filter((row) => matches(row, filter));
        if (call.sort) rows = sortRows(rows, call.sort);
        if (call.limit !== undefined) rows = rows.slice(0, call.limit);
        return rows.map((row) =>
          call.lean ? (clone(row) as Row) : new FakeDocument(clone(row) as Row),
        );
      };
      const query = {
        sort(spec: Row) {
          call.sort = spec;
          return query;
        },
        limit(n: number) {
          call.limit = n;
          return query;
        },
        lean() {
          call.lean = true;
          return query;
        },
        then: (
          onFulfilled?: (value: unknown) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) => deferred(run).then(onFulfilled, onRejected),
      };
      return query;
    },
    findOne(filter: Row) {
      calls.push({ model: 'threads', op: 'findOne', filter, lean: false });
      return deferred(() => {
        failIfDown();
        const found = threadRows().find((row) => matches(row, filter));
        return found ? new FakeDocument(clone(found) as Row) : null;
      });
    },
    updateOne(filter: Row, update: Row, opts?: Row) {
      allowed(opts, []);
      calls.push({ model: 'threads', op: 'updateOne', filter, update });
      return deferred(() => {
        failIfDown();
        const found = threadRows().find((row) => matches(row, filter));
        if (!found) return { matchedCount: 0, modifiedCount: 0 };
        applyUpdate(found, update, false);
        found.updatedAt = new Date();
        return { matchedCount: 1, modifiedCount: 1 };
      });
    },
    countDocuments(filter: Row, opts?: Row) {
      allowed(opts, ['limit']);
      calls.push({
        model: 'threads',
        op: 'countDocuments',
        filter,
        options: opts,
      });
      return deferred(() => {
        failIfDown();
        const count = threadRows().filter((row) => matches(row, filter)).length;
        const limit = opts?.limit as number | undefined;
        return limit === undefined ? count : Math.min(count, limit);
      });
    },
  };

  store.messages = {
    find(filter: Row) {
      const call: FakeThreadStoreCall = {
        model: 'messages',
        op: 'find',
        filter,
        lean: false,
      };
      calls.push(call);
      const run = () => {
        failIfDown();
        let rows = collections.support_messages.filter((row) =>
          matches(row, filter),
        );
        if (call.sort) rows = sortRows(rows, call.sort);
        if (call.limit !== undefined) rows = rows.slice(0, call.limit);
        return rows.map((row) =>
          call.lean ? (clone(row) as Row) : new FakeDocument(clone(row) as Row),
        );
      };
      const query = {
        sort(spec: Row) {
          call.sort = spec;
          return query;
        },
        limit(n: number) {
          call.limit = n;
          return query;
        },
        lean() {
          call.lean = true;
          return query;
        },
        then: (
          onFulfilled?: (value: unknown) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) => deferred(run).then(onFulfilled, onRejected),
      };
      return query;
    },
    create(doc: Row) {
      calls.push({ model: 'messages', op: 'create', doc });
      return Promise.resolve().then(() => {
        failIfDown();
        if (store.refuseSystemLines && doc.kind === 'system') {
          throw Object.assign(new Error('Document failed validation'), {
            code: 121,
          });
        }
        const held = collections.support_messages.some(
          (row) =>
            row.channel === doc.channel &&
            row.provider_message_id === doc.provider_message_id,
        );
        if (held) throw duplicateKeyError('channel_1_provider_message_id_1');
        const now = new Date();
        const row: Row = {
          _id: new Types.ObjectId(),
          ...(clone(doc) as Row),
          createdAt: now,
          updatedAt: now,
        };
        collections.support_messages.push(row);
        return new FakeDocument(clone(row) as Row);
      });
    },
  };

  const memberRead = (op: 'findOne' | 'findById', filter: Row) => {
    const call: FakeThreadStoreCall = {
      model: 'users',
      op,
      filter,
      lean: false,
    };
    calls.push(call);
    const run = () => {
      failIfDown();
      const cast = { ...filter, _id: castId(filter._id) };
      const found = collections.users.find((row) => matches(row, cast));
      if (!found) return null;
      const row = call.select ? project(found, call.select) : clone(found);
      return call.lean ? row : new FakeDocument(row as Row);
    };
    const query = {
      select(spec: Row) {
        call.select = spec;
        return query;
      },
      lean() {
        call.lean = true;
        return query;
      },
      then: (
        onFulfilled?: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) => deferred(run).then(onFulfilled, onRejected),
    };
    return query;
  };

  store.users = {
    findOne: (filter: Row) => memberRead('findOne', filter),
    findById: (id: unknown) => memberRead('findById', { _id: id }),
  };

  return store;
}

/** An id path's value as stored: an ObjectId, or text where it was given as `{ text }`. */
function storedId(value: unknown): unknown {
  if (typeof value === 'string') return new Types.ObjectId(value);
  if (value !== null && typeof value === 'object' && 'text' in value) {
    return (value as { text: string }).text;
  }
  return value;
}

/** An id path's value as the contract reads it back: hex for an id, `{ text }` for text. */
function readId(value: unknown): unknown {
  if (isObjectId(value)) return value.toHexString();
  if (typeof value === 'string') return { text: value };
  return value;
}

function withoutUndefined(row: Row): Row {
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );
}

/** A chat fixture as the store holds it. */
export function storedThreadRow(fixture: StoredThreadFixture): Row {
  return withoutUndefined({
    ...fixture,
    _id: new Types.ObjectId(fixture._id),
    gogocash_user_id: storedId(fixture.gogocash_user_id),
  });
}

/** A message fixture as the store holds it. */
export function storedMessageRow(fixture: StoredMessageFixture): Row {
  return withoutUndefined({
    ...fixture,
    _id: new Types.ObjectId(fixture._id),
    thread_id: new Types.ObjectId(fixture.thread_id),
    context: fixture.context
      ? withoutUndefined({
          ...fixture.context,
          ref_id: new Types.ObjectId(fixture.context.ref_id),
        })
      : fixture.context,
  });
}

/** A member fixture as the store holds it. */
export function storedMemberRow(fixture: StoredMemberFixture): Row {
  return withoutUndefined({
    ...fixture,
    _id: new Types.ObjectId(fixture._id),
  });
}

const STORE_ONLY_FIELDS = ['__v', 'createdAt', 'updatedAt'];

/** A stored chat as the contract reads it back. */
export function readThreadRow(raw: Row): Row {
  const row: Row = {};
  for (const [key, value] of Object.entries(raw)) {
    if (STORE_ONLY_FIELDS.includes(key)) continue;
    row[key] =
      key === '_id' ||
      key === 'gogocash_user_id' ||
      key === 'member_last_read_id'
        ? readId(value)
        : value;
  }
  return row;
}

/** A stored message as the contract reads it back, `createdAt` kept. */
export function readMessageRow(raw: Row): Row {
  const row: Row = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === '__v' || key === 'updatedAt') continue;
    if (key === '_id' || key === 'thread_id') {
      row[key] = readId(value);
    } else if (
      key === 'context' &&
      value !== null &&
      typeof value === 'object'
    ) {
      const context = { ...(value as Row) };
      if ('ref_id' in context) context.ref_id = readId(context.ref_id);
      row[key] = context;
    } else {
      row[key] = value;
    }
  }
  return row;
}

/** Rows in order of their id, as the contract reads them. */
export function inIdOrder(rows: Row[]): Row[] {
  return [...rows].sort((left, right) =>
    String(left._id).localeCompare(String(right._id)),
  );
}
