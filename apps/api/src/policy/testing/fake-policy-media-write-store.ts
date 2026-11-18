import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * In-memory stand-in for the media write command collection that
 * `MongoPolicyMediaWriteAdapter` reads and writes (#6462 Part 6). The real
 * adapter runs the port contract on it, so the CI unit suite, which skips
 * the replica-set specs, sees the same behaviour.
 *
 * It matches with the shared `mongoFilterMatches` and casts nothing: an
 * ObjectId matches only an equal ObjectId, a string only an equal string, a
 * Date only an equal Date. A request key is unique, as the collection's
 * `request_key_1` index makes it: a second insert of one fails with a store
 * error coded 11000, as MongoDB's does. It knows `$set` in an update;
 * anything else throws, so a write it cannot model fails loud.
 *
 * A transaction is a session from `connection().startSession()`, driven by
 * the real `MongoTransactionAdapter`. Transactions run one at a time. A write
 * that carries the session is undone when the transaction throws; a write
 * without it lands at once and stays, as on MongoDB. Every write lands at
 * once, so a read outside a transaction sees the same rows as one inside.
 */

type Row = Record<string, unknown>;
type Undo = () => void;

function isPlainObject(value: unknown): value is Row {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function clone<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (Array.isArray(value)) return value.map((item) => clone(item)) as T;
  if (isPlainObject(value)) {
    const out: Row = {};
    for (const [key, inner] of Object.entries(value)) out[key] = clone(inner);
    return out as T;
  }
  return value;
}

function applyUpdate(row: Row, update: Row): void {
  for (const [operator, fields] of Object.entries(update)) {
    if (operator !== '$set') {
      throw new Error(`fake media write store: update ${operator}`);
    }
    for (const [path, value] of Object.entries(fields as Row)) {
      if (path.includes('.')) {
        throw new Error(`fake media write store: dotted $set ${path}`);
      }
      row[path] = clone(value);
    }
  }
}

class FakeSession {
  private undo: Undo[] | undefined;

  constructor(private readonly store: FakePolicyMediaWriteStore) {}

  /** Records how to take back a write made through this session. */
  remember(step: Undo): void {
    this.undo?.push(step);
  }

  async withTransaction(work: () => Promise<unknown>): Promise<void> {
    await this.store.inTurn(async () => {
      const undo: Undo[] = [];
      this.undo = undo;
      try {
        await work();
      } catch (error) {
        for (const step of undo.reverse()) step();
        throw error;
      } finally {
        this.undo = undefined;
      }
    });
  }

  async endSession(): Promise<void> {}
}

class FakeQuery<T> implements PromiseLike<T> {
  private max: number | undefined;

  constructor(private readonly run: (max: number | undefined) => T) {}

  limit(max: number): this {
    this.max = max;
    return this;
  }

  /** The store has one node, so every read is a primary read. */
  read(_preference: string): this {
    return this;
  }

  /** Reads change nothing to take back, and every write lands at once. */
  session(_session: unknown): this {
    return this;
  }

  lean(): this {
    return this;
  }

  exec(): Promise<T> {
    return new Promise<T>((resolve) => resolve(this.run(this.max)));
  }

  then<A = T, B = never>(
    onfulfilled?: ((value: T) => A | PromiseLike<A>) | null,
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return this.exec().then(onfulfilled, onrejected);
  }
}

function duplicateRequestKey(requestKey: unknown): Error {
  return Object.assign(
    new Error(
      `fake media write store: E11000 duplicate key request_key ${String(requestKey)}`,
    ),
    { code: 11000 },
  );
}

class FakeCommandModel {
  constructor(private readonly rows: Row[]) {}

  find(filter: Row): FakeQuery<Row[]> {
    return new FakeQuery((max) => {
      const found = this.rows.filter((row) => mongoFilterMatches(row, filter));
      return (max === undefined ? found : found.slice(0, max)).map(clone);
    });
  }

  findOne(filter: Row): FakeQuery<Row | null> {
    return new FakeQuery(() => {
      const found = this.rows.find((row) => mongoFilterMatches(row, filter));
      return found ? clone(found) : null;
    });
  }

  findOneAndUpdate(
    filter: Row,
    update: Row,
    options: { session?: unknown } = {},
  ): FakeQuery<Row | null> {
    return new FakeQuery(() => {
      const session =
        options.session instanceof FakeSession ? options.session : undefined;
      const found = this.rows.find((row) => mongoFilterMatches(row, filter));
      if (!found) return null;
      const before = clone(found);
      applyUpdate(found, update);
      // Restored in place, so a later write's undo still finds the row.
      session?.remember(() => {
        for (const key of Object.keys(found)) delete found[key];
        Object.assign(found, before);
      });
      return clone(found);
    });
  }

  async create(
    docs: Row[],
    options: { session?: unknown } = {},
  ): Promise<Row[]> {
    if (!Array.isArray(docs)) {
      throw new Error('fake media write store: create takes an array');
    }
    const session =
      options.session instanceof FakeSession ? options.session : undefined;
    const created: Row[] = [];
    for (const doc of docs) {
      if (this.rows.some((row) => row.request_key === doc.request_key)) {
        throw duplicateRequestKey(doc.request_key);
      }
      const row = { _id: new Types.ObjectId(), ...clone(doc) };
      this.rows.push(row);
      session?.remember(() => {
        const index = this.rows.indexOf(row);
        if (index >= 0) this.rows.splice(index, 1);
      });
      created.push(clone(row));
    }
    return created;
  }
}

function storeFailure(): Error {
  return Object.assign(new Error('fake media write store failure'), {
    code: 166,
  });
}

/** A model every query and insert of which fails as a store failure, with a code. */
export function throwingCommandModel(): unknown {
  const failing = () =>
    new FakeQuery<never>(() => {
      throw storeFailure();
    });
  return {
    find: failing,
    findOne: failing,
    findOneAndUpdate: failing,
    create: async () => {
      throw storeFailure();
    },
  };
}

export class FakePolicyMediaWriteStore {
  readonly commands: Row[] = [];
  private turn: Promise<void> = Promise.resolve();

  commandModel(): unknown {
    return new FakeCommandModel(this.commands);
  }

  /** The `startSession` the real `MongoTransactionAdapter` calls. */
  connection(): unknown {
    return { startSession: async () => new FakeSession(this) };
  }

  /** Runs transactions one at a time. */
  async inTurn(work: () => Promise<void>): Promise<void> {
    const previous = this.turn;
    let done!: () => void;
    this.turn = new Promise<void>((resolve) => {
      done = resolve;
    });
    await previous;
    try {
      await work();
    } finally {
      done();
    }
  }

  insert(rows: Row[]): void {
    for (const row of rows) this.commands.push(clone(row));
  }

  reset(): void {
    this.commands.length = 0;
  }
}
