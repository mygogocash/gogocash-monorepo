import mongoose, { Types } from 'mongoose';

import { AdminRoleRecord, AdminRoleRecordSchema } from '../admin-role.schema';

/**
 * #6402 Part 18: an in-memory stand-in for the two models
 * `MongoAdminRolesAdapter` holds (the role catalog and the admin accounts it
 * counts by role) and for the connection its transaction runner takes, so the
 * roles port's contract runs on the real adapter in CI, where the
 * real-MongoDB spec skips.
 *
 * It answers the calls the adapter makes, the way the models and MongoDB do:
 * - the catalog schema is the real one, on a Mongoose instance with no
 *   connection: `create` builds and validates a real document and stores its
 *   `toObject()` with the times and the version key, and each `$set` value is
 *   cast by the schema (a field it does not know is dropped);
 * - a filter is field equality only, with no casts; a field the row lacks
 *   matches nothing but `null`;
 * - `roleId` is unique: a create, an upsert or a stored row of a role id
 *   already stored fails with MongoDB's duplicate-key error (11000);
 * - a lean read answers plain copies of the stored rows (its projection only,
 *   with `_id`); a read that is not lean answers hydrated documents;
 * - `sort` takes one field, ascending or descending; rows otherwise keep
 *   their stored order;
 * - `updateOne` with `upsert` adds a row of the filter's fields and the
 *   `$set` when none matches; every update stamps `updatedAt`, as the
 *   schema's timestamps do;
 * - `findOneAndUpdate` answers the row from before the write unless asked
 *   for the one after (`returnDocument: 'after'`), as Mongoose does;
 * - `aggregate` takes one `$group` by a field with a `$sum: 1` count; a row
 *   without the field, or with a null one, counts under null;
 * - a write made with the session of a running transaction is undone when
 *   the transaction fails; a write without it is not.
 * A filter or update operator, a pipeline stage or a write option that the
 * adapter never sends is refused with an error, so a mutant that sends one
 * fails here for that reason; the real-MongoDB spec is the judge of such a
 * mutant.
 */
type Row = Record<string, unknown>;

export const BROKEN_ADMIN_ROLES_STORE_MESSAGE =
  'the in-memory admin roles store is down';

const offline = new mongoose.Mongoose();
const Catalog = offline.model<AdminRoleRecord>(
  AdminRoleRecord.name,
  AdminRoleRecordSchema.clone(),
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

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, wanted]) => {
    if (key.startsWith('$')) {
      throw new Error(`the in-memory admin roles store has no ${key}`);
    }
    if (
      wanted !== null &&
      typeof wanted === 'object' &&
      !(wanted instanceof Types.ObjectId)
    ) {
      throw new Error('the in-memory admin roles store takes equality only');
    }
    const has = Object.prototype.hasOwnProperty.call(row, key);
    if (wanted === null || wanted === undefined) {
      return !has || row[key] === null || row[key] === undefined;
    }
    return has && row[key] === wanted;
  });
}

const DROPPED = Symbol('a field the schema does not know');

/** `value` for `field` as the schema casts it, or DROPPED. */
function castField(field: string, value: unknown): unknown {
  const cast = new Catalog({ [field]: value }).toObject() as unknown as Row;
  return Object.prototype.hasOwnProperty.call(cast, field)
    ? clone(cast[field])
    : DROPPED;
}

function duplicateRoleId(): Error {
  return Object.assign(
    new Error(
      'E11000 duplicate key error collection: admin_roles index: roleId_1',
    ),
    { code: 11000 },
  );
}

type FakeSession = {
  readonly fake: 'admin-roles-session';
  undo: Array<() => void>;
  open: boolean;
};

type QueryState = {
  projection?: Record<string, number>;
  sort?: Record<string, number>;
  lean: boolean;
};

/** A chainable query: `select`, `sort`, `lean`, then `exec` runs it. */
class FakeQuery {
  private readonly state: QueryState = { lean: false };
  constructor(private readonly run: (state: QueryState) => Promise<unknown>) {}
  select(projection: Record<string, number>): this {
    this.state.projection = projection;
    return this;
  }
  sort(sort: Record<string, number>): this {
    this.state.sort = sort;
    return this;
  }
  lean(): this {
    this.state.lean = true;
    return this;
  }
  exec(): Promise<unknown> {
    return this.run(this.state);
  }
  then<R1, R2>(
    onFulfilled?: (value: unknown) => R1 | PromiseLike<R1>,
    onRejected?: (reason: unknown) => R2 | PromiseLike<R2>,
  ): Promise<R1 | R2> {
    return this.exec().then(onFulfilled, onRejected);
  }
}

/** A read's answer for one stored row, as the query state asks for it. */
function answer(row: Row, state: QueryState): unknown {
  if (!state.lean) return Catalog.hydrate(clone(row) as Row);
  if (!state.projection) return clone(row);
  const out: Row = { _id: row._id };
  for (const [field, on] of Object.entries(state.projection)) {
    if (on !== 1) {
      throw new Error('the in-memory admin roles store takes inclusions only');
    }
    if (field in row) out[field] = clone(row[field]);
  }
  return out;
}

function sorted(rows: Row[], sort?: Record<string, number>): Row[] {
  if (!sort) return rows;
  const entries = Object.entries(sort);
  if (entries.length !== 1) {
    throw new Error('the in-memory admin roles store sorts by one field');
  }
  const [[field, direction]] = entries;
  return [...rows].sort((a, b) => {
    const left = String(a[field] ?? '');
    const right = String(b[field] ?? '');
    const order = left < right ? -1 : left > right ? 1 : 0;
    return direction === -1 ? -order : order;
  });
}

/** Refuses a write option this stand-in does not model. */
function refuseOptions(options: unknown, known: readonly string[]): void {
  for (const key of Object.keys((options ?? {}) as Row)) {
    if (!known.includes(key)) {
      throw new Error(`the in-memory admin roles store has no ${key}`);
    }
  }
}

export function fakeAdminRolesStore() {
  let roles: Row[] = [];
  let accounts: Row[] = [];

  /** Records a write's undo when it runs with an open transaction's session. */
  const write = (options: unknown, undo: () => void) => {
    const session = (options as { session?: FakeSession } | undefined)?.session;
    if (session?.fake === 'admin-roles-session' && session.open) {
      session.undo.push(undo);
    }
  };

  const applySet = (row: Row, update: Row): Row => {
    const next = clone(row) as Row;
    for (const [operator, fields] of Object.entries(update)) {
      if (operator !== '$set') {
        throw new Error(`the in-memory admin roles store has no ${operator}`);
      }
      for (const [field, value] of Object.entries(fields as Row)) {
        const cast = castField(field, value);
        if (cast !== DROPPED) next[field] = cast;
      }
    }
    if (
      next.roleId !== row.roleId &&
      roles.some((held) => held.roleId === next.roleId)
    ) {
      throw duplicateRoleId();
    }
    next.updatedAt = new Date();
    return next;
  };

  const replaceAt = (index: number, next: Row, options: unknown) => {
    const before = roles[index];
    roles[index] = next;
    write(options, () => {
      const at = roles.indexOf(next);
      if (at >= 0) roles[at] = before;
    });
  };

  const append = (row: Row, options: unknown) => {
    roles.push(row);
    write(options, () => {
      const at = roles.indexOf(row);
      if (at >= 0) roles.splice(at, 1);
    });
  };

  const roleModel = {
    find(filter: Row = {}) {
      return new FakeQuery(async (state) =>
        sorted(
          roles.filter((row) => matches(row, filter)),
          state.sort,
        ).map((row) => answer(row, state)),
      );
    },
    findOne(filter: Row) {
      return new FakeQuery(async (state) => {
        const row = roles.find((candidate) => matches(candidate, filter));
        return row ? answer(row, state) : null;
      });
    },
    exists(filter: Row) {
      return new FakeQuery(async () => {
        const row = roles.find((candidate) => matches(candidate, filter));
        return row ? { _id: row._id } : null;
      });
    },
    async create(docs: Row[], options: Row) {
      if (!Array.isArray(docs)) {
        throw new Error('the in-memory admin roles store creates from a list');
      }
      refuseOptions(options, ['session']);
      const created = [];
      for (const fields of docs) {
        const doc = new Catalog(fields);
        await doc.validate();
        if (roles.some((row) => row.roleId === doc.roleId)) {
          throw duplicateRoleId();
        }
        const now = new Date();
        doc.set({ createdAt: now, updatedAt: now, __v: 0 });
        append(clone(doc.toObject()) as Row, options);
        created.push(doc);
      }
      return created;
    },
    updateOne(filter: Row, update: Row, options?: Row) {
      return new FakeQuery(async () => {
        refuseOptions(options, ['upsert']);
        const index = roles.findIndex((row) => matches(row, filter));
        if (index >= 0) {
          replaceAt(index, applySet(roles[index], update), options);
          return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
        }
        if (options?.upsert !== true) {
          return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
        }
        const seed = applySet({ ...filter }, update);
        if (roles.some((row) => row.roleId === seed.roleId)) {
          throw duplicateRoleId();
        }
        const doc = new Catalog(seed);
        await doc.validate();
        const now = new Date();
        doc.set({ createdAt: now, updatedAt: now });
        append(clone(doc.toObject({ versionKey: false })) as Row, options);
        return {
          acknowledged: true,
          matchedCount: 0,
          modifiedCount: 0,
          upsertedCount: 1,
        };
      });
    },
    findOneAndUpdate(filter: Row, update: Row, options: Row) {
      return new FakeQuery(async (state) => {
        refuseOptions(options, ['returnDocument', 'session']);
        const index = roles.findIndex((row) => matches(row, filter));
        if (index < 0) return null;
        const before = roles[index];
        const next = applySet(before, update);
        replaceAt(index, next, options);
        return answer(
          options?.returnDocument === 'after' ? next : before,
          state,
        );
      });
    },
    deleteOne(filter: Row, options?: Row) {
      return new FakeQuery(async () => {
        refuseOptions(options, ['session']);
        const index = roles.findIndex((row) => matches(row, filter));
        if (index < 0) return { acknowledged: true, deletedCount: 0 };
        const [removed] = roles.splice(index, 1);
        write(options, () => {
          roles.splice(Math.min(index, roles.length), 0, removed);
        });
        return { acknowledged: true, deletedCount: 1 };
      });
    },
  };

  const userAdminModel = {
    aggregate(pipeline: Row[]) {
      return (async () => {
        if (pipeline.length !== 1 || !('$group' in pipeline[0])) {
          throw new Error('the in-memory admin roles store takes one $group');
        }
        const group = pipeline[0].$group as Row;
        const by = group._id;
        const sum = (group.count as Row | undefined)?.$sum;
        if (typeof by !== 'string' || !by.startsWith('$') || sum !== 1) {
          throw new Error(
            'the in-memory admin roles store groups by a field with a count',
          );
        }
        const field = by.slice(1);
        const counts = new Map<unknown, number>();
        for (const row of accounts) {
          const key = row[field] ?? null;
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        return [...counts].map(([key, count]) => ({ _id: key, count }));
      })();
    },
  };

  /** The connection `MongoTransactionAdapter` takes: one session per run. */
  const connection = {
    async startSession() {
      const session: FakeSession & {
        withTransaction(work: () => Promise<unknown>): Promise<void>;
        endSession(): Promise<void>;
      } = {
        fake: 'admin-roles-session',
        undo: [],
        open: false,
        async withTransaction(work) {
          session.open = true;
          session.undo = [];
          try {
            await work();
          } catch (error) {
            for (const undo of session.undo.reverse()) undo();
            throw error;
          } finally {
            session.open = false;
            session.undo = [];
          }
        },
        async endSession() {},
      };
      return session;
    },
  };

  return {
    roleModel,
    userAdminModel,
    connection,
    clear(): void {
      roles = [];
      accounts = [];
    },
    insertRoles(stored: Row[]): void {
      for (const row of stored) {
        if (roles.some((held) => held.roleId === row.roleId)) {
          throw duplicateRoleId();
        }
        roles.push(clone(row) as Row);
      }
    },
    insertAccounts(stored: Row[]): void {
      for (const row of stored) accounts.push(clone(row) as Row);
    },
    storedRoles(): Row[] {
      return roles.map((row) => clone(row) as Row);
    },
  };
}

/** The two models of a store that is down: every call fails. */
export function brokenAdminRolesModels() {
  const down = () =>
    new FakeQuery(() =>
      Promise.reject(new Error(BROKEN_ADMIN_ROLES_STORE_MESSAGE)),
    );
  return {
    roleModel: {
      find: down,
      findOne: down,
      exists: down,
      updateOne: down,
      findOneAndUpdate: down,
      deleteOne: down,
      create: () => Promise.reject(new Error(BROKEN_ADMIN_ROLES_STORE_MESSAGE)),
    },
    userAdminModel: {
      aggregate: () =>
        Promise.reject(new Error(BROKEN_ADMIN_ROLES_STORE_MESSAGE)),
    },
  };
}
