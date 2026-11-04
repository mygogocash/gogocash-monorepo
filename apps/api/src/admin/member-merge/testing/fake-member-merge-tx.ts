import { Types } from 'mongoose';

/**
 * #4336 slice B1 test support: the collections the merge write touches, in
 * memory, with the transaction behaviour its safety rests on. This repo has
 * no mongodb-memory-server, so the fake emulates just enough, and
 * `member-merge-write.mongo.integration.spec.ts` checks the same rules
 * against a real replica set:
 *
 * - snapshot writes: a session's writes stay invisible to other sessions
 *   until commit, and an abort discards them;
 * - first writer wins: writing a document that another open transaction has
 *   written, or that was committed after this transaction's first operation,
 *   fails with a WriteConflict (code 112, `TransientTransactionError`), which
 *   `withTransaction` retries as the driver does;
 * - unique indexes: an insert that collides with a committed row is E11000;
 *   one that collides with another open transaction's row is a WriteConflict;
 * - `$set`, `$inc`, `$addToSet`, `$in` and `field: null` (matches a missing
 *   field), with Mongo's strict equality: an ObjectId never equals its hex
 *   string.
 *
 * Anything else throws. Every operation is recorded. Used only by specs.
 */

export type Doc = Record<string, unknown>;
export type Op = { model: string; method: string; session: boolean };

const TRANSIENT = 'TransientTransactionError';

function writeConflict(): Error {
  return Object.assign(new Error('WriteConflict'), {
    code: 112,
    codeName: 'WriteConflict',
    errorLabels: [TRANSIENT],
  });
}

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return (
      a instanceof Types.ObjectId && b instanceof Types.ObjectId && a.equals(b)
    );
  }
  if (a instanceof Date && b instanceof Date)
    return a.getTime() === b.getTime();
  if (b === null) return a === null || a === undefined;
  return a === b;
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, cond]) => {
    if (key.startsWith('$')) throw new Error(`fake tx: operator ${key}`);
    const value = doc[key];
    if (
      cond !== null &&
      typeof cond === 'object' &&
      !(cond instanceof Types.ObjectId) &&
      !(cond instanceof Date)
    ) {
      return Object.entries(cond).every(([op, arg]) => {
        if (op !== '$in') throw new Error(`fake tx: operator ${op}`);
        return (arg as unknown[]).some((item) => same(value, item));
      });
    }
    return same(value, cond);
  });
}

function copy(doc: Doc): Doc {
  return { ...doc };
}

type Row = { doc: Doc; version: number };
type Staged = { collection: FakeTxCollection; row: Row | null; after: Doc };

let commitClock = 0;

export class FakeTxSession {
  snapshot: number | null = null;
  readonly staged: Staged[] = [];
  private active = false;
  ended = false;
  aborts = 0;
  commits = 0;

  inTransaction(): boolean {
    return this.active;
  }

  /** The first operation of a transaction fixes what it may overwrite. */
  touch(): void {
    if (this.active && this.snapshot === null) this.snapshot = commitClock;
  }

  async withTransaction(body: () => Promise<unknown>): Promise<unknown> {
    for (let attempt = 1; ; attempt += 1) {
      this.active = true;
      this.snapshot = null;
      try {
        const result = await body();
        this.commit();
        return result;
      } catch (error) {
        this.abort();
        const labels = (error as { errorLabels?: unknown }).errorLabels;
        if (
          Array.isArray(labels) &&
          labels.includes(TRANSIENT) &&
          attempt < 50
        ) {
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
    this.ended = true;
  }

  private commit(): void {
    commitClock += 1;
    for (const { collection, row, after } of this.staged) {
      collection.apply(row, after, commitClock);
    }
    this.staged.length = 0;
    this.commits += 1;
  }

  private abort(): void {
    this.staged.length = 0;
    this.aborts += 1;
  }
}

export class FakeTxCollection {
  readonly rows: Row[] = [];
  /** Throws instead of answering when set: a store that is down. */
  failNext: Error | null = null;

  constructor(
    readonly name: string,
    private readonly ops: Op[],
    private readonly uniqueFields: readonly string[] = [],
    readonly beforeOp: Map<string, () => Promise<void> | void> = new Map(),
  ) {}

  /** Seed or read committed documents directly (outside any session). */
  seed(...docs: Doc[]): void {
    for (const doc of docs) {
      this.rows.push({
        doc: { _id: new Types.ObjectId(), ...doc },
        version: 0,
      });
    }
  }

  committed(filter: Doc = {}): Doc[] {
    return this.rows
      .filter((row) => matches(row.doc, filter))
      .map((row) => copy(row.doc));
  }

  /** A committed write from outside the merge (a freeze, a withdrawal). */
  commitUpdate(filter: Doc, set: Doc): void {
    commitClock += 1;
    for (const row of this.rows.filter((r) => matches(r.doc, filter))) {
      Object.assign(row.doc, set);
      row.version = commitClock;
    }
  }

  apply(row: Row | null, after: Doc, version: number): void {
    if (row) {
      row.doc = after;
      row.version = version;
    } else {
      this.rows.push({ doc: after, version });
    }
  }

  async record(method: string, session?: FakeTxSession): Promise<void> {
    this.ops.push({ model: this.name, method, session: Boolean(session) });
    session?.touch();
    const hook = this.beforeOp.get(method);
    if (hook) {
      this.beforeOp.delete(method);
      await hook();
    }
    await Promise.resolve();
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      throw error;
    }
  }

  /** What a session sees: committed rows overlaid with its own writes. */
  visible(session?: FakeTxSession): { row: Row | null; doc: Doc }[] {
    const own = session?.staged.filter((s) => s.collection === this) ?? [];
    const out = this.rows.map((row) => {
      const mine = own.find((s) => s.row === row);
      return { row, doc: mine ? mine.after : row.doc };
    });
    for (const staged of own) {
      if (staged.row === null) out.push({ row: null, doc: staged.after });
    }
    return out;
  }

  private others(session?: FakeTxSession): Staged[] {
    return FakeTxCollection.sessions
      .filter((other) => other !== session)
      .flatMap((other) => other.staged.filter((s) => s.collection === this));
  }

  insert(doc: Doc, session?: FakeTxSession): Doc {
    const full = { _id: new Types.ObjectId(), ...doc };
    for (const field of this.uniqueFields) {
      if (this.rows.some((row) => same(row.doc[field], full[field]))) {
        throw Object.assign(new Error(`E11000 duplicate key in ${this.name}`), {
          code: 11000,
        });
      }
      if (this.others(session).some((s) => same(s.after[field], full[field]))) {
        throw writeConflict();
      }
    }
    if (session?.inTransaction()) {
      session.staged.push({ collection: this, row: null, after: full });
    } else {
      commitClock += 1;
      this.rows.push({ doc: full, version: commitClock });
    }
    return copy(full);
  }

  update(filter: Doc, update: Doc, session?: FakeTxSession): Doc | null {
    const target = this.visible(session).find((entry) =>
      matches(entry.doc, filter),
    );
    if (!target) return null;
    const ops = Object.keys(update);
    if (
      ops.some((op) => op !== '$set' && op !== '$inc' && op !== '$addToSet')
    ) {
      throw new Error(`fake tx: update ${ops.join(',')}`);
    }
    const { row } = target;
    if (row) {
      const othersHold = this.others(session).some((s) => s.row === row);
      const changedSince =
        session?.inTransaction() &&
        session.snapshot !== null &&
        row.version > session.snapshot;
      if (othersHold || changedSince) throw writeConflict();
    }
    const after = copy(target.doc);
    Object.assign(after, (update.$set as Doc | undefined) ?? {});
    for (const [key, by] of Object.entries(
      (update.$inc as Doc | undefined) ?? {},
    )) {
      after[key] = (Number(after[key]) || 0) + Number(by);
    }
    for (const [key, value] of Object.entries(
      (update.$addToSet as Doc | undefined) ?? {},
    )) {
      const list = Array.isArray(after[key])
        ? [...(after[key] as unknown[])]
        : [];
      const held = list.some((item) =>
        item instanceof Types.ObjectId && value instanceof Types.ObjectId
          ? item.equals(value)
          : item === value,
      );
      if (!held) list.push(value);
      after[key] = list;
    }
    if (session?.inTransaction()) {
      const mine = session.staged.find(
        (s) =>
          s.collection === this &&
          s.row === row &&
          (row !== null || s.after === target.doc),
      );
      if (mine) mine.after = after;
      else session.staged.push({ collection: this, row, after });
    } else if (row) {
      commitClock += 1;
      row.doc = after;
      row.version = commitClock;
    }
    return copy(after);
  }

  static sessions: FakeTxSession[] = [];
}

function chain<T>(run: (session?: FakeTxSession) => Promise<T>) {
  let session: FakeTxSession | undefined;
  const query = {
    select: () => query,
    limit: () => query,
    lean: () => query,
    maxTimeMS: () => query,
    session: (value: FakeTxSession | null | undefined) => {
      session = value ?? undefined;
      return query;
    },
    exec: () => run(session),
    then: <R1 = T, R2 = never>(
      onFulfilled?: ((value: T) => R1 | PromiseLike<R1>) | null,
      onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
    ) => run(session).then(onFulfilled, onRejected),
  };
  return query;
}

type Options = { session?: FakeTxSession | null };

export function fakeTxModel(collection: FakeTxCollection) {
  return {
    collection,
    find: (filter: Doc) =>
      chain(async (session) => {
        await collection.record('find', session);
        return collection
          .visible(session)
          .filter((e) => matches(e.doc, filter))
          .map((e) => copy(e.doc));
      }),
    findOne: (filter: Doc) =>
      chain(async (session) => {
        await collection.record('findOne', session);
        const hit = collection
          .visible(session)
          .find((e) => matches(e.doc, filter));
        return hit ? copy(hit.doc) : null;
      }),
    create: async (docs: Doc[], options: Options = {}) => {
      const session = options.session ?? undefined;
      await collection.record('create', session);
      return docs.map((doc) => collection.insert(doc, session));
    },
    updateOne: (filter: Doc, update: Doc, options: Options = {}) =>
      chain(async () => {
        const session = options.session ?? undefined;
        await collection.record('updateOne', session);
        const after = collection.update(filter, update, session);
        return { matchedCount: after ? 1 : 0, modifiedCount: after ? 1 : 0 };
      }),
    findOneAndUpdate: (filter: Doc, update: Doc, options: Options = {}) =>
      chain(async () => {
        const session = options.session ?? undefined;
        await collection.record('findOneAndUpdate', session);
        return collection.update(filter, update, session);
      }),
    createIndexes: async () => {
      await collection.record('createIndexes');
    },
  };
}

/** A connection whose sessions the fake collections know about. */
export function fakeTxConnection() {
  return {
    startSession: async () => {
      const session = new FakeTxSession();
      FakeTxCollection.sessions.push(session);
      return session;
    },
  };
}

/** Lets a test hold a merge in the middle of its transaction. */
export function gate(): {
  wait: () => Promise<void>;
  open: () => void;
  reached: () => boolean;
} {
  let open: () => void = () => undefined;
  let reached = false;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    wait: () => {
      reached = true;
      return promise;
    },
    open: () => open(),
    reached: () => reached,
  };
}
