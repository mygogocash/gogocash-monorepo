import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * An in-memory stand-in for the one model `MongoAdminActivityAdapter` holds
 * (AdminActivityEvent) and for the connection the real
 * `MongoTransactionAdapter` opens sessions on, so the REAL adapter and the
 * real transaction adapter run the port's contract in CI, where the
 * real-MongoDB specs skip (#6402 Part 3).
 *
 * The model answers exactly the calls the adapter sends, the way Mongoose 9
 * answers them, and refuses any other method, argument or chain:
 * - `create(row)`, one row with no options, stored at once;
 * - `create([row], { session })`, `session` undefined or a session of this
 *   store: inside its open transaction, or at once when none is open;
 * - `find(filter)` then one of the chains `sort skip limit lean`,
 *   `select sort limit lean` or `select lean`, and `exec`; the only sort is
 *   `{ occurred_at: -1 }`, a selection is a list of field names and keeps
 *   `_id`;
 * - `countDocuments(filter)` and `exec`.
 *
 * A filter is compared as MongoDB compares it (`mongoFilterMatches`). A row
 * is kept as given, less its undefined fields, as Mongoose drops them; a read
 * answers copies. A newest-first sort keeps stored order among equal times.
 *
 * A session's transaction keeps its writes apart until it commits: a read
 * outside it does not see them, and an abort, or a callback that throws,
 * leaves the store as it was. A broken store fails every call when it runs.
 */
type Row = Record<string, unknown>;

const STORE_DOWN = 'admin activity events unavailable';

/** Whether `error` is the failure a broken store raises. */
export function isFakeActivityDown(error: unknown): boolean {
  return error instanceof Error && error.message === STORE_DOWN;
}

function refuse(what: string): never {
  throw new Error(`the fake admin activity model does not take ${what}`);
}

/** A deep copy: plain objects and lists copied, dates kept as dates. */
function copy<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (Array.isArray(value)) return value.map((item) => copy(item)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, inner]) => inner !== undefined)
        .map(([key, inner]) => [key, copy(inner)]),
    ) as T;
  }
  return value;
}

class FakeSession {
  private staged: Row[] | null = null;
  /** The driver's open transaction: replaced on every start. */
  transaction: { isActive: boolean } | undefined;
  constructor(private readonly store: { rows: Row[] }) {}

  /** The transaction's rows, copied from the stored rows at its first use. */
  get pending(): Row[] | null {
    if (this.transaction?.isActive !== true) return null;
    this.staged ??= this.store.rows.map((row) => copy(row));
    return this.staged;
  }

  startTransaction(): void {
    if (this.transaction?.isActive) refuse('a second open transaction');
    this.transaction = { isActive: true };
    this.staged = null;
  }

  async commitTransaction(): Promise<void> {
    if (this.staged) this.store.rows = this.staged;
    this.close();
  }

  async abortTransaction(): Promise<void> {
    this.close();
  }

  async withTransaction(fn: () => Promise<unknown>): Promise<unknown> {
    this.startTransaction();
    try {
      const result = await fn();
      await this.commitTransaction();
      return result;
    } finally {
      this.close();
    }
  }

  async endSession(): Promise<void> {
    this.close();
  }

  private close(): void {
    if (this.transaction) this.transaction.isActive = false;
    this.transaction = undefined;
    this.staged = null;
  }
}

const CHAINS = [
  ['sort', 'skip', 'limit', 'lean'],
  ['select', 'sort', 'limit', 'lean'],
  ['select', 'lean'],
].map((chain) => chain.join(' '));

/** The rows `filter` keeps, after the chain's steps, as `exec` answers them. */
function runChain(rows: Row[], filter: Row, steps: [string, unknown][]): Row[] {
  if (!CHAINS.includes(steps.map(([step]) => step).join(' '))) {
    refuse(`the chain ${steps.map(([step]) => step).join('.')}`);
  }
  let found = rows.filter((row) => mongoFilterMatches(row, filter));
  for (const [step, arg] of steps) {
    if (step === 'sort') {
      if (JSON.stringify(arg) !== '{"occurred_at":-1}') {
        refuse(`the sort ${JSON.stringify(arg)}`);
      }
      found = found
        .map((row, at) => ({ row, at }))
        .sort(
          (left, right) =>
            (right.row.occurred_at as Date).getTime() -
              (left.row.occurred_at as Date).getTime() || left.at - right.at,
        )
        .map(({ row }) => row);
    } else if (step === 'skip') {
      found = found.slice(arg as number);
    } else if (step === 'limit') {
      found = found.slice(0, arg as number);
    } else if (step === 'select') {
      if (typeof arg !== 'string') refuse('a selection other than names');
      const keep = new Set(['_id', ...arg.split(' ')]);
      found = found.map((row) =>
        Object.fromEntries(
          Object.entries(row).filter(([key]) => keep.has(key)),
        ),
      );
    }
  }
  return found.map((row) => copy(row));
}

export function fakeAdminActivityStore() {
  const store: { rows: Row[] } = { rows: [] };
  /** The session each list `create` was sent on, in order (`undefined`: none). */
  const sessionsUsed: unknown[] = [];

  /** Where a write lands: its transaction's rows when one is open. */
  const target = (session: unknown): Row[] => {
    if (session === undefined) return store.rows;
    if (!(session instanceof FakeSession)) refuse('a session not its own');
    return session.pending ?? store.rows;
  };

  const query = (filter: Row, down: boolean) => {
    const steps: [string, unknown][] = [];
    const chain: Record<string, unknown> = {};
    for (const step of ['sort', 'skip', 'limit', 'lean', 'select']) {
      chain[step] = (...args: unknown[]) => {
        if (args.length !== (step === 'lean' ? 0 : 1)) {
          refuse(`${args.length} arguments to ${step}`);
        }
        steps.push([step, args[0]]);
        return chain;
      };
    }
    chain.exec = async () => {
      if (down) throw new Error(STORE_DOWN);
      return runChain(store.rows, filter, steps);
    };
    return chain;
  };

  const model = (down: boolean) => ({
    create: async (...args: unknown[]) => {
      if (down) throw new Error(STORE_DOWN);
      const [given, options] = args as [unknown, unknown];
      if (!Array.isArray(given)) {
        if (args.length !== 1) refuse('one row with options');
        store.rows.push(copy(given as Row));
        return copy(given);
      }
      const keys = Object.keys((options ?? {}) as Row);
      if (
        args.length !== 2 ||
        given.length !== 1 ||
        keys.join() !== 'session'
      ) {
        refuse('a list other than one row and { session }');
      }
      sessionsUsed.push((options as Row).session);
      target((options as Row).session).push(copy(given[0] as Row));
      return copy(given);
    },
    find: (...args: unknown[]) => {
      if (args.length !== 1) refuse(`${args.length} arguments to find`);
      return query(args[0] as Row, down);
    },
    countDocuments: (...args: unknown[]) => {
      if (args.length !== 1) refuse(`${args.length} arguments to count`);
      return {
        exec: async () => {
          if (down) throw new Error(STORE_DOWN);
          return store.rows.filter((row) =>
            mongoFilterMatches(row, args[0] as Row),
          ).length;
        },
      };
    },
  });

  return {
    model: model(false),
    sessionsUsed,
    /** A model whose every call fails when it runs. */
    brokenModel: model(true),
    /** What `MongoTransactionAdapter` holds in place of a connection. */
    connection: { startSession: async () => new FakeSession(store) },
    clear(): void {
      store.rows = [];
      sessionsUsed.length = 0;
    },
    insert(rows: Row[]): void {
      for (const row of rows) store.rows.push(copy(row));
    },
    /** The rows as stored, less `_id` and `__v`, in stored order. */
    stored(): Row[] {
      return store.rows.map((row) => {
        const { _id: _stored, __v: _v, ...rest } = copy(row);
        return rest;
      });
    },
  };
}
