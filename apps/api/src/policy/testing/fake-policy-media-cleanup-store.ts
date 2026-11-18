import { Types } from 'mongoose';

/**
 * In-memory stand-in for the three collections `MongoPolicyMediaCleanupAdapter`
 * reads and writes (#6462 Parts 4 and 5): the cleanup journal, the policy
 * lifecycle commands and the media write commands. The real adapter runs the
 * port contract on it, so the CI unit suite, which skips the replica-set
 * specs, sees the same behaviour.
 *
 * It matches as MongoDB does and casts nothing: an ObjectId matches only an
 * equal ObjectId, a string only an equal string, a Date only an equal Date.
 * A dotted path walks into arrays. `null` (and `undefined`, which the driver
 * sends as `null`) matches a missing field. It knows `$eq`, `$ne`, `$in` and
 * `$elemMatch` in a filter, and `$setOnInsert`, `$set`, `$inc` and `$unset`
 * in an update; anything else throws, so a query it cannot model fails loud.
 *
 * A transaction is a session from `connection().startSession()`, driven by
 * the real `MongoTransactionAdapter`. Transactions run one at a time. A write
 * that carries the session is undone when the transaction throws; a write
 * without it lands at once and stays, as on MongoDB.
 */

type Row = Record<string, unknown>;
type Collection = Row[];
type Undo = () => void;

function isObjectId(value: unknown): value is Types.ObjectId {
  return (
    value instanceof Types.ObjectId ||
    (typeof value === 'object' &&
      value !== null &&
      (value as { _bsontype?: unknown })._bsontype === 'ObjectId')
  );
}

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

function sameValue(left: unknown, right: unknown): boolean {
  if (isObjectId(left) || isObjectId(right)) {
    return (
      isObjectId(left) &&
      isObjectId(right) &&
      left.toHexString() === right.toHexString()
    );
  }
  if (left instanceof Date || right instanceof Date) {
    return (
      left instanceof Date &&
      right instanceof Date &&
      left.getTime() === right.getTime()
    );
  }
  if (isPlainObject(left) || isPlainObject(right) || Array.isArray(left)) {
    return false;
  }
  return typeof left === typeof right && left === right;
}

/** Every value a dotted path reaches, walking into arrays as MongoDB does. */
function valuesAt(value: unknown, parts: string[]): unknown[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => valuesAt(item, parts));
  }
  if (!isPlainObject(value)) return [undefined];
  const [head, ...rest] = parts;
  const next = value[head];
  if (rest.length === 0) {
    return Array.isArray(next) ? [next, ...next] : [next];
  }
  return valuesAt(next, rest);
}

function isOperatorObject(value: unknown): value is Row {
  return (
    isPlainObject(value) &&
    Object.keys(value).length > 0 &&
    Object.keys(value).every((key) => key.startsWith('$'))
  );
}

function matchesValue(candidates: unknown[], expected: unknown): boolean {
  if (expected === null || expected === undefined) {
    return candidates.some(
      (candidate) => candidate === null || candidate === undefined,
    );
  }
  if (isPlainObject(expected)) {
    throw new Error('fake cleanup store: exact subdocument match');
  }
  return candidates.some((candidate) => sameValue(candidate, expected));
}

function matchesCondition(candidates: unknown[], condition: unknown): boolean {
  if (!isOperatorObject(condition)) return matchesValue(candidates, condition);
  return Object.entries(condition).every(([operator, argument]) => {
    switch (operator) {
      case '$eq':
        return matchesValue(candidates, argument);
      case '$ne':
        return !matchesValue(candidates, argument);
      case '$in':
        return (argument as unknown[]).some((value) =>
          matchesValue(candidates, value),
        );
      case '$elemMatch':
        return candidates.some(
          (candidate) =>
            Array.isArray(candidate) &&
            candidate.some(
              (element) =>
                isPlainObject(element) && matches(element, argument as Row),
            ),
        );
      default:
        throw new Error(`fake cleanup store: operator ${operator}`);
    }
  });
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([path, condition]) => {
    if (path.startsWith('$')) {
      throw new Error(`fake cleanup store: top-level ${path}`);
    }
    return matchesCondition(valuesAt(row, path.split('.')), condition);
  });
}

function setPath(row: Row, path: string, value: unknown): void {
  const parts = path.split('.');
  let target = row;
  for (const part of parts.slice(0, -1)) {
    if (!isPlainObject(target[part])) target[part] = {};
    target = target[part] as Row;
  }
  target[parts[parts.length - 1]] = clone(value);
}

function unsetPath(row: Row, path: string): void {
  const parts = path.split('.');
  let target: unknown = row;
  for (const part of parts.slice(0, -1)) {
    if (!isPlainObject(target)) return;
    target = target[part];
  }
  if (isPlainObject(target)) delete target[parts[parts.length - 1]];
}

function applyUpdate(row: Row, update: Row, inserting: boolean): void {
  for (const [operator, fields] of Object.entries(update)) {
    const entries = Object.entries(fields as Row);
    switch (operator) {
      case '$setOnInsert':
        if (inserting) {
          for (const [path, value] of entries) setPath(row, path, value);
        }
        break;
      case '$set':
        for (const [path, value] of entries) setPath(row, path, value);
        break;
      case '$inc':
        for (const [path, amount] of entries) {
          const current = valuesAt(row, path.split('.'))[0];
          setPath(row, path, Number(current ?? 0) + Number(amount));
        }
        break;
      case '$unset':
        for (const [path] of entries) unsetPath(row, path);
        break;
      default:
        throw new Error(`fake cleanup store: update ${operator}`);
    }
  }
}

/** A filter's equality fields, which an upsert writes into the new row. */
function insertedFromFilter(filter: Row): Row {
  const row: Row = { _id: new Types.ObjectId() };
  for (const [path, condition] of Object.entries(filter)) {
    if (isOperatorObject(condition)) {
      if ('$eq' in condition) setPath(row, path, condition.$eq);
      continue;
    }
    setPath(row, path, condition);
  }
  return row;
}

class FakeSession {
  private undo: Undo[] | undefined;

  constructor(private readonly store: FakePolicyMediaCleanupStore) {}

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

  /**
   * A read's session (#6462 Part 5). Reads change nothing to take back, and
   * the store applies every write at once, so a read in a transaction sees
   * the same rows as one outside it.
   */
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

class FakeModel {
  constructor(private readonly rows: Collection) {}

  find(filter: Row): FakeQuery<Row[]> {
    return new FakeQuery((max) => {
      const found = this.rows.filter((row) => matches(row, filter));
      return (max === undefined ? found : found.slice(0, max)).map(clone);
    });
  }

  findOne(filter: Row): FakeQuery<Row | null> {
    return new FakeQuery(() => {
      const found = this.rows.find((row) => matches(row, filter));
      return found ? clone(found) : null;
    });
  }

  findOneAndUpdate(
    filter: Row,
    update: Row,
    options: { upsert?: boolean; session?: unknown } = {},
  ): FakeQuery<Row | null> {
    return new FakeQuery(() => {
      const session =
        options.session instanceof FakeSession ? options.session : undefined;
      const found = this.rows.find((row) => matches(row, filter));
      if (found) {
        const before = clone(found);
        applyUpdate(found, update, false);
        // Restored in place, so a later write's undo still finds the row.
        session?.remember(() => {
          for (const key of Object.keys(found)) delete found[key];
          Object.assign(found, before);
        });
        return clone(found);
      }
      if (!options.upsert) return null;
      const inserted = insertedFromFilter(filter);
      applyUpdate(inserted, update, true);
      this.rows.push(inserted);
      session?.remember(() => {
        const index = this.rows.indexOf(inserted);
        if (index >= 0) this.rows.splice(index, 1);
      });
      return clone(inserted);
    });
  }
}

function storeFailure(): Error {
  return Object.assign(new Error('fake cleanup store failure'), { code: 166 });
}

/** A model every query of which fails as a store failure, with a code. */
export function throwingCleanupModel(): unknown {
  const failing = () =>
    new FakeQuery<never>(() => {
      throw storeFailure();
    });
  return { find: failing, findOne: failing, findOneAndUpdate: failing };
}

export class FakePolicyMediaCleanupStore {
  readonly cleanups: Collection = [];
  readonly lifecycleCommands: Collection = [];
  readonly mediaWriteCommands: Collection = [];
  private turn: Promise<void> = Promise.resolve();

  cleanupModel(): unknown {
    return new FakeModel(this.cleanups);
  }

  lifecycleCommandModel(): unknown {
    return new FakeModel(this.lifecycleCommands);
  }

  mediaWriteCommandModel(): unknown {
    return new FakeModel(this.mediaWriteCommands);
  }

  /** The `startSession` the real `MongoTransactionAdapter` calls. */
  connection(): unknown {
    return { startSession: async () => new FakeSession(this) };
  }

  /** A session outside `run`, as a caller that still owns one holds it. */
  startSession(): FakeSession {
    return new FakeSession(this);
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

  insert(collection: Collection, rows: Row[]): void {
    for (const row of rows) collection.push(clone(row));
  }

  reset(): void {
    this.cleanups.length = 0;
    this.lifecycleCommands.length = 0;
    this.mediaWriteCommands.length = 0;
  }
}
