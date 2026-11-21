import { Types } from 'mongoose';

/**
 * In-memory stand-ins for what `MongoSubscriptionPlansAdapter` and
 * `MongoTransactionAdapter` hold (#6402 Part 22): the `SubscriptionPlan` model
 * and a connection whose sessions run transactions. The plans port's contract
 * runs on them in CI; the real MongoDB specs skip there.
 *
 * The model answers exactly the calls the adapter sends, and a call, an option
 * or an update operator outside that list throws, so an adapter that adds a
 * filter, a projection, an upsert or another operator fails instead of being
 * ignored:
 *
 * - `find()` with no filter, then `sort`, `lean` and `exec`;
 * - `create([doc], { session })`;
 * - `findById(id)`, then `session`, `lean` and `exec`;
 * - `findByIdAndUpdate(id, { $set }, { returnDocument: 'after', session })`,
 *   then `lean` and `exec`;
 * - `deleteOne({ _id }, { session })`, then `exec`.
 *
 * A read that never called `lean()`, and a create, answers a document: an
 * object with `toObject()`, as Mongoose does. A create fills in what the plan
 * schema defaults (`currency`, `features`, `trial_days`, `is_active`), stamps
 * `createdAt` and `updatedAt` with one time and sets `__v` to 0, and refuses a
 * plan with no `name`, `description`, `price` or `billing_cycle`. An update
 * stamps `updatedAt`. Ids are read as Mongoose casts them for `findById`: an
 * ObjectId, 24-hex text, or an object's `_id`; anything else throws a cast
 * error. A stored id keeps its own type: an ObjectId matches only an equal
 * ObjectId, and text stored as an `_id` is never found by an id. Nothing
 * else is cast. A sort orders by MongoDB's type order (no value, then
 * numbers, then text) and keeps the stored order between equal values.
 *
 * A session's transaction keeps its writes apart until it commits: a read in
 * the session sees them, a read outside it does not, and a callback that
 * throws leaves the store as it was. Every call is kept in `calls`, with the
 * session it carried.
 */

type Row = Record<string, unknown>;

export const BROKEN_PLANS_STORE_MESSAGE = 'the subscription plan store is down';

export type FakePlansCall = {
  method: string;
  /** The id, filter or documents the call was given, as given. */
  target: unknown;
  update?: Row;
  options?: Row;
  sort?: Row;
  lean?: boolean;
  /** The session the call carried, if any. */
  session?: unknown;
  /** The chain the adapter built, in order (`sort`, `session`, `lean`, `exec`). */
  chain: string[];
};

export type FakePlansStores = {
  planModel: unknown;
  /** What `MongoTransactionAdapter` holds in place of a connection. */
  connection: unknown;
  calls: FakePlansCall[];
  clear(): void;
  insert(rows: readonly Row[]): void;
  /** A committed plan as stored, by the 24 hex characters of its ObjectId. */
  stored(hex: string): Row | null;
  /** The 24-hex ids of the committed plans stored under an ObjectId, sorted. */
  storedIds(): string[];
};

const HEX_ID = /^[a-f0-9]{24}$/i;
const PLAN_DEFAULTS = (): Row => ({
  currency: 'THB',
  features: [],
  trial_days: 0,
  is_active: true,
});
const REQUIRED = ['name', 'description', 'price', 'billing_cycle'] as const;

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

function castError(value: unknown): Error {
  const error = new Error(
    `Cast to ObjectId failed for value "${String(value)}" (type ${typeof value}) at path "_id"`,
  );
  error.name = 'CastError';
  return error;
}

/** One id as `findById` casts it. */
function castId(value: unknown): Types.ObjectId {
  if (value instanceof Types.ObjectId) return value;
  if (typeof value === 'string' && HEX_ID.test(value)) {
    return new Types.ObjectId(value);
  }
  if (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    '_id' in value
  ) {
    return castId((value as { _id: unknown })._id);
  }
  throw castError(value);
}

/** MongoDB's order of BSON types, for the types a plan's price can hold. */
function typeRank(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number') return 1;
  if (typeof value === 'string') return 2;
  throw new Error(`the fake plan store sorts no value of type ${typeof value}`);
}

function compareValues(a: unknown, b: unknown): number {
  const rank = typeRank(a) - typeRank(b);
  if (rank !== 0) return rank;
  if (a === undefined || a === null) return 0;
  if ((a as number | string) < (b as number | string)) return -1;
  if ((a as number | string) > (b as number | string)) return 1;
  return 0;
}

/** A hydrated document: `toObject()` is the row. */
class FakeDocument {
  constructor(private readonly row: Row) {}

  toObject(): Row {
    return clonePlain(this.row) as Row;
  }
}

type Collection = Map<string, Row>;

/** A session; `pending` holds a transaction's writes until it commits. */
class FakeSession {
  pending: Collection | null = null;
  constructor(private readonly committed: Collection) {}

  async withTransaction(fn: () => Promise<unknown>): Promise<unknown> {
    this.pending = new Map(
      [...this.committed].map(([key, row]) => [key, clonePlain(row) as Row]),
    );
    try {
      const result = await fn();
      // Commit: the transaction's view becomes the store.
      this.committed.clear();
      for (const [key, row] of this.pending) this.committed.set(key, row);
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
    if (!allowed.includes(key)) {
      throw new Error(`the fake plan store takes no option "${key}"`);
    }
  }
}

function setOnly(update: Row): Row {
  const keys = Object.keys(update);
  if (keys.length !== 1 || keys[0] !== '$set') {
    throw new Error(`the fake plan store takes only $set, got ${keys}`);
  }
  return update.$set as Row;
}

/** A query the adapter chains: each step is logged, `exec` and `then` run it. */
function chained(
  call: FakePlansCall,
  steps: Record<string, (arg: unknown) => void>,
  run: () => Promise<unknown>,
): unknown {
  const query: Record<string, unknown> = {
    exec: () => {
      call.chain.push('exec');
      return run();
    },
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => {
      call.chain.push('then');
      return run().then(onFulfilled, onRejected);
    },
  };
  for (const [name, step] of Object.entries(steps)) {
    query[name] = (arg: unknown) => {
      call.chain.push(name);
      step(arg);
      return query;
    };
  }
  return query;
}

export function fakeSubscriptionPlansStores(): FakePlansStores {
  const calls: FakePlansCall[] = [];
  const committed: Collection = new Map();

  /** The rows a call sees: its transaction's when it carries one. */
  const view = (session: unknown): Collection =>
    session instanceof FakeSession && session.pending
      ? session.pending
      : committed;

  const answer = (row: Row, lean: boolean | undefined): unknown =>
    lean ? clonePlain(row) : new FakeDocument(row);

  const planModel = {
    find(...args: unknown[]) {
      const call: FakePlansCall = { method: 'find', target: args, chain: [] };
      calls.push(call);
      if (args.length > 0) {
        throw new Error('the fake plan store lists every plan, with no filter');
      }
      return chained(
        call,
        {
          sort: (spec) => {
            call.sort = spec as Row;
          },
          lean: () => {
            call.lean = true;
          },
        },
        async () => {
          const rows = [...committed.values()];
          const spec = Object.entries(call.sort ?? {});
          rows.sort((a, b) => {
            for (const [field, direction] of spec) {
              if (direction !== 1 && direction !== -1) {
                throw new Error('the fake plan store sorts by 1 or -1 only');
              }
              const order = compareValues(a[field], b[field]) * direction;
              if (order !== 0) return order;
            }
            return 0;
          });
          return rows.map((row) => answer(row, call.lean));
        },
      );
    },

    async create(docs: unknown, options?: Row) {
      calls.push({
        method: 'create',
        target: docs,
        options,
        session: options?.session,
        chain: [],
      });
      only(options, ['session']);
      if (!Array.isArray(docs)) {
        throw new Error('the fake plan store creates from a list only');
      }
      const rows = view(options?.session);
      const made = (docs as Row[]).map((doc) => {
        for (const field of REQUIRED) {
          if (doc[field] === undefined || doc[field] === null) {
            const error = new Error(
              `SubscriptionPlan validation failed: ${field}: Path \`${field}\` is required.`,
            );
            error.name = 'ValidationError';
            throw error;
          }
        }
        const now = new Date();
        // A field sent as undefined takes its default, as on a document.
        const given = Object.fromEntries(
          Object.entries(doc).filter(([, value]) => value !== undefined),
        );
        return {
          _id: new Types.ObjectId(),
          ...PLAN_DEFAULTS(),
          ...(clonePlain(given) as Row),
          createdAt: now,
          updatedAt: new Date(now.getTime()),
          __v: 0,
        } as Row;
      });
      for (const row of made) rows.set(keyOf(row._id), row);
      return made.map((row) => new FakeDocument(row));
    },

    findById(id: unknown) {
      const call: FakePlansCall = { method: 'findById', target: id, chain: [] };
      calls.push(call);
      return chained(
        call,
        {
          session: (session) => {
            call.session = session;
          },
          lean: () => {
            call.lean = true;
          },
        },
        async () => {
          const row = view(call.session).get(keyOf(castId(id)));
          return row ? answer(row, call.lean) : null;
        },
      );
    },

    findByIdAndUpdate(id: unknown, update: Row, options?: Row) {
      const call: FakePlansCall = {
        method: 'findByIdAndUpdate',
        target: id,
        update,
        options,
        session: options?.session,
        chain: [],
      };
      calls.push(call);
      only(options, ['returnDocument', 'session']);
      if (options?.returnDocument !== 'after') {
        throw new Error('the fake plan store answers only the row after');
      }
      const set = setOnly(update);
      return chained(
        call,
        {
          lean: () => {
            call.lean = true;
          },
        },
        async () => {
          const rows = view(call.session);
          const key = keyOf(castId(id));
          const row = rows.get(key);
          if (!row) return null;
          const next = {
            ...row,
            ...(clonePlain({ ...set }) as Row),
            updatedAt: new Date(),
          };
          rows.set(key, next);
          return answer(next, call.lean);
        },
      );
    },

    deleteOne(filter: Row, options?: Row) {
      const call: FakePlansCall = {
        method: 'deleteOne',
        target: filter,
        options,
        session: options?.session,
        chain: [],
      };
      calls.push(call);
      only(options, ['session']);
      if (Object.keys(filter ?? {}).join() !== '_id') {
        throw new Error('the fake plan store deletes by _id only');
      }
      return chained(call, {}, async () => {
        const rows = view(call.session);
        const key = keyOf(castId(filter._id));
        const deletedCount = rows.delete(key) ? 1 : 0;
        return { acknowledged: true, deletedCount };
      });
    },
  };

  const connection = {
    startSession: async () => new FakeSession(committed),
  };

  return {
    planModel,
    connection,
    calls,
    clear() {
      calls.length = 0;
      committed.clear();
    },
    insert(rows) {
      for (const row of rows) {
        committed.set(keyOf(row._id), clonePlain(row) as Row);
      }
    },
    stored(hex) {
      const row = committed.get(`oid:${hex.toLowerCase()}`);
      return row ? (clonePlain(row) as Row) : null;
    },
    storedIds() {
      return [...committed.keys()]
        .filter((key) => key.startsWith('oid:'))
        .map((key) => key.slice('oid:'.length))
        .sort();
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
  const rejected = () => Promise.reject(new Error(BROKEN_PLANS_STORE_MESSAGE));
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

/** A plan model whose every call fails as a store that is down. */
export function brokenSubscriptionPlanModel(): unknown {
  return new Proxy(
    {},
    { get: (_target, property) => (property === 'then' ? undefined : failing) },
  );
}
