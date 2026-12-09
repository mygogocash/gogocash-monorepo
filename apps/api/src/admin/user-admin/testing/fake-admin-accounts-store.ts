import mongoose, { Types } from 'mongoose';

import { UserAdmin, UserAdminSchema } from '../schemas/user-admin.schema';

/**
 * #6402 Part 14: an in-memory stand-in for the `UserAdmin` model that
 * `MongoAdminAccountsAdapter` holds, and for the connection its transaction
 * runner takes, so the accounts port's contract runs on the real adapter in
 * CI, where the real-MongoDB spec skips.
 *
 * It answers the calls the adapter makes, the way the model and MongoDB do:
 * - the schema is the real one, on a Mongoose instance with no connection: a
 *   hydrated read answers `Model.hydrate` of the stored row (the schema's
 *   defaults and casts), `create` builds and validates a real document and
 *   stores its `toObject()` with the times and the version key, and each
 *   `$set` value is cast by the schema (a field it does not know is dropped);
 * - values compare without casts: an ObjectId only to an equal ObjectId, a
 *   string only to an equal string; a field the row lacks matches
 *   `$exists: false` and, as on MongoDB, `null` (bare, under `$eq` or in an
 *   `$in`), which also matches a stored null; `undefined` reads as `null`, as
 *   the driver sends it;
 * - an id is cast as Mongoose casts its text (24 hex digits); anything else
 *   rejects with Mongoose's `CastError` before the rows are read;
 * - `email` is unique, a row without one counting as null (the index is not
 *   sparse): a create or a stored row of an email already stored fails with
 *   MongoDB's duplicate-key error (11000);
 * - a hydrated read (`findOne`, `findById`, `find`) leaves out `password`
 *   unless it selects `+password`, as the schema's `select: false` does; the
 *   lean read answers its projection;
 * - `$inc` creates a field the row lacks and refuses one that is not a number;
 * - `findByIdAndUpdate` answers the row from before the write unless asked
 *   for the one after (`returnDocument: 'after'`), as Mongoose does;
 * - rows keep their stored order;
 * - a write made with the session of a running transaction is undone when
 *   the transaction fails; a write without it is not;
 * - #6402 Part 19 (the roster): a dotted path reads into the stored object,
 *   an array field matches when one of its values does (`$in`, `$nin` and
 *   equality), `$and`, `$nin` and a case-insensitive `$regex` work as on
 *   MongoDB, `find` pages with `skip` and `limit`, `countDocuments`,
 *   `findOneAndUpdate` and `findOneAndDelete` answer as Mongoose does, and a
 *   read with the running transaction's session sees its writes while a
 *   read without it sees the rows as they were when the transaction began;
 *   the connection's `admin_security_locks` collection takes the roster
 *   lock's upsert and `$inc`, undone with the transaction too.
 * A filter or update operator, or a write option, that the adapter never
 * sends (`upsert` among them) is refused with an error, so a mutant that
 * sends one fails here for that reason; the real-MongoDB spec is the judge of
 * such a mutant.
 */
type Row = Record<string, unknown>;

export const BROKEN_ADMIN_ACCOUNTS_STORE_MESSAGE =
  'the in-memory admin accounts store is down';

const offline = new mongoose.Mongoose();
const Schema = offline.model<UserAdmin>(
  UserAdmin.name,
  UserAdminSchema.clone(),
);

function clone(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return value;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(clone);
  if (value !== null && typeof value === 'object') {
    const out: Row = {};
    for (const [key, inner] of Object.entries(value)) out[key] = clone(inner);
    return out;
  }
  return value;
}

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return (
      a instanceof Types.ObjectId && b instanceof Types.ObjectId && a.equals(b)
    );
  }
  return a === b;
}

/**
 * A row's field against one value of an equality or an `$in`, as MongoDB
 * reads it: `null` matches a field the row lacks and a stored null (the
 * driver sends `undefined` as `null`); any other value needs the field.
 */
function fieldEquals(has: boolean, value: unknown, wanted: unknown): boolean {
  if (wanted === null || wanted === undefined) {
    return !has || value === null || value === undefined;
  }
  return has && same(value, wanted);
}

function isOperatorObject(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    !(value instanceof Types.ObjectId) &&
    !(value instanceof Date) &&
    !Array.isArray(value)
  );
}

/** An id as Mongoose casts it: an ObjectId, or its 24 hex digits. */
function castId(value: unknown): Types.ObjectId {
  if (value instanceof Types.ObjectId) return value;
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return new Types.ObjectId(value);
  }
  throw new mongoose.Error.CastError('ObjectId', value, '_id');
}

/** The value at a dotted path, and whether the row holds it. */
function lookup(row: Row, key: string): { has: boolean; value: unknown } {
  let current: unknown = row;
  for (const part of key.split('.')) {
    if (!isOperatorObject(current)) return { has: false, value: undefined };
    if (!Object.prototype.hasOwnProperty.call(current, part)) {
      return { has: false, value: undefined };
    }
    current = current[part];
  }
  return { has: true, value: current };
}

/** Equality as MongoDB reads it on an array field: one of its values matches. */
function holds(has: boolean, value: unknown, wanted: unknown): boolean {
  if (Array.isArray(value) && !Array.isArray(wanted)) {
    return value.some((item) => fieldEquals(true, item, wanted));
  }
  return fieldEquals(has, value, wanted);
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, wanted]) => {
    if (key === '$or') {
      return (wanted as Row[]).some((branch) => matches(row, branch));
    }
    if (key === '$and') {
      return (wanted as Row[]).every((branch) => matches(row, branch));
    }
    if (key.startsWith('$')) {
      throw new Error(`the in-memory admin accounts store has no ${key}`);
    }
    const { has, value } = lookup(row, key);
    if (!isOperatorObject(wanted)) return holds(has, value, wanted);
    const operators = Object.keys(wanted);
    if (operators.length === 2 && '$regex' in wanted && '$options' in wanted) {
      if (wanted.$options !== 'i') {
        throw new Error(
          'the in-memory admin accounts store takes only $options i',
        );
      }
      const pattern = new RegExp(String(wanted.$regex), 'i');
      return typeof value === 'string' && pattern.test(value);
    }
    const [operator, ...rest] = operators;
    if (rest.length > 0) {
      throw new Error('the in-memory admin accounts store takes one operator');
    }
    if (operator === '$exists') return has === Boolean(wanted.$exists);
    if (operator === '$eq') return fieldEquals(has, value, wanted.$eq);
    if (operator === '$in') {
      return (wanted.$in as unknown[]).some((v) => holds(has, value, v));
    }
    if (operator === '$nin') {
      return !(wanted.$nin as unknown[]).some((v) => holds(has, value, v));
    }
    throw new Error(`the in-memory admin accounts store has no ${operator}`);
  });
}

/** The filter with its `_id` cast, as Mongoose casts a query before sending it. */
function castFilter(filter: Row): Row {
  return '_id' in filter && !isOperatorObject(filter._id)
    ? { ...filter, _id: castId(filter._id) }
    : filter;
}

const DROPPED = Symbol('a field the schema does not know');

/** `value` for `field` as the schema casts it, or DROPPED. */
function castField(field: string, value: unknown): unknown {
  const cast = new Schema({ [field]: value }).toObject() as unknown as Row;
  return Object.prototype.hasOwnProperty.call(cast, field)
    ? clone(cast[field])
    : DROPPED;
}

type FakeSession = {
  readonly fake: 'admin-accounts-session';
  undo: Array<() => void>;
  open: boolean;
};

type QueryState = {
  projection?: string;
  lean: boolean;
  session?: FakeSession;
  skip?: number;
  limit?: number;
};

/** A chainable query: `select`, `lean`, `session`, `skip`, `limit`, then `exec` runs it. */
class FakeQuery {
  private readonly state: QueryState = { lean: false };
  constructor(private readonly run: (state: QueryState) => Promise<unknown>) {}
  select(projection: string): this {
    this.state.projection = projection;
    return this;
  }
  lean(): this {
    this.state.lean = true;
    return this;
  }
  session(session: FakeSession): this {
    this.state.session = session;
    return this;
  }
  skip(skip: number): this {
    this.state.skip = skip;
    return this;
  }
  limit(limit: number): this {
    this.state.limit = limit;
    return this;
  }
  exec(): Promise<unknown> {
    return this.run(this.state);
  }
}

const ROSTER_LOCK_COLLECTION = 'admin_security_locks';

export function fakeAdminAccountsStore() {
  let rows: Row[] = [];
  let locks: Row[] = [];
  /** The rows as they were when the running transaction began. */
  let before: Row[] | null = null;
  const calls: Array<{ method: string; args: unknown[] }> = [];

  /** The rows a read sees: its transaction's own, or those from before it. */
  const visible = (session?: FakeSession): Row[] =>
    before && !(session?.fake === 'admin-accounts-session' && session.open)
      ? before
      : rows;
  /** A lean read's answer: the stored row as it is, less what it leaves out. */
  const leanRow = (row: Row, projection?: string): Row => {
    const copy = clone(row) as Row;
    if (projection === '-password') delete copy.password;
    return copy;
  };

  /** A hydrated read's answer: a real document of the stored row. */
  const hydrate = (row: Row, projection?: string) => {
    const copy = clone(row) as Row;
    if (projection !== '+password') delete copy.password;
    return Schema.hydrate(copy);
  };

  /** Records a write's undo when it runs with an open transaction's session. */
  const write = (options: unknown, undo: () => void) => {
    const session = (options as { session?: FakeSession } | undefined)?.session;
    if (session?.fake === 'admin-accounts-session' && session.open) {
      session.undo.push(undo);
    }
  };

  const applyUpdate = (row: Row, update: Row): Row => {
    const operators = Object.keys(update).some((key) => key.startsWith('$'))
      ? update
      : { $set: update };
    const next = clone(row) as Row;
    for (const [operator, fields] of Object.entries(operators)) {
      for (const [field, value] of Object.entries(fields as Row)) {
        if (operator === '$set') {
          const cast = castField(field, value);
          if (cast !== DROPPED) next[field] = cast;
        } else if (operator === '$inc') {
          if (!(field in next)) next[field] = value;
          else if (typeof next[field] === 'number') {
            next[field] = (next[field] as number) + (value as number);
          } else {
            throw Object.assign(
              new Error(`Cannot apply $inc to a value of non-numeric type`),
              { code: 14 },
            );
          }
        } else {
          throw new Error(
            `the in-memory admin accounts store has no ${operator}`,
          );
        }
      }
    }
    // The schema's timestamps stamp every update.
    next.updatedAt = new Date();
    return next;
  };

  /** Refuses a write option this stand-in does not model. */
  const refuseOptions = (options: unknown, known: readonly string[]) => {
    for (const key of Object.keys((options ?? {}) as Row)) {
      if (!known.includes(key)) {
        throw new Error(`the in-memory admin accounts store has no ${key}`);
      }
    }
  };

  const replaceAt = (index: number, next: Row, options: unknown) => {
    const before = rows[index];
    rows[index] = next;
    write(options, () => {
      const at = rows.indexOf(next);
      if (at >= 0) rows[at] = before;
    });
  };

  const model = {
    findOne(filter: Row) {
      calls.push({ method: 'findOne', args: [filter] });
      return new FakeQuery(async ({ projection }) => {
        const row = rows.find((candidate) => matches(candidate, filter));
        return row ? hydrate(row, projection) : null;
      });
    },
    findById(id: unknown) {
      calls.push({ method: 'findById', args: [id] });
      return new FakeQuery(async ({ projection, lean, session }) => {
        const wanted = castId(id);
        const row = visible(session).find((candidate) =>
          same(candidate._id, wanted),
        );
        if (!row) return null;
        return lean ? leanRow(row, projection) : hydrate(row, projection);
      });
    },
    countDocuments(filter: Row) {
      calls.push({ method: 'countDocuments', args: [filter] });
      return new FakeQuery(
        async ({ session }) =>
          visible(session).filter((row) => matches(row, filter)).length,
      );
    },
    find(filter: Row = {}, projection?: Record<string, 1>) {
      calls.push({ method: 'find', args: [filter, projection] });
      return new FakeQuery(
        async ({ lean, projection: selected, skip, limit }) => {
          const found = rows
            .filter((candidate) => matches(candidate, filter))
            .slice(
              skip ?? 0,
              limit === undefined ? undefined : (skip ?? 0) + limit,
            );
          if (!lean) return found.map((row) => hydrate(row, selected));
          if (selected !== undefined) {
            return found.map((row) => leanRow(row, selected));
          }
          return found.map((row) => {
            const out: Row = { _id: row._id };
            for (const field of Object.keys(projection ?? {})) {
              if (field in row) out[field] = clone(row[field]);
            }
            return out;
          });
        },
      );
    },
    async create(fields: Row) {
      calls.push({ method: 'create', args: [fields] });
      const doc = new Schema(fields);
      await doc.validate();
      if (rows.some((row) => row.email === doc.email)) {
        throw Object.assign(
          new Error(
            'E11000 duplicate key error collection: useradmins index: email_1',
          ),
          { code: 11000 },
        );
      }
      const now = new Date();
      doc.set({ createdAt: now, updatedAt: now, __v: 0 });
      const row = clone(doc.toObject()) as Row;
      rows.push(row);
      return doc;
    },
    findByIdAndUpdate(id: unknown, update: Row, options: Row) {
      calls.push({ method: 'findByIdAndUpdate', args: [id, update, options] });
      return new FakeQuery(async () => {
        refuseOptions(options, ['returnDocument']);
        const wanted = castId(id);
        const index = rows.findIndex((row) => same(row._id, wanted));
        if (index < 0) return null;
        const before = rows[index];
        const next = applyUpdate(before, update);
        replaceAt(index, next, options);
        return hydrate(options?.returnDocument === 'after' ? next : before);
      });
    },
    deleteOne(filter: Row) {
      calls.push({ method: 'deleteOne', args: [filter] });
      return new FakeQuery(async () => {
        const cast = castFilter(filter);
        const index = rows.findIndex((row) => matches(row, cast));
        if (index >= 0) rows.splice(index, 1);
        return { acknowledged: true, deletedCount: index >= 0 ? 1 : 0 };
      });
    },
    findOneAndUpdate(filter: Row, update: Row, options: Row) {
      calls.push({
        method: 'findOneAndUpdate',
        args: [filter, update, options],
      });
      return new FakeQuery(async ({ projection }) => {
        refuseOptions(options, ['returnDocument', 'session']);
        const cast = castFilter(filter);
        const index = rows.findIndex((row) => matches(row, cast));
        if (index < 0) return null;
        const previous = rows[index];
        const next = applyUpdate(previous, update);
        replaceAt(index, next, options);
        return hydrate(
          options?.returnDocument === 'after' ? next : previous,
          projection,
        );
      });
    },
    findOneAndDelete(filter: Row, options: Row) {
      calls.push({ method: 'findOneAndDelete', args: [filter, options] });
      return new FakeQuery(async ({ projection }) => {
        refuseOptions(options, ['session']);
        const cast = castFilter(filter);
        const index = rows.findIndex((row) => matches(row, cast));
        if (index < 0) return null;
        const [deleted] = rows.splice(index, 1);
        write(options, () => {
          rows.splice(Math.min(index, rows.length), 0, deleted);
        });
        return hydrate(deleted, projection);
      });
    },
    updateOne(filter: Row, update: Row, options?: Row) {
      calls.push({ method: 'updateOne', args: [filter, update, options] });
      return new FakeQuery(async () => {
        refuseOptions(options, ['session']);
        const cast = castFilter(filter);
        const index = rows.findIndex((row) => matches(row, cast));
        if (index < 0) {
          return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
        }
        replaceAt(index, applyUpdate(rows[index], update), options);
        return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
      });
    },
  };

  /** The connection `MongoTransactionAdapter` takes: one session per run. */
  const connection = {
    async startSession() {
      const session: FakeSession & {
        withTransaction(work: () => Promise<unknown>): Promise<void>;
        endSession(): Promise<void>;
      } = {
        fake: 'admin-accounts-session',
        undo: [],
        open: false,
        async withTransaction(work) {
          session.open = true;
          session.undo = [];
          before = rows.map((row) => clone(row) as Row);
          try {
            await work();
          } catch (error) {
            for (const undo of session.undo.reverse()) undo();
            throw error;
          } finally {
            session.open = false;
            session.undo = [];
            before = null;
          }
        },
        async endSession() {},
      };
      return session;
    },
    /** The roster lock's collection: one upsert with `$inc`, by `_id`. */
    collection(name: string) {
      if (name !== ROSTER_LOCK_COLLECTION) {
        throw new Error(`the in-memory admin accounts store has no ${name}`);
      }
      return {
        async findOneAndUpdate(filter: Row, update: Row, options: Row) {
          calls.push({
            method: 'lock.findOneAndUpdate',
            args: [filter, update, options],
          });
          refuseOptions(options, ['upsert', 'session']);
          const keys = Object.keys(filter);
          const ops = Object.keys(update);
          if (keys.join() !== '_id' || ops.join() !== '$inc') {
            throw new Error('the in-memory roster lock takes an $inc by _id');
          }
          const index = locks.findIndex((lock) => lock._id === filter._id);
          const previous = index >= 0 ? locks[index] : null;
          if (!previous && options.upsert !== true) return null;
          const next = { ...(previous ?? { _id: filter._id }) } as Row;
          for (const [field, by] of Object.entries(update.$inc as Row)) {
            next[field] =
              ((next[field] as number | undefined) ?? 0) + (by as number);
          }
          if (previous) locks[index] = next;
          else locks.push(next);
          write(options, () => {
            const at = locks.indexOf(next);
            if (at < 0) return;
            if (previous) locks[at] = previous;
            else locks.splice(at, 1);
          });
          return previous ? { ...previous } : null;
        },
      };
    },
  };

  return {
    model,
    connection,
    calls,
    clear(): void {
      rows = [];
      locks = [];
      calls.length = 0;
    },
    insert(stored: Row[]): void {
      for (const row of stored) {
        const email = row.email ?? null;
        if (rows.some((held) => (held.email ?? null) === email)) {
          throw Object.assign(
            new Error(
              'E11000 duplicate key error collection: useradmins index: email_1',
            ),
            { code: 11000 },
          );
        }
        rows.push(clone(row) as Row);
      }
    },
    stored(): Row[] {
      return rows.map((row) => clone(row) as Row);
    },
    storedLocks(): Row[] {
      return locks.map((lock) => ({ ...lock }));
    },
  };
}

/** A model whose every call fails, as a store that is down. */
export function brokenAdminAccountsModel() {
  const down = () =>
    new FakeQuery(() =>
      Promise.reject(new Error(BROKEN_ADMIN_ACCOUNTS_STORE_MESSAGE)),
    );
  return {
    findOne: down,
    findById: down,
    find: down,
    findByIdAndUpdate: down,
    deleteOne: down,
    updateOne: down,
    countDocuments: down,
    findOneAndUpdate: down,
    findOneAndDelete: down,
    create: () =>
      Promise.reject(new Error(BROKEN_ADMIN_ACCOUNTS_STORE_MESSAGE)),
  };
}

/** A connection whose roster lock collection fails every write (#6402 Part 19). */
export function brokenAdminAccountsConnection() {
  return {
    collection: () => ({
      findOneAndUpdate: () =>
        Promise.reject(new Error(BROKEN_ADMIN_ACCOUNTS_STORE_MESSAGE)),
    }),
  };
}
