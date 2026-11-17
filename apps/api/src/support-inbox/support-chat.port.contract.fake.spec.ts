import { Types } from 'mongoose';

import { MongoSupportChatAdapter } from './support-chat.mongo.adapter';
import {
  describeSupportChatPortContract,
  type StoredMessageFixture,
  type StoredThreadFixture,
} from './support-chat.port.contract';

/**
 * The port contract on the real adapter over an in-memory store, so CI
 * (which skips the replica-set spec) still runs it (#6468 Part 4).
 * The store compares values the way MongoDB does: an ObjectId matches only an
 * equal ObjectId, a Date only an equal or ordered Date, a null matches a
 * missing field, `$nin` matches a missing field, `$ne: null` does not, and a
 * comparison never matches a value of another type. It does not cast. It
 * refuses a duplicate id, thread key or message key, as the schema's unique
 * indexes do (with MongoDB's own duplicate-key error), an operator it does
 * not read, and an option it does not model. An update stamps `updatedAt`, as
 * the schema's timestamps do.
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

type Comparison = '$gt' | '$gte' | '$lt';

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
  if (op === '$gt') return left > right;
  if (op === '$gte') return left >= right;
  return left < right;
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
      if (op === '$gt' || op === '$gte' || op === '$lt') {
        return compares(op, row[key], arg);
      }
      if (op === '$nin') {
        if (!Array.isArray(arg)) throw new Error('fake: $nin needs a list');
        return !arg.some((item) => valuesEqual(row[key], item));
      }
      if (op === '$ne') return !valuesEqual(row[key], arg);
      throw new Error(`fake: unsupported operator ${op}`);
    });
  });
}

/** MongoDB's order for the key types the adapter sorts on. */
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

/** MongoDB's own refusal of a duplicate key, as the driver raises it. */
function duplicateKeyError(keys: readonly string[]): Error {
  return Object.assign(
    new Error(`E11000 duplicate key error: ${keys.join(', ')}`),
    { code: 11000 },
  );
}

const noOptions = (name: string, rest: unknown[]) => {
  if (rest.length > 0) throw new Error(`fake: ${name} takes no options`);
};

/**
 * A model the chat adapter can drive: `find().sort().limit().lean()`,
 * `findOne().lean()`, `create`, `deleteOne` and `updateOne`. Anything else,
 * and any option, is refused.
 */
function fakeModel(
  store: Doc[],
  options: {
    down: boolean;
    uniqueKeys: ReadonlyArray<readonly string[]>;
    /** What the schema gives a field a create leaves out. */
    defaults?: Doc;
  },
) {
  const refuse = (): never => {
    throw new Error('fake: the database is down');
  };
  const clash = (row: Doc, keys: readonly string[]) =>
    store.some((item) => keys.every((key) => valuesEqual(item[key], row[key])));
  return {
    find: (filter: Doc, ...rest: unknown[]) => {
      noOptions('find', rest);
      let sortSpec: Record<string, 1 | -1> | undefined;
      let limitN: number | undefined;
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
        lean: async () => {
          if (options.down) refuse();
          let rows = store.filter((row) => matches(row, filter));
          if (sortSpec) rows = sortRows(rows, sortSpec);
          if (limitN !== undefined) rows = rows.slice(0, limitN);
          return rows.map((row) => ({ ...row }));
        },
      };
      return chain;
    },
    findOne: (filter: Doc, ...rest: unknown[]) => {
      noOptions('findOne', rest);
      return {
        lean: async () => {
          if (options.down) refuse();
          const row = store.find((item) => matches(item, filter));
          return row ? { ...row } : null;
        },
      };
    },
    create: async (doc: Doc, ...rest: unknown[]) => {
      noOptions('create', rest);
      if (options.down) refuse();
      const now = new Date();
      const row: Doc = {
        ...doc,
        ...Object.fromEntries(
          Object.entries(options.defaults ?? {}).filter(
            ([key]) => !(key in doc),
          ),
        ),
        _id: new Types.ObjectId(),
        createdAt: now,
        updatedAt: now,
        __v: 0,
      };
      for (const keys of options.uniqueKeys) {
        if (clash(row, keys)) throw duplicateKeyError(keys);
      }
      store.push(row);
      // A Mongoose document: its plain object comes from `toObject`.
      return Object.defineProperty({ ...row }, 'toObject', {
        enumerable: false,
        value: () => ({ ...row }),
      });
    },
    deleteOne: async (filter: Doc, ...rest: unknown[]) => {
      noOptions('deleteOne', rest);
      if (options.down) refuse();
      const index = store.findIndex((row) => matches(row, filter));
      if (index < 0) return { deletedCount: 0 };
      store.splice(index, 1);
      return { deletedCount: 1 };
    },
    updateOne: async (filter: Doc, update: Doc, ...rest: unknown[]) => {
      noOptions('updateOne', rest);
      if (options.down) refuse();
      const operators = Object.keys(update);
      if (operators.length !== 1 || operators[0] !== '$set') {
        throw new Error(`fake: unsupported update ${operators.join(', ')}`);
      }
      const row = store.find((item) => matches(item, filter));
      if (!row) return { matchedCount: 0, modifiedCount: 0 };
      Object.assign(row, update.$set, { updatedAt: new Date() });
      return { matchedCount: 1, modifiedCount: 1 };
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
    ...(row.member_last_read_at !== undefined
      ? { member_last_read_at: row.member_last_read_at }
      : {}),
    ...(row.member_last_read_id !== undefined
      ? {
          member_last_read_id:
            row.member_last_read_id === null
              ? null
              : new Types.ObjectId(row.member_last_read_id),
        }
      : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The fields a fixture leaves `undefined` are not stored at all. */
function messageDoc(row: StoredMessageFixture): Doc {
  const doc: Doc = {
    _id: new Types.ObjectId(row._id),
    thread_id: new Types.ObjectId(row.thread_id),
    channel: row.channel,
    provider_message_id: row.provider_message_id,
    direction: row.direction,
    body: row.body,
  };
  for (const key of [
    'sent_by_admin_id',
    'sender_display_name',
    'kind',
    'system_code',
    'system_vars',
    'topic',
    'outcome',
    'delivery_kind',
    'delivery_state',
    'attachment_ids',
    'createdAt',
    'updatedAt',
  ] as const) {
    if (row[key] !== undefined) doc[key] = row[key];
  }
  if (row.context !== undefined) {
    doc.context =
      row.context === null
        ? null
        : {
            type: row.context.type,
            ref_id: new Types.ObjectId(row.context.ref_id),
            ...(row.context.snapshot !== undefined
              ? { snapshot: row.context.snapshot }
              : {}),
          };
  }
  return doc;
}

/** Ids as hex, rows in order of id, without the version key, as the contract reads them. */
function hexRows(store: Doc[]): Array<Record<string, unknown>> {
  return [...store]
    .sort((a, b) => compareForSort(a._id, b._id))
    .map((row) => {
      const out: Record<string, unknown> = { ...row };
      delete out.__v;
      for (const key of [
        '_id',
        'gogocash_user_id',
        'member_last_read_id',
        'thread_id',
      ]) {
        const value = row[key];
        if (isObjectId(value)) out[key] = value.toHexString();
      }
      const context = row.context as
        { ref_id?: Types.ObjectId } | null | undefined;
      if (context && isObjectId(context.ref_id)) {
        out.context = { ...context, ref_id: context.ref_id.toHexString() };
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

const THREAD_KEYS = [['channel', 'channel_user_id']] as const;
const MESSAGE_KEYS = [['channel', 'provider_message_id']] as const;
/** What the message schema gives a field a create leaves out. */
const MESSAGE_DEFAULTS: Doc = {
  system_code: null,
  system_vars: null,
  sender_display_name: null,
  delivery_kind: null,
};

const threads: Doc[] = [];
const messages: Doc[] = [];

describeSupportChatPortContract(
  'MongoDB adapter over an in-memory store',
  () => ({
    port: () =>
      new MongoSupportChatAdapter(
        fakeModel(threads, { down: false, uniqueKeys: THREAD_KEYS }) as never,
        fakeModel(messages, {
          down: false,
          uniqueKeys: MESSAGE_KEYS,
          defaults: MESSAGE_DEFAULTS,
        }) as never,
      ),
    reset: async () => {
      threads.length = 0;
      messages.length = 0;
    },
    storeThread: async (row) => {
      insertOnce(threads, threadDoc(row), THREAD_KEYS);
    },
    storeMessage: async (row) => {
      insertOnce(messages, messageDoc(row), MESSAGE_KEYS);
    },
    storedThreads: async () => hexRows(threads),
    storedMessages: async () => hexRows(messages),
    brokenPort: () =>
      new MongoSupportChatAdapter(
        fakeModel(threads, { down: true, uniqueKeys: THREAD_KEYS }) as never,
        fakeModel(messages, {
          down: true,
          uniqueKeys: MESSAGE_KEYS,
          defaults: MESSAGE_DEFAULTS,
        }) as never,
      ),
  }),
);
