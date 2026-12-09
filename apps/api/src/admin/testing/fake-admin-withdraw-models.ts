import { isDeepStrictEqual } from 'node:util';

import mongoose, { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import type { AdminWithdrawStore } from '../admin-withdraw.port.contract';

/**
 * In-memory stand-ins for the two models `MongoAdminWithdrawAdapter` holds
 * (Withdraw and User), and for the connection the real
 * `MongoTransactionAdapter` opens sessions on, so the REAL adapter and the
 * real transaction adapter run the port's contract in CI, where the
 * real-MongoDB specs skip (#6405 Part 32d, Part 32e1).
 *
 * Each model answers exactly the calls the adapter sends, the way Mongoose 9
 * answers them, and refuses any other method, any chain step it does not
 * send, and any argument more than the adapter passes:
 * - Withdraw: `distinct('user_id', filter)`, awaited as it is;
 *   `countDocuments(filter)` with `exec`; `find(filter)` with `select`,
 *   `populate`, `skip`, `limit`, `sort`, `session`, `lean` and `exec`;
 *   `findById(id)` with `session` and `exec`; `findOneAndUpdate(filter,
 *   update, { returnDocument: 'after', session })` with `exec`; and
 *   `updateMany(filter, update, { session })` with `exec`.
 * - User: `find(filter)` with `select`, `lean` and `exec`.
 * - A filter is read by `mongoFilterMatches` (equality with null matching a
 *   missing field, `$in`, `$or`, `$and`, `$regex` with `$options`), which
 *   compares within one type, as MongoDB does: an ObjectId matches only an
 *   equal ObjectId.
 * - A select is a space-separated list. A list of `+path` entries only adds
 *   those paths to a default read; any other list keeps `_id` and the named
 *   fields. A read with no select, or with only `+path` entries, leaves out
 *   every path the withdrawal schema marks `select: false` and the list
 *   does not add, as Mongoose does for lean and hydrated reads alike.
 * - A sort takes `createdAt` only (1 or -1), and keeps the stored order
 *   between equal dates. A read with no sort answers the stored order.
 * - A lean read answers rows as stored. Any other read answers documents
 *   hydrated through the real schema, so the adapter's own `toObject()` runs
 *   as on MongoDB. `populate('user_id', fields)` sets each document's
 *   `user_id` to the member with that `_id`, hydrated through the real member
 *   schema with only those fields selected (so a selected path the member
 *   lacks reads as its default), or to null when no member has it. A lean
 *   read that populates sets the member's stored fields alone, with no
 *   default, as Mongoose's lean populate does.
 * - An update takes `$set` and `$unset` of paths the withdrawal schema
 *   declares (any other path or operator is refused). Each `$set` value is
 *   cast to its path's type by the real schema (`castObject`), `updatedAt`
 *   is stamped with Mongoose's clock (`mongoose.now()`), and each `$unset`
 *   path is removed, as Mongoose's update with timestamps sends it. A row the
 *   update leaves as it was is matched and not modified. The answer of
 *   `findOneAndUpdate` is the first matching row in the order stored, after
 *   the write, hydrated as a read is; null when none matches.
 * - Seeds and writes refuse what the schemas' unique keys refuse: a second
 *   `_id` in either store, a second member `id_firebase` (a missing one
 *   counts as null, as the key is not sparse), and a second pending manual
 *   withdrawal of one member (the partial key on `user_id`, `withdraw_mode`
 *   and `status`): MongoDB's duplicate key error (11000), with nothing of the
 *   write kept. The withdrawal schema's other unique keys are partial on
 *   fields the contract never stores.
 * - A session's transaction keeps its writes apart until it commits: a read
 *   in the session sees them (its rows are copied from the committed rows at
 *   its first use, as MongoDB takes its snapshot), a read outside it does
 *   not, a callback that throws leaves the stores as they were, and a commit
 *   applies only the rows the transaction wrote. A commit meets a write
 *   conflict, and the transaction runs again from the start (as the driver
 *   runs a transaction again after a transient error), when a row it wrote
 *   was committed by another transaction since its copy, or when its rows
 *   and the rows committed since would break the pending-manual key; after
 *   `RUNS_PER_TRANSACTION` runs it rejects with the conflict. Writes run only
 *   in a transaction. A call's session shows in `calls` as `IN_THE_RUN`.
 *
 * Every call is kept in `calls`, in the order made. A broken store fails
 * every call when it runs, never when it is built.
 */

type Row = Record<string, unknown>;

const KINDS: readonly AdminWithdrawStore[] = ['withdraws', 'users'];

export type FakeAdminWithdrawCall = {
  model: string;
  method: string;
  args: unknown[];
  chain: string[];
};

const STORE_DOWN = 'database unavailable';

/** How a session shows in a call's arguments. */
export const IN_THE_RUN = '<the run session>';

/** The partial unique key of the withdrawal schema the contract stores: one pending manual withdrawal per member. */
const MANUAL_PENDING_KEY = 'user_id_1_withdraw_mode_1_status_1';

/** How many times a fake transaction runs before a write conflict ends it. */
const RUNS_PER_TRANSACTION = 10;

/** MongoDB's write conflict: transient, so the driver runs the transaction again. */
const WRITE_CONFLICT = () =>
  Object.assign(
    new Error(
      'WriteConflict error: this operation conflicted with another operation',
    ),
    {
      name: 'MongoServerError',
      code: 112,
      codeName: 'WriteConflict',
      errorLabels: ['TransientTransactionError'],
    },
  );

/** True for the failure a broken store's call rejects with. */
export function isFakeStoreFailure(error: unknown): boolean {
  return error instanceof Error && error.message === STORE_DOWN;
}

/** A model stand-in refuses what the adapter never sends, loudly. */
function refuse(what: string): never {
  throw new Error(`the fake admin withdraw models do not take ${what}`);
}

/** A deep copy: plain objects and lists copied, ObjectIds and dates kept as such. */
function copy<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Types.ObjectId) return value;
  if (value instanceof RegExp) return value;
  if (Array.isArray(value)) return value.map((item) => copy(item)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, copy(inner)]),
    ) as T;
  }
  return value;
}

/** A value as a call log keeps it: copied, with a fake session shown as `IN_THE_RUN`. */
function logged(value: unknown): unknown {
  if (value instanceof FakeSession) return IN_THE_RUN;
  if (value instanceof Date || value instanceof Types.ObjectId) return value;
  if (value instanceof RegExp) return value;
  if (Array.isArray(value)) return value.map((item) => logged(item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, logged(inner)]),
    );
  }
  return value;
}

/**
 * A session of `MongoTransactionAdapter` on the fake connection. Its
 * transaction stages writes on a copy of the committed rows, taken at its
 * first use, and its commit applies only the rows it wrote, or meets a
 * write conflict and runs the transaction again.
 */
class FakeSession {
  private staged: Record<AdminWithdrawStore, Row[]> | null = null;
  /** Each committed row as the copy saw it: a commit replaces a row with a new object. */
  private seen: Record<AdminWithdrawStore, Map<string, Row>> | null = null;
  private written: Record<AdminWithdrawStore, Set<string>> | null = null;
  active = false;

  constructor(
    readonly owner: object,
    private readonly committed: Record<AdminWithdrawStore, Row[]>,
  ) {}

  /** The rows the transaction reads and writes. */
  rows(kind: AdminWithdrawStore): Row[] {
    if (!this.active) refuse('a session outside its transaction');
    if (!this.staged) {
      this.seen = {
        withdraws: new Map(
          this.committed.withdraws.map((row) => [String(row._id), row]),
        ),
        users: new Map(
          this.committed.users.map((row) => [String(row._id), row]),
        ),
      };
      this.staged = {
        withdraws: this.committed.withdraws.map((row) => copy(row)),
        users: this.committed.users.map((row) => copy(row)),
      };
    }
    return this.staged[kind];
  }

  /** Marks a row as written by the transaction, so the commit applies it. */
  wrote(kind: AdminWithdrawStore, id: unknown): void {
    this.written![kind].add(String(id));
  }

  async withTransaction(fn: () => Promise<unknown>): Promise<unknown> {
    if (this.active) refuse('a transaction inside a transaction');
    for (let run = 1; ; run += 1) {
      this.begin();
      try {
        const result = await fn();
        this.commit();
        return result;
      } catch (error) {
        if (!isWriteConflict(error) || run >= RUNS_PER_TRANSACTION) {
          throw error;
        }
      } finally {
        this.end();
      }
    }
  }

  async endSession(): Promise<void> {
    this.end();
  }

  private begin(): void {
    this.active = true;
    this.staged = null;
    this.seen = null;
    this.written = { withdraws: new Set(), users: new Set() };
  }

  private end(): void {
    this.active = false;
    this.staged = null;
    this.seen = null;
    this.written = null;
  }

  /**
   * Applies the rows the transaction wrote, all or none: a write conflict
   * when another transaction committed one of them since the copy, or when
   * the rows after the commit would break the pending-manual key.
   */
  private commit(): void {
    const staged = this.staged;
    if (!staged || !this.seen || !this.written) return;
    const next: Record<AdminWithdrawStore, Row[]> = {
      withdraws: [...this.committed.withdraws],
      users: [...this.committed.users],
    };
    for (const kind of KINDS) {
      for (const id of this.written[kind]) {
        const row = staged[kind].find((one) => String(one._id) === id);
        if (!row) continue;
        const at = next[kind].findIndex((one) => String(one._id) === id);
        const now = at === -1 ? undefined : next[kind][at];
        if (now !== this.seen[kind].get(id)) throw WRITE_CONFLICT();
        if (at === -1) next[kind].push(copy(row));
        else next[kind][at] = copy(row);
      }
    }
    try {
      assertOneManualPending(next.withdraws);
    } catch {
      throw WRITE_CONFLICT();
    }
    for (const kind of KINDS) {
      this.committed[kind].splice(
        0,
        this.committed[kind].length,
        ...next[kind],
      );
    }
  }
}

function isWriteConflict(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 112;
}

/**
 * Runs `fn` with Mongoose's clock (`mongoose.now()`, which stamps
 * `updatedAt` on an update, and which the fake stamps with too) held at
 * `at`, and lets it go when `fn` settles.
 */
export async function withFrozenMongooseClock<T>(
  at: Date,
  fn: () => Promise<T>,
): Promise<T> {
  const clock = jest
    .spyOn(mongoose, 'now')
    .mockImplementation(() => new Date(at.getTime()));
  try {
    return await fn();
  } finally {
    clock.mockRestore();
  }
}

/** Documents made through the real schemas, on a connection that never opens. */
let schemaModels:
  | { withdraws: mongoose.Model<Withdraw>; users: mongoose.Model<User> }
  | undefined;
function models() {
  if (!schemaModels) {
    const connection = mongoose.createConnection();
    schemaModels = {
      withdraws: connection.model<Withdraw>(Withdraw.name, WithdrawSchema),
      users: connection.model<User>(User.name, UserSchema),
    };
  }
  return schemaModels;
}

/** The withdrawal paths the schema leaves out of every default read, read from the schema. */
export const WITHDRAW_HIDDEN_PATHS: readonly string[] = (() => {
  const hidden: string[] = [];
  WithdrawSchema.eachPath((path, type) => {
    if ((type as { options?: { select?: unknown } }).options?.select === false)
      hidden.push(path);
  });
  return hidden;
})();

/**
 * A stored withdrawal as the withdrawal schema reads it back: the hydrated
 * document's `toObject()`.
 */
export function withdrawAsRead(row: Row): Row {
  return (
    models().withdraws.hydrate(copy(row)) as unknown as { toObject(): Row }
  ).toObject();
}

/** A row cut to what a select answers (see the file comment). */
function selected(row: Row, select: string | undefined): Row {
  const entries = (select ?? '').split(' ').filter(Boolean);
  const added = entries.filter((entry) => entry.startsWith('+'));
  if (entries.length > 0 && added.length !== entries.length) {
    if (added.length > 0) refuse(`the mixed select '${select}'`);
    if (entries.some((entry) => entry.startsWith('-'))) {
      refuse(`the exclusive select '${select}'`);
    }
    const keep = new Set(['_id', ...entries]);
    return Object.fromEntries(
      Object.entries(row)
        .filter(([key]) => keep.has(key))
        .map(([key, value]) => [key, copy(value)]),
    );
  }
  const shown = new Set(added.map((entry) => entry.slice(1)));
  const leftOut = WITHDRAW_HIDDEN_PATHS.filter((path) => !shown.has(path));
  return Object.fromEntries(
    Object.entries(row)
      .filter(([key]) => !leftOut.includes(key))
      .map(([key, value]) => [key, copy(value)]),
  );
}

/** Names a framework reads off a value to ask what it is, which a model stand-in answers with nothing. */
const PROBES = new Set([
  'then',
  'constructor',
  'prototype',
  'name',
  'length',
  'toJSON',
  'asymmetricMatch',
  '$$typeof',
  'nodeType',
  'onModuleInit',
  'onModuleDestroy',
  'onApplicationBootstrap',
  'onApplicationShutdown',
  'beforeApplicationShutdown',
]);

/** The chain steps each call takes, and how many arguments each step takes. */
const STEP_ARITY: Record<string, number> = {
  session: 1,
  select: 1,
  populate: 2,
  skip: 1,
  limit: 1,
  sort: 1,
  lean: 0,
};
const CHAINS: Record<string, readonly string[]> = {
  'Withdraw.distinct': [],
  'Withdraw.countDocuments': ['exec'],
  'Withdraw.find': [
    'select',
    'populate',
    'skip',
    'limit',
    'sort',
    'session',
    'lean',
    'exec',
  ],
  'Withdraw.findById': ['session', 'exec'],
  'Withdraw.findOneAndUpdate': ['exec'],
  'Withdraw.updateMany': ['exec'],
  'User.find': ['select', 'lean', 'exec'],
};

const DUPLICATE_KEY = (index: string) =>
  Object.assign(new Error(`E11000 duplicate key error index: ${index}`), {
    name: 'MongoServerError',
    code: 11000,
  });

export class FakeAdminWithdrawStore {
  readonly calls: FakeAdminWithdrawCall[] = [];
  private readonly committed: Record<AdminWithdrawStore, Row[]> = {
    withdraws: [],
    users: [],
  };

  readonly withdrawModel: unknown;
  readonly userModel: unknown;
  /** The connection `MongoTransactionAdapter` opens its sessions on. */
  readonly connection: { startSession(): Promise<FakeSession> };

  private constructor(private readonly down: boolean) {
    this.withdrawModel = this.withdraws();
    this.userModel = this.users();
    this.connection = {
      startSession: async () => new FakeSession(this, this.committed),
    };
  }

  static working(): FakeAdminWithdrawStore {
    return new FakeAdminWithdrawStore(false);
  }

  static broken(): FakeAdminWithdrawStore {
    return new FakeAdminWithdrawStore(true);
  }

  /** Empties the stores and the call log. */
  reset(): void {
    for (const kind of KINDS) this.committed[kind].length = 0;
    this.calls.length = 0;
  }

  /** Stores rows exactly as given, in the order given; a row a unique key refuses stores nothing. */
  insert(kind: AdminWithdrawStore, rows: readonly Row[]): void {
    for (const row of rows) {
      const kept = this.committed[kind];
      const clash = (field: string, value: unknown) =>
        kept.some((other) =>
          mongoFilterMatches(other, { [field]: value as never }),
        );
      if (!(row._id instanceof Types.ObjectId)) {
        refuse(`a seed whose _id is not an ObjectId`);
      }
      if (clash('_id', row._id)) throw DUPLICATE_KEY('_id_');
      if (kind === 'users') {
        if (clash('id_firebase', row.id_firebase ?? null)) {
          throw DUPLICATE_KEY('id_firebase_1');
        }
      }
      if (kind === 'withdraws') assertOneManualPending([...kept, row]);
      kept.push(copy(row));
    }
  }

  /** The rows of a store as stored, in the order stored. */
  rows(kind: AdminWithdrawStore): Row[] {
    return this.committed[kind].map((row) => copy(row));
  }

  private failIfDown(): void {
    if (this.down) throw new Error(STORE_DOWN);
  }

  /** A model stand-in: only the named methods; framework probes read as nothing. */
  private model(name: string, methods: Record<string, unknown>): unknown {
    const target = Object.assign(function model() {}, methods);
    return new Proxy(target, {
      get(on, key) {
        if (typeof key === 'string' && key in methods) return methods[key];
        if (typeof key !== 'string' || PROBES.has(key)) return undefined;
        return () => refuse(`${name}.${key}`);
      },
      apply() {
        return refuse(`${name} called as a function`);
      },
      construct() {
        return refuse(`new ${name}`);
      },
    });
  }

  private log(model: string, method: string, args: unknown[]) {
    const call: FakeAdminWithdrawCall = {
      model,
      method,
      args: args.map((arg) => logged(arg)),
      chain: [],
    };
    this.calls.push(call);
    return call;
  }

  /** A query: its chain steps are kept in order, and it runs at `exec` or when awaited. */
  private query(
    call: FakeAdminWithdrawCall,
    run: (steps: Map<string, unknown[]>) => unknown,
  ) {
    const steps = new Map<string, unknown[]>();
    const go = async () => {
      this.failIfDown();
      return run(steps);
    };
    const allowed = CHAINS[`${call.model}.${call.method}`];
    const query: Record<string, unknown> = {};
    for (const step of allowed) {
      if (step === 'exec') continue;
      query[step] = (...args: unknown[]) => {
        if (steps.has(step)) refuse(`a second ${step}`);
        if (args.length !== STEP_ARITY[step]) {
          refuse(`${step} with ${args.length} arguments`);
        }
        if (step === 'session' && !(args[0] instanceof FakeSession)) {
          refuse('a session that is not a fake session');
        }
        call.chain.push(step);
        steps.set(step, args);
        return query;
      };
    }
    if (allowed.includes('exec')) {
      query.exec = (...args: unknown[]) => {
        if (args.length > 0) refuse('an argument to exec');
        call.chain.push('exec');
        return go();
      };
    }
    query.then = (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => {
      call.chain.push('then');
      return go().then(onFulfilled, onRejected);
    };
    return query;
  }

  /**
   * The rows a call reads: the session's transaction's rows when it passed
   * a session, the committed rows otherwise. Checked when the call runs, so
   * a broken store fails first.
   */
  private view(kind: AdminWithdrawStore, session?: unknown): Row[] {
    if (session === undefined) return this.committed[kind];
    if (!(session instanceof FakeSession) || session.owner !== this) {
      refuse('a session of another store');
    }
    return session.rows(kind);
  }

  private matching(
    kind: AdminWithdrawStore,
    filter: unknown,
    session?: unknown,
  ): Row[] {
    if (!filter || typeof filter !== 'object' || Array.isArray(filter)) {
      refuse(`the filter ${String(filter)}`);
    }
    return this.view(kind, session).filter((row) =>
      mongoFilterMatches(row, filter as Row),
    );
  }

  /**
   * An update in the run of `session`: each matching row is updated (all of
   * them, or the first in the order stored), the withdrawal schema's unique
   * keys are checked over the run's rows, and the rows the update changed
   * are staged. A refused write keeps nothing.
   */
  private updateInRun(
    filter: unknown,
    update: unknown,
    session: unknown,
    many: boolean,
  ): { matched: Row[]; modified: number } {
    if (!(session instanceof FakeSession)) refuse('a write without a session');
    const rows = this.view('withdraws', session);
    const found = this.matching('withdraws', filter, session);
    const matched = many ? found : found.slice(0, 1);
    const next = matched.map((row) => updated(row, update));
    const after = rows.map((row) => {
      const at = matched.indexOf(row);
      return at === -1 ? row : next[at];
    });
    assertOneManualPending(after);
    // A matched row the update leaves as it was is counted and not written,
    // as MongoDB skips a write that changes nothing: it stages nothing, so
    // it never meets a write conflict at the commit.
    let modified = 0;
    matched.forEach((row, at) => {
      if (isDeepStrictEqual(row, next[at])) return;
      modified += 1;
      rows[rows.indexOf(row)] = next[at];
      session.wrote('withdraws', row._id);
    });
    return { matched: next, modified };
  }

  private withdraws(): unknown {
    return this.model('Withdraw', {
      distinct: (...args: unknown[]) => {
        if (args.length !== 2) refuse(`distinct with ${args.length} arguments`);
        if (args[0] !== 'user_id') refuse(`distinct of ${String(args[0])}`);
        const call = this.log('Withdraw', 'distinct', args);
        return this.query(call, () => {
          const values: unknown[] = [];
          for (const row of this.matching('withdraws', args[1])) {
            const value = row.user_id;
            if (Array.isArray(value)) refuse('a distinct over a list');
            if (value === undefined) continue;
            if (
              !values.some((seen) =>
                mongoFilterMatches({ seen }, { seen: value as never }),
              )
            ) {
              values.push(copy(value));
            }
          }
          return values;
        });
      },
      countDocuments: (...args: unknown[]) => {
        if (args.length !== 1) {
          refuse(`countDocuments with ${args.length} arguments`);
        }
        const call = this.log('Withdraw', 'countDocuments', args);
        return this.query(
          call,
          () => this.matching('withdraws', args[0]).length,
        );
      },
      find: (...args: unknown[]) => {
        if (args.length !== 1) refuse(`find with ${args.length} arguments`);
        const call = this.log('Withdraw', 'find', args);
        return this.query(call, (steps) => {
          let rows = this.matching(
            'withdraws',
            args[0],
            steps.get('session')?.[0],
          );
          const sort = steps.get('sort')?.[0];
          if (sort !== undefined) rows = sortedByCreatedAt(rows, sort);
          const skip = steps.get('skip')?.[0];
          const limit = steps.get('limit')?.[0];
          if (skip !== undefined) rows = rows.slice(whole(skip, 'skip'));
          if (limit !== undefined && whole(limit, 'limit') > 0) {
            rows = rows.slice(0, limit as number);
          }
          const given = steps.get('select')?.[0];
          if (given !== undefined && typeof given !== 'string') {
            refuse('a select that is not a field list');
          }
          const select = given as string | undefined;
          const shown = rows.map((row) => selected(row, select));
          const populate = steps.get('populate');
          if (steps.has('lean')) {
            if (populate) {
              for (const row of shown) this.populateMember(row, populate, true);
            }
            return shown;
          }
          return shown.map((row) => {
            const document = models().withdraws.hydrate(row);
            if (populate) this.populateMember(document, populate, false);
            return document;
          });
        });
      },
      ...this.withdrawRunCalls(),
    });
  }

  /** `findById`, `findOneAndUpdate` and `updateMany`, the approval transaction's calls. */
  private withdrawRunCalls(): Record<string, unknown> {
    return {
      findById: (...args: unknown[]) => {
        if (args.length !== 1) refuse(`findById with ${args.length} arguments`);
        const call = this.log('Withdraw', 'findById', args);
        return this.query(call, (steps) => {
          const [found] = this.matching(
            'withdraws',
            { _id: args[0] },
            steps.get('session')?.[0],
          );
          return found
            ? models().withdraws.hydrate(selected(found, undefined))
            : null;
        });
      },
      findOneAndUpdate: (...args: unknown[]) => {
        if (args.length !== 3) {
          refuse(`findOneAndUpdate with ${args.length} arguments`);
        }
        const options = runOptions(args[2], ['returnDocument', 'session']);
        if (options.returnDocument !== 'after') {
          refuse(`returnDocument ${String(options.returnDocument)}`);
        }
        const call = this.log('Withdraw', 'findOneAndUpdate', args);
        return this.query(call, () => {
          const { matched } = this.updateInRun(
            args[0],
            args[1],
            options.session,
            false,
          );
          return matched[0]
            ? models().withdraws.hydrate(selected(matched[0], undefined))
            : null;
        });
      },
      updateMany: (...args: unknown[]) => {
        if (args.length !== 3) {
          refuse(`updateMany with ${args.length} arguments`);
        }
        const options = runOptions(args[2], ['session']);
        const call = this.log('Withdraw', 'updateMany', args);
        return this.query(call, () => {
          const { matched, modified } = this.updateInRun(
            args[0],
            args[1],
            options.session,
            true,
          );
          return {
            acknowledged: true,
            matchedCount: matched.length,
            modifiedCount: modified,
            upsertedCount: 0,
            upsertedId: null,
          };
        });
      },
    };
  }

  /**
   * `populate('user_id', fields)` on one withdrawal: a hydrated member on a
   * document, or the member's stored fields alone (no default) on a lean row.
   */
  private populateMember(
    document: unknown,
    args: unknown[],
    lean: boolean,
  ): void {
    const [path, fields] = args;
    if (path !== 'user_id') refuse(`a populate of ${String(path)}`);
    if (typeof fields !== 'string') refuse('a populate without a field list');
    const wanted = fields.split(' ').filter(Boolean);
    if (wanted.some((field) => /^[+-]/.test(field))) {
      refuse(`the populate fields '${fields}'`);
    }
    const target = document as { user_id: unknown };
    const found = this.committed.users.find((user) =>
      mongoFilterMatches(user, { _id: target.user_id as never }),
    );
    if (!found) {
      target.user_id = null;
      return;
    }
    const keep = new Set(['_id', ...wanted]);
    const projection = Object.fromEntries([...keep].map((field) => [field, 1]));
    const row = Object.fromEntries(
      Object.entries(found)
        .filter(([key]) => keep.has(key))
        .map(([key, value]) => [key, copy(value)]),
    );
    target.user_id = lean ? row : models().users.hydrate(row, projection);
  }

  private users(): unknown {
    return this.model('User', {
      find: (...args: unknown[]) => {
        if (args.length !== 1) refuse(`find with ${args.length} arguments`);
        const call = this.log('User', 'find', args);
        return this.query(call, (steps) => {
          if (!steps.has('lean')) refuse('a member read that is not lean');
          const select = steps.get('select')?.[0];
          if (typeof select !== 'string') {
            refuse('a member read without a field list');
          }
          const keep = new Set(['_id', ...select.split(' ').filter(Boolean)]);
          return this.matching('users', args[0]).map((row) =>
            Object.fromEntries(
              Object.entries(row)
                .filter(([key]) => keep.has(key))
                .map(([key, value]) => [key, copy(value)]),
            ),
          );
        });
      },
    });
  }
}

/** A skip or limit: a whole number of rows, zero or more. */
function whole(value: unknown, step: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    refuse(`the ${step} ${String(value)}`);
  }
  return value;
}

/** `sort({ createdAt: 1 | -1 })`; equal dates keep the stored order. */
function sortedByCreatedAt(rows: readonly Row[], sort: unknown): Row[] {
  const keys = sort && typeof sort === 'object' ? Object.keys(sort) : [];
  const direction = (sort as Row | undefined)?.createdAt;
  if (keys.length !== 1 || (direction !== 1 && direction !== -1)) {
    refuse(`the sort ${JSON.stringify(sort)}`);
  }
  const time = (row: Row) =>
    row.createdAt instanceof Date
      ? row.createdAt.getTime()
      : refuse('a sort over a createdAt that is not a date');
  return [...rows].sort((a, b) => (time(a) - time(b)) * direction);
}

/** A write's options: exactly the keys given, a session among them. */
function runOptions(value: unknown, keys: readonly string[]): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    refuse(`the options ${String(value)}`);
  }
  const given = Object.keys(value);
  if (
    given.length !== keys.length ||
    given.some((key) => !keys.includes(key))
  ) {
    refuse(`the options ${given.join(', ')}`);
  }
  return value as Row;
}

/** A path the withdrawal schema declares, or a refusal. */
function declaredPath(path: string): string {
  if (path === '_id' || !WithdrawSchema.path(path)) {
    refuse(`an update of the path ${path}`);
  }
  return path;
}

/**
 * One withdrawal after an update, as Mongoose sends it with timestamps:
 * each `$set` value cast by the schema (a null kept as null), `updatedAt` stamped with
 * `mongoose.now()`, and each `$unset` path removed.
 */
function updated(row: Row, update: unknown): Row {
  if (!update || typeof update !== 'object' || Array.isArray(update)) {
    refuse(`the update ${String(update)}`);
  }
  const { $set, $unset, ...rest } = update as Row;
  if (Object.keys(rest).length > 0) {
    refuse(`the update operators ${Object.keys(rest).join(', ')}`);
  }
  if (!$set || typeof $set !== 'object') refuse('an update without $set');
  const set = Object.fromEntries(
    Object.keys($set).map((path) => {
      const value = ($set as Row)[path];
      if (value === undefined) refuse(`an undefined $set value at ${path}`);
      return [declaredPath(path), value];
    }),
  );
  const cast = models().withdraws.castObject(copy(set)) as unknown as Row;
  const next: Row = { ...copy(row) };
  // `castObject` leaves out a null value; an update stores it as null.
  for (const path of Object.keys(set)) {
    next[path] = set[path] === null ? null : cast[path];
  }
  next.updatedAt = mongoose.now();
  for (const path of Object.keys(($unset as Row | undefined) ?? {})) {
    delete next[declaredPath(path)];
  }
  return next;
}

/** Refuses a second pending manual withdrawal of one member, as the schema's partial unique key does. */
function assertOneManualPending(rows: readonly Row[]): void {
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.withdraw_mode !== 'manual' || row.status !== 'pending') continue;
    const owner = `${typeof row.user_id}:${String(row.user_id)}`;
    if (seen.has(owner)) throw DUPLICATE_KEY(MANUAL_PENDING_KEY);
    seen.add(owner);
  }
}
