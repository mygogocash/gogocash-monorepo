import { Types } from 'mongoose';

import { exact } from 'src/offer/testing/exact-command-log';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * In-memory stand-ins for what `MongoMembershipAdapter` and
 * `MongoTransactionAdapter` hold (#6402 Part 21): the `User`,
 * `MembershipTier` and `Membership` models over three stores (`users`,
 * `membershiptiers`, `memberships`), and a connection whose sessions run
 * transactions across all three. The membership port's contract runs on them
 * in CI; the real MongoDB specs skip there.
 *
 * Each model answers exactly the calls the adapter sends, and a call, an
 * option, a chain step, an update operator or an expression outside that
 * list throws, so an adapter that adds one fails instead of being ignored:
 *
 * - tiers: `find()` with no filter, then `sort`, `lean`, `exec`;
 *   `create([doc], { session })`; `findById(id)`, then `session`, `lean`,
 *   `exec`; `findByIdAndUpdate(id, { $set }, { returnDocument, session })`,
 *   then `lean`, `exec`; `deleteOne({ _id }, { session })`, then `exec`;
 *   `updateOne({ _id }, { $inc }, { session, timestamps })`, then `exec`;
 * - memberships: `countDocuments(filter)`, then `session`, `maxTimeMS`,
 *   `exec`; `find(filter)`, then `populate`, `sort`, `skip`, `limit`, `lean`,
 *   `exec`; `findOneAndUpdate(filter, update, options)` with a `$set` or an
 *   update pipeline of `$set` stages, then `populate`, `lean`, `exec`;
 *   `exists(filter)`, then `exec`;
 * - members: `find(filter)`, then `select`, `lean`, `maxTimeMS`, `exec`;
 *   `exists(filter)`, then `exec`.
 *
 * Within those calls it answers what MongoDB would, so a changed argument is
 * a wrong answer, not a refusal: any filter `mongoFilterMatches` reads, any
 * one-field sort either way, any populate of `user_id` or `tier_id` with any
 * field list, any `$set` value, a pipeline `$set` of literals, field paths,
 * `$$NOW`, `$cond` and `$eq`. Values compare as MongoDB compares them: an
 * ObjectId equals only an equal ObjectId, a null in a filter matches a
 * missing field, and nothing is cast. A write acts on the first matching row
 * in the order rows were stored.
 *
 * As the schemas do: a tier create fills the tier defaults, stamps
 * `createdAt` and `updatedAt` with one time and sets `__v` to 0, and refuses
 * a tier with no `name`; a tier's `assignment_fence` is never answered (it is
 * `select: false`), and only an `updateOne` with `timestamps: false` leaves
 * `updatedAt` alone; every other update stamps `updatedAt`. The store's clock
 * (`$$NOW`) is this process's.
 *
 * A session's transaction keeps its writes apart until it commits: a read in
 * the session sees them (a populate of a read in the session too), a read
 * outside it does not, and a callback that throws leaves the stores as they
 * were. Every call is kept in `calls`, its arguments as exact JSON text in
 * their key order, and each chain step with its arguments.
 */

type Row = Record<string, unknown>;
type Store = Map<string, Row>;
type Stores = { users: Store; tiers: Store; memberships: Store };
type CollectionName = keyof Stores;

export const BROKEN_MEMBERSHIP_STORE_MESSAGE = 'the membership store is down';

/** How a session shows in a call's text. */
export const IN_THE_RUN = '<the run session>';

export type FakeMembershipCall = {
  model: 'User' | 'MembershipTier' | 'Membership';
  method: string;
  /** The call's arguments, as exact JSON text in their key order. */
  text: string;
  /** The chain the adapter built, in order, each step with its arguments. */
  chain: Array<[string, ...unknown[]]>;
};

export type FakeMembershipStores = {
  userModel: unknown;
  tierModel: unknown;
  membershipModel: unknown;
  /** What `MongoTransactionAdapter` holds in place of a connection. */
  connection: unknown;
  calls: FakeMembershipCall[];
  clear(): void;
  insert(rows: { tiers?: Row[]; memberships?: Row[]; members?: Row[] }): void;
  /** A committed tier as stored, every field, by the 24 hex characters of its ObjectId. */
  storedTier(hex: string): Row | null;
  /** The 24-hex ids of the committed tiers, sorted. */
  storedTierIds(): string[];
  /** A committed membership as stored, by the 24 hex characters of its own ObjectId. */
  storedMembership(hex: string): Row | null;
};

const TIER_DEFAULTS = (): Row => ({
  price: 0,
  currency: 'THB',
  benefits: [],
  cashback_bonus_percent: 0,
  is_active: true,
  sort_order: 0,
});

function refuse(what: string): never {
  throw new Error(`the fake membership store takes no ${what}`);
}

function clonePlain(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return new Types.ObjectId(value);
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(clonePlain);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, clonePlain(inner)]),
    );
  }
  return value;
}

/** The store key of an id: its type and its value, so no type matches another. */
function keyOf(id: unknown): string {
  if (id instanceof Types.ObjectId) return `oid:${id.toHexString()}`;
  if (typeof id === 'string') return `text:${id}`;
  return `other:${JSON.stringify(id)}`;
}

/** An argument as text: exact JSON, a session as `IN_THE_RUN`. */
function textOf(value: unknown): string {
  return JSON.stringify(exact(withoutSessions(value)));
}
function withoutSessions(value: unknown): unknown {
  if (value instanceof FakeSession) return IN_THE_RUN;
  if (Array.isArray(value)) return value.map(withoutSessions);
  if (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [
        key,
        withoutSessions(inner),
      ]),
    );
  }
  return value;
}

/** MongoDB's order of BSON types, for the values these sorts meet. */
function typeRank(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number') return 1;
  if (typeof value === 'string') return 2;
  if (value instanceof Date) return 3;
  return refuse(`sort over a value of type ${typeof value}`);
}

function compareValues(a: unknown, b: unknown): number {
  const rank = typeRank(a) - typeRank(b);
  if (rank !== 0) return rank;
  if (a === undefined || a === null) return 0;
  const left = a instanceof Date ? a.getTime() : (a as number | string);
  const right = b instanceof Date ? b.getTime() : (b as number | string);
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/** BSON equality, as an aggregation `$eq` reads it. */
function bsonEquals(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return (
      a instanceof Types.ObjectId && b instanceof Types.ObjectId && a.equals(b)
    );
  }
  if (a instanceof Date || b instanceof Date) {
    return (
      a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
    );
  }
  return (a ?? null) === (b ?? null);
}

/** An aggregation expression of an update pipeline, over one row. */
function evaluate(expression: unknown, row: Row, now: Date): unknown {
  if (typeof expression === 'string') {
    if (expression === '$$NOW') return new Date(now.getTime());
    if (expression.startsWith('$$')) return refuse(`variable ${expression}`);
    if (expression.startsWith('$')) return row[expression.slice(1)];
    return expression;
  }
  if (
    expression === null ||
    typeof expression !== 'object' ||
    expression instanceof Types.ObjectId ||
    expression instanceof Date
  ) {
    return expression;
  }
  if (Array.isArray(expression)) {
    return expression.map((each) => evaluate(each, row, now));
  }
  const keys = Object.keys(expression);
  if (keys.length === 1 && keys[0].startsWith('$')) {
    const operands = (expression as Row)[keys[0]] as unknown[];
    switch (keys[0]) {
      case '$cond': {
        const [test, then, otherwise] = operands;
        const value = evaluate(test, row, now);
        const truthy =
          value !== undefined &&
          value !== null &&
          value !== false &&
          value !== 0;
        return evaluate(truthy ? then : otherwise, row, now);
      }
      case '$eq': {
        const [a, b] = operands.map((each) => evaluate(each, row, now));
        return bsonEquals(a, b);
      }
      default:
        return refuse(`expression ${keys[0]}`);
    }
  }
  return Object.fromEntries(
    Object.entries(expression).map(([key, inner]) => [
      key,
      evaluate(inner, row, now),
    ]),
  );
}

/** A hydrated document: `toObject()` is the row. */
class FakeDocument {
  constructor(private readonly row: Row) {}

  toObject(): Row {
    return clonePlain(this.row) as Row;
  }
}

function copyStores(from: Stores): Stores {
  const copy = (store: Store): Store =>
    new Map([...store].map(([key, row]) => [key, clonePlain(row) as Row]));
  return {
    users: copy(from.users),
    tiers: copy(from.tiers),
    memberships: copy(from.memberships),
  };
}

/** A session; `pending` holds a transaction's writes until it commits. */
class FakeSession {
  pending: Stores | null = null;
  constructor(private readonly committed: Stores) {}

  async withTransaction(fn: () => Promise<unknown>): Promise<unknown> {
    this.pending = copyStores(this.committed);
    try {
      const result = await fn();
      // Commit: the transaction's view becomes the stores.
      for (const name of ['users', 'tiers', 'memberships'] as const) {
        this.committed[name].clear();
        for (const [key, row] of this.pending[name]) {
          this.committed[name].set(key, row);
        }
      }
      return result;
    } finally {
      this.pending = null;
    }
  }

  async endSession(): Promise<void> {
    this.pending = null;
  }
}

function only(options: Row | undefined, allowed: readonly string[]): void {
  for (const key of Object.keys(options ?? {})) {
    if (!allowed.includes(key)) refuse(`option "${key}"`);
  }
}

/** A query the adapter chains: each step is logged, `exec` and `then` run it. */
function chained(
  call: FakeMembershipCall,
  steps: readonly string[],
  run: (chain: Map<string, unknown[]>) => Promise<unknown>,
): unknown {
  const seen = new Map<string, unknown[]>();
  const query: Record<string, unknown> = {
    exec: () => {
      call.chain.push(['exec']);
      return run(seen);
    },
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => {
      call.chain.push(['then']);
      return run(seen).then(onFulfilled, onRejected);
    },
  };
  for (const step of steps) {
    query[step] = (...args: unknown[]) => {
      call.chain.push([
        step,
        ...args.map((arg) => (arg instanceof FakeSession ? IN_THE_RUN : arg)),
      ]);
      if (step === 'populate') {
        seen.set('populate', [...(seen.get('populate') ?? []), args]);
      } else {
        seen.set(step, args);
      }
      return query;
    };
  }
  return query;
}

export function fakeMembershipStores(): FakeMembershipStores {
  const calls: FakeMembershipCall[] = [];
  const committed: Stores = {
    users: new Map(),
    tiers: new Map(),
    memberships: new Map(),
  };

  /** The rows a call sees: its transaction's when it carries one. */
  const view = (session: unknown): Stores =>
    session instanceof FakeSession && session.pending
      ? session.pending
      : committed;
  const rowsOf = (session: unknown, name: CollectionName) =>
    view(session)[name];
  const firstMatch = (store: Store, filter: Row): [string, Row] | undefined =>
    [...store].find(([, row]) => mongoFilterMatches(row, filter));
  const record = (
    model: FakeMembershipCall['model'],
    method: string,
    args: unknown[],
  ): FakeMembershipCall => {
    const call: FakeMembershipCall = {
      model,
      method,
      text: textOf(args),
      chain: [],
    };
    calls.push(call);
    return call;
  };

  /** A tier as a read answers it: never its fence (`select: false`). */
  const tierAnswer = (row: Row): Row => {
    const copy = clonePlain(row) as Row;
    delete copy.assignment_fence;
    return copy;
  };

  /** A reference filled in as Mongoose's populate does on an ObjectId path. */
  const populated = (
    session: unknown,
    row: Row,
    populates: unknown[][],
  ): Row => {
    const out = { ...row };
    for (const args of populates) {
      if (args.length !== 2) refuse(`populate with ${args.length} arguments`);
      const [path, fields] = args as [string, string];
      const from: CollectionName =
        path === 'user_id'
          ? 'users'
          : path === 'tier_id'
            ? 'tiers'
            : refuse(`populate of ${path}`);
      if (!(path in row) || row[path] === undefined) continue;
      const reference = row[path];
      const found =
        reference instanceof Types.ObjectId
          ? rowsOf(session, from).get(keyOf(reference))
          : undefined;
      if (!found) {
        out[path] = null;
        continue;
      }
      const picked: Row = { _id: clonePlain(found._id) };
      for (const field of fields.split(/\s+/).filter(Boolean)) {
        if (field in found && field !== 'assignment_fence') {
          picked[field] = clonePlain(found[field]);
        }
      }
      out[path] = picked;
    }
    return out;
  };

  const sortRows = (rows: Row[], spec: unknown): Row[] => {
    const entries = Object.entries((spec ?? {}) as Row);
    if (entries.length > 1) refuse('sort by more than one field');
    return [...rows].sort((a, b) => {
      for (const [field, direction] of entries) {
        if (direction !== 1 && direction !== -1)
          refuse(`sort direction ${direction}`);
        const order = compareValues(a[field], b[field]) * (direction as number);
        if (order !== 0) return order;
      }
      return 0;
    });
  };

  const tierModel = {
    find(...args: unknown[]) {
      const call = record('MembershipTier', 'find', args);
      if (args.length > 0) refuse('tier filter');
      return chained(call, ['sort', 'lean'], async (chain) => {
        const rows = sortRows(
          [...committed.tiers.values()],
          chain.get('sort')?.[0],
        );
        return rows.map((row) =>
          chain.has('lean')
            ? tierAnswer(row)
            : new FakeDocument(tierAnswer(row)),
        );
      });
    },

    async create(docs: unknown, options?: Row) {
      record('MembershipTier', 'create', [docs, options]);
      only(options, ['session']);
      if (!Array.isArray(docs)) refuse('create from one document');
      const tiers = rowsOf(options?.session, 'tiers');
      const made = (docs as Row[]).map((doc) => {
        if (doc.name === undefined || doc.name === null) {
          const error = new Error(
            'MembershipTier validation failed: name: Path `name` is required.',
          );
          error.name = 'ValidationError';
          throw error;
        }
        const now = new Date();
        // A field sent as undefined takes its default, as on a document.
        const given = Object.fromEntries(
          Object.entries(doc).filter(([, value]) => value !== undefined),
        );
        return {
          _id: new Types.ObjectId(),
          ...TIER_DEFAULTS(),
          ...(clonePlain(given) as Row),
          createdAt: now,
          updatedAt: new Date(now.getTime()),
          __v: 0,
        } as Row;
      });
      for (const row of made) tiers.set(keyOf(row._id), row);
      return made.map((row) => new FakeDocument(tierAnswer(row)));
    },

    findById(id: unknown) {
      const call = record('MembershipTier', 'findById', [id]);
      return chained(call, ['session', 'lean'], async (chain) => {
        if (!(id instanceof Types.ObjectId))
          refuse('tier id that is no ObjectId');
        const row = rowsOf(chain.get('session')?.[0], 'tiers').get(keyOf(id));
        if (!row) return null;
        return chain.has('lean')
          ? tierAnswer(row)
          : new FakeDocument(tierAnswer(row));
      });
    },

    findByIdAndUpdate(id: unknown, update: Row, options?: Row) {
      const call = record('MembershipTier', 'findByIdAndUpdate', [
        id,
        update,
        options,
      ]);
      only(options, ['returnDocument', 'session']);
      if (options?.returnDocument !== 'after')
        refuse('answer but the row after');
      if (Object.keys(update).join() !== '$set') refuse('update but $set');
      return chained(call, ['lean'], async (chain) => {
        if (!(id instanceof Types.ObjectId))
          refuse('tier id that is no ObjectId');
        const tiers = rowsOf(options?.session, 'tiers');
        const row = tiers.get(keyOf(id));
        if (!row) return null;
        const next = {
          ...row,
          ...(clonePlain(update.$set) as Row),
          updatedAt: new Date(),
        };
        tiers.set(keyOf(id), next);
        return chain.has('lean')
          ? tierAnswer(next)
          : new FakeDocument(tierAnswer(next));
      });
    },

    deleteOne(filter: Row, options?: Row) {
      const call = record('MembershipTier', 'deleteOne', [filter, options]);
      only(options, ['session']);
      return chained(call, [], async () => {
        const tiers = rowsOf(options?.session, 'tiers');
        const found = firstMatch(tiers, filter);
        if (found) tiers.delete(found[0]);
        return { acknowledged: true, deletedCount: found ? 1 : 0 };
      });
    },

    updateOne(filter: Row, update: Row, options?: Row) {
      const call = record('MembershipTier', 'updateOne', [
        filter,
        update,
        options,
      ]);
      only(options, ['session', 'timestamps']);
      if (Object.keys(update).join() !== '$inc') refuse('update but $inc');
      return chained(call, [], async () => {
        const tiers = rowsOf(options?.session, 'tiers');
        const found = firstMatch(tiers, filter);
        if (!found) {
          return {
            acknowledged: true,
            matchedCount: 0,
            modifiedCount: 0,
            upsertedCount: 0,
            upsertedId: null,
          };
        }
        const [key, row] = found;
        const next: Row = { ...row };
        for (const [field, by] of Object.entries(update.$inc as Row)) {
          next[field] =
            ((row[field] as number | undefined) ?? 0) + (by as number);
        }
        if (options?.timestamps !== false) next.updatedAt = new Date();
        tiers.set(key, next);
        return {
          acknowledged: true,
          matchedCount: 1,
          modifiedCount: 1,
          upsertedCount: 0,
          upsertedId: null,
        };
      });
    },
  };

  const membershipModel = {
    countDocuments(filter: Row) {
      const call = record('Membership', 'countDocuments', [filter]);
      return chained(
        call,
        ['session', 'maxTimeMS'],
        async (chain) =>
          [...rowsOf(chain.get('session')?.[0], 'memberships').values()].filter(
            (row) => mongoFilterMatches(row, filter),
          ).length,
      );
    },

    find(filter: Row) {
      const call = record('Membership', 'find', [filter]);
      return chained(
        call,
        ['populate', 'sort', 'skip', 'limit', 'lean'],
        async (chain) => {
          if (!chain.has('lean')) refuse('membership list that is not lean');
          const session = chain.get('session')?.[0];
          const matched = [...rowsOf(session, 'memberships').values()].filter(
            (row) => mongoFilterMatches(row, filter),
          );
          const sorted = sortRows(matched, chain.get('sort')?.[0]);
          const skip = (chain.get('skip')?.[0] as number | undefined) ?? 0;
          const limit = (chain.get('limit')?.[0] as number | undefined) ?? 0;
          const page = sorted.slice(skip, limit > 0 ? skip + limit : undefined);
          return page.map((row) =>
            populated(
              session,
              clonePlain(row) as Row,
              (chain.get('populate') ?? []) as unknown[][],
            ),
          );
        },
      );
    },

    findOneAndUpdate(filter: Row, update: unknown, options?: Row) {
      const call = record('Membership', 'findOneAndUpdate', [
        filter,
        update,
        options,
      ]);
      only(options, ['returnDocument', 'updatePipeline', 'session']);
      if (options?.returnDocument !== 'after')
        refuse('answer but the row after');
      const pipeline = Array.isArray(update);
      if (pipeline !== (options?.updatePipeline === true)) {
        refuse('update pipeline without updatePipeline, or the reverse');
      }
      if (!pipeline && Object.keys(update as Row).join() !== '$set') {
        refuse('update but $set');
      }
      return chained(call, ['populate', 'lean'], async (chain) => {
        if (!chain.has('lean')) refuse('membership write that is not lean');
        const session = options?.session;
        const memberships = rowsOf(session, 'memberships');
        const found = firstMatch(memberships, filter);
        if (!found) return null;
        const [key, row] = found;
        const now = new Date();
        let next: Row = { ...row };
        if (pipeline) {
          for (const stage of update as Row[]) {
            if (Object.keys(stage).join() !== '$set')
              refuse('pipeline stage but $set');
            const set = evaluate(stage.$set, next, now) as Row;
            next = { ...next };
            for (const [field, value] of Object.entries(set)) {
              if (value === undefined) delete next[field];
              else next[field] = value;
            }
          }
        } else {
          next = { ...next, ...(clonePlain((update as Row).$set) as Row) };
        }
        next.updatedAt = new Date(now.getTime());
        memberships.set(key, next);
        return populated(
          session,
          clonePlain(next) as Row,
          (chain.get('populate') ?? []) as unknown[][],
        );
      });
    },

    exists(filter: Row) {
      const call = record('Membership', 'exists', [filter]);
      return chained(call, [], async () => {
        const found = firstMatch(committed.memberships, filter);
        return found ? { _id: clonePlain(found[1]._id) } : null;
      });
    },
  };

  const userModel = {
    find(filter: Row) {
      const call = record('User', 'find', [filter]);
      return chained(call, ['select', 'lean', 'maxTimeMS'], async (chain) => {
        if (chain.get('select')?.[0] !== '_id')
          refuse('member read of more than _id');
        if (!chain.has('lean')) refuse('member read that is not lean');
        return [...committed.users.values()]
          .filter((row) => mongoFilterMatches(row, filter))
          .map((row) => ({ _id: clonePlain(row._id) }));
      });
    },

    exists(filter: Row) {
      const call = record('User', 'exists', [filter]);
      return chained(call, [], async () => {
        const found = firstMatch(committed.users, filter);
        return found ? { _id: clonePlain(found[1]._id) } : null;
      });
    },
  };

  const connection = {
    startSession: async () => new FakeSession(committed),
  };

  return {
    userModel,
    tierModel,
    membershipModel,
    connection,
    calls,
    clear() {
      calls.length = 0;
      committed.users.clear();
      committed.tiers.clear();
      committed.memberships.clear();
    },
    insert(rows) {
      const put = (store: Store, list?: Row[]) => {
        for (const row of list ?? []) {
          store.set(keyOf(row._id), clonePlain(row) as Row);
        }
      };
      put(committed.tiers, rows.tiers);
      put(committed.memberships, rows.memberships);
      put(committed.users, rows.members);
    },
    storedTier(hex) {
      const row = committed.tiers.get(`oid:${hex.toLowerCase()}`);
      return row ? (clonePlain(row) as Row) : null;
    },
    storedTierIds() {
      return [...committed.tiers.keys()]
        .filter((key) => key.startsWith('oid:'))
        .map((key) => key.slice('oid:'.length))
        .sort();
    },
    storedMembership(hex) {
      const row = committed.memberships.get(`oid:${hex.toLowerCase()}`);
      return row ? (clonePlain(row) as Row) : null;
    },
  };
}

/**
 * A query or a call that fails as a store that is down. Awaiting it rejects,
 * and `catch` and `finally` act as a promise's do, so an adapter that
 * swallows the failure (`.catch(() => null)`) answers instead of throwing and
 * fails the contract; every other method answers the query again.
 */
function failing(): unknown {
  const rejected = () =>
    Promise.reject(new Error(BROKEN_MEMBERSHIP_STORE_MESSAGE));
  const query: unknown = new Proxy(() => undefined, {
    get: (_target, property) => {
      if (property === 'then') {
        return (
          onFulfilled?: (value: unknown) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) => rejected().then(onFulfilled, onRejected);
      }
      if (property === 'catch') {
        return (onRejected?: (reason: unknown) => unknown) =>
          rejected().catch(onRejected);
      }
      if (property === 'finally') {
        return (onFinally?: () => void) => rejected().finally(onFinally);
      }
      return () => query;
    },
    apply: () => query,
  });
  return query;
}

/** A model whose every call fails as a store that is down. */
export function brokenMembershipModel(): unknown {
  return new Proxy(
    {},
    { get: (_target, property) => (property === 'then' ? undefined : failing) },
  );
}
