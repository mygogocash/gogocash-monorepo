import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * An in-memory stand-in for the one model `MongoPartnerListsAdapter` holds
 * (PartnerFeedBaseline) and for the connection the real
 * `MongoTransactionAdapter` opens sessions on, so the REAL adapter and the
 * real transaction adapter run the port's contract in CI, where the
 * real-MongoDB specs skip (#6402 Part 31).
 *
 * The model answers exactly the calls the adapter sends, the way Mongoose 9
 * answers them, and refuses any other method or chain step:
 * - `find(filter)` with `lean` and `exec`;
 * - `findOne(filter, null, options)` with `lean` and `exec`, `options`
 *   `undefined` or `{ session }`;
 * - `updateOne(filter, { $set }, { session })` with `exec`, answering
 *   `matchedCount` and `modifiedCount`. It never inserts (no upsert), writes
 *   the first stored row the filter matches, and stamps `updatedAt`, as the
 *   schema's timestamps do.
 *
 * A filter is compared as MongoDB compares it (`mongoFilterMatches`: a null
 * matches a missing field, a date only a date, a text never a number). Rows
 * are kept as given (`_id` is the partner's source name); a read answers
 * copies, in the order the rows were stored.
 *
 * A session's transaction keeps its writes apart until it commits: a read in
 * the session sees them, a read outside it does not, and a callback that
 * throws leaves the store as it was. Every call is kept in `calls`, in the
 * order made. A broken store fails every call when it runs.
 */
type Row = Record<string, unknown>;

export type FakeBaselineCall = {
  method: string;
  args: unknown[];
  chain: string[];
};

const STORE_DOWN = 'partner baselines unavailable';

/** Whether `error` is the failure a broken store raises. */
export function isFakeBaselinesDown(error: unknown): boolean {
  return error instanceof Error && error.message === STORE_DOWN;
}

function refuse(what: string): never {
  throw new Error(`the fake partner baseline model does not take ${what}`);
}

/** A deep copy: plain objects and lists copied, dates kept as dates. */
function copy<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (Array.isArray(value)) return value.map((item) => copy(item)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, copy(inner)]),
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

  async withTransaction(fn: () => Promise<unknown>): Promise<unknown> {
    this.transaction = { isActive: true };
    this.staged = null;
    try {
      const result = await fn();
      // Commit: the transaction's rows become the store's rows.
      if (this.staged) this.store.rows = this.staged;
      return result;
    } finally {
      if (this.transaction) this.transaction.isActive = false;
      this.transaction = undefined;
      this.staged = null;
    }
  }

  async endSession(): Promise<void> {
    if (this.transaction) this.transaction.isActive = false;
    this.transaction = undefined;
    this.staged = null;
  }
}

/** A query of `steps` (in order), run by `exec`, answering `run()`. */
function query(
  steps: readonly string[],
  call: FakeBaselineCall,
  run: () => unknown,
): unknown {
  let at = 0;
  const chain: Record<string, unknown> = {};
  for (const step of steps) {
    chain[step] = (...args: unknown[]) => {
      if (steps[at] !== step) refuse(`${step} out of its place`);
      if (args.length > 0) refuse(`arguments to ${step}`);
      call.chain.push(step);
      at += 1;
      return chain;
    };
  }
  chain.exec = async () => {
    if (at !== steps.length) refuse(`exec before ${steps[at]}`);
    return run();
  };
  return chain;
}

export function fakePartnerListsStore() {
  const store: { rows: Row[] } = { rows: [] };
  const calls: FakeBaselineCall[] = [];

  /** The rows a call sees: its transaction's when it carries one. */
  const view = (session: unknown): Row[] => {
    if (session === undefined) return store.rows;
    if (!(session instanceof FakeSession)) refuse('a session not its own');
    return session.pending ?? store.rows;
  };

  const sessionOf = (options: unknown): unknown => {
    if (options === undefined) return undefined;
    const given = options as Row;
    if (
      Object.keys(given).length !== 1 ||
      !(given.session instanceof FakeSession)
    ) {
      refuse(`options ${JSON.stringify(Object.keys(given))}`);
    }
    return given.session;
  };

  const record = (method: string, args: unknown[]): FakeBaselineCall => {
    const call = { method, args, chain: [] as string[] };
    calls.push(call);
    return call;
  };

  const model = {
    find: (...args: unknown[]) => {
      if (args.length !== 1) refuse(`${args.length} arguments to find`);
      const [filter] = args as [Row];
      return query(['lean'], record('find', args), () =>
        store.rows
          .filter((row) => mongoFilterMatches(row, filter))
          .map((row) => copy(row)),
      );
    },
    findOne: (...args: unknown[]) => {
      if (args.length !== 3 || args[1] !== null) {
        refuse('findOne other than (filter, null, options)');
      }
      const [filter, , options] = args as [Row, null, unknown];
      const session = sessionOf(options);
      return query(['lean'], record('findOne', args), () => {
        const row = view(session).find((each) =>
          mongoFilterMatches(each, filter),
        );
        return row ? copy(row) : null;
      });
    },
    updateOne: (...args: unknown[]) => {
      if (args.length !== 3) refuse(`${args.length} arguments to updateOne`);
      const [filter, update, options] = args as [Row, Row, unknown];
      if (Object.keys(update).join() !== '$set') {
        refuse(`the update ${JSON.stringify(Object.keys(update))}`);
      }
      const session = sessionOf(options);
      if (session === undefined) refuse('a write outside a session');
      return query([], record('updateOne', args), () => {
        const rows = view(session);
        const at = rows.findIndex((row) => mongoFilterMatches(row, filter));
        if (at < 0)
          return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
        rows[at] = {
          ...rows[at],
          ...copy(update.$set as Row),
          updatedAt: new Date(),
        };
        return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
      });
    },
  };

  const failing = () =>
    query([], { method: 'broken', args: [], chain: [] }, () => {
      throw new Error(STORE_DOWN);
    });
  const brokenQuery = (steps: readonly string[]) => () =>
    query(steps, { method: 'broken', args: [], chain: [] }, () => {
      throw new Error(STORE_DOWN);
    });

  return {
    model,
    /** A model whose every call fails when it runs. */
    brokenModel: {
      find: brokenQuery(['lean']),
      findOne: brokenQuery(['lean']),
      updateOne: failing,
    },
    /** What `MongoTransactionAdapter` holds in place of a connection. */
    connection: { startSession: async () => new FakeSession(store) },
    calls,
    clear(): void {
      store.rows = [];
      calls.length = 0;
    },
    insert(rows: Row[]): void {
      for (const row of rows) store.rows.push(copy(row));
    },
    stored(): Row[] {
      return store.rows.map((row) => copy(row));
    },
  };
}
