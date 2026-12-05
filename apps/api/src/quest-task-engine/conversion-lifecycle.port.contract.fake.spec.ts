import { isDeepStrictEqual } from 'node:util';

import { createConnection, mongo, Types, type Collection } from 'mongoose';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { projectFields } from 'src/test-support/project-fields';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';

import { MongoConversionLifecycleAdapter } from './conversion-lifecycle.mongo.adapter';
import {
  describeConversionLifecyclePortContract,
  type JournalCollection,
} from './conversion-lifecycle.port.contract';
import { MERCHANT_ORDER_CLAIMS_COLLECTION } from './merchant-order-claim';
import {
  QuestConversionQuarantine,
  QuestConversionQuarantineSchema,
} from './schemas/quest-conversion-quarantine.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from './schemas/quest-conversion-transition.schema';
import { QuestOutbox, QuestOutboxSchema } from './schemas/quest-outbox.schema';

type Row = Record<string, unknown>;

function bsonCopy<T extends Row>(row: T): T {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row)) as T;
}

function storeError(code: number, message: string) {
  return Object.assign(new Error(message), { code });
}

function isPlainObject(value: unknown): value is Row {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Two BSON values as aggregation `$eq` compares them: by type and value, and
 * an embedded document field by field in stored order, so `{ a, b }` and
 * `{ b, a }` differ (`isDeepStrictEqual` ignores key order).
 */
function sameValue(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((each, index) => sameValue(each, right[index]))
    );
  }
  if (isPlainObject(left) || isPlainObject(right)) {
    if (!isPlainObject(left) || !isPlainObject(right)) return false;
    const leftFields = Object.entries(left);
    const rightFields = Object.entries(right);
    return (
      leftFields.length === rightFields.length &&
      leftFields.every(
        ([field, value], index) =>
          field === rightFields[index][0] &&
          sameValue(value, rightFields[index][1]),
      )
    );
  }
  if (left instanceof Date || right instanceof Date) {
    return (
      left instanceof Date &&
      right instanceof Date &&
      left.getTime() === right.getTime()
    );
  }
  if (left instanceof Types.ObjectId || right instanceof Types.ObjectId) {
    return (
      left instanceof Types.ObjectId &&
      right instanceof Types.ObjectId &&
      left.equals(right)
    );
  }
  return isDeepStrictEqual(left, right);
}

/**
 * The aggregation expressions the guard sends, and no other: `$and`, `$eq`,
 * `$ifNull`, `$literal` and `'$field'`. Any other operator throws, so a
 * guard that grows one fails loudly here instead of matching by accident.
 */
function evaluate(row: Row, expression: unknown): unknown {
  if (typeof expression === 'string' && expression.startsWith('$')) {
    return row[expression.slice(1)];
  }
  if (
    expression === null ||
    typeof expression !== 'object' ||
    expression instanceof Date ||
    expression instanceof Types.ObjectId ||
    Array.isArray(expression)
  ) {
    return expression;
  }
  const [[operator, operand], ...rest] = Object.entries(expression);
  if (rest.length > 0) throw new Error('one operator per expression');
  switch (operator) {
    case '$literal':
      return operand;
    case '$and':
      return (operand as unknown[]).every((each) =>
        Boolean(evaluate(row, each)),
      );
    case '$eq': {
      const [left, right] = operand as unknown[];
      return sameValue(evaluate(row, left), evaluate(row, right));
    }
    case '$ifNull': {
      const [value, fallback] = operand as unknown[];
      return evaluate(row, value) ?? evaluate(row, fallback);
    }
    default:
      throw new Error(`the stand-in does not evaluate ${operator}`);
  }
}

/** `mongoFilterMatches`, plus `$expr` at any `$and` depth. */
function matches(row: Row, filter: Row): boolean {
  const { $and, $expr, ...rest } = filter;
  if ($expr !== undefined && !evaluate(row, $expr)) return false;
  if (
    $and !== undefined &&
    !($and as Row[]).every((branch) => matches(row, branch))
  ) {
    return false;
  }
  return mongoFilterMatches(row, rest);
}

/**
 * The fields an upsert inserts from its filter: each equality at the top and
 * inside a top-level `$and`. Like MongoDB, a path matched twice is refused
 * (code 54), which is what main's first write meets on a provider key (#6501).
 */
function insertedFromFilter(filter: Row): Row {
  const inferred: Row = {};
  const branches = [filter, ...((filter.$and as Row[] | undefined) ?? [])];
  for (const branch of branches) {
    for (const [path, value] of Object.entries(branch)) {
      if (path.startsWith('$')) continue;
      if (path in inferred) {
        throw storeError(
          54,
          `cannot infer query fields to set, path '${path}' is matched twice`,
        );
      }
      inferred[path] = value;
    }
  }
  return inferred;
}

/** `uniq_conversion_provider_identity`, partial on string account and id. */
function assertProviderIdentityUnique(rows: Row[]) {
  const seen = new Set<string>();
  for (const row of rows) {
    if (
      typeof row.provider_account !== 'string' ||
      typeof row.provider_conversion_id !== 'string'
    ) {
      continue;
    }
    const key = JSON.stringify([
      row.source ?? null,
      row.provider_account,
      row.provider_conversion_id,
    ]);
    if (seen.has(key)) {
      throw storeError(
        11000,
        'E11000 duplicate key error index: uniq_conversion_provider_identity',
      );
    }
    seen.add(key);
  }
}

/**
 * `conversion_id_1`, unique as on production (and in the next store's
 * migration): a missing value counts as one value, as MongoDB indexes it.
 */
function assertConversionIdUnique(rows: Row[]) {
  const seen = new Set<string>();
  for (const row of rows) {
    const key = JSON.stringify(row.conversion_id ?? null);
    if (seen.has(key)) {
      throw storeError(
        11000,
        `E11000 duplicate key error index: conversion_id_1 dup key: { conversion_id: ${key} }`,
      );
    }
    seen.add(key);
  }
}

function assertUniqueKeys(rows: Row[]) {
  assertProviderIdentityUnique(rows);
  assertConversionIdUnique(rows);
}

/** A unique index over these fields, a missing value counting as null. */
function uniqueOn(name: string, ...fields: string[]) {
  return (rows: Row[]) => {
    const seen = new Set<string>();
    for (const row of rows) {
      const key = JSON.stringify(fields.map((field) => row[field] ?? null));
      if (seen.has(key)) {
        throw storeError(11000, `E11000 duplicate key error index: ${name}`);
      }
      seen.add(key);
    }
  };
}

/** Each collection's unique indexes, as the schemas and production declare. */
const UNIQUE_KEYS: Record<string, (rows: Row[]) => void> = {
  conversions: assertUniqueKeys,
  transitions: (rows) => {
    uniqueOn(
      'uniq_quest_conversion_transition',
      'source',
      'provider_account',
      'provider_conversion_id',
      'transition_version',
    )(rows);
    uniqueOn('uniq_quest_conversion_transition_id', 'transition_id')(rows);
  },
  outbox: uniqueOn(
    'uniq_quest_outbox_source_event',
    'source_type',
    'source_event_id',
  ),
  quarantines: uniqueOn('uniq_quest_conversion_quarantine', 'ambiguity_key'),
  claims: uniqueOn('_id_', '_id'),
};

type WriteOptions = {
  upsert?: boolean;
  returnDocument?: 'before' | 'after';
  includeResultMetadata?: boolean;
  projection?: Row;
  session?: unknown;
};

type Tables = Record<string, Row[]>;

/**
 * A run's session stand-in, with the field `mongoTokenFor` reads off a
 * driver session. It is a class instance on purpose: Mongoose deep-copies a
 * plain object in a query's options (`helpers/clone.js`), so a plain-object
 * session would reach the collection as a copy and never match its run,
 * and every write in a run would land as committed. An instance passes
 * through as itself, as a driver `ClientSession` does.
 */
class RunSession {
  readonly transaction = { isActive: true };
}

/**
 * Every collection's rows, with one transaction at a time. A run reads and
 * writes its own copy (taken when it starts, as a MongoDB snapshot is) only
 * through the session it was given: an operation without that session reads
 * and writes the committed rows, so a write that drops the session survives
 * the run's rollback and a read that drops it misses the run's own writes,
 * as on MongoDB. The commit replaces each collection the run wrote.
 */
function transactionalStore() {
  let committed: Tables = {};
  let run: { session: object; tables: Tables; written: Set<string> } | null =
    null;

  function inRun(options?: WriteOptions) {
    return run !== null && options?.session === run.session;
  }

  return {
    read(name: string, options?: WriteOptions): Row[] {
      return (inRun(options) ? run!.tables : committed)[name] ?? [];
    },
    write(name: string, options: WriteOptions | undefined, next: Row[]) {
      UNIQUE_KEYS[name](next);
      if (inRun(options)) {
        run!.tables[name] = next;
        run!.written.add(name);
      } else {
        committed[name] = next;
      }
    },
    begin(session: object) {
      const tables: Tables = {};
      for (const [name, rows] of Object.entries(committed)) {
        tables[name] = rows.map(bsonCopy);
      }
      run = { session, tables, written: new Set() };
    },
    commit() {
      for (const name of run!.written) committed[name] = run!.tables[name];
      run = null;
    },
    abort() {
      run = null;
    },
    reset() {
      committed = {};
      run = null;
    },
  };
}

type Store = ReturnType<typeof transactionalStore>;

function upserted(filter: Row, update: Record<string, Row>): Row {
  const { $set = {}, $setOnInsert = {} } = update;
  const row = bsonCopy({
    ...insertedFromFilter(filter),
    ...$setOnInsert,
    ...$set,
  });
  row._id ??= new Types.ObjectId();
  return row;
}

function assertOnlySetOperators(update: Record<string, Row>) {
  const { $set: _set, $setOnInsert: _insert, ...others } = update;
  if (Object.keys(others).length > 0) {
    throw new Error('the stand-in supports only $set and $setOnInsert');
  }
}

// Keep Mongoose's query casting, hydration and timestamps: the collection
// stand-in sees the filters and updates as the server would and never casts
// stored values.
function standIn(collection: Collection, name: string, store: Store) {
  jest
    .spyOn(collection, 'findOne')
    .mockImplementation(async (filter, rawOptions) => {
      const options = rawOptions as WriteOptions | undefined;
      const row = store
        .read(name, options)
        .find((each) => matches(each, filter));
      if (!row) return null;
      return bsonCopy(
        options?.projection ? projectFields(row, options.projection)! : row,
      ) as never;
    });

  jest.spyOn(collection, 'findOneAndUpdate').mockImplementation((async (
    filter: Row,
    update: Record<string, Row>,
    rawOptions?: WriteOptions,
  ) => {
    const options = rawOptions ?? {};
    assertOnlySetOperators(update);
    const rows = store.read(name, options);
    const index = rows.findIndex((each) => matches(each, filter));
    const before = rows[index];
    let after: Row | undefined;
    if (before) {
      after = { ...before, ...(update.$set ?? {}) };
      const next = [...rows];
      next[index] = after;
      store.write(name, options, next);
    } else if (options.upsert) {
      after = upserted(filter, update);
      store.write(name, options, [...rows, after]);
    }
    const answered = options.returnDocument === 'after' ? after : before;
    const value = answered ? bsonCopy(answered) : null;
    if (!options.includeResultMetadata) return value;
    return {
      value,
      lastErrorObject: {
        n: after ? 1 : 0,
        updatedExisting: Boolean(before),
        ...(after && !before ? { upserted: after._id } : {}),
      },
      ok: 1,
    };
  }) as never);

  jest.spyOn(collection, 'updateOne').mockImplementation((async (
    filter: Row,
    update: Record<string, Row>,
    rawOptions?: WriteOptions,
  ) => {
    const options = rawOptions ?? {};
    assertOnlySetOperators(update);
    const rows = store.read(name, options);
    const index = rows.findIndex((each) => matches(each, filter));
    if (index >= 0) {
      const next = [...rows];
      next[index] = { ...rows[index], ...(update.$set ?? {}) };
      store.write(name, options, next);
      return {
        acknowledged: true,
        matchedCount: 1,
        modifiedCount: 1,
        upsertedCount: 0,
        upsertedId: null,
      };
    }
    if (!options.upsert) {
      return {
        acknowledged: true,
        matchedCount: 0,
        modifiedCount: 0,
        upsertedCount: 0,
        upsertedId: null,
      };
    }
    const row = upserted(filter, update);
    store.write(name, options, [...rows, row]);
    return {
      acknowledged: true,
      matchedCount: 0,
      modifiedCount: 0,
      upsertedCount: 1,
      upsertedId: row._id,
    };
  }) as never);

  jest.spyOn(collection, 'insertOne').mockImplementation((async (
    document: Row,
    rawOptions?: WriteOptions,
  ) => {
    const row = bsonCopy(document);
    row._id ??= new Types.ObjectId();
    store.write(name, rawOptions, [...store.read(name, rawOptions), row]);
    return { acknowledged: true, insertedId: row._id };
  }) as never);
}

/** A database that fails every read and refuses every write. */
function failing(collection: Collection) {
  const failure = () =>
    Promise.reject(storeError(166, 'the stand-in database is down'));
  for (const method of [
    'findOne',
    'findOneAndUpdate',
    'updateOne',
    'insertOne',
  ] as const) {
    jest.spyOn(collection, method).mockImplementation(failure as never);
  }
}

const connection = createConnection();
const models = {
  conversions: connection.model(Conversion.name, ConversionSchema),
  transitions: connection.model(
    QuestConversionTransition.name,
    QuestConversionTransitionSchema,
  ),
  quarantines: connection.model(
    QuestConversionQuarantine.name,
    QuestConversionQuarantineSchema,
  ),
  outbox: connection.model(QuestOutbox.name, QuestOutboxSchema),
};
const brokenModels = {
  conversions: connection.model(
    'broken_conversions',
    ConversionSchema,
    'broken_conversions',
  ),
  transitions: connection.model(
    'broken_transitions',
    QuestConversionTransitionSchema,
    'broken_transitions',
  ),
  quarantines: connection.model(
    'broken_quarantines',
    QuestConversionQuarantineSchema,
    'broken_quarantines',
  ),
  outbox: connection.model('broken_outbox', QuestOutboxSchema, 'broken_outbox'),
};
const claims = connection.collection(MERCHANT_ORDER_CLAIMS_COLLECTION);
const brokenClaims = connection.collection('broken_claims');
const brokenConnection = { collection: () => brokenClaims } as never;

const store = transactionalStore();
for (const [name, model] of Object.entries(models)) {
  standIn(model.collection, name, store);
}
standIn(claims, 'claims', store);
for (const model of Object.values(brokenModels)) failing(model.collection);
failing(brokenClaims);

afterAll(async () => {
  await connection.close();
});

function byId(rows: Row[]): Row[] {
  return rows
    .map(bsonCopy)
    .sort((a, b) => String(a._id).localeCompare(String(b._id)));
}

describeConversionLifecyclePortContract(
  'MongoConversionLifecycleAdapter over collection stand-ins (CI)',
  () => ({
    port: () =>
      new MongoConversionLifecycleAdapter(
        models.conversions as never,
        models.transitions as never,
        models.quarantines as never,
        models.outbox as never,
        connection,
      ),
    brokenPort: () =>
      new MongoConversionLifecycleAdapter(
        brokenModels.conversions as never,
        brokenModels.transitions as never,
        brokenModels.quarantines as never,
        brokenModels.outbox as never,
        brokenConnection,
      ),
    async reset() {
      store.reset();
    },
    async store(...rows) {
      store.write('conversions', undefined, [
        ...store.read('conversions'),
        ...rows.map(bsonCopy),
      ]);
    },
    async stored() {
      return byId(store.read('conversions'));
    },
    async run(fn) {
      const session = new RunSession();
      store.begin(session);
      try {
        const result = await fn(mongoTokenFor(session as never));
        store.commit();
        return result;
      } catch (error) {
        store.abort();
        throw error;
      } finally {
        session.transaction.isActive = false;
      }
    },
    async storeIn(name: JournalCollection, ...rows) {
      store.write(name, undefined, [
        ...store.read(name),
        ...rows.map((row) => {
          const copy = bsonCopy(row);
          copy._id ??= new Types.ObjectId();
          return copy;
        }),
      ]);
    },
    async storedIn(name: JournalCollection) {
      return byId(store.read(name));
    },
  }),
);
