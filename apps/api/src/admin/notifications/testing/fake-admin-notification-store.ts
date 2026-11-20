import { Types } from 'mongoose';

import { AFFILIATE_MINT_RESERVATION_COLLECTION } from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { projectFields } from 'src/test-support/project-fields';

import {
  ADMIN_NOTIFICATION_READ_NEW_INDEX,
  type AdminNotificationReadIndexCollection,
} from '../admin-notification-read-index';
import type { StoreKind } from '../admin-notification.port.contract';

/**
 * In-memory stand-ins for the seven models `MongoAdminNotificationAdapter`
 * holds, for the port's contract on a store CI can run (#6402 Part 9). The
 * real MongoDB specs skip in CI.
 *
 * Each model answers exactly the calls the adapter sends, and a call or an
 * option outside that list is a missing method, so an adapter that adds a
 * `hint` or a `maxTimeMS` fails instead of being ignored:
 *
 * - Withdraw, Offer, Conversion, MissionOrder, User and AdminNotificationRead:
 *   `find` with `select`, `sort`, `limit` and `lean`, awaited (`then` and
 *   `catch`, as a Mongoose query is). A read that is not lean
 *   answers documents (not plain objects, with every selected field present,
 *   `undefined` where the row lacks it), as a hydrated read would.
 * - AdminNotificationRead: `bulkWrite` of `updateOne` upserts with `$set` and
 *   `$setOnInsert`, unordered or ordered, and its driver collection's
 *   `indexes`, `createIndex` and `dropIndex`. Every unique index refuses a
 *   second row with code 11000, in a bulk error that carries the upserts that
 *   landed, as the driver's does.
 * - Deeplink: `db.collection('affiliate_mint_reservations')`, whose `find`
 *   cursor takes `project`, `sort`, `limit` and `toArray`.
 *
 * Filters run through `mongoFilterMatches`, which reads values as MongoDB does
 * (an ObjectId matches only an equal ObjectId, a null matches a missing field)
 * and throws on an operator it does not know. Nothing is cast: an id named as
 * text matches no ObjectId. Sorts put a missing or null value first, as
 * MongoDB does going up. Every call is recorded in `calls`, in the order it
 * was sent. A broken store answers every call with a failure.
 */

type Row = Record<string, unknown>;
type Sort = Record<string, 1 | -1>;

export type FakeNotificationCall = {
  model: string;
  method: 'find' | 'bulkWrite' | 'collection.find';
  filter?: Row;
  select?: Row;
  sort?: Sort;
  limit?: number;
  lean?: boolean;
  ops?: unknown[];
  options?: Row;
};

export type FakeNotificationStores = {
  /** What the adapter holds in place of each Mongoose model, in its order. */
  models: readonly [
    unknown,
    unknown,
    unknown,
    unknown,
    unknown,
    unknown,
    unknown,
  ];
  /** Every query and write since the last `reset`, in the order sent. */
  calls: FakeNotificationCall[];
  reset(): void;
  insert(kind: StoreKind, rows: readonly Row[]): void;
  rows(kind: StoreKind): Row[];
  /** The read marks' indexes, by name. */
  indexNames(): string[];
};

const STORE_DOWN = 'database unavailable';

/** A deep copy of plain data, ObjectIds and dates kept as such. */
function clonePlain(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return new Types.ObjectId(value);
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(clonePlain);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, clonePlain(inner)]),
    );
  }
  return value;
}

/** MongoDB's order within one type; a missing or null value sorts lowest. */
function compare(left: unknown, right: unknown): number {
  const missing = (value: unknown) => value === undefined || value === null;
  if (missing(left) && missing(right)) return 0;
  if (missing(left)) return -1;
  if (missing(right)) return 1;
  const key = (value: unknown) =>
    value instanceof Date
      ? value.getTime()
      : value instanceof Types.ObjectId
        ? value.toHexString()
        : value;
  const a = key(left) as number | string;
  const b = key(right) as number | string;
  if (typeof a !== typeof b) {
    throw new Error(`fake: cannot order a ${typeof a} against a ${typeof b}`);
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortRows(rows: Row[], sort: Sort | undefined): Row[] {
  if (!sort) return rows;
  const entries = Object.entries(sort);
  return [...rows].sort((a, b) => {
    for (const [field, direction] of entries) {
      const order = compare(a[field], b[field]);
      if (order !== 0) return direction === -1 ? -order : order;
    }
    return 0;
  });
}

/** A hydrated document: not a plain object, every selected field present. */
class FakeNotificationDocument {
  constructor(row: Row, fields: readonly string[]) {
    for (const field of fields) {
      (this as Row)[field] = undefined;
    }
    Object.assign(this, row);
  }
}

function duplicateKeyError(index: string, upsertedCount: number, at: number) {
  const writeError = {
    index: at,
    code: 11000,
    errmsg: `E11000 duplicate key error collection: admin_notification_reads index: ${index}`,
  };
  return Object.assign(new Error(writeError.errmsg), {
    code: 11000,
    writeErrors: [writeError],
    result: { upsertedCount },
  });
}

type Index = { name: string; key: Record<string, number>; unique?: boolean };

export function fakeAdminNotificationStores(
  options: { broken?: boolean } = {},
): FakeNotificationStores {
  const calls: FakeNotificationCall[] = [];
  const stores: Record<StoreKind, Row[]> = {
    withdrawals: [],
    offers: [],
    reservations: [],
    conversions: [],
    claims: [],
    members: [],
    reads: [],
  };
  const SCHEMA_INDEXES = (): Index[] => [
    { name: '_id_', key: { _id: 1 } },
    {
      name: ADMIN_NOTIFICATION_READ_NEW_INDEX,
      key: { item_key: 1, read_by_admin_id: 1 },
      unique: true,
    },
  ];
  let readIndexes: Index[] = SCHEMA_INDEXES();

  const fail = () => {
    if (options.broken) throw new Error(STORE_DOWN);
  };

  function query(call: FakeNotificationCall, kind: StoreKind) {
    calls.push(call);
    const answer = (): unknown => {
      fail();
      const fields = Object.keys(call.select ?? {});
      const found = sortRows(
        stores[kind].filter((row) => mongoFilterMatches(row, call.filter!)),
        call.sort,
      );
      const page =
        call.limit !== undefined && call.limit > 0
          ? found.slice(0, call.limit)
          : found;
      return page.map((row) => {
        const projected = clonePlain(
          call.select ? projectFields(row, call.select) : row,
        ) as Row;
        return call.lean
          ? projected
          : new FakeNotificationDocument(projected, ['_id', ...fields]);
      });
    };
    const q = {
      select(projection: Row) {
        call.select = projection;
        return q;
      },
      sort(order: Sort) {
        call.sort = order;
        return q;
      },
      limit(count: number) {
        call.limit = count;
        return q;
      },
      lean() {
        call.lean = true;
        return q;
      },
      then(
        onFulfilled?: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) {
        return Promise.resolve().then(answer).then(onFulfilled, onRejected);
      },
      // A Mongoose query is a thenable with `catch` too, so an adapter
      // mutant that swallows a failed read fails a contract test here, not on
      // a missing method.
      catch(onRejected?: (reason: unknown) => unknown) {
        return q.then(undefined, onRejected);
      },
    };
    return q;
  }

  const modelOf = (name: string, kind: StoreKind) => ({
    find(filter: Row) {
      return query(
        { model: name, method: 'find', filter: clonePlain(filter) as Row },
        kind,
      );
    },
  });

  const readCollection: AdminNotificationReadIndexCollection = {
    async indexes() {
      fail();
      return readIndexes.map((index) => ({ ...index }));
    },
    async createIndex(key, indexOptions) {
      fail();
      if (readIndexes.some((index) => index.name === indexOptions.name)) {
        return indexOptions.name;
      }
      readIndexes.push({ name: indexOptions.name, key, unique: true });
      return indexOptions.name;
    },
    async dropIndex(name) {
      fail();
      if (!readIndexes.some((index) => index.name === name)) {
        throw new Error(`index not found with name [${name}]`);
      }
      readIndexes = readIndexes.filter((index) => index.name !== name);
      return { ok: 1 };
    },
  };

  /** The unique index a new read mark would break, if any. */
  const refusedBy = (row: Row): string | undefined =>
    readIndexes.find(
      (index) =>
        index.unique &&
        stores.reads.some((stored) =>
          Object.keys(index.key).every(
            (field) => compare(stored[field], row[field]) === 0,
          ),
        ),
    )?.name;

  const readModel = {
    ...modelOf('AdminNotificationRead', 'reads'),
    collection: readCollection,
    async bulkWrite(ops: unknown[], writeOptions: Row) {
      calls.push({
        model: 'AdminNotificationRead',
        method: 'bulkWrite',
        ops: clonePlain(ops) as unknown[],
        options: clonePlain(writeOptions) as Row,
      });
      fail();
      if (
        Object.keys(writeOptions).join() !== 'ordered' ||
        typeof writeOptions.ordered !== 'boolean'
      ) {
        throw new Error('fake: bulkWrite takes only { ordered }');
      }
      let upsertedCount = 0;
      let matchedCount = 0;
      let refusal: Error | undefined;
      for (const [at, op] of ops.entries()) {
        const { updateOne, ...other } = op as { updateOne?: Row };
        if (!updateOne || Object.keys(other).length > 0) {
          throw new Error('fake: bulkWrite models updateOne only');
        }
        const { filter, update, upsert, ...unknownKeys } = updateOne as {
          filter: Row;
          update: Row;
          upsert?: boolean;
        };
        if (Object.keys(unknownKeys).length > 0) {
          throw new Error('fake: an updateOne option it does not model');
        }
        const { $set, $setOnInsert, ...operators } = update as {
          $set?: Row;
          $setOnInsert?: Row;
        };
        if (Object.keys(operators).length > 0) {
          throw new Error('fake: an update operator it does not model');
        }
        const stored = stores.reads.find((row) =>
          mongoFilterMatches(row, filter),
        );
        if (stored) {
          matchedCount += 1;
          Object.assign(stored, clonePlain($set ?? {}));
          continue;
        }
        if (!upsert) continue;
        const inserted: Row = {
          _id: new Types.ObjectId(),
          // An upsert stores the filter's equalities, as MongoDB does.
          ...(clonePlain(filter) as Row),
          ...(clonePlain($setOnInsert ?? {}) as Row),
          ...(clonePlain($set ?? {}) as Row),
        };
        const index = refusedBy(inserted);
        if (index) {
          refusal ??= duplicateKeyError(index, 0, at);
          if (writeOptions.ordered) break;
          continue;
        }
        stores.reads.push(inserted);
        upsertedCount += 1;
      }
      if (refusal) {
        (refusal as unknown as { result: Row }).result = { upsertedCount };
        throw refusal;
      }
      return { upsertedCount, matchedCount };
    },
  };

  const reservationCollection = {
    find(filter: Row) {
      const call: FakeNotificationCall = {
        model: AFFILIATE_MINT_RESERVATION_COLLECTION,
        method: 'collection.find',
        filter: clonePlain(filter) as Row,
      };
      calls.push(call);
      const cursor = {
        project(projection: Row) {
          call.select = projection;
          return cursor;
        },
        sort(order: Sort) {
          call.sort = order;
          return cursor;
        },
        limit(count: number) {
          call.limit = count;
          return cursor;
        },
        async toArray() {
          fail();
          const found = sortRows(
            stores.reservations.filter((row) =>
              mongoFilterMatches(row, filter),
            ),
            call.sort,
          );
          const page =
            call.limit !== undefined && call.limit > 0
              ? found.slice(0, call.limit)
              : found;
          return page.map(
            (row) =>
              clonePlain(
                call.select ? projectFields(row, call.select) : row,
              ) as Row,
          );
        },
      };
      return cursor;
    },
  };
  const deeplinkModel = {
    db: {
      collection(name: string) {
        if (name !== AFFILIATE_MINT_RESERVATION_COLLECTION) {
          throw new Error(`fake: no collection ${name}`);
        }
        return reservationCollection;
      },
    },
  };

  return {
    models: [
      modelOf('Withdraw', 'withdrawals'),
      modelOf('Offer', 'offers'),
      modelOf('User', 'members'),
      readModel,
      deeplinkModel,
      modelOf('Conversion', 'conversions'),
      modelOf('MissionOrder', 'claims'),
    ],
    calls,
    reset() {
      calls.length = 0;
      for (const kind of Object.keys(stores) as StoreKind[]) {
        stores[kind].length = 0;
      }
      readIndexes = SCHEMA_INDEXES();
    },
    insert(kind, rows) {
      stores[kind].push(...rows.map((row) => clonePlain(row) as Row));
    },
    rows(kind) {
      return stores[kind].map((row) => clonePlain(row) as Row);
    },
    indexNames() {
      return readIndexes.map((index) => index.name).sort();
    },
  };
}
