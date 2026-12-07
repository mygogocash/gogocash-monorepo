import mongoose, { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import type { AdminWithdrawStore } from '../admin-withdraw.port.contract';

/**
 * In-memory stand-ins for the two models `MongoAdminWithdrawAdapter` holds
 * (Withdraw and User), so the REAL adapter runs the port's contract in CI,
 * where the real-MongoDB specs skip (#6405 Part 32d).
 *
 * Each model answers exactly the calls the adapter sends, the way Mongoose 9
 * answers them, and refuses any other method, any chain step it does not
 * send, and any argument more than the adapter passes:
 * - Withdraw: `distinct('user_id', filter)`, awaited as it is;
 *   `countDocuments(filter)` with `exec`; and `find(filter)` with `select`,
 *   `populate`, `skip`, `limit`, `sort`, `lean` and `exec`.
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
 * - Seeds refuse what the schemas' unique keys refuse: a second `_id` in
 *   either store, and a second member `id_firebase` (a missing one counts as
 *   null, as the key is not sparse). The withdrawal schema's other unique
 *   keys are partial on fields the contract never stores.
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
    'lean',
    'exec',
  ],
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

  private constructor(private readonly down: boolean) {
    this.withdrawModel = this.withdraws();
    this.userModel = this.users();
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
      args: args.map((arg) => copy(arg)),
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

  private matching(kind: AdminWithdrawStore, filter: unknown): Row[] {
    if (!filter || typeof filter !== 'object' || Array.isArray(filter)) {
      refuse(`the filter ${String(filter)}`);
    }
    return this.committed[kind].filter((row) =>
      mongoFilterMatches(row, filter as Row),
    );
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
          let rows = this.matching('withdraws', args[0]);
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
    });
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
