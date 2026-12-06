import mongoose from 'mongoose';

import { Point, PointSchema } from 'src/point/schemas/point.schema';

import { FakeCollection } from './fake-ads-store';

/**
 * The Point ledger in memory for `AdDoubleLedgerPort`'s contract in CI
 * (#6403 Part 14a), for specs only. It answers exactly the calls
 * `MongoAdDoubleLedgerAdapter` sends, and throws on anything else.
 *
 * - Matching, sorting and the partial unique index on `idempotency_key` are
 *   `FakeCollection`'s (`fake-ads-store.ts`), which compares values as
 *   MongoDB does: no cast, so a member id stored as text never matches an
 *   ObjectId.
 * - A read that is not lean answers a real Mongoose document of the Point
 *   schema (`Model.hydrate`), so its values are read through the schema as
 *   the MongoDB adapter's are.
 * - `updateOne` is the double reversal's upsert as Mongoose sends it on a
 *   schema with timestamps: on a match it sets only `updatedAt`; with no
 *   match it inserts `$setOnInsert` with `createdAt` and `updatedAt`.
 * - A session's transaction keeps its writes apart until it commits: a call
 *   carrying the session sees them, a call without one sees only committed
 *   rows, and a transaction that fails leaves nothing. Not modelled: write
 *   conflicts between two open transactions (the last commit wins).
 */

type Doc = Record<string, unknown>;

const BROKEN_MESSAGE = 'database unavailable';

/** Reads values through the Point schema; never connected. */
const SCHEMA_READER = new mongoose.Mongoose().model(Point.name, PointSchema);

const nonEmptyString = (value: unknown) =>
  typeof value === 'string' && value > '';

function yieldTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function emptyPoints(clock: () => Date): FakeCollection {
  return new FakeCollection(
    'points',
    [
      {
        name: 'uniq_point_idempotency_key',
        fields: ['idempotency_key'],
        partial: (doc: Doc) => nonEmptyString(doc.idempotency_key),
      },
    ],
    clock,
  );
}

class FakeLedgerQuery<T> implements PromiseLike<T> {
  private sortSpec?: Record<string, 1 | -1>;
  private limitCount?: number;
  private isLean = false;

  constructor(
    private readonly run: (options: {
      sort?: Record<string, 1 | -1>;
      limit?: number;
      lean: boolean;
    }) => T,
  ) {}

  sort(spec: Record<string, 1 | -1>): this {
    this.sortSpec = spec;
    return this;
  }

  limit(count: number): this {
    this.limitCount = count;
    return this;
  }

  lean(): this {
    this.isLean = true;
    return this;
  }

  async exec(): Promise<T> {
    await yieldTurn();
    return this.run({
      sort: this.sortSpec,
      limit: this.limitCount,
      lean: this.isLean,
    });
  }

  then<R1 = T, R2 = never>(
    onFulfilled?: ((value: T) => R1 | PromiseLike<R1>) | null,
    onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    return this.exec().then(onFulfilled, onRejected);
  }
}

/** A session; `pending` holds its transaction's rows until it commits. */
class FakeLedgerSession {
  pending: FakeCollection | null = null;

  constructor(private readonly ledger: FakeAdDoubleLedger) {}

  async withTransaction(fn: () => Promise<unknown>): Promise<unknown> {
    this.pending = this.ledger.snapshot();
    try {
      const result = await fn();
      this.ledger.commit(this.pending);
      return result;
    } finally {
      this.pending = null;
    }
  }

  async endSession(): Promise<void> {
    this.pending = null;
  }
}

function sortDocs(docs: Doc[], spec?: Record<string, 1 | -1>): Doc[] {
  if (!spec) return docs;
  const entries = Object.entries(spec);
  return [...docs].sort((a, b) => {
    for (const [field, direction] of entries) {
      const left = a[field];
      const right = b[field];
      if (!(left instanceof Date) || !(right instanceof Date)) {
        throw new Error(`fake ledger: sort on ${field} takes Dates only`);
      }
      const order = left.getTime() - right.getTime();
      if (order !== 0) return order * direction;
    }
    return 0;
  });
}

function only(options: unknown, allowed: readonly string[]): void {
  for (const key of Object.keys((options ?? {}) as Doc)) {
    if (!allowed.includes(key)) {
      throw new Error(`fake ledger: unsupported option ${key}`);
    }
  }
}

function setOnInsertOf(update: unknown): Doc {
  const keys = Object.keys((update ?? {}) as Doc);
  if (keys.length !== 1 || keys[0] !== '$setOnInsert') {
    throw new Error('fake ledger: only $setOnInsert upserts are supported');
  }
  return (update as { $setOnInsert: Doc }).$setOnInsert;
}

export class FakeAdDoubleLedger {
  /** The committed rows. */
  points: FakeCollection;

  constructor(private readonly clock: () => Date) {
    this.points = emptyPoints(clock);
  }

  /** A copy of the committed rows, for a transaction to write into. */
  snapshot(): FakeCollection {
    const copy = emptyPoints(this.clock);
    for (const doc of this.points.docs) copy.docs.push({ ...doc });
    return copy;
  }

  /** A transaction's rows become the committed rows. */
  commit(pending: FakeCollection): void {
    this.points.docs.splice(0, this.points.docs.length, ...pending.docs);
  }

  /** What `MongoTransactionAdapter` holds in place of a connection. */
  readonly connection = {
    startSession: async () => new FakeLedgerSession(this),
  };

  /** Every committed row without `_id` and `__v`, by idempotency key. */
  storedRows(): Doc[] {
    return this.points.docs
      .map((doc) => {
        const { _id: _rowId, __v: _version, ...rest } = doc;
        return { ...rest };
      })
      .sort((a, b) => {
        const left = String(a.idempotency_key);
        const right = String(b.idempotency_key);
        return left < right ? -1 : left > right ? 1 : 0;
      });
  }

  /** The rows a call sees: its transaction's when it carries one. */
  private view(options: unknown): FakeCollection {
    const session = (options as { session?: unknown } | undefined)?.session;
    if (session === undefined) return this.points;
    if (!(session instanceof FakeLedgerSession) || !session.pending) {
      throw new Error('fake ledger: a session with no open transaction');
    }
    return session.pending;
  }

  /** The Point model, with only the calls the adapter sends. */
  readonly pointModel = {
    findOne: (filter: Doc, projection?: unknown, options?: unknown) => {
      if (projection !== undefined && projection !== null) {
        throw new Error('fake ledger: a projection is not modelled');
      }
      only(options, ['session']);
      const rows = this.view(options);
      return new FakeLedgerQuery(({ lean }) => {
        const [first] = rows.find(filter);
        if (!first) return null;
        return lean ? { ...first } : SCHEMA_READER.hydrate({ ...first });
      });
    },
    find: (filter: Doc) =>
      new FakeLedgerQuery(({ sort, limit, lean }) => {
        if (!lean) throw new Error('fake ledger: find is lean only');
        const rows = sortDocs(this.points.find(filter), sort);
        return (limit === undefined ? rows : rows.slice(0, limit)).map(
          (row) => ({ ...row }),
        );
      }),
    updateOne: (filter: Doc, update: unknown, options?: unknown) => {
      only(options, ['upsert', 'session']);
      const insert = setOnInsertOf(update);
      const rows = this.view(options);
      const upsert = (options as { upsert?: unknown } | undefined)?.upsert;
      return new FakeLedgerQuery(() => {
        const [found] = rows.find(filter);
        if (found) {
          // Mongoose's timestamps: the match is touched, nothing else.
          found.updatedAt = this.clock();
          return {
            acknowledged: true,
            matchedCount: 1,
            modifiedCount: 1,
            upsertedCount: 0,
            upsertedId: null,
          };
        }
        if (upsert !== true) {
          return {
            acknowledged: true,
            matchedCount: 0,
            modifiedCount: 0,
            upsertedCount: 0,
            upsertedId: null,
          };
        }
        const stored = rows.insert(insert);
        return {
          acknowledged: true,
          matchedCount: 0,
          modifiedCount: 0,
          upsertedCount: 1,
          upsertedId: stored._id,
        };
      });
    },
  };

  /**
   * The Point model whose next `updateOne` loses a race: `rival` is
   * committed, then the call fails with the store's own duplicate error.
   */
  racedModel(rival: Doc): FakePointModel {
    let raced = false;
    return {
      ...this.pointModel,
      updateOne: (filter: Doc, update: unknown, options?: unknown) => {
        if (raced) return this.pointModel.updateOne(filter, update, options);
        raced = true;
        return new FakeLedgerQuery(() => {
          this.points.insertRaw(rival);
          // The unique index refuses a second row under the rival's key with
          // the store's own duplicate error, which the call fails with.
          const { _id: _rivalId, ...again } = rival;
          this.points.insertRaw(again);
          throw new Error('fake ledger: the rival did not take the key');
        }) as never;
      },
    };
  }
}

type FakePointModel = FakeAdDoubleLedger['pointModel'];

export function createFakeAdDoubleLedger(
  clock: () => Date,
): FakeAdDoubleLedger {
  return new FakeAdDoubleLedger(clock);
}

/** A Point model whose every call fails, as a database that is down. */
export function brokenPointModel(): unknown {
  const failure = () => Promise.reject(new Error(BROKEN_MESSAGE));
  const query: Record<string, unknown> = {
    sort: () => query,
    limit: () => query,
    lean: () => query,
    exec: failure,
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => failure().then(onFulfilled, onRejected),
  };
  return new Proxy({}, { get: () => () => query });
}

/** True only for the broken model's failure. */
export function isBrokenLedgerError(error: unknown): boolean {
  return error instanceof Error && error.message === BROKEN_MESSAGE;
}
