import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * In-memory stand-in for the six collections `MongoCategoryIntegrityAdapter`
 * reads and writes: categories, offers, category sources and the integrity
 * state (#6462 Part 8), and policies and lifecycle commands (#6462 Part 10).
 * The real adapter runs the port contract on it, so the CI unit suite, which
 * skips the replica-set specs, sees the same behaviour.
 *
 * It matches with the shared `mongoFilterMatches` and casts nothing: an
 * ObjectId matches only an equal ObjectId, a string only an equal string. A
 * condition `{ $eq: value }` alone is read as the equality it is, both when
 * matching and in the row an upsert inserts, as MongoDB does. It keeps
 * the unique keys MongoDB keeps: a category's `name`, its string
 * `name_normalized` (the partial index), a source's `source` with its
 * `source_key`, the state's `key`, a policy's `category_id` and a lifecycle
 * command's `request_key`. A write that breaks one fails with a store error
 * coded 11000, as MongoDB's does. A category made by `create` takes the
 * schema's defaults, active at revision 1. Updates (one row, or every
 * matching row with `updateMany`) know `$set`, `$unset`, `$inc` and an
 * upsert's `$setOnInsert`; anything else throws, so a write it cannot model
 * fails loud. `deleteOne` removes the first matching row and `deleteMany`
 * every one, each answering its `deletedCount`. A projection keeps `_id` and
 * the fields it names.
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

/** Whether two stored values are the same key value, as a unique index reads them. */
function sameValue(left: unknown, right: unknown): boolean {
  if (left instanceof Types.ObjectId && right instanceof Types.ObjectId) {
    return left.equals(right);
  }
  return left === right;
}

type UniqueKey = {
  fields: string[];
  /** A partial index: only rows it holds take part. */
  holds?: (row: Row) => boolean;
};

function duplicateKey(collection: string, fields: string[]): Error {
  return Object.assign(
    new Error(
      `fake category integrity store: E11000 duplicate key ${collection} ${fields.join(', ')}`,
    ),
    { code: 11000 },
  );
}

class FakeSession {
  private undo: Undo[] | undefined;

  constructor(private readonly store: FakeCategoryIntegrityStore) {}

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
  constructor(private readonly answer: () => T) {}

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
    return new Promise<T>((resolve) => resolve(this.answer()));
  }

  then<A = T, B = never>(
    onfulfilled?: ((value: T) => A | PromiseLike<A>) | null,
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return this.exec().then(onfulfilled, onrejected);
  }
}

/**
 * The filter with each `{ $eq: value }` condition read as the equality it is,
 * which the shared matcher does not take. A condition that holds `$eq` beside
 * another operator, or a pattern, throws: the fake does not guess.
 */
function withEqualities(filter: Row): Row {
  const out: Row = {};
  for (const [field, condition] of Object.entries(filter)) {
    if (isPlainObject(condition) && '$eq' in condition) {
      if (Object.keys(condition).length !== 1) {
        throw new Error(
          `fake category integrity store: $eq beside another operator on ${field}`,
        );
      }
      if (condition.$eq instanceof RegExp || isPlainObject(condition.$eq)) {
        throw new Error(
          `fake category integrity store: $eq on a pattern or document on ${field}`,
        );
      }
      out[field] = condition.$eq;
    } else {
      out[field] = condition;
    }
  }
  return out;
}

/**
 * A matcher for the filter, `$eq` read as an equality. The filter is read
 * once, before any row, so an `$eq` the fake refuses fails even when no
 * row is stored.
 */
function matcher(filter: Row): (row: Row) => boolean {
  const wanted = withEqualities(filter);
  return (row) => mongoFilterMatches(row, wanted);
}

function sessionOf(options: { session?: unknown } | undefined) {
  return options?.session instanceof FakeSession ? options.session : undefined;
}

function applyUpdate(row: Row, update: Row, inserting: boolean): void {
  for (const [operator, fields] of Object.entries(update)) {
    if (!isPlainObject(fields)) {
      throw new Error(
        `fake category integrity store: ${operator} is not a document`,
      );
    }
    for (const [path, value] of Object.entries(fields)) {
      if (path.includes('.')) {
        throw new Error(
          `fake category integrity store: dotted ${operator} ${path}`,
        );
      }
      if (operator === '$set') {
        row[path] = clone(value);
      } else if (operator === '$unset') {
        delete row[path];
      } else if (operator === '$inc') {
        const current = row[path] ?? 0;
        if (typeof current !== 'number' || typeof value !== 'number') {
          throw new Error(
            `fake category integrity store: $inc ${path} on a non-number`,
          );
        }
        row[path] = current + value;
      } else if (operator === '$setOnInsert') {
        if (inserting) row[path] = clone(value);
      } else {
        throw new Error(`fake category integrity store: update ${operator}`);
      }
    }
  }
}

/** A document `create` answers: the stored row, with `toObject`. */
function createdDocument(row: Row): Row {
  const document = clone(row);
  Object.defineProperty(document, 'toObject', {
    value: () => clone(row),
    enumerable: false,
  });
  return document;
}

class FakeModel {
  constructor(
    private readonly name: string,
    private readonly rows: Row[],
    private readonly uniqueKeys: UniqueKey[],
    private readonly defaults: Row = {},
  ) {}

  /** Throws the store's duplicate when `row` breaks a unique key held by another row. */
  private assertUnique(row: Row): void {
    for (const key of this.uniqueKeys) {
      if (key.holds && !key.holds(row)) continue;
      const clash = this.rows.some(
        (other) =>
          other !== row &&
          (!key.holds || key.holds(other)) &&
          key.fields.every((field) => sameValue(other[field], row[field])),
      );
      if (clash) throw duplicateKey(this.name, key.fields);
    }
  }

  findOne(filter: Row, projection?: Record<string, 1>): FakeQuery<Row | null> {
    return new FakeQuery(() => {
      const found = this.rows.find(matcher(filter));
      if (!found) return null;
      if (!projection) return clone(found);
      const kept: Row = { _id: clone(found._id) };
      for (const field of Object.keys(projection)) {
        if (field in found) kept[field] = clone(found[field]);
      }
      return kept;
    });
  }

  distinct(field: string, filter: Row): FakeQuery<unknown[]> {
    return new FakeQuery(() => {
      const matches = matcher(filter);
      const values: unknown[] = [];
      for (const row of this.rows) {
        if (!matches(row) || !(field in row)) continue;
        const value = row[field];
        if (!values.some((seen) => sameValue(seen, value))) {
          values.push(clone(value));
        }
      }
      return values;
    });
  }

  async create(
    docs: Row | Row[],
    options?: { session?: unknown },
  ): Promise<Row | Row[]> {
    const session = Array.isArray(docs) ? sessionOf(options) : undefined;
    const created: Row[] = [];
    for (const doc of Array.isArray(docs) ? docs : [docs]) {
      const row: Row = {
        _id: doc._id ?? new Types.ObjectId(),
        ...clone(this.defaults),
        ...clone(doc),
      };
      this.assertUnique(row);
      this.rows.push(row);
      session?.remember(() => {
        const index = this.rows.indexOf(row);
        if (index >= 0) this.rows.splice(index, 1);
      });
      created.push(createdDocument(row));
    }
    return Array.isArray(docs) ? created : created[0];
  }

  findOneAndUpdate(
    filter: Row,
    update: Row,
    options: {
      session?: unknown;
      upsert?: boolean;
      returnDocument?: 'before' | 'after';
    } = {},
  ): FakeQuery<Row | null> {
    return new FakeQuery(() => {
      if (options.returnDocument !== 'after') {
        throw new Error(
          'fake category integrity store: returnDocument must be after',
        );
      }
      const session = sessionOf(options);
      const found = this.rows.find(matcher(filter));
      if (!found) {
        if (!options.upsert) return null;
        const row: Row = { _id: new Types.ObjectId() };
        // An upsert stores the filter's equalities, `$eq` ones included.
        for (const [field, value] of Object.entries(withEqualities(filter))) {
          if (!isPlainObject(value)) row[field] = clone(value);
        }
        applyUpdate(row, update, true);
        this.assertUnique(row);
        this.rows.push(row);
        session?.remember(() => {
          const index = this.rows.indexOf(row);
          if (index >= 0) this.rows.splice(index, 1);
        });
        return clone(row);
      }
      const before = clone(found);
      const after = clone(found);
      applyUpdate(after, update, false);
      // Checked on the row as it would be, before it is written.
      const staged = this.rows.indexOf(found);
      this.rows[staged] = after;
      try {
        this.assertUnique(after);
      } finally {
        this.rows[staged] = found;
      }
      for (const key of Object.keys(found)) delete found[key];
      Object.assign(found, after);
      // Restored in place, so a later write's undo still finds the row.
      session?.remember(() => {
        for (const key of Object.keys(found)) delete found[key];
        Object.assign(found, before);
      });
      return clone(found);
    });
  }

  /** Applies the update to every matching row (#6462 Part 9's alias tombstones). */
  updateMany(
    filter: Row,
    update: Row,
    options: { session?: unknown } = {},
  ): FakeQuery<{ matchedCount: number; modifiedCount: number }> {
    return new FakeQuery(() => {
      const session = sessionOf(options);
      const matched = this.rows.filter(matcher(filter));
      const staged = matched.map((row) => {
        const after = clone(row);
        applyUpdate(after, update, false);
        return { row, before: clone(row), after };
      });
      // Checked on the rows as they would be, before any is written.
      for (const { row, after } of staged) {
        const index = this.rows.indexOf(row);
        this.rows[index] = after;
        try {
          this.assertUnique(after);
        } finally {
          this.rows[index] = row;
        }
      }
      for (const { row, before, after } of staged) {
        for (const key of Object.keys(row)) delete row[key];
        Object.assign(row, after);
        session?.remember(() => {
          for (const key of Object.keys(row)) delete row[key];
          Object.assign(row, before);
        });
      }
      return { matchedCount: matched.length, modifiedCount: matched.length };
    });
  }

  /** Removes the first matching row (#6462 Part 10's policy delete). */
  deleteOne(
    filter: Row,
    options: { session?: unknown } = {},
  ): FakeQuery<{ deletedCount: number }> {
    return new FakeQuery(() => this.remove(filter, options, 1));
  }

  /** Removes every matching row (#6462 Part 10's purge). */
  deleteMany(
    filter: Row,
    options: { session?: unknown } = {},
  ): FakeQuery<{ deletedCount: number }> {
    return new FakeQuery(() => this.remove(filter, options, Infinity));
  }

  private remove(
    filter: Row,
    options: { session?: unknown },
    limit: number,
  ): { deletedCount: number } {
    const session = sessionOf(options);
    const doomed = this.rows.filter(matcher(filter)).slice(0, limit);
    for (const row of doomed) {
      const index = this.rows.indexOf(row);
      this.rows.splice(index, 1);
      // Put back where it was, so the store's order survives a rollback.
      session?.remember(() => {
        this.rows.splice(Math.min(index, this.rows.length), 0, row);
      });
    }
    return { deletedCount: doomed.length };
  }
}

function storeFailure(): Error {
  return Object.assign(new Error('fake category integrity store failure'), {
    code: 166,
  });
}

/** A model every query and insert of which fails as a store failure, with a code. */
export function throwingCategoryIntegrityModel(): unknown {
  const failing = () =>
    new FakeQuery<never>(() => {
      throw storeFailure();
    });
  return {
    findOne: failing,
    distinct: failing,
    findOneAndUpdate: failing,
    updateMany: failing,
    deleteOne: failing,
    deleteMany: failing,
    create: async () => {
      throw storeFailure();
    },
  };
}

export class FakeCategoryIntegrityStore {
  readonly categories: Row[] = [];
  readonly offers: Row[] = [];
  readonly sources: Row[] = [];
  readonly states: Row[] = [];
  readonly policies: Row[] = [];
  readonly commands: Row[] = [];
  private turn: Promise<void> = Promise.resolve();

  categoryModel(): unknown {
    return new FakeModel(
      'categories',
      this.categories,
      [
        { fields: ['name'] },
        {
          fields: ['name_normalized'],
          holds: (row) => typeof row.name_normalized === 'string',
        },
      ],
      { lifecycle_status: 'active', revision: 1 },
    );
  }

  offerModel(): unknown {
    return new FakeModel('offers', this.offers, []);
  }

  sourceModel(): unknown {
    return new FakeModel('policy_category_sources', this.sources, [
      { fields: ['source', 'source_key'] },
    ]);
  }

  stateModel(): unknown {
    return new FakeModel('policy_integrity_states', this.states, [
      { fields: ['key'] },
    ]);
  }

  policyModel(): unknown {
    return new FakeModel('policies', this.policies, [
      { fields: ['category_id'] },
    ]);
  }

  commandModel(): unknown {
    return new FakeModel('policy_lifecycle_commands', this.commands, [
      { fields: ['request_key'] },
    ]);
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

  reset(): void {
    for (const rows of [
      this.categories,
      this.offers,
      this.sources,
      this.states,
      this.policies,
      this.commands,
    ]) {
      rows.length = 0;
    }
  }
}
