import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';
import {
  TransactionPort,
  type TransactionToken,
} from 'src/data-access/transaction.port';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { MongoQuestProvisionalScoreEngineAdapter } from './quest-provisional-score.engine.mongo.adapter';
import {
  describeEnginePortContract,
  ENGINE_STORE_DOWN,
  type EngineCollection,
  type EngineContractHarness,
  type EngineStoreFault,
} from './quest-provisional-score.engine.port.contract';

/**
 * The engine contract on an in-memory fake (#6403 Part 6). CI runs this
 * file. The Mongo spec runs the same suite on a replica set and skips here.
 * The fake is of the models the adapter takes, so the real adapter runs
 * over it. A write that names a transaction lands in that transaction's
 * copy and is dropped when the transaction throws. A write that forgets
 * the session lands in the committed rows, which is what the rollback
 * cases reject.
 *
 * As on MongoDB (#6929 review L1): an inserted or seeded row without an
 * `_id` gets one, `findOneAndUpdate` answers the row before the write
 * unless asked for `returnDocument: 'after'` (and `null` on an insert),
 * and a range on ObjectIds (the scanner's cursor) compares them in order.
 */

type Row = Record<string, unknown>;
type FailOp = 'create' | 'updateOne' | 'findOneAndUpdate';

class Tx {
  readonly overlays = new Map<string, Row[]>();
  /** The collections this transaction wrote: only those commit. */
  readonly written = new Set<string>();
}

class Store {
  private readonly tables = new Map<string, Row[]>();
  private readonly armed = new Map<string, FailOp>();

  reset(): void {
    this.tables.clear();
    this.armed.clear();
  }

  arm(collection: string, op: FailOp): void {
    this.armed.set(`${collection}:${op}`, op);
  }

  armedOp(collection: string, op: FailOp): boolean {
    return this.armed.has(`${collection}:${op}`);
  }

  rows(collection: string): Row[] {
    return (this.tables.get(collection) ?? []).map(copyRow);
  }

  seed(collection: string, rows: Row[]): void {
    const table = this.table(collection);
    for (const row of rows) table.push(withId(copyRow(row)));
  }

  bucket(collection: string, session?: Tx): Row[] {
    const base = this.table(collection);
    if (!session) return base;
    let overlay = session.overlays.get(collection);
    if (!overlay) {
      overlay = base.map(copyRow);
      session.overlays.set(collection, overlay);
    }
    return overlay;
  }

  /** The bucket a write lands in, marked for commit. */
  writeBucket(collection: string, session?: Tx): Row[] {
    session?.written.add(collection);
    return this.bucket(collection, session);
  }

  /**
   * A read-only transaction commits nothing (#6929 review M1): replacing a
   * table it only read would drop rows committed outside it meanwhile.
   */
  commit(session: Tx): void {
    for (const [collection, rows] of session.overlays) {
      if (session.written.has(collection)) this.tables.set(collection, rows);
    }
  }

  private table(collection: string): Row[] {
    let rows = this.tables.get(collection);
    if (!rows) {
      rows = [];
      this.tables.set(collection, rows);
    }
    return rows;
  }
}

function copyValue(value: unknown): unknown {
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof Types.ObjectId) return value;
  if (Array.isArray(value)) return value.map(copyValue);
  if (value !== null && typeof value === 'object') return copyRow(value as Row);
  return value;
}

function copyRow(row: Row): Row {
  const copy: Row = {};
  for (const [key, value] of Object.entries(row)) copy[key] = copyValue(value);
  return copy;
}

/** The driver gives a row it inserts without an `_id` a new ObjectId. */
function withId(row: Row): Row {
  return row._id === undefined ? { _id: new Types.ObjectId(), ...row } : row;
}

const RANGE_OPERATORS = new Set(['$gt', '$gte', '$lt', '$lte']);

/**
 * mongoFilterMatches, plus the one comparison it does not read: a range
 * over ObjectIds (`_id: { $gt: cursorId }`). ObjectIds order as their
 * bytes, so as their lower-case hex.
 */
function fakeMatches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Row[]).some((branch) => fakeMatches(row, branch));
    }
    if (key === '$and') {
      return (condition as Row[]).every((branch) => fakeMatches(row, branch));
    }
    if (isObjectIdRange(condition)) {
      return objectIdInRange(row[key], condition as Row);
    }
    return mongoFilterMatches(row, { [key]: condition });
  });
}

function isObjectIdRange(condition: unknown): boolean {
  if (
    !isRow(condition) ||
    condition instanceof Types.ObjectId ||
    condition instanceof Date
  ) {
    return false;
  }
  const entries = Object.entries(condition);
  return (
    entries.length > 0 &&
    entries.every(
      ([operator, operand]) =>
        RANGE_OPERATORS.has(operator) && operand instanceof Types.ObjectId,
    )
  );
}

function objectIdInRange(value: unknown, condition: Row): boolean {
  if (!(value instanceof Types.ObjectId)) return false;
  const left = value.toHexString();
  return Object.entries(condition).every(([operator, operand]) => {
    const right = (operand as Types.ObjectId).toHexString();
    if (operator === '$gt') return left > right;
    if (operator === '$gte') return left >= right;
    if (operator === '$lt') return left < right;
    return left <= right;
  });
}

function storeDown(): Error {
  return Object.assign(new Error(ENGINE_STORE_DOWN), { code: 91 });
}

function duplicateKey(): Error {
  return Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
}

function project(row: Row, fields: string | undefined): Row {
  if (!fields) return copyRow(row);
  const names = fields.split(/\s+/).filter((name) => name.length > 0);
  const out: Row = {};
  if (row._id !== undefined) out._id = copyValue(row._id);
  for (const name of names) {
    if (name === '_id') continue;
    if (name in row) out[name] = copyValue(row[name]);
  }
  return out;
}

function compare(left: unknown, right: unknown): number {
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() - right.getTime();
  }
  if (left instanceof Types.ObjectId && right instanceof Types.ObjectId) {
    return left.toHexString() < right.toHexString()
      ? -1
      : left.toHexString() > right.toHexString()
        ? 1
        : 0;
  }
  if (typeof left === 'number' && typeof right === 'number')
    return left - right;
  const a = String(left);
  const b = String(right);
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function sortRows(rows: Row[], order: Record<string, number>): Row[] {
  const keys = Object.keys(order);
  return [...rows].sort((left, right) => {
    for (const key of keys) {
      const direction = order[key] ?? 1;
      const diff = compare(left[key], right[key]);
      if (diff !== 0) return diff * (direction < 0 ? -1 : 1);
    }
    return 0;
  });
}

function applyUpdate(doc: Row, update: Row, inserting: boolean): void {
  const set = update.$set;
  const onInsert = update.$setOnInsert;
  const unset = update.$unset;
  if (isRow(set)) Object.assign(doc, copyRow(set));
  if (inserting && isRow(onInsert)) Object.assign(doc, copyRow(onInsert));
  if (isRow(unset)) {
    for (const key of Object.keys(unset)) delete doc[key];
  }
  if (!isRow(set) && !isRow(onInsert) && !isRow(unset)) {
    Object.assign(doc, copyRow(update));
  }
}

function isRow(value: unknown): value is Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

class MemoryModel {
  constructor(
    private readonly store: Store,
    private readonly name: string,
    private readonly uniqueField: string | null,
  ) {}

  find(filter: Row = {}, _projection?: unknown, options?: { session?: Tx }) {
    const bucket = this.store.bucket(this.name, options?.session);
    let rows = bucket.filter((row) => fakeMatches(row, filter)).map(copyRow);
    let fields: string | undefined;
    const chain = {
      select: (spec: string) => {
        fields = spec;
        return chain;
      },
      sort: (order: Record<string, number>) => {
        rows = sortRows(rows, order);
        return chain;
      },
      limit: (count: number) => {
        rows = rows.slice(0, count);
        return chain;
      },
      lean: () => Promise.resolve(rows.map((row) => project(row, fields))),
      then: (
        resolve: (value: Row[]) => unknown,
        reject?: (error: unknown) => unknown,
      ) => chain.lean().then(resolve, reject),
    };
    return chain;
  }

  findById(id: unknown, projection?: unknown, options?: { session?: Tx }) {
    if (typeof id === 'string' && !/^[0-9a-fA-F]{24}$/.test(id)) {
      throw new Error(
        `Cast to ObjectId failed for value "${id}" (type string) at path "_id" for model "Quest"`,
      );
    }
    return this.findOne({ _id: id as never }, projection, options);
  }

  findOne(filter: Row, projection?: unknown, options?: { session?: Tx }) {
    const chain = this.find(filter, projection, options);
    const one = {
      select: (spec: string) => {
        chain.select(spec);
        return one;
      },
      lean: async () => {
        const rows = await chain.lean();
        return rows[0] ?? null;
      },
      then: (
        resolve: (value: Row | null) => unknown,
        reject?: (error: unknown) => unknown,
      ) => one.lean().then(resolve, reject),
    };
    return one;
  }

  async findOneAndUpdate(
    filter: Row,
    update: Row,
    options?: {
      upsert?: boolean;
      returnDocument?: 'before' | 'after';
      session?: Tx;
    },
  ): Promise<Row | null> {
    if (this.store.armedOp(this.name, 'findOneAndUpdate')) throw storeDown();
    await Promise.resolve();
    const after = options?.returnDocument === 'after';
    const bucket = this.store.writeBucket(this.name, options?.session);
    const index = bucket.findIndex((row) => fakeMatches(row, filter));
    if (index >= 0) {
      const current = bucket[index];
      if (!current) return null;
      const before = copyRow(current);
      applyUpdate(current, update, false);
      return after ? copyRow(current) : before;
    }
    if (options?.upsert !== true) return null;
    const created: Row = { _id: new Types.ObjectId() };
    applyUpdate(created, update, true);
    this.assertUnique(created, bucket);
    bucket.push(created);
    return after ? copyRow(created) : null;
  }

  async updateOne(
    filter: Row,
    update: Row,
    options?: { session?: Tx },
  ): Promise<{ matchedCount: number }> {
    if (this.store.armedOp(this.name, 'updateOne')) throw storeDown();
    const bucket = this.store.writeBucket(this.name, options?.session);
    const index = bucket.findIndex((row) => fakeMatches(row, filter));
    const current = index >= 0 ? bucket[index] : undefined;
    if (!current) return { matchedCount: 0 };
    applyUpdate(current, update, false);
    return { matchedCount: 1 };
  }

  async create(docs: Row[], options?: { session?: Tx }): Promise<Row[]> {
    if (this.store.armedOp(this.name, 'create')) throw storeDown();
    const bucket = this.store.writeBucket(this.name, options?.session);
    const stored = docs.map((doc) => withId(copyRow(doc)));
    for (const doc of stored) this.assertUnique(doc, bucket);
    bucket.push(...stored);
    return stored;
  }

  collectionView(sessionFrom: (options?: { session?: Tx }) => Tx | undefined) {
    return {
      countDocuments: async (filter: Row, options?: { session?: Tx }) => {
        const session = sessionFrom(options);
        return this.store
          .bucket(this.name, session)
          .filter((row) => fakeMatches(row, filter)).length;
      },
    };
  }

  private assertUnique(doc: Row, bucket: Row[]): void {
    const field = this.uniqueField;
    if (!field) return;
    const value = doc[field];
    if (bucket.some((row) => row[field] === value)) throw duplicateKey();
  }
}

class FakeTransactions extends TransactionPort {
  constructor(private readonly store: Store) {
    super();
  }

  async run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> {
    const session = new Tx();
    try {
      const result = await fn(session as unknown as TransactionToken);
      this.store.commit(session);
      return result;
    } catch (error) {
      if (isMongoDuplicateKey(error)) {
        throw new DuplicateKeyError(undefined, { cause: error });
      }
      throw error;
    }
  }
}

function harness(): EngineContractHarness {
  const store = new Store();
  const model = (collection: EngineCollection, uniqueField: string | null) => {
    const memory = new MemoryModel(store, collection, uniqueField);
    return Object.assign(memory, {
      collection: memory.collectionView((options) => options?.session),
    });
  };
  const models = {
    quest: model('quests', null),
    conversion: model('conversions', null),
    point: model('points', null),
    offer: model('offers', null),
    event: model('events', 'event_key'),
    state: model('states', null),
    projection: model('projections', null),
    lease: model('leases', 'lease_key'),
  };
  const port = () =>
    MongoQuestProvisionalScoreEngineAdapter.fromModels(models as never);
  const transactions = new FakeTransactions(store);
  const faultOp: Record<EngineStoreFault, [EngineCollection, FailOp]> = {
    event: ['events', 'create'],
    'state-update': ['states', 'updateOne'],
    'state-create': ['states', 'create'],
    projection: ['projections', 'findOneAndUpdate'],
    acquire: ['leases', 'findOneAndUpdate'],
  };
  return {
    port,
    reset: async () => {
      store.reset();
    },
    seed: async (collection, rows) => {
      store.seed(collection, rows);
    },
    rows: async (collection) => store.rows(collection),
    transactions: () => transactions,
    broken: (fault) => {
      const [collection, op] = faultOp[fault];
      store.arm(collection, op);
      return port();
    },
    isStoreFailure: (error) =>
      (error as { code?: unknown } | null)?.code === 91,
  };
}

describeEnginePortContract('fake store', harness);
