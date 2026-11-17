import { Types } from 'mongoose';

import { MongoSupportRetentionAdapter } from './support-retention.mongo.adapter';
import {
  describeSupportRetentionPortContract,
  type StoredMessageFixture,
  type StoredThreadFixture,
} from './support-retention.port.contract';

/**
 * The port contract on the real adapter over an in-memory store, so CI
 * (which skips the replica-set spec) still runs it (#6468 Part 3).
 * The store compares values the way MongoDB does: an ObjectId matches only an
 * equal ObjectId, a Date only an equal or ordered Date, a null matches a
 * missing field, `$exists: false` does not match a null, and a comparison
 * never matches a value of another type. It does not cast. It refuses a
 * duplicate id, thread key or message key, as the schema's unique indexes do,
 * an operator it does not read, and an option it does not model.
 */

type Doc = Record<string, unknown>;

function isObjectId(value: unknown): value is Types.ObjectId {
  return value instanceof Types.ObjectId;
}

/** Type plus a key within that type. Different types never compare equal. */
function comparable(value: unknown): readonly [type: string, key: unknown] {
  if (value === undefined || value === null) return ['null', null];
  if (isObjectId(value)) return ['objectId', value.toHexString()];
  if (value instanceof Date) return ['date', value.getTime()];
  return [typeof value, value];
}

function valuesEqual(left: unknown, right: unknown): boolean {
  const [leftType, leftKey] = comparable(left);
  const [rightType, rightKey] = comparable(right);
  return leftType === rightType && leftKey === rightKey;
}

type Comparison = '$lte' | '$gt';

/** A comparison is within one type: only a value of the bound's type can match. */
function compares(op: Comparison, value: unknown, bound: unknown): boolean {
  const [valueType, valueKey] = comparable(value);
  const [boundType, boundKey] = comparable(bound);
  if (valueType !== boundType || valueType === 'null') return false;
  if (valueType !== 'date' && valueType !== 'objectId') {
    throw new Error(`fake: cannot order a ${valueType}`);
  }
  const left = valueKey as number | string;
  const right = boundKey as number | string;
  return op === '$lte' ? left <= right : left > right;
}

function isOperatorObject(value: unknown): value is Doc {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    isObjectId(value) ||
    value instanceof Date
  ) {
    return false;
  }
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((key) => key.startsWith('$'));
}

function matches(row: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      if (!Array.isArray(condition)) throw new Error('fake: $or needs a list');
      return condition.some((branch) => matches(row, branch as Doc));
    }
    if (key.startsWith('$')) throw new Error(`fake: unsupported ${key}`);
    if (!isOperatorObject(condition)) {
      // `{ field: null }` matches a missing field and a null one; any other
      // equality matches only a value of its own type.
      return valuesEqual(row[key], condition);
    }
    return Object.entries(condition).every(([op, arg]) => {
      if (op === '$lte' || op === '$gt') return compares(op, row[key], arg);
      if (op === '$exists') return (row[key] !== undefined) === Boolean(arg);
      throw new Error(`fake: unsupported operator ${op}`);
    });
  });
}

/** MongoDB's order for the two key types the adapter sorts on. */
function compareForSort(left: unknown, right: unknown): number {
  const [leftType, leftKey] = comparable(left);
  const [rightType, rightKey] = comparable(right);
  if (leftType === 'null' && rightType === 'null') return 0;
  if (leftType === 'null') return -1;
  if (rightType === 'null') return 1;
  if (leftType !== rightType) {
    throw new Error(`fake: cannot order a ${leftType} against a ${rightType}`);
  }
  const a = leftKey as number | string;
  const b = rightKey as number | string;
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortRows(rows: Doc[], sort: Record<string, 1 | -1>): Doc[] {
  return [...rows].sort((a, b) => {
    for (const [key, direction] of Object.entries(sort)) {
      const order = compareForSort(a[key], b[key]);
      if (order !== 0) return order * direction;
    }
    return 0;
  });
}

function project(row: Doc, projection: Record<string, 1>): Doc {
  const out: Doc = {};
  for (const key of Object.keys(projection)) {
    if (projection[key] !== 1) throw new Error('fake: only inclusion');
    if (row[key] !== undefined) out[key] = row[key];
  }
  return out;
}

/** A model the retention adapter can drive: reads and deletes, no options. */
function fakeModel(store: Doc[], down: boolean) {
  const refuse = (): never => {
    throw new Error('fake: the database is down');
  };
  const noOptions = (name: string, rest: unknown[]) => {
    if (rest.length > 0) throw new Error(`fake: ${name} takes no options`);
  };
  return {
    countDocuments: async (filter: Doc, ...rest: unknown[]) => {
      noOptions('countDocuments', rest);
      if (down) refuse();
      return store.filter((row) => matches(row, filter)).length;
    },
    find: (filter: Doc, ...rest: unknown[]) => {
      noOptions('find', rest);
      let sortSpec: Record<string, 1 | -1> | undefined;
      let limitN: number | undefined;
      let projection: Record<string, 1> | undefined;
      const chain = {
        sort(spec: Record<string, 1 | -1>) {
          sortSpec = spec;
          return chain;
        },
        limit(n: number) {
          if (!Number.isSafeInteger(n) || n < 1) {
            throw new Error(`fake: limit must be a positive integer, got ${n}`);
          }
          limitN = n;
          return chain;
        },
        select(spec: Record<string, 1>) {
          projection = spec;
          return chain;
        },
        lean: async () => {
          if (down) refuse();
          let rows = store.filter((row) => matches(row, filter));
          if (sortSpec) rows = sortRows(rows, sortSpec);
          if (limitN !== undefined) rows = rows.slice(0, limitN);
          return rows.map((row) =>
            projection ? project(row, projection) : row,
          );
        },
      };
      return chain;
    },
    deleteMany: async (filter: Doc, ...rest: unknown[]) => {
      noOptions('deleteMany', rest);
      if (down) refuse();
      const keep = store.filter((row) => !matches(row, filter));
      const deletedCount = store.length - keep.length;
      store.splice(0, store.length, ...keep);
      return { deletedCount };
    },
    deleteOne: async (filter: Doc, ...rest: unknown[]) => {
      noOptions('deleteOne', rest);
      if (down) refuse();
      const index = store.findIndex((row) => matches(row, filter));
      if (index < 0) return { deletedCount: 0 };
      store.splice(index, 1);
      return { deletedCount: 1 };
    },
  };
}

function threadDoc(row: StoredThreadFixture): Doc {
  return {
    _id: new Types.ObjectId(row._id),
    channel: row.channel,
    channel_user_id: row.channel_user_id,
    ...(row.gogocash_user_id !== undefined
      ? {
          gogocash_user_id:
            row.gogocash_user_id === null
              ? null
              : new Types.ObjectId(row.gogocash_user_id),
        }
      : {}),
    status: row.status,
    last_inbound_at: row.createdAt,
    ...(row.retain_until !== undefined
      ? { retain_until: row.retain_until }
      : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function messageDoc(row: StoredMessageFixture): Doc {
  return {
    _id: new Types.ObjectId(row._id),
    thread_id: new Types.ObjectId(row.thread_id),
    channel: row.channel,
    provider_message_id: row.provider_message_id,
    direction: row.direction,
    body: row.body,
    ...(row.sender_display_name !== undefined
      ? { sender_display_name: row.sender_display_name }
      : {}),
    kind: 'text',
    ...(row.createdAt !== undefined
      ? { createdAt: row.createdAt, updatedAt: row.createdAt }
      : {}),
  };
}

/** Ids as hex, rows in order of id, as the contract reads them. */
function hexRows(store: Doc[]): Array<Record<string, unknown>> {
  return [...store]
    .sort((a, b) => compareForSort(a._id, b._id))
    .map((row) => {
      const out: Record<string, unknown> = { ...row };
      for (const key of ['_id', 'gogocash_user_id', 'thread_id']) {
        const value = row[key];
        if (isObjectId(value)) out[key] = value.toHexString();
      }
      return out;
    });
}

function insertOnce(
  store: Doc[],
  row: Doc,
  uniqueKeys: ReadonlyArray<readonly string[]>,
): void {
  const clash = (keys: readonly string[]) =>
    store.some((item) => keys.every((key) => valuesEqual(item[key], row[key])));
  if (clash(['_id'])) throw new Error('fake: duplicate _id');
  for (const keys of uniqueKeys) {
    if (clash(keys)) throw new Error(`fake: duplicate ${keys.join(', ')}`);
  }
  store.push(row);
}

const threads: Doc[] = [];
const messages: Doc[] = [];

describeSupportRetentionPortContract(
  'MongoDB adapter over an in-memory store',
  () => ({
    port: () =>
      new MongoSupportRetentionAdapter(
        fakeModel(threads, false) as never,
        fakeModel(messages, false) as never,
      ),
    reset: async () => {
      threads.length = 0;
      messages.length = 0;
    },
    storeThread: async (row) => {
      insertOnce(threads, threadDoc(row), [['channel', 'channel_user_id']]);
    },
    storeMessage: async (row) => {
      insertOnce(messages, messageDoc(row), [
        ['channel', 'provider_message_id'],
      ]);
    },
    storedThreads: async () => hexRows(threads),
    storedMessages: async () => hexRows(messages),
    brokenPort: () =>
      new MongoSupportRetentionAdapter(
        fakeModel(threads, true) as never,
        fakeModel(messages, true) as never,
      ),
  }),
);
