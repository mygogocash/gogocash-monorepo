import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { MongoPointAdapter } from 'src/point/point.mongo.adapter';

import { MongoDailyCheckinAdapter } from '../daily-checkin.mongo.adapter';

/**
 * A small in-memory stand-in for the Mongo features the Daily Rewards claim
 * depends on, for specs only. It exists because the claim's safety properties
 * (one grant per member per Bangkok day, at most one coupon per cycle, an
 * all-or-nothing transaction) live in unique indexes and transactions, and a
 * per-call `mockResolvedValue` cannot prove either. This repo has no
 * mongodb-memory-server, so the fake emulates just enough:
 *
 * - unique indexes (with partial filters) checked on every insert;
 * - transactions: writes stay invisible to other sessions until commit, an
 *   abort removes them, and an insert that collides with another session's
 *   uncommitted write fails with a transient WriteConflict that
 *   `withTransaction` retries, as the driver does;
 * - `updateOne` with `$set` and `$inc` (and `upsert: true`, which inserts the
 *   filter's equality fields plus the update, so a clash with another
 *   session's uncommitted insert is the same transient WriteConflict), locking the document for the writing session: a
 *   second session writing the same document before the first commits gets
 *   the same transient WriteConflict, and an abort restores the document.
 *   (No MVCC: other sessions read the in-flight value, so only update fields
 *   no reader depends on, such as the claim fence `next_day_key`.)
 * - the query operators the production filters send (see `matches`).
 *
 * Anything else throws, so a changed query fails loudly instead of matching by
 * chance.
 */

type Doc = Record<string, unknown>;

type UniqueIndex = {
  fields: readonly string[];
  partial?: (doc: Doc) => boolean;
};

const TRANSIENT_LABEL = 'TransientTransactionError';

function transientWriteConflict(): Error {
  return Object.assign(new Error('WriteConflict'), {
    code: 112,
    errorLabels: [TRANSIENT_LABEL],
  });
}

function duplicateKey(collection: string): Error {
  return Object.assign(new Error(`E11000 duplicate key in ${collection}`), {
    code: 11000,
  });
}

function isTransient(error: unknown): boolean {
  const labels = (error as { errorLabels?: unknown })?.errorLabels;
  return Array.isArray(labels) && labels.includes(TRANSIENT_LABEL);
}

function isObjectIdLike(value: unknown): boolean {
  return value instanceof Types.ObjectId;
}

function isOperatorObject(value: unknown): value is Record<string, unknown> {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    isObjectIdLike(value) ||
    value instanceof Date
  ) {
    return false;
  }
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((key) => key.startsWith('$'));
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (isObjectIdLike(a) || isObjectIdLike(b)) {
    return a != null && b != null && String(a) === String(b);
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  // Mongo: `{ field: null }` also matches a missing field.
  if (b === null) return a === null || a === undefined;
  return a === b;
}

function compare(a: unknown, b: unknown): number | null {
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'string' && typeof b === 'string') {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  return null;
}

function exprOperand(doc: Doc, operand: unknown): unknown {
  if (typeof operand === 'string' && operand.startsWith('$')) {
    return doc[operand.slice(1)];
  }
  if (isOperatorObject(operand) && '$ifNull' in operand) {
    const [value, fallback] = operand.$ifNull as [unknown, unknown];
    return exprOperand(doc, value) ?? exprOperand(doc, fallback);
  }
  if (isOperatorObject(operand)) {
    throw new Error(
      `fake-mongo: unsupported $expr operand ${Object.keys(operand)[0]}`,
    );
  }
  return operand;
}

function evalExpr(doc: Doc, expr: unknown): boolean {
  if (!isOperatorObject(expr)) {
    throw new Error('fake-mongo: $expr must be an operator object');
  }
  const [op, args] = Object.entries(expr)[0] as [string, [unknown, unknown]];
  const left = exprOperand(doc, args[0]);
  const right = exprOperand(doc, args[1]);
  const order = compare(left, right);
  if (order === null) return false;
  switch (op) {
    case '$lt':
      return order < 0;
    case '$lte':
      return order <= 0;
    case '$gt':
      return order > 0;
    case '$gte':
      return order >= 0;
    default:
      throw new Error(`fake-mongo: unsupported $expr operator ${op}`);
  }
}

function matchesOperators(
  value: unknown,
  operators: Record<string, unknown>,
): boolean {
  return Object.entries(operators).every(([op, arg]) => {
    switch (op) {
      case '$eq':
        return valuesEqual(value, arg);
      case '$ne':
        return !valuesEqual(value, arg);
      case '$in':
        return (arg as unknown[]).some((item) => valuesEqual(value, item));
      case '$nin':
        return !(arg as unknown[]).some((item) => valuesEqual(value, item));
      case '$exists':
        return (value !== undefined) === Boolean(arg);
      case '$type':
        if (arg !== 'string') {
          throw new Error(`fake-mongo: unsupported $type ${String(arg)}`);
        }
        return typeof value === 'string';
      case '$lt':
      case '$lte':
      case '$gt':
      case '$gte': {
        const order = compare(value, arg);
        if (order === null) return false;
        if (op === '$lt') return order < 0;
        if (op === '$lte') return order <= 0;
        if (op === '$gt') return order > 0;
        return order >= 0;
      }
      default:
        throw new Error(`fake-mongo: unsupported operator ${op}`);
    }
  });
}

function matches(doc: Doc, filter: Record<string, unknown>): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Record<string, unknown>[]).some((clause) =>
        matches(doc, clause),
      );
    }
    if (key === '$and') {
      return (condition as Record<string, unknown>[]).every((clause) =>
        matches(doc, clause),
      );
    }
    if (key === '$expr') return evalExpr(doc, condition);
    const value = doc[key];
    if (isOperatorObject(condition)) return matchesOperators(value, condition);
    return valuesEqual(value, condition);
  });
}

export class FakeSession {
  private pending: Array<{ collection: FakeCollection; doc: Doc }> = [];
  private updated: Array<{
    collection: FakeCollection;
    doc: Doc;
    before: Doc;
  }> = [];
  private active = false;

  inTransaction(): boolean {
    return this.active;
  }

  track(collection: FakeCollection, doc: Doc): void {
    this.pending.push({ collection, doc });
  }

  trackUpdate(collection: FakeCollection, doc: Doc, before: Doc): void {
    this.updated.push({ collection, doc, before });
  }

  async withTransaction(body: () => Promise<unknown>): Promise<unknown> {
    for (let attempt = 1; ; attempt += 1) {
      this.active = true;
      try {
        const result = await body();
        this.commit();
        return result;
      } catch (error) {
        this.abort();
        if (isTransient(error) && attempt < 100) {
          await new Promise((resolve) => setImmediate(resolve));
          continue;
        }
        throw error;
      } finally {
        this.active = false;
      }
    }
  }

  async endSession(): Promise<void> {
    if (this.pending.length > 0 || this.updated.length > 0) this.abort();
  }

  private commit(): void {
    for (const { collection, doc } of this.pending) collection.commit(doc);
    for (const { collection, doc } of this.updated) collection.release(doc);
    this.pending = [];
    this.updated = [];
  }

  private abort(): void {
    for (const { collection, doc } of this.pending) collection.discard(doc);
    for (const { collection, doc, before } of [...this.updated].reverse()) {
      collection.revert(doc, before);
    }
    this.pending = [];
    this.updated = [];
  }
}

export class FakeCollection {
  readonly docs: Doc[] = [];
  private readonly owner = new WeakMap<Doc, FakeSession>();
  /** The session holding an uncommitted update of the document. */
  private readonly writer = new WeakMap<Doc, FakeSession>();
  private sequence = 0;

  constructor(
    readonly name: string,
    private readonly uniqueIndexes: readonly UniqueIndex[] = [],
  ) {}

  /** Committed rows only, for assertions. */
  committed(filter: Record<string, unknown> = {}): Doc[] {
    return this.docs.filter(
      (doc) => !this.owner.has(doc) && matches(doc, filter),
    );
  }

  visible(filter: Record<string, unknown>, session?: FakeSession): Doc[] {
    return this.docs.filter((doc) => {
      const owner = this.owner.get(doc);
      return (owner === undefined || owner === session) && matches(doc, filter);
    });
  }

  insert(input: Doc, session?: FakeSession): Doc {
    const doc: Doc = {
      _id: new Types.ObjectId(),
      createdAt: new Date(Date.UTC(2026, 0, 1) + this.sequence),
      ...input,
    };
    this.sequence += 1;
    for (const index of this.uniqueIndexes) {
      if (index.partial && !index.partial(doc)) continue;
      const clash = this.docs.find(
        (other) =>
          (!index.partial || index.partial(other)) &&
          index.fields.every((field) => valuesEqual(other[field], doc[field])),
      );
      if (!clash) continue;
      const clashOwner = this.owner.get(clash);
      if (clashOwner !== undefined && clashOwner !== session) {
        throw transientWriteConflict();
      }
      throw duplicateKey(this.name);
    }
    this.docs.push(doc);
    if (session?.inTransaction()) {
      this.owner.set(doc, session);
      session.track(this, doc);
    }
    return doc;
  }

  commit(doc: Doc): void {
    this.owner.delete(doc);
  }

  discard(doc: Doc): void {
    const at = this.docs.indexOf(doc);
    if (at >= 0) this.docs.splice(at, 1);
    this.owner.delete(doc);
  }

  /**
   * `$set` and `$inc` on the first visible match; see the header for the
   * locking. With `upsert` and no match, inserts the filter's plain equality
   * fields with the update applied.
   */
  update(
    filter: Record<string, unknown>,
    set: Doc,
    session?: FakeSession,
    extras: { inc?: Record<string, number>; upsert?: boolean } = {},
  ): { matchedCount: number; modifiedCount: number } {
    const doc = this.visible(filter, session)[0];
    if (!doc) {
      if (!extras.upsert) return { matchedCount: 0, modifiedCount: 0 };
      const base: Doc = {};
      for (const [key, condition] of Object.entries(filter)) {
        if (!key.startsWith('$') && !isOperatorObject(condition)) {
          base[key] = condition;
        }
      }
      this.insert({ ...base, ...set, ...extras.inc }, session);
      return { matchedCount: 0, modifiedCount: 0 };
    }
    const holder = this.writer.get(doc) ?? this.owner.get(doc);
    if (holder !== undefined && holder !== session) {
      throw transientWriteConflict();
    }
    if (session?.inTransaction() && this.writer.get(doc) !== session) {
      this.writer.set(doc, session);
      session.trackUpdate(this, doc, { ...doc });
    }
    Object.assign(doc, set);
    for (const [key, by] of Object.entries(extras.inc ?? {})) {
      doc[key] = (typeof doc[key] === 'number' ? doc[key] : 0) + by;
    }
    return { matchedCount: 1, modifiedCount: 1 };
  }

  release(doc: Doc): void {
    this.writer.delete(doc);
  }

  revert(doc: Doc, before: Doc): void {
    for (const key of Object.keys(doc)) delete doc[key];
    Object.assign(doc, before);
    this.writer.delete(doc);
  }

  remove(filter: Record<string, unknown>): number {
    const doomed = this.committed(filter);
    for (const doc of doomed) this.discard(doc);
    return doomed.length;
  }
}

class FakeQuery {
  private sortSpec: Record<string, 1 | -1> | null = null;
  private limitCount: number | null = null;
  private sessionRef: FakeSession | undefined;

  constructor(
    private readonly collection: FakeCollection,
    private readonly filter: Record<string, unknown>,
    private readonly single: boolean,
  ) {}

  sort(spec: Record<string, 1 | -1>): this {
    this.sortSpec = spec;
    return this;
  }

  limit(count: number): this {
    this.limitCount = count;
    return this;
  }

  session(session: FakeSession | null | undefined): this {
    this.sessionRef = session ?? undefined;
    return this;
  }

  lean(): this {
    return this;
  }

  select(): this {
    return this;
  }

  exec(): Promise<unknown> {
    return Promise.resolve().then(() => this.run());
  }

  then<TResult1 = unknown, TResult2 = never>(
    onfulfilled?: ((value: unknown) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.exec().then(onfulfilled, onrejected);
  }

  private run(): unknown {
    let rows = this.collection.visible(this.filter, this.sessionRef);
    if (this.sortSpec) {
      const spec = Object.entries(this.sortSpec);
      rows = [...rows].sort((a, b) => {
        for (const [field, direction] of spec) {
          const order = compare(a[field], b[field]) ?? 0;
          if (order !== 0) return order * direction;
        }
        return 0;
      });
    }
    if (this.limitCount !== null) rows = rows.slice(0, this.limitCount);
    const copies = rows.map((row) => ({ ...row }));
    return this.single ? (copies[0] ?? null) : copies;
  }
}

function settled<T>(work: () => T) {
  const promise = () => Promise.resolve().then(work);
  return {
    exec: promise,
    then<TResult1 = T, TResult2 = never>(
      onfulfilled?: ((value: T) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?:
        ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ): Promise<TResult1 | TResult2> {
      return promise().then(onfulfilled, onrejected);
    },
  };
}

export function fakeModel(collection: FakeCollection) {
  return {
    collection,
    find: (filter: Record<string, unknown> = {}) =>
      new FakeQuery(collection, filter, false),
    findOne: (filter: Record<string, unknown> = {}) =>
      new FakeQuery(collection, filter, true),
    findById: (id: unknown) =>
      new FakeQuery(
        collection,
        { _id: typeof id === 'string' ? new Types.ObjectId(id) : id },
        true,
      ),
    create: async (
      docs: Doc | Doc[],
      options?: { session?: FakeSession | null },
    ): Promise<Doc[]> => {
      await Promise.resolve();
      const list = Array.isArray(docs) ? docs : [docs];
      return list.map((doc) =>
        collection.insert(doc, options?.session ?? undefined),
      );
    },
    deleteMany: (filter: Record<string, unknown>) =>
      settled(() => ({ deletedCount: collection.remove(filter) })),
    updateOne: (
      filter: Record<string, unknown>,
      update: { $set?: Doc; $inc?: Record<string, number> } & Record<
        string,
        unknown
      >,
      options: { upsert?: boolean } = {},
    ) => {
      const operators = Object.keys(update);
      if (operators.some((op) => op !== '$set' && op !== '$inc')) {
        throw new Error(
          `fake-mongo: unsupported update ${operators.join(',')}`,
        );
      }
      let sessionRef: FakeSession | undefined;
      const run = () =>
        Promise.resolve().then(() =>
          collection.update(filter, update.$set ?? {}, sessionRef, {
            inc: update.$inc,
            upsert: options.upsert,
          }),
        );
      const query = {
        session(session: FakeSession | null | undefined) {
          sessionRef = session ?? undefined;
          return query;
        },
        exec: run,
        then<TResult1 = unknown, TResult2 = never>(
          onfulfilled?:
            ((value: unknown) => TResult1 | PromiseLike<TResult1>) | null,
          onrejected?:
            ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
        ): Promise<TResult1 | TResult2> {
          return run().then(onfulfilled, onrejected);
        },
      };
      return query;
    },
    createCollection: async (): Promise<void> => undefined,
    createIndexes: async (): Promise<void> => undefined,
    db: { startSession: async () => new FakeSession() },
  };
}

/**
 * The real Point port, check-in port and transaction port, on the stand-in
 * models. The adapters are the production ones: only the models and the session factory
 * under them are stand-ins. The Point model is read by the adapter at each
 * call, so a spy on `pointModel.findOne` still sees every query. The stand-in
 * `create` returns plain rows, so each answer gets the `toObject()` that a
 * Mongoose document has (not enumerable, so a row compares as before).
 */
export function fakePorts(
  pointModel: ReturnType<typeof fakeModel>,
  checkinModel: ReturnType<typeof fakeModel>,
  fenceModel: ReturnType<typeof fakeModel> = fakeModel(
    new FakeCollection('daily_checkin_first_claim_fences', [
      { fields: ['user_id'] },
    ]),
  ),
) {
  const asDocuments = {
    findOne: (filter: Record<string, unknown>) => pointModel.findOne(filter),
    create: async (
      docs: Doc | Doc[],
      options?: { session?: FakeSession | null },
    ) =>
      (await pointModel.create(docs, options)).map((row) =>
        Object.defineProperty(row, 'toObject', {
          value: () => ({ ...row }),
          enumerable: false,
          configurable: true,
        }),
      ),
  };
  return {
    pointPort: new MongoPointAdapter(asDocuments as never),
    checkinPort: new MongoDailyCheckinAdapter(
      checkinModel as never,
      fenceModel as never,
    ),
    transactions: new MongoTransactionAdapter({
      startSession: () => checkinModel.db.startSession(),
    } as never),
  };
}
