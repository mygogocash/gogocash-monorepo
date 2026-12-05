import { createConnection, mongo, Types, type Collection } from 'mongoose';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  mongoSessionOf,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { MongoQuestOutboxDrainAdapter } from './quest-outbox-drain.mongo.adapter';
import {
  describeQuestOutboxDrainPortContract,
  oid,
  outboxRow,
} from './quest-outbox-drain.port.contract';
import {
  QuestEventIngestion,
  QuestEventIngestionSchema,
} from './schemas/quest-event-ingestion.schema';
import { QuestOutbox, QuestOutboxSchema } from './schemas/quest-outbox.schema';

type Row = Record<string, unknown>;

class StandInSession {
  readonly transaction = { isActive: true };
  readonly writes = new Set<() => void>();
}

function bsonCopy<T extends Row>(row: T): T {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row)) as T;
}

function serverError(code: number, message: string) {
  return new mongo.MongoServerError({ message, code });
}

const RANGES = ['$gt', '$gte', '$lt', '$lte'] as const;

function isOperators(condition: unknown): condition is Row {
  return (
    condition !== null &&
    typeof condition === 'object' &&
    !(condition instanceof Date) &&
    !(condition instanceof Types.ObjectId) &&
    !Array.isArray(condition) &&
    Object.keys(condition).length > 0 &&
    Object.keys(condition).every((key) => key.startsWith('$'))
  );
}

function compareStrings(
  operator: (typeof RANGES)[number],
  left: string,
  right: string,
) {
  switch (operator) {
    case '$gt':
      return left > right;
    case '$gte':
      return left >= right;
    case '$lt':
      return left < right;
    case '$lte':
      return left <= right;
  }
}

/**
 * `mongoFilterMatches`, plus the two forms the ledger key filters use and it
 * does not read: `$eq`, and a range over two strings (the award prefix scan).
 */
function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Row[]).some((branch) => matches(row, branch));
    }
    if (key === '$and') {
      return (condition as Row[]).every((branch) => matches(row, branch));
    }
    if (key.startsWith('$') || !isOperators(condition)) {
      return mongoFilterMatches(row, { [key]: condition });
    }
    const rest: Row = {};
    for (const [operator, operand] of Object.entries(condition)) {
      if (operator === '$eq') {
        if (!mongoFilterMatches(row, { [key]: operand })) return false;
      } else if (
        (RANGES as readonly string[]).includes(operator) &&
        typeof operand === 'string'
      ) {
        const value = row[key];
        if (
          typeof value !== 'string' ||
          !compareStrings(operator as (typeof RANGES)[number], value, operand)
        ) {
          return false;
        }
      } else {
        rest[operator] = operand;
      }
    }
    return (
      Object.keys(rest).length === 0 || mongoFilterMatches(row, { [key]: rest })
    );
  });
}

/** MongoDB's ascending order for the values a sort here meets: missing and null first. */
function rank(value: unknown): number {
  if (value === undefined || value === null) return -Infinity;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  throw new Error(`stand-in cannot sort ${typeof value}`);
}

function sorted(rows: Row[], sort?: Record<string, 1 | -1>) {
  if (!sort) return rows;
  const keys = Object.entries(sort);
  return [...rows].sort((a, b) => {
    for (const [key, direction] of keys) {
      const delta = rank(a[key]) - rank(b[key]);
      if (delta !== 0 && !Number.isNaN(delta)) return delta * direction;
    }
    return 0;
  });
}

/** The equality fields of a filter, which an upsert's inserted row takes. */
function equalities(filter: Row): Row {
  const row: Row = {};
  for (const [key, condition] of Object.entries(filter)) {
    if (key.startsWith('$')) continue;
    if (!isOperators(condition)) row[key] = condition;
    else if ('$eq' in condition) row[key] = condition.$eq;
  }
  return row;
}

const UPDATE_OPERATORS = new Set(['$set', '$unset', '$inc', '$setOnInsert']);

function applied(row: Row, update: Row, inserting: boolean): Row {
  for (const op of Object.keys(update)) {
    if (!UPDATE_OPERATORS.has(op)) {
      throw new Error(`stand-in does not apply ${op}`);
    }
  }
  const next: Row = {
    ...row,
    ...(inserting ? (update.$setOnInsert as Row) : {}),
    ...(update.$set as Row),
  };
  for (const key of Object.keys((update.$unset as Row) ?? {})) {
    delete next[key];
  }
  for (const [key, delta] of Object.entries((update.$inc as Row) ?? {})) {
    const previous = next[key] === undefined ? 0 : next[key];
    if (typeof previous !== 'number' || typeof delta !== 'number') {
      throw new Error('cannot increment a non-numeric field');
    }
    next[key] = previous + delta;
  }
  return next;
}

/**
 * A unique key over BSON values, compared as a tuple. Each value keeps its
 * BSON type (the number 7 and the string '7' are two values), and a missing
 * field is null, as in a MongoDB unique index.
 */
function tupleKey(...values: unknown[]): string {
  return mongo.BSON.EJSON.stringify(
    values.map((value) => (value === undefined ? null : value)),
    { relaxed: false },
  );
}

/**
 * A collection whose rows live in memory. Mongoose still builds the queries,
 * casts them and hydrates the answers; the stand-in sees what the driver
 * would. A run's writes land in a copy, and its commit makes current only the
 * rows the run wrote: a row another writer changed meanwhile keeps that
 * change, as in MongoDB, where a transaction commits the documents it wrote.
 */
function standIn(collection: Collection, unique: (row: Row) => string | null) {
  let committed: Row[] = [];
  let refusal: Error | null = null;
  const overlays = new WeakMap<
    StandInSession,
    { rows: Row[]; touched: Set<string>; commit: () => void }
  >();

  function rowsFor(session: unknown, write = false) {
    if (session == null) return committed;
    if (!(session instanceof StandInSession) || !session.transaction.isActive) {
      throw new Error('expected an active stand-in session');
    }
    let working = overlays.get(session);
    if (!working) {
      const rows = committed.map(bsonCopy);
      const touched = new Set<string>();
      working = {
        rows,
        touched,
        commit: () => {
          const next = [...committed];
          for (const id of touched) {
            const row = rows.find((each) => String(each._id) === id);
            const at = next.findIndex((each) => String(each._id) === id);
            if (!row) continue;
            if (at === -1) next.push(row);
            else next[at] = row;
          }
          committed = next;
        },
      };
      overlays.set(session, working);
    }
    if (write) session.writes.add(working.commit);
    return working.rows;
  }

  /** Marks the row `id` as written by the run of `session`, for its commit. */
  function touch(session: unknown, id: unknown) {
    if (session == null) return;
    overlays.get(session as StandInSession)?.touched.add(String(id));
  }

  function assertUnique(rows: Row[], candidate: Row, index: number) {
    const key = unique(candidate);
    if (key === null) return;
    if (rows.some((row, at) => at !== index && unique(row) === key)) {
      throw serverError(11000, `E11000 duplicate key error ${key}`);
    }
  }

  function write(
    filter: Row,
    update: Row,
    options: { session?: unknown; upsert?: boolean; sort?: Row } = {},
  ) {
    if (refusal && options.upsert) {
      const error = refusal;
      refusal = null;
      throw error;
    }
    const rows = rowsFor(options.session, true);
    const target = sorted(
      rows.filter((row) => matches(row, filter)),
      options.sort as Record<string, 1 | -1>,
    )[0];
    if (!target) {
      if (!options.upsert) return { before: null, after: null };
      const inserted = applied(
        { _id: new Types.ObjectId(), ...equalities(filter) },
        update,
        true,
      );
      assertUnique(rows, inserted, -1);
      rows.push(bsonCopy(inserted));
      touch(options.session, inserted._id);
      return { before: null, after: inserted, upserted: inserted._id };
    }
    const index = rows.indexOf(target);
    const next = applied(target, update, false);
    assertUnique(rows, next, index);
    rows[index] = bsonCopy(next);
    touch(options.session, next._id);
    return { before: target, after: next };
  }

  jest.spyOn(collection, 'find').mockImplementation(
    (filter, options) =>
      ({
        toArray: async () =>
          rowsFor(options?.session)
            .filter((row) => matches(row, filter as Row))
            .map(bsonCopy),
      }) as never,
  );
  jest
    .spyOn(collection, 'findOne')
    .mockImplementation(async (filter, options) => {
      const row = rowsFor(options?.session).find((each) =>
        matches(each, filter as Row),
      );
      return row ? (bsonCopy(row) as never) : null;
    });
  jest.spyOn(collection, 'findOneAndUpdate').mockImplementation((async (
    filter: Row,
    update: Row,
    options?: { returnDocument?: string; upsert?: boolean },
  ) => {
    if (options?.returnDocument !== 'after' || options?.upsert) {
      throw new Error('stand-in answers only a non-upserting after-image');
    }
    const { after } = write(filter, update, options as never);
    return after ? bsonCopy(after) : null;
  }) as never);
  jest
    .spyOn(collection, 'updateOne')
    .mockImplementation(async (filter, update, options) => {
      if (Array.isArray(update)) throw new Error('no pipeline updates');
      const result = write(filter as Row, update as Row, options as never);
      return {
        acknowledged: true,
        matchedCount: Number(result.before !== null),
        modifiedCount: Number(result.before !== null),
        upsertedCount: Number(result.upserted !== undefined),
        upsertedId: result.upserted ?? null,
      } as never;
    });

  return {
    reset() {
      committed = [];
      refusal = null;
    },
    rows: () => committed.map(bsonCopy),
    insert(rows: Row[], session?: unknown) {
      if (!rows.length) return;
      const working = rowsFor(session, true);
      for (const row of rows) {
        assertUnique(working, row, -1);
        working.push(bsonCopy(row));
        touch(session, row._id);
      }
    },
    setLeaseToken(id: Types.ObjectId, token: string, session: unknown) {
      const working = rowsFor(session, true);
      const row = working.find((each) =>
        (each._id as Types.ObjectId).equals(id),
      );
      if (!row) throw new Error('no such row');
      row.lease_token = token;
      touch(session, row._id);
    },
    refuseNextUpsert(error: Error) {
      refusal = error;
    },
  };
}

function byId(rows: Row[]) {
  return rows
    .map((row) => {
      const copy = { ...row };
      delete copy.updatedAt;
      return copy;
    })
    .sort((a, b) => String(a._id).localeCompare(String(b._id)));
}

const connection = createConnection();
const outboxModel = connection.model(QuestOutbox.name, QuestOutboxSchema);
const ingestionModel = connection.model(
  QuestEventIngestion.name,
  QuestEventIngestionSchema,
);
const pointModel = connection.model(Point.name, PointSchema);
const outbox = standIn(outboxModel.collection, (row) =>
  tupleKey(row.source_type, row.source_event_id),
);
const ingestions = standIn(ingestionModel.collection, (row) =>
  tupleKey(row.source_type, row.source_event_id),
);
const points = standIn(pointModel.collection, (row) =>
  typeof row.idempotency_key === 'string' && row.idempotency_key !== ''
    ? row.idempotency_key
    : null,
);
const port = new MongoQuestOutboxDrainAdapter(
  outboxModel,
  ingestionModel,
  pointModel,
);

/** The same models over collections whose every call is refused. */
const brokenConnection = createConnection();
const brokenModels = [
  brokenConnection.model(QuestOutbox.name, QuestOutboxSchema),
  brokenConnection.model(QuestEventIngestion.name, QuestEventIngestionSchema),
  brokenConnection.model(Point.name, PointSchema),
] as const;
for (const model of brokenModels) {
  for (const method of [
    'find',
    'findOne',
    'findOneAndUpdate',
    'updateOne',
  ] as const) {
    jest.spyOn(model.collection, method).mockImplementation((() => {
      const error = serverError(13, 'the store refused the call');
      // find hands back a cursor; the refusal comes from reading it.
      return method === 'find'
        ? { toArray: () => Promise.reject(error) }
        : Promise.reject(error);
    }) as never);
  }
}
const brokenPort = new MongoQuestOutboxDrainAdapter(
  brokenModels[0] as never,
  brokenModels[1] as never,
  brokenModels[2] as never,
);

async function run<T>(work: (tx: TransactionToken) => Promise<T>) {
  const session = new StandInSession();
  try {
    const result = await work(mongoTokenFor(session as never));
    for (const commit of session.writes) commit();
    return result;
  } finally {
    session.transaction.isActive = false;
  }
}

afterAll(async () => {
  await connection.close();
  await brokenConnection.close();
});

describeQuestOutboxDrainPortContract(
  'MongoQuestOutboxDrainAdapter over collection stand-ins (CI)',
  () => ({
    port: () => port,
    brokenPort: () => brokenPort,
    isStoreFailure: (error) =>
      error instanceof mongo.MongoServerError &&
      error.code === 13 &&
      error.message === 'the store refused the call',
    async reset() {
      for (const store of [outbox, ingestions, points]) store.reset();
    },
    run,
    async insertOutbox(rows, tx) {
      outbox.insert(rows, tx ? mongoSessionOf(tx) : undefined);
    },
    async setLeaseToken(id, token, tx) {
      outbox.setLeaseToken(id, token, mongoSessionOf(tx));
    },
    async insertIngestions(rows, tx) {
      ingestions.insert(rows, tx ? mongoSessionOf(tx) : undefined);
    },
    async insertPoints(rows) {
      points.insert(rows);
    },
    storedOutbox: async () => byId(outbox.rows()),
    storedIngestions: async () => byId(ingestions.rows()),
    storedIngestionsWithStamps: async () =>
      ingestions
        .rows()
        .sort((a, b) => String(a._id).localeCompare(String(b._id))),
    storedPoints: async () => byId(points.rows()),
    refuseNextIngestionUpsert(kind) {
      ingestions.refuseNextUpsert(
        kind === 'duplicate'
          ? serverError(11000, 'E11000 duplicate key error')
          : serverError(50, 'operation exceeded time limit'),
      );
    },
  }),
);

describe('MongoQuestOutboxDrainAdapter, a duplicate on completion', () => {
  beforeEach(() => {
    for (const store of [outbox, ingestions, points]) store.reset();
  });

  // A completion changes no unique key, so only a stubbed store raises one.
  it('ends the run with DuplicateKeyError carrying the store’s error', async () => {
    const token = 'drain-token';
    outbox.insert([
      outboxRow(1, {
        status: 'leased',
        lease_token: token,
        lease_expires_at: new Date('2026-07-17T05:00:30.000Z'),
      }),
    ]);
    const raw = serverError(11000, 'E11000 duplicate key error');
    const spy = jest
      .spyOn(outboxModel.collection, 'updateOne')
      .mockRejectedValueOnce(raw);
    const callsBefore = spy.mock.calls.length;
    let seen: unknown;
    const attempt = run(async (tx) => {
      try {
        await port.complete(oid(1), token, new Date(), tx);
      } catch (error) {
        seen = error;
      }
      // The token is poisoned: any further use throws the duplicate.
      return port.findOwned(oid(1), token, tx);
    });
    await expect(attempt).rejects.toBeInstanceOf(DuplicateKeyError);
    await expect(attempt).rejects.toBe(seen);
    expect((seen as DuplicateKeyError).cause).toBe(raw);
    expect(spy.mock.calls.length - callsBefore).toBe(1);
    expect(outbox.rows()).toMatchObject([{ status: 'leased' }]);
  });
});
