import { mongo, Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { projectFields } from 'src/test-support/project-fields';

/**
 * #6405 Part 20b, PR B: an in-memory stand-in for the two models
 * `MongoAccountClosurePayoutAdapter` uses for the cancel of a closure payout
 * (the members and the withdrawals) and for the connection its transaction
 * runner (`MongoTransactionAdapter`) takes, so the cancel's port contract
 * runs on the real adapter and the real transaction runner in CI, where the
 * real-MongoDB spec skips.
 *
 * It answers the calls the adapter makes, the way the models and MongoDB do:
 * - a filter is read by `mongoFilterMatches`, with no casts (the adapter
 *   passes ObjectIds and stored values as they are); a lean read answers
 *   BSON copies of the stored rows (an inclusion projection's fields only,
 *   with `_id`), in stored order;
 * - `distinct` answers each distinct stored value of the field once, by BSON
 *   equality, in stored order;
 * - `findOneAndUpdate` and `updateMany` apply `$set` and `$inc`, and stamp
 *   `updatedAt` with the clock (both schemas keep timestamps);
 *   `findOneAndUpdate` answers the row before the write unless
 *   `returnDocument: 'after'` asks for the row after it, as Mongoose does;
 * - the unique keys of the two schemas that the cancel's rows can meet (the
 *   withdrawals' `user_id` with `idempotency_key` while the key is a
 *   non-empty text; the members' `id_firebase`, an absent one counted as
 *   null) and `_id` refuse a seed or a write that breaks them with MongoDB's
 *   duplicate-key error (11000);
 * - a write made with the session of a running transaction is staged: reads
 *   with that session see it, every other read sees the committed rows, and
 *   it is applied only when the transaction commits, and dropped when it
 *   aborts. A write without a session is applied at once. A write that meets
 *   a row another running transaction staged, or one committed after its
 *   transaction began, fails as MongoDB's WriteConflict (112, a transient
 *   transaction error), and `withTransaction` runs the work again, as the
 *   driver does. A read with a session sees the rows committed now, not a
 *   snapshot: the races run on real MongoDB only
 *   (`account-closure-payout-cancel.money.mongo.spec.ts`);
 * - a broken store refuses every read with code 2 (as the failing view does
 *   on MongoDB) and every write with code 166, CommandNotSupportedOnView.
 * A query step, an update operator or an option the adapter never sends is
 * refused with an error, so a mutant that sends one fails here for that
 * reason; the real-MongoDB spec is the judge of such a mutant.
 */
type Row = Record<string, unknown>;
type Name = 'users' | 'withdraws';

const TRANSIENT = 'TransientTransactionError';
const MAX_ATTEMPTS = 20;

/**
 * A BSON round trip with the driver's default promotion, on purpose: a lean
 * read and `collection.find` answer promoted values (ObjectId, Date and
 * Decimal128 stay; Int32 and Double both read as a number), so the fake
 * answers what MongoDB answers. Stored BSON types are pinned on real MongoDB
 * (`$type` in `account-closure-payout-cancel.money.mongo.spec.ts`).
 */
function copy<T extends Row>(row: T): T {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row)) as T;
}

function refuse(what: string): never {
  throw new Error(`the in-memory closure cancel store has no ${what}`);
}

function refuseKeys(value: unknown, known: readonly string[], what: string) {
  for (const key of Object.keys((value ?? {}) as Row)) {
    if (!known.includes(key)) refuse(`${what} ${key}`);
  }
}

function readRefused(): Error {
  return Object.assign(new Error('fixture read refused'), { code: 2 });
}

function writeRefused(): Error {
  return Object.assign(new Error('Namespace is a view, not a collection'), {
    code: 166,
    codeName: 'CommandNotSupportedOnView',
  });
}

function writeConflict(): Error {
  return Object.assign(new Error('WriteConflict error'), {
    code: 112,
    codeName: 'WriteConflict',
    errorLabels: [TRANSIENT],
  });
}

/** MongoDB's refusal of `$inc` on a stored value that is not a number. */
function incTypeMismatch(field: string, current: unknown): Error {
  const type = current === null ? 'null' : typeof current;
  return Object.assign(
    new Error(
      `Cannot apply $inc to a value of non-numeric type. The field '${field}' has the non-numeric type ${type}`,
    ),
    { code: 14, codeName: 'TypeMismatch' },
  );
}

function duplicateKey(): Error {
  return Object.assign(
    new Error('E11000 duplicate key error (in-memory closure cancel store)'),
    { code: 11000 },
  );
}

function sameBson(left: unknown, right: unknown): boolean {
  if (left instanceof Types.ObjectId || right instanceof Types.ObjectId) {
    return (
      left instanceof Types.ObjectId &&
      right instanceof Types.ObjectId &&
      left.equals(right)
    );
  }
  if (left instanceof Date || right instanceof Date) {
    return (
      left instanceof Date &&
      right instanceof Date &&
      left.getTime() === right.getTime()
    );
  }
  return left === right;
}

function idKey(row: Row): string {
  const id = row._id;
  if (!(id instanceof Types.ObjectId)) refuse('row without an ObjectId _id');
  return id.toHexString();
}

/** The unique key of a row of `name`, or null when the row is outside it. */
function uniqueKeyOf(name: Name, row: Row): string | null {
  if (name === 'users') {
    const uid = row.id_firebase;
    return uid === undefined || uid === null ? 'null' : `v:${String(uid)}`;
  }
  const key = row.idempotency_key;
  if (typeof key !== 'string' || key === '') return null;
  const owner = row.user_id;
  const ownerKey =
    owner instanceof Types.ObjectId
      ? `o:${owner.toHexString()}`
      : `v:${String(owner)}`;
  return `${ownerKey}|${key}`;
}

class FakeSession {
  readonly fake = 'account-closure-cancel-session' as const;
  open = false;
  snapshot = 0;
  staged = new Map<string, { name: Name; row: Row }>();

  constructor(private readonly store: FakeStore) {}

  async withTransaction(work: () => Promise<unknown>): Promise<unknown> {
    for (let attempt = 1; ; attempt += 1) {
      this.open = true;
      this.snapshot = this.store.clock;
      this.staged = new Map();
      try {
        const answer = await work();
        this.store.commit(this);
        return answer;
      } catch (error) {
        this.close();
        const labels = (error as { errorLabels?: unknown } | null)?.errorLabels;
        const transient = Array.isArray(labels) && labels.includes(TRANSIENT);
        if (transient && attempt < MAX_ATTEMPTS) continue;
        throw error;
      }
    }
  }

  close(): void {
    this.open = false;
    this.staged = new Map();
  }

  async endSession(): Promise<void> {
    this.close();
  }
}

type QueryState = { projection?: Row; lean: boolean; session?: unknown };

/** A chainable query: its steps, then `exec` (or `then`) runs it. */
class FakeQuery {
  private readonly state: QueryState = { lean: false };
  constructor(
    private readonly run: (state: QueryState) => unknown,
    projection?: Row,
  ) {
    this.state.projection = projection;
  }
  session(session: unknown): this {
    this.state.session = session;
    return this;
  }
  lean(): this {
    this.state.lean = true;
    return this;
  }
  async exec(): Promise<unknown> {
    if (!this.state.lean) refuse('read that is not lean');
    return this.run(this.state);
  }
  then<R1, R2>(
    onFulfilled?: (value: unknown) => R1 | PromiseLike<R1>,
    onRejected?: (reason: unknown) => R2 | PromiseLike<R2>,
  ): Promise<R1 | R2> {
    return this.exec().then(onFulfilled, onRejected);
  }
}

class FakeStore {
  clock = 0;
  readonly rows: Record<Name, Row[]> = { users: [], withdraws: [] };
  /** The clock of each row's last committed write, by collection and id. */
  readonly committedAt = new Map<string, number>();
  readonly sessions = new Set<FakeSession>();

  constructor(readonly broken: boolean) {}

  slot(name: Name, id: string): string {
    return `${name}:${id}`;
  }

  /** The rows `session` sees: the committed ones, with its staged writes. */
  view(name: Name, session: unknown): Row[] {
    const own = session instanceof FakeSession && session.open ? session : null;
    return this.rows[name].map((row) => {
      const staged = own?.staged.get(this.slot(name, idKey(row)));
      return staged ? staged.row : row;
    });
  }

  sessionOf(value: unknown): FakeSession | null {
    if (value === undefined) return null;
    if (value instanceof FakeSession && this.sessions.has(value)) {
      if (!value.open) refuse('write with a session whose transaction ended');
      return value;
    }
    return refuse('session that this store did not start');
  }

  /** Stages (or, with no session, applies) the new version of one row. */
  write(name: Name, before: Row, after: Row, session: FakeSession | null) {
    const id = idKey(before);
    const slot = this.slot(name, id);
    for (const other of this.sessions) {
      if (other !== session && other.open && other.staged.has(slot)) {
        throw writeConflict();
      }
    }
    if (session && (this.committedAt.get(slot) ?? 0) > session.snapshot) {
      throw writeConflict();
    }
    this.assertUnique(name, after, id, session);
    if (session) {
      session.staged.set(slot, { name, row: after });
      return;
    }
    this.clock += 1;
    this.replace(name, id, after);
    this.committedAt.set(slot, this.clock);
  }

  replace(name: Name, id: string, row: Row): void {
    const at = this.rows[name].findIndex((one) => idKey(one) === id);
    this.rows[name][at] = row;
  }

  assertUnique(
    name: Name,
    row: Row,
    id: string,
    session: FakeSession | null,
  ): void {
    const key = uniqueKeyOf(name, row);
    if (key === null) return;
    const clash = this.view(name, session).some(
      (other) => idKey(other) !== id && uniqueKeyOf(name, other) === key,
    );
    if (clash) throw duplicateKey();
  }

  commit(session: FakeSession): void {
    this.clock += 1;
    for (const [slot, { name, row }] of session.staged) {
      this.replace(name, idKey(row), row);
      this.committedAt.set(slot, this.clock);
    }
    session.close();
  }
}

function applyUpdate(row: Row, update: Row, now: Date): Row {
  refuseKeys(update, ['$set', '$inc'], 'update operator');
  const next = copy(row);
  for (const [field, value] of Object.entries((update.$set ?? {}) as Row)) {
    next[field] = value;
  }
  for (const [field, by] of Object.entries((update.$inc ?? {}) as Row)) {
    const current = next[field];
    // An absent field starts at 0, as on MongoDB; a stored null or any other
    // non-number is refused with MongoDB's TypeMismatch, and nothing is
    // written.
    if (current !== undefined && typeof current !== 'number') {
      throw incTypeMismatch(field, current);
    }
    next[field] = ((current as number | undefined) ?? 0) + Number(by);
  }
  next.updatedAt = now;
  return next;
}

function fakeModel(store: FakeStore, name: Name) {
  const answer = (rows: Row[], projection: Row | undefined): Row[] =>
    rows.map((row) =>
      copy(projection ? (projectFields(row, projection) as Row) : row),
    );

  const readRows = (filter: Row, state: QueryState): Row[] => {
    if (store.broken) throw readRefused();
    if (state.session !== undefined) store.sessionOf(state.session);
    return store
      .view(name, state.session)
      .filter((row) => mongoFilterMatches(row, filter));
  };

  return {
    distinct(field: string, filter: Row) {
      return {
        async exec(): Promise<unknown[]> {
          if (store.broken) throw readRefused();
          const out: unknown[] = [];
          for (const row of store.rows[name]) {
            if (!mongoFilterMatches(row, filter)) continue;
            // A row without the field gives no value, as on MongoDB.
            if (row[field] === undefined) continue;
            const value = copy({ value: row[field] }).value;
            if (!out.some((seen) => sameBson(seen, value))) out.push(value);
          }
          return out;
        },
      };
    },
    find(filter: Row, projection?: Row) {
      return new FakeQuery(
        (state) => answer(readRows(filter, state), state.projection),
        projection,
      );
    },
    findOne(filter: Row, projection?: Row) {
      return new FakeQuery(
        (state) =>
          answer(readRows(filter, state).slice(0, 1), state.projection)[0] ??
          null,
        projection,
      );
    },
    findOneAndUpdate(filter: Row, update: Row, options: Row = {}) {
      refuseKeys(
        options,
        ['session', 'projection', 'returnDocument', 'runValidators'],
        'findOneAndUpdate option',
      );
      if (
        options.returnDocument !== undefined &&
        options.returnDocument !== 'after'
      ) {
        refuse(`returnDocument ${String(options.returnDocument)}`);
      }
      return new FakeQuery(() => {
        if (store.broken) throw writeRefused();
        const session = store.sessionOf(options.session);
        const before = store
          .view(name, session ?? undefined)
          .find((row) => mongoFilterMatches(row, filter));
        if (!before) return null;
        const after = applyUpdate(before, update, new Date());
        store.write(name, before, after, session);
        const shown = options.returnDocument === 'after' ? after : before;
        return answer([shown], options.projection as Row | undefined)[0];
      });
    },
    updateMany(filter: Row, update: Row, options: Row = {}) {
      refuseKeys(options, ['session'], 'updateMany option');
      return {
        async exec() {
          if (store.broken) throw writeRefused();
          const session = store.sessionOf(options.session);
          const hit = store
            .view(name, session ?? undefined)
            .filter((row) => mongoFilterMatches(row, filter));
          const now = new Date();
          for (const row of hit) {
            store.write(name, row, applyUpdate(row, update, now), session);
          }
          return {
            acknowledged: true,
            matchedCount: hit.length,
            modifiedCount: hit.length,
            upsertedCount: 0,
            upsertedId: null,
          };
        },
      };
    },
  };
}

/** The cancel's models and connection over in-memory rows (#6405 Part 20b). */
export function fakeAccountClosureCancelStore(broken = false) {
  const store = new FakeStore(broken);
  const connection = {
    async startSession(): Promise<FakeSession> {
      const session = new FakeSession(store);
      store.sessions.add(session);
      return session;
    },
  };
  return {
    models: {
      user: fakeModel(store, 'users'),
      withdraw: fakeModel(store, 'withdraws'),
    },
    connection,
    async reset(): Promise<void> {
      store.rows.users.length = 0;
      store.rows.withdraws.length = 0;
      store.committedAt.clear();
    },
    async seed(rows: { users?: Row[]; withdraws?: Row[] }): Promise<void> {
      for (const name of ['users', 'withdraws'] as const) {
        for (const row of rows[name] ?? []) {
          const stored = copy(row);
          const id = idKey(stored);
          if (store.rows[name].some((one) => idKey(one) === id)) {
            throw duplicateKey();
          }
          store.assertUnique(name, stored, id, null);
          store.rows[name].push(stored);
        }
      }
    },
    /** The committed rows of one collection, in stored order. */
    async stored(name: Name): Promise<Row[]> {
      return store.rows[name].map((row) => copy(row));
    },
  };
}
