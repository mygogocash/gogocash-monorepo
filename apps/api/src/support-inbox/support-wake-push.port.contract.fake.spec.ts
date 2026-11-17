import { Types } from 'mongoose';

import { MongoSupportWakePushAdapter } from './support-wake-push.mongo.adapter';
import { describeSupportWakePushPortContract } from './support-wake-push.port.contract';

/**
 * The port contract on the real adapter over an in-memory store, so CI
 * (which skips the replica-set spec) still runs it (#6468 Part 2).
 * The store compares values the way MongoDB does: an ObjectId matches only
 * an equal ObjectId, a Date only an equal or ordered Date, a null matches a
 * missing field, and `$lte` never matches a value of another type. It does
 * not cast.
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
  if (Array.isArray(value)) return ['array', value];
  return [typeof value, value];
}

function valuesEqual(left: unknown, right: unknown): boolean {
  const [leftType, leftKey] = comparable(left);
  const [rightType, rightKey] = comparable(right);
  return leftType === rightType && leftKey === rightKey;
}

type Comparison = '$lt' | '$lte' | '$gt' | '$gte';

/** MongoDB brackets a comparison by type: only a value of the bound's type can match. */
function compares(op: Comparison, value: unknown, bound: unknown): boolean {
  const [valueType, valueKey] = comparable(value);
  const [boundType, boundKey] = comparable(bound);
  if (valueType !== boundType) return false;
  if (typeof valueKey !== 'number' || typeof boundKey !== 'number') {
    return false;
  }
  if (op === '$lt') return valueKey < boundKey;
  if (op === '$lte') return valueKey <= boundKey;
  if (op === '$gt') return valueKey > boundKey;
  return valueKey >= boundKey;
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
    if (key === '$or') {
      if (!Array.isArray(condition)) throw new Error('fake: $or needs a list');
      return condition.some((branch) => matches(row, branch as Doc));
    }
    if (!isOperatorObject(condition)) return valuesEqual(row[key], condition);
    return Object.entries(condition).every(([op, arg]) => {
      if (op === '$lt' || op === '$lte' || op === '$gt' || op === '$gte') {
        return compares(op, row[key], arg);
      }
      throw new Error(`fake: unsupported operator ${op}`);
    });
  });
}

function copyRow(row: Doc): Doc {
  return { ...row };
}

/**
 * A collection the wake push adapter can drive. `updateOne` runs to the end
 * before it returns, so two claims at once cannot both read the old value, as
 * one MongoDB write cannot. A matched row gets a new `updatedAt`, as a
 * timestamped schema stamps it.
 */
function fakeCollection(store: Doc[]) {
  return {
    updateOne: async (filter: Doc, update: Doc, ...options: unknown[]) => {
      // The fake models no option. One the adapter adds, such as an upsert,
      // would change what a write does on MongoDB, so it must fail here too.
      if (options.length > 0) {
        throw new Error('fake: updateOne takes no options');
      }
      // The adapter writes one field with $set. Another operator (an $inc, an
      // $unset) would change a thread on MongoDB and not here, so it fails here.
      const operators = Object.keys(update);
      if (operators.length !== 1 || operators[0] !== '$set') {
        throw new Error(
          `fake: updateOne takes only $set, got ${operators.join(', ')}`,
        );
      }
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
      const row = store.find((item) => matches(item, filter));
      if (!row) return { matchedCount: 0, modifiedCount: 0 };
      Object.assign(row, set);
      row.updatedAt = new Date();
      return { matchedCount: 1, modifiedCount: 1 };
    },
  };
}

/** A model whose every write fails, as a database that is down. */
function brokenModel(): ReturnType<typeof fakeCollection> {
  return {
    updateOne: async () => {
      throw new Error('database unavailable');
    },
  };
}

function withoutStoreFields(row: Doc): Doc {
  const copy = copyRow(row);
  delete copy.__v;
  return { ...copy, _id: (copy._id as Types.ObjectId).toHexString() };
}

describe('MongoSupportWakePushAdapter on the fake store (#6468)', () => {
  const threads: Doc[] = [];
  const model = fakeCollection(threads);

  describeSupportWakePushPortContract('fake', () => ({
    port: () => new MongoSupportWakePushAdapter(model as never),
    reset: async () => {
      threads.length = 0;
    },
    storeThread: async (row) => {
      threads.push({
        _id: new Types.ObjectId(row._id),
        channel: row.channel,
        channel_user_id: row.channel_user_id,
        status: row.status,
        last_inbound_at: row.createdAt,
        ...(row.last_member_push_at !== undefined
          ? { last_member_push_at: row.last_member_push_at }
          : {}),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      });
    },
    storedThreads: async () =>
      threads
        .map(withoutStoreFields)
        .sort((a, b) => String(a._id).localeCompare(String(b._id))),
    brokenPort: () => new MongoSupportWakePushAdapter(brokenModel() as never),
  }));

  describe('the fake compares as MongoDB does', () => {
    const at = new Date('2026-11-15T05:00:00.000Z');

    beforeEach(() => {
      threads.length = 0;
    });

    it('an ObjectId does not match the same hex as a string', async () => {
      const id = new Types.ObjectId();
      threads.push({ _id: id, last_member_push_at: null });
      await expect(
        model.updateOne(
          { _id: id.toHexString() },
          { $set: { last_member_push_at: at } },
        ),
      ).resolves.toMatchObject({ matchedCount: 0 });
      await expect(
        model.updateOne({ _id: id }, { $set: { last_member_push_at: at } }),
      ).resolves.toMatchObject({ matchedCount: 1 });
    });

    it('a null matches a missing field and a stored null, and no other value', async () => {
      threads.push({ _id: new Types.ObjectId() });
      threads.push({ _id: new Types.ObjectId(), last_member_push_at: null });
      threads.push({ _id: new Types.ObjectId(), last_member_push_at: at });
      const filter = { last_member_push_at: null };
      expect(threads.filter((row) => matches(row, filter))).toHaveLength(2);
    });

    it('$lte matches only a Date that is not later, never null, a number or text', () => {
      const bound = new Date('2026-11-15T04:55:00.000Z');
      const filter = { last_member_push_at: { $lte: bound } };
      expect(matches({ last_member_push_at: bound }, filter)).toBe(true);
      expect(
        matches({ last_member_push_at: new Date(bound.getTime() - 1) }, filter),
      ).toBe(true);
      expect(
        matches({ last_member_push_at: new Date(bound.getTime() + 1) }, filter),
      ).toBe(false);
      expect(matches({ last_member_push_at: null }, filter)).toBe(false);
      expect(matches({}, filter)).toBe(false);
      expect(matches({ last_member_push_at: bound.getTime() }, filter)).toBe(
        false,
      );
      expect(matches({ last_member_push_at: 'x' }, filter)).toBe(false);
    });

    it.each<[Comparison, boolean, boolean, boolean]>([
      // operator, at the bound, one millisecond before it, one millisecond after it
      ['$lt', false, true, false],
      ['$lte', true, true, false],
      ['$gt', false, false, true],
      ['$gte', true, false, true],
    ])('%s orders Dates as MongoDB does', (op, at, before, after) => {
      const bound = new Date('2026-11-15T04:55:00.000Z');
      const filter = { last_member_push_at: { [op]: bound } };
      const stored = (offset: number) => ({
        last_member_push_at: new Date(bound.getTime() + offset),
      });
      expect(matches(stored(0), filter)).toBe(at);
      expect(matches(stored(-1), filter)).toBe(before);
      expect(matches(stored(1), filter)).toBe(after);
    });
  });
});
