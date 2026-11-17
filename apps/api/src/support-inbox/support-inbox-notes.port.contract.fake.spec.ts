import { Types } from 'mongoose';

import { MongoSupportInboxNotesAdapter } from './support-inbox-notes.mongo.adapter';
import { describeSupportInboxNotesPortContract } from './support-inbox-notes.port.contract';

/**
 * The port contract on the real adapter over an in-memory store, so CI
 * (which skips the replica-set spec) still runs it (#6468 Part 1).
 * The store compares values the way MongoDB does: an ObjectId matches only
 * an equal ObjectId, a Date only an equal Date. It does not cast.
 */

type Doc = Record<string, unknown>;

const SORT_RANK: Readonly<Record<string, number>> = {
  null: 2,
  number: 3,
  string: 4,
  object: 5,
  array: 6,
  objectId: 8,
  boolean: 9,
  date: 10,
};

function isObjectId(value: unknown): value is Types.ObjectId {
  return value instanceof Types.ObjectId;
}

/** Type plus a key within that type. Different types never compare equal. */
function comparable(value: unknown): readonly [type: string, key: unknown] {
  if (value === undefined || value === null) return ['null', null];
  if (isObjectId(value)) return ['objectId', value.toHexString()];
  if (value instanceof Date) return ['date', value.getTime()];
  if (Array.isArray(value)) return ['array', value];
  return [typeof value, value];
}

function valuesEqual(left: unknown, right: unknown): boolean {
  const [leftType, leftKey] = comparable(left);
  const [rightType, rightKey] = comparable(right);
  return leftType === rightType && leftKey === rightKey;
}

function isOperatorObject(value: unknown): value is Record<string, unknown> {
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
    if (!isOperatorObject(condition)) return valuesEqual(row[key], condition);
    return Object.entries(condition).every(([op, arg]) => {
      if (op === '$in') {
        if (!Array.isArray(arg)) throw new Error('fake: $in needs an array');
        return arg.some((item) => valuesEqual(row[key], item));
      }
      throw new Error(`fake: unsupported operator ${op}`);
    });
  });
}

function compareValues(left: unknown, right: unknown): number {
  const [leftType, leftKey] = comparable(left);
  const [rightType, rightKey] = comparable(right);
  if (leftType !== rightType) {
    return (SORT_RANK[leftType] ?? 50) - (SORT_RANK[rightType] ?? 50);
  }
  if (typeof leftKey === 'number' && typeof rightKey === 'number') {
    return leftKey - rightKey;
  }
  if (typeof leftKey === 'string' && typeof rightKey === 'string') {
    return Buffer.compare(
      Buffer.from(leftKey, 'utf8'),
      Buffer.from(rightKey, 'utf8'),
    );
  }
  return 0;
}

class Query<T> implements PromiseLike<T> {
  sortSpec: Array<[string, number]> = [];
  limitN: number | undefined;

  constructor(private readonly run: (query: Query<T>) => T) {}

  sort(spec: Record<string, 1 | -1>): this {
    this.sortSpec = Object.entries(spec);
    return this;
  }

  limit(n: number): this {
    this.limitN = n;
    return this;
  }

  maxTimeMS(_ms: number): this {
    return this;
  }

  lean(): this {
    return this;
  }

  then<R1 = T, R2 = never>(
    onFulfilled?: ((value: T) => R1 | PromiseLike<R1>) | null,
    onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    return Promise.resolve()
      .then(() => this.run(this))
      .then(onFulfilled, onRejected);
  }
}

function copyRow(row: Doc): Doc {
  return { ...row };
}

/** A collection the notes adapter can drive. `deleteOne` removes the first hit. */
function fakeCollection(store: Doc[]) {
  return {
    collection: {
      createIndex: async (
        _keys: Record<string, 1 | -1>,
        _options?: { unique?: boolean },
      ) => 'ok',
    },
    find: (filter: Doc = {}) =>
      new Query((query) => {
        let rows = store.filter((row) => matches(row, filter));
        if (query.sortSpec.length > 0) {
          const spec = query.sortSpec;
          rows = [...rows].sort((a, b) => {
            for (const [key, dir] of spec) {
              const order = compareValues(a[key], b[key]);
              if (order !== 0) return order * dir;
            }
            return 0;
          });
        }
        if (query.limitN !== undefined) rows = rows.slice(0, query.limitN);
        return rows.map(copyRow);
      }),
    create: async (doc: Doc) => {
      const at = new Date();
      const row: Doc = {
        _id: new Types.ObjectId(),
        ...doc,
        createdAt: doc.createdAt instanceof Date ? doc.createdAt : at,
        updatedAt: doc.updatedAt instanceof Date ? doc.updatedAt : at,
      };
      store.push(row);
      return copyRow(row);
    },
    countDocuments: (filter: Doc = {}) =>
      new Query(() => store.filter((row) => matches(row, filter)).length),
    findOneAndUpdate: (filter: Doc, update: Doc, _options?: Doc) =>
      new Query(() => {
        const row = store.find((item) => matches(item, filter));
        if (!row) return null;
        const set = update.$set;
        if (
          set === null ||
          typeof set !== 'object' ||
          Array.isArray(set) ||
          isObjectId(set) ||
          set instanceof Date
        ) {
          throw new Error('fake: update needs $set');
        }
        Object.assign(row, set);
        row.updatedAt = new Date();
        return copyRow(row);
      }),
    deleteOne: async (filter: Doc) => {
      const index = store.findIndex((row) => matches(row, filter));
      if (index < 0) return { deletedCount: 0 };
      store.splice(index, 1);
      return { deletedCount: 1 };
    },
    deleteMany: async (filter: Doc) => {
      const keep = store.filter((row) => !matches(row, filter));
      const deletedCount = store.length - keep.length;
      store.splice(0, store.length, ...keep);
      return { deletedCount };
    },
  };
}

function withoutStoreIds(row: Doc): Doc {
  const copy = copyRow(row);
  delete copy._id;
  delete copy.__v;
  return copy;
}

/** A model whose every read and write fails, as a database that is down. */
function brokenModel(): ReturnType<typeof fakeCollection> {
  const failure = () => Promise.reject(new Error('database unavailable'));
  const query = {
    sort: () => query,
    limit: () => query,
    maxTimeMS: () => query,
    lean: () => query,
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => failure().then(onFulfilled, onRejected),
  };
  return {
    collection: {
      createIndex: async () => {
        throw new Error('database unavailable');
      },
    },
    find: () => query as never,
    create: async () => {
      throw new Error('database unavailable');
    },
    countDocuments: () => query as never,
    findOneAndUpdate: () => query as never,
    deleteOne: async () => {
      throw new Error('database unavailable');
    },
    deleteMany: async () => {
      throw new Error('database unavailable');
    },
  };
}

describe('MongoSupportInboxNotesAdapter on the fake store (#6468)', () => {
  const notes: Doc[] = [];
  const replies: Doc[] = [];
  const notesModel = fakeCollection(notes);
  const repliesModel = fakeCollection(replies);

  describeSupportInboxNotesPortContract('fake', () => ({
    port: () =>
      new MongoSupportInboxNotesAdapter(
        notesModel as never,
        repliesModel as never,
      ),
    reset: async () => {
      notes.length = 0;
      replies.length = 0;
    },
    storeNote: async (row) => {
      notes.push({
        _id: new Types.ObjectId(row._id),
        user_id: new Types.ObjectId(row.user_id),
        text: row.text,
        author_id: row.author_id,
        author_label: row.author_label,
        createdAt: row.createdAt,
        updatedAt: row.createdAt,
      });
    },
    storeReply: async (row) => {
      replies.push({
        _id: new Types.ObjectId(row._id),
        title: row.title,
        body: row.body,
        updated_by_admin_id: row.updated_by_admin_id,
        updated_by_label: row.updated_by_label,
        createdAt: row.updatedAt,
        updatedAt: row.updatedAt,
      });
    },
    storedNotes: async () => notes.map(withoutStoreIds),
    storedReplies: async () => replies.map(withoutStoreIds),
    brokenPort: () =>
      new MongoSupportInboxNotesAdapter(
        brokenModel() as never,
        brokenModel() as never,
      ),
  }));

  it('an ObjectId does not match the same hex as a string', async () => {
    notes.length = 0;
    const id = new Types.ObjectId();
    notes.push({
      _id: id,
      user_id: new Types.ObjectId(),
      text: 'typed',
      author_id: 'admin-1',
      author_label: 'Ada Admin',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    await expect(
      notesModel.find({ _id: id.toHexString() }).lean(),
    ).resolves.toEqual([]);
    await expect(notesModel.find({ _id: id }).lean()).resolves.toHaveLength(1);
  });
});
