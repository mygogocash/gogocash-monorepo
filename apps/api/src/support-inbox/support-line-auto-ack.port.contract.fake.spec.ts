import { Types } from 'mongoose';

import { MongoSupportLineAutoAckAdapter } from './support-line-auto-ack.mongo.adapter';
import { describeSupportLineAutoAckPortContract } from './support-line-auto-ack.port.contract';

/**
 * The port contract on the real adapter over an in-memory store, so CI (which
 * skips the replica-set spec) still runs it (#6468 Part 6).
 *
 * The store compares values the way MongoDB does: an ObjectId matches only an
 * equal ObjectId, a Date only an equal Date, a null matches a missing field,
 * and a string only an equal string. It does not cast. It refuses a duplicate
 * message key with MongoDB's own duplicate-key error, an operator it does not
 * read, and an option it does not model. An update stamps `updatedAt`, as the
 * schema's timestamps do. `$max` takes a value when the field is missing or
 * null, or the value is later. A thread read answers a document as Mongoose
 * hydrates it: a field the row lacks reads as the schema's default, null. A
 * member read takes the projection `{ locale: 1 }` and nothing else. A message
 * collection can be set to refuse a write of a kind, as a collection validator
 * does: with code 121, ahead of a duplicate-key check.
 */

type Doc = Record<string, unknown>;

/** What the message collection refuses while `refusing` runs: a validator, or nothing. */
type Refusal = { field: string; value: unknown } | null;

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

function matches(row: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key.startsWith('$')) throw new Error(`fake: unsupported ${key}`);
    if (
      condition !== null &&
      typeof condition === 'object' &&
      !isObjectId(condition) &&
      !(condition instanceof Date)
    ) {
      throw new Error(`fake: the filter on ${key} is not an equality`);
    }
    // `{ field: null }` matches a missing field and a null one; any other
    // equality matches only a value of its own type.
    return valuesEqual(row[key], condition);
  });
}

/** MongoDB's own refusal of a duplicate key, as the driver raises it. */
function duplicateKeyError(keys: readonly string[]): Error {
  return Object.assign(
    new Error(`E11000 duplicate key error: ${keys.join(', ')}`),
    { code: 11000 },
  );
}

/** MongoDB's refusal of a write that fails the collection's validator: code 121, not a duplicate key. */
function validationError(): Error {
  return Object.assign(new Error('Document failed validation'), { code: 121 });
}

const noOptions = (name: string, rest: unknown[]) => {
  if (rest.length > 0) throw new Error(`fake: ${name} takes no options`);
};

/** `$max`: a missing or null field takes the value, and a later date replaces an earlier one. */
function isGreater(value: unknown, stored: unknown): boolean {
  const [valueType, valueKey] = comparable(value);
  const [storedType, storedKey] = comparable(stored);
  if (storedType === 'null') return true;
  if (valueType !== 'date' || storedType !== 'date') {
    throw new Error(
      `fake: cannot take the max of a ${valueType} and a ${storedType}`,
    );
  }
  return (valueKey as number) > (storedKey as number);
}

/** `$set`, then `$max`, with `updatedAt` stamped as the schema's timestamps do. Any other operator is refused. */
function applyUpdate(row: Doc, update: Doc): Doc {
  for (const operator of Object.keys(update)) {
    if (operator !== '$set' && operator !== '$max') {
      throw new Error(`fake: unsupported update ${operator}`);
    }
  }
  const next: Doc = { ...row, ...((update.$set as Doc | undefined) ?? {}) };
  for (const [key, value] of Object.entries(
    (update.$max as Doc | undefined) ?? {},
  )) {
    if (isGreater(value, next[key])) next[key] = value;
  }
  next.updatedAt = new Date();
  return next;
}

const refuse = (): never => {
  throw new Error('fake: the database is down');
};

/** The thread model: `findOne` as a hydrated read, and `updateOne`. Anything else, and any option, is refused. */
function fakeThreads(store: Doc[], options: { down: boolean }) {
  return {
    findOne: async (filter: Doc, ...rest: unknown[]) => {
      noOptions('findOne', rest);
      if (options.down) refuse();
      const row = store.find((item) => matches(item, filter));
      // Mongoose fills a field the stored row lacks with the schema's default.
      return row
        ? { last_auto_ack_at: null, gogocash_user_id: null, ...row }
        : null;
    },
    updateOne: async (filter: Doc, update: Doc, ...rest: unknown[]) => {
      noOptions('updateOne', rest);
      if (options.down) refuse();
      const index = store.findIndex((item) => matches(item, filter));
      if (index < 0) return { matchedCount: 0, modifiedCount: 0 };
      store[index] = applyUpdate(store[index], update);
      return { matchedCount: 1, modifiedCount: 1 };
    },
  };
}

/** The message model: `create`, with the schema's defaults, the unique key and the validator. */
function fakeMessages(
  store: Doc[],
  options: { down: boolean; refusal: () => Refusal },
) {
  return {
    create: async (doc: Doc, ...rest: unknown[]) => {
      noOptions('create', rest);
      if (options.down) refuse();
      const now = new Date();
      const row: Doc = {
        // What the schema gives a field a create leaves out: every default of
        // `SupportMessage`, so a field the adapter stopped writing reads as
        // the schema's own value, as it does on MongoDB.
        sent_by_admin_id: null,
        kind: 'text',
        system_code: null,
        system_vars: null,
        topic: null,
        context: null,
        outcome: null,
        sender_display_name: null,
        delivery_kind: null,
        ...doc,
        _id: new Types.ObjectId(),
        createdAt: now,
        updatedAt: now,
        __v: 0,
      };
      // The validator speaks before a unique index does.
      const refusal = options.refusal();
      if (refusal && valuesEqual(row[refusal.field], refusal.value)) {
        throw validationError();
      }
      const key = ['channel', 'provider_message_id'] as const;
      if (
        store.some((item) => key.every((k) => valuesEqual(item[k], row[k])))
      ) {
        throw duplicateKeyError(key);
      }
      store.push(row);
      return { ...row };
    },
  };
}

/** The member model: `findById(id).select({ locale: 1 }).lean()`. */
function fakeMembers(store: Doc[], options: { down: boolean }) {
  return {
    findById: (id: unknown, ...rest: unknown[]) => {
      noOptions('findById', rest);
      return {
        select: (projection: unknown) => {
          if (JSON.stringify(projection) !== '{"locale":1}') {
            throw new Error(
              'fake: select takes { locale: 1 } and nothing else',
            );
          }
          return {
            lean: async () => {
              if (options.down) refuse();
              const row = store.find((item) => valuesEqual(item._id, id));
              if (!row) return null;
              return {
                _id: row._id,
                ...('locale' in row ? { locale: row.locale } : {}),
              };
            },
          };
        },
      };
    },
  };
}

const hex = (value: unknown): unknown =>
  isObjectId(value) ? value.toHexString() : value;

/** A stored row as the harness shows it: ids as hex, no store-only fields. */
function shown(row: Doc): Doc {
  const copy: Doc = {};
  for (const [key, value] of Object.entries(row)) {
    if (key !== '__v') copy[key] = hex(value);
  }
  return copy;
}

const byId = (a: Doc, b: Doc) => String(a._id).localeCompare(String(b._id));

describe('MongoSupportLineAutoAckAdapter on the fake store (#6468)', () => {
  const threads: Doc[] = [];
  const messages: Doc[] = [];
  const members: Doc[] = [];
  let refusal: Refusal = null;

  const adapter = (down: boolean) =>
    new MongoSupportLineAutoAckAdapter(
      fakeThreads(threads, { down }) as never,
      fakeMessages(messages, { down, refusal: () => refusal }) as never,
      fakeMembers(members, { down }) as never,
    );

  describeSupportLineAutoAckPortContract('fake', () => ({
    port: () => adapter(false),
    reset: async () => {
      threads.length = 0;
      messages.length = 0;
      members.length = 0;
      refusal = null;
    },
    storeThread: async (row) => {
      threads.push({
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
        ...(row.last_auto_ack_at !== undefined
          ? { last_auto_ack_at: row.last_auto_ack_at }
          : {}),
        ...(row.last_message_at !== undefined
          ? { last_message_at: row.last_message_at }
          : {}),
        ...(row.retain_until !== undefined
          ? { retain_until: row.retain_until }
          : {}),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      });
    },
    storeMessage: async (row) => {
      messages.push({
        _id: new Types.ObjectId(row._id),
        thread_id: new Types.ObjectId(row.thread_id),
        channel: row.channel,
        provider_message_id: row.provider_message_id,
        direction: row.direction,
        body: row.body,
        kind: row.kind,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      });
    },
    storeMember: async (row) => {
      members.push({
        _id: new Types.ObjectId(row._id),
        ...(row.locale !== undefined ? { locale: row.locale } : {}),
      });
    },
    storedThreads: async () => threads.map(shown).sort(byId),
    storedMessages: async () => messages.map(shown).sort(byId),
    storedMembers: async () => members.map(shown).sort(byId),
    brokenPort: () => adapter(true),
    refusingAcks: async (run) => {
      refusal = { field: 'kind', value: 'auto_reply' };
      try {
        return await run();
      } finally {
        refusal = null;
      }
    },
  }));

  describe('the fake compares as MongoDB does', () => {
    const at = new Date('2026-11-15T05:00:00.000Z');

    beforeEach(() => {
      threads.length = 0;
      messages.length = 0;
      members.length = 0;
      refusal = null;
    });

    it('an ObjectId does not match the same hex as a string', async () => {
      const id = new Types.ObjectId();
      threads.push({ _id: id, last_auto_ack_at: null });
      const model = fakeThreads(threads, { down: false });
      await expect(
        model.updateOne(
          { _id: id.toHexString() },
          { $set: { last_auto_ack_at: at } },
        ),
      ).resolves.toMatchObject({ matchedCount: 0 });
      await expect(
        model.updateOne({ _id: id }, { $set: { last_auto_ack_at: at } }),
      ).resolves.toMatchObject({ matchedCount: 1 });
    });

    it('a null matches a missing field and a stored null, and no other value', () => {
      const rows: Doc[] = [
        { _id: 1 },
        { _id: 2, last_auto_ack_at: null },
        { _id: 3, last_auto_ack_at: at },
      ];
      const filter = { last_auto_ack_at: null };
      expect(rows.filter((row) => matches(row, filter))).toHaveLength(2);
    });

    it('a Date matches only an equal Date: a millisecond away, a number and text do not', () => {
      const filter = { last_auto_ack_at: at };
      expect(
        matches({ last_auto_ack_at: new Date(at.getTime()) }, filter),
      ).toBe(true);
      expect(
        matches({ last_auto_ack_at: new Date(at.getTime() + 1) }, filter),
      ).toBe(false);
      expect(matches({ last_auto_ack_at: at.getTime() }, filter)).toBe(false);
      expect(matches({ last_auto_ack_at: at.toISOString() }, filter)).toBe(
        false,
      );
      expect(matches({}, filter)).toBe(false);
    });

    it('$max takes a missing or null field, a later date, and never an earlier one', () => {
      const earlier = new Date(at.getTime() - 1);
      const later = new Date(at.getTime() + 1);
      expect(applyUpdate({}, { $max: { t: at } }).t).toEqual(at);
      expect(applyUpdate({ t: null }, { $max: { t: at } }).t).toEqual(at);
      expect(applyUpdate({ t: earlier }, { $max: { t: at } }).t).toEqual(at);
      expect(applyUpdate({ t: later }, { $max: { t: at } }).t).toEqual(later);
      expect(applyUpdate({ t: at }, { $max: { t: at } }).t).toEqual(at);
    });

    it('a thread read fills a missing field with the schema default, and keeps a stored value', async () => {
      const member = new Types.ObjectId();
      threads.push(
        { _id: new Types.ObjectId(), channel_user_id: 'a' },
        {
          _id: new Types.ObjectId(),
          channel_user_id: 'b',
          last_auto_ack_at: at,
          gogocash_user_id: member,
        },
      );
      const model = fakeThreads(threads, { down: false });
      await expect(
        model.findOne({ channel_user_id: 'a' }),
      ).resolves.toMatchObject({
        last_auto_ack_at: null,
        gogocash_user_id: null,
      });
      await expect(
        model.findOne({ channel_user_id: 'b' }),
      ).resolves.toMatchObject({
        last_auto_ack_at: at,
        gogocash_user_id: member,
      });
    });

    it('the validator speaks before the unique key: a held key and a refused kind answer code 121', async () => {
      const model = fakeMessages(messages, {
        down: false,
        refusal: () => refusal,
      });
      const doc = {
        channel: 'line_oa',
        provider_message_id: 'k',
        kind: 'auto_reply',
      };
      await model.create(doc);
      await expect(model.create(doc)).rejects.toMatchObject({ code: 11000 });
      refusal = { field: 'kind', value: 'auto_reply' };
      await expect(model.create(doc)).rejects.toMatchObject({ code: 121 });
    });
  });
});
