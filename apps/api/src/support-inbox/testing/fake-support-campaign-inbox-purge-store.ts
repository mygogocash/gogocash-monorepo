import { Types } from 'mongoose';

import type { StoredCampaignInboxFixture } from '../support-campaign-inbox-purge.port.contract';

/**
 * An in-memory stand-in for the two "GoGoCash updates" collections the
 * support retention sweep purges (#6468 Part 10c), test-only. It takes the
 * commands `MongoSupportCampaignInboxPurgeAdapter` sends and nothing else:
 * `countDocuments` with or without `{ limit }`, a `find` chained with `sort`,
 * `limit`, `select` and `lean`, and `deleteMany`.
 *
 * It compares values the way MongoDB does and does not cast: an ObjectId
 * matches only an ObjectId and a Date only a Date, a missing field or a null
 * never meets `$lt` or `$gt`, and a value of another type never meets a
 * bound. It refuses an operator, an option or a chained call it does not
 * model, so an adapter that sends something new fails here before it reaches
 * a real store.
 */

type Doc = Record<string, unknown>;

/** Type plus a key within that type. Different types never compare. */
function comparable(value: unknown): readonly [type: string, key: unknown] {
  if (value === undefined || value === null) return ['null', null];
  if (value instanceof Types.ObjectId) return ['objectId', value.toHexString()];
  if (value instanceof Date) return ['date', value.getTime()];
  return [typeof value, value];
}

function isOperatorObject(value: unknown): value is Doc {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    value instanceof Types.ObjectId ||
    value instanceof Date
  ) {
    return false;
  }
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((key) => key.startsWith('$'));
}

function orders(op: '$lt' | '$gt', value: unknown, bound: unknown): boolean {
  const [valueType, valueKey] = comparable(value);
  const [boundType, boundKey] = comparable(bound);
  if (boundType !== 'date' && boundType !== 'objectId') {
    throw new Error(`fake: cannot order against a ${boundType}`);
  }
  if (valueType !== boundType) return false;
  const left = valueKey as number | string;
  const right = boundKey as number | string;
  return op === '$lt' ? left < right : left > right;
}

function isIn(value: unknown, list: unknown): boolean {
  if (!Array.isArray(list)) throw new Error('fake: $in needs a list');
  const [valueType, valueKey] = comparable(value);
  return list.some((entry) => {
    const [entryType, entryKey] = comparable(entry);
    if (entryType !== 'objectId') {
      throw new Error(`fake: $in of a ${entryType} is not modelled`);
    }
    return valueType === entryType && valueKey === entryKey;
  });
}

function matches(row: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key.startsWith('$')) throw new Error(`fake: unsupported ${key}`);
    if (!isOperatorObject(condition)) {
      throw new Error(`fake: an equality on ${key} is not modelled`);
    }
    return Object.entries(condition).every(([op, arg]) => {
      if (op === '$lt' || op === '$gt') return orders(op, row[key], arg);
      if (op === '$in') return isIn(row[key], arg);
      throw new Error(`fake: unsupported operator ${op}`);
    });
  });
}

function byId(left: Doc, right: Doc): number {
  const a = (left._id as Types.ObjectId).toHexString();
  const b = (right._id as Types.ObjectId).toHexString();
  return a < b ? -1 : a > b ? 1 : 0;
}

/** One collection, driven the way the purge adapter drives a Mongoose model. */
function fakeModel(rows: Doc[], down: () => boolean) {
  const refuse = (): never => {
    throw new Error('fake: the database is down');
  };
  return {
    countDocuments: async (filter: Doc, options?: unknown) => {
      let limit: number | undefined;
      if (options !== undefined) {
        const keys = Object.keys(options as Doc);
        if (keys.length !== 1 || keys[0] !== 'limit') {
          throw new Error('fake: countDocuments takes only { limit }');
        }
        limit = (options as { limit: number }).limit;
        if (!Number.isSafeInteger(limit) || limit < 1) {
          throw new Error(
            `fake: limit must be a positive integer, got ${limit}`,
          );
        }
      }
      if (down()) refuse();
      const count = rows.filter((row) => matches(row, filter)).length;
      return limit === undefined ? count : Math.min(count, limit);
    },
    find: (filter: Doc, ...rest: unknown[]) => {
      if (rest.length > 0) throw new Error('fake: find takes no projection');
      let sorted = false;
      let limitN: number | undefined;
      let idOnly = false;
      const chain = {
        sort(spec: Doc) {
          if (JSON.stringify(spec) !== '{"_id":1}') {
            throw new Error('fake: only an _id sort is modelled');
          }
          sorted = true;
          return chain;
        },
        limit(n: number) {
          if (!Number.isSafeInteger(n) || n < 1) {
            throw new Error(`fake: limit must be a positive integer, got ${n}`);
          }
          limitN = n;
          return chain;
        },
        select(spec: Doc) {
          if (JSON.stringify(spec) !== '{"_id":1}') {
            throw new Error('fake: only an _id projection is modelled');
          }
          idOnly = true;
          return chain;
        },
        lean: async () => {
          if (down()) refuse();
          // Unsorted, the rows come back in the order they were stored.
          let found = rows.filter((row) => matches(row, filter));
          if (sorted) found = [...found].sort(byId);
          if (limitN !== undefined) found = found.slice(0, limitN);
          return found.map((row) => (idOnly ? { _id: row._id } : { ...row }));
        },
      };
      return chain;
    },
    deleteMany: async (filter: Doc, ...rest: unknown[]) => {
      if (rest.length > 0) throw new Error('fake: deleteMany takes no options');
      if (down()) refuse();
      const keep = rows.filter((row) => !matches(row, filter));
      const deletedCount = rows.length - keep.length;
      rows.splice(0, rows.length, ...keep);
      return { deletedCount };
    },
  };
}

/** A stored row exactly as the fixture gives it, with the ids as ObjectIds. */
export function storedCampaignInboxRow(row: StoredCampaignInboxFixture): Doc {
  const out: Doc = {
    _id: new Types.ObjectId(row._id),
    user_id: new Types.ObjectId(row.user_id),
  };
  if (row.campaign_id !== undefined) {
    out.campaign_id = new Types.ObjectId(row.campaign_id);
  }
  for (const key of ['created_at', 'read_through_at', 'updatedAt'] as const) {
    if (row[key] !== undefined) out[key] = row[key];
  }
  return out;
}

export type FakeSupportCampaignInboxPurgeStore = ReturnType<
  typeof fakeSupportCampaignInboxPurgeStore
>;

export function fakeSupportCampaignInboxPurgeStore(
  options: { down?: boolean } = {},
) {
  const itemRows: Doc[] = [];
  const cursorRows: Doc[] = [];
  const down = () => options.down === true;
  const insert = (rows: Doc[], row: StoredCampaignInboxFixture) => {
    const doc = storedCampaignInboxRow(row);
    if (rows.some((stored) => byId(stored, doc) === 0)) {
      throw new Error('fake: duplicate _id');
    }
    rows.push(doc);
  };
  const idsOf = (rows: Doc[]) =>
    [...rows]
      .sort(byId)
      .map((row) => (row._id as Types.ObjectId).toHexString());
  return {
    items: fakeModel(itemRows, down),
    cursors: fakeModel(cursorRows, down),
    reset: () => {
      itemRows.length = 0;
      cursorRows.length = 0;
    },
    storeItem: (row: StoredCampaignInboxFixture) => insert(itemRows, row),
    storeCursor: (row: StoredCampaignInboxFixture) => insert(cursorRows, row),
    itemIds: () => idsOf(itemRows),
    cursorIds: () => idsOf(cursorRows),
  };
}
