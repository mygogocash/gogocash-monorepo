import { mongo, Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { projectFields } from 'src/test-support/project-fields';

/**
 * #6405 Part 7: an in-memory stand-in for the native database handle
 * `MongoPayoutRecordAdapter` takes (`connection.db`, `model.db.db`) and for
 * the connection its transaction runner (`MongoTransactionAdapter`) takes, so
 * the payout record port's contract runs on the real adapter in CI, where the
 * real-MongoDB spec skips.
 *
 * It answers the calls the adapter makes, the way MongoDB does:
 * - `collection(name)` answers `payout_records`, `conversions` and
 *   `walletadjustments`; any other name throws;
 * - `find(filter, options).toArray()` reads the filter with
 *   `mongoFilterMatches`, except an `_id` `$gt` clause, which it compares by
 *   ObjectId bytes; it applies an inclusion projection, `sort: { _id: 1 }`
 *   and `limit` (0 is no limit, as on MongoDB), and answers BSON copies with the driver's default promotion
 *   (an ObjectId, a Date and a Decimal128 stay what they are);
 * - `updateOne` applies `$set` and `$setOnInsert`, upserts from the filter's
 *   equality fields, and counts a row as modified only when a value changed;
 * - `listIndexes().toArray()` answers `_id_` and the built indexes, and fails
 *   with NamespaceNotFound (26) while `payout_records` does not exist;
 * - `createIndex` keeps an index; the same name and key again is a no-op, the
 *   same name with another key is IndexKeySpecsConflict (86), and the same
 *   name with other options, or the same key and options under another name,
 *   is IndexOptionsConflict (85);
 * - while a unique index is built (whatever its name), a second record with
 *   the same values of its key fields (a missing field counts as null) is
 *   refused with MongoDB's duplicate key error (11000), and so is a seed; a
 *   seed that meets a row a running transaction staged (its `_id` or a unique
 *   key) waits until that transaction ends, as a write outside a transaction
 *   does on MongoDB; a non-unique index refuses nothing, whatever its name;
 * - a write made with the session of a running transaction is staged: reads
 *   with that session see it over the rows committed when the transaction's
 *   first read or write ran (its snapshot, taken then, as MongoDB takes it at
 *   the first command), every other read sees the committed rows, and it is
 *   applied when the transaction commits, and dropped when it aborts. A
 *   write on a session with no open transaction, or on none, is applied at
 *   once. A write that meets a row or an origin another running transaction
 *   staged, or a row or an origin committed after its transaction began,
 *   fails as MongoDB's WriteConflict (112, a `MongoServerError` labelled
 *   TransientTransactionError), and `withTransaction` runs the work again
 *   only for a `MongoError` with that label, as the driver does (any other
 *   error, labelled or not, aborts and rejects after one run);
 * - a call on a session that has ended is refused with the driver's
 *   `MongoExpiredSessionError`;
 * - a broken store refuses every read with code 2 (as the failing view does
 *   on MongoDB) and every write, index read and index build with code 166,
 *   CommandNotSupportedOnView.
 * An option, an update operator or a filter the adapter never sends is
 * refused with an error, so a mutant that sends one fails here for that
 * reason; the real-MongoDB spec is the judge of such a mutant.
 */
type Row = Record<string, unknown>;
export type FakePayoutCollection =
  'payout_records' | 'conversions' | 'walletadjustments';

const RECORDS: FakePayoutCollection = 'payout_records';
const NAMES: readonly FakePayoutCollection[] = [
  'payout_records',
  'conversions',
  'walletadjustments',
];
const TRANSIENT = 'TransientTransactionError';
const MAX_ATTEMPTS = 20;

export const FAKE_READ_REFUSED = 2;
export const FAKE_WRITE_REFUSED = 166;

export type FakeIndex = {
  name: string;
  key: Record<string, number>;
  unique?: true;
};

function copy<T extends Row>(row: T): T {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row)) as T;
}

function refuse(what: string): never {
  throw new Error(`the in-memory payout record store has no ${what}`);
}

function refuseKeys(value: unknown, known: readonly string[], what: string) {
  for (const key of Object.keys((value ?? {}) as Row)) {
    if (!known.includes(key)) refuse(`${what} ${key}`);
  }
}

function coded(message: string, code: number, codeName: string): Error {
  return Object.assign(new Error(message), { code, codeName });
}

function readRefused(): Error {
  return coded('fixture read refused', FAKE_READ_REFUSED, 'BadValue');
}

function writeRefused(): Error {
  return coded(
    'Namespace is a view, not a collection',
    FAKE_WRITE_REFUSED,
    'CommandNotSupportedOnView',
  );
}

function writeConflict(): Error {
  return new mongo.MongoServerError({
    message: 'WriteConflict error',
    code: 112,
    codeName: 'WriteConflict',
    errorLabels: [TRANSIENT],
  });
}

/** The driver's retry rule: a `MongoError` labelled TransientTransactionError. */
function isTransient(error: unknown): boolean {
  return (
    error instanceof mongo.MongoError &&
    !(error instanceof mongo.MongoInvalidArgumentError) &&
    error.hasErrorLabel(TRANSIENT)
  );
}

function duplicateKey(index: string): Error {
  return coded(
    `E11000 duplicate key error index: ${index} (in-memory payout record store)`,
    11000,
    'DuplicateKey',
  );
}

function idOf(row: Row): string {
  const id = row._id;
  if (!(id instanceof Types.ObjectId)) refuse('row without an ObjectId _id');
  return id.toHexString();
}

/** Two stored values are the same BSON value: type and content. */
function sameValue(left: unknown, right: unknown): boolean {
  return Buffer.from(mongo.BSON.serialize({ v: left })).equals(
    Buffer.from(mongo.BSON.serialize({ v: right })),
  );
}

/**
 * A row's entry in an index: the values of its key fields in key order, by
 * BSON type and value, a missing field as null (as a unique index keeps it).
 */
function keyOf(row: Row, key: Record<string, number>): string {
  return Buffer.from(
    mongo.BSON.serialize(
      Object.fromEntries(
        Object.keys(key).map((field, at) => [String(at), row[field] ?? null]),
      ),
    ),
  ).toString('hex');
}

/** Whether two rows hold one entry of a unique index. */
function clashes(left: Row, right: Row, index: FakeIndex): boolean {
  return (
    idOf(left) !== idOf(right) &&
    keyOf(left, index.key) === keyOf(right, index.key)
  );
}

function isPageClause(branch: Row): boolean {
  const keys = Object.keys(branch);
  if (keys.length !== 1 || keys[0] !== '_id') return false;
  const condition = branch._id as Row | null;
  return (
    condition !== null &&
    typeof condition === 'object' &&
    Object.keys(condition).length === 1 &&
    '$gt' in condition
  );
}

function matches(row: Row, filter: Row): boolean {
  if (Array.isArray(filter.$and)) {
    const rest = Object.fromEntries(
      Object.entries(filter).filter(([key]) => key !== '$and'),
    );
    return (
      (filter.$and as Row[]).every((branch) => matches(row, branch)) &&
      mongoFilterMatches(row, rest)
    );
  }
  if (isPageClause(filter)) {
    const after = (filter._id as Row).$gt;
    if (!(after instanceof Types.ObjectId)) refuse('page after a non-ObjectId');
    return (
      row._id instanceof Types.ObjectId &&
      Buffer.compare(row._id.id, after.id) > 0
    );
  }
  return mongoFilterMatches(row, filter);
}

class FakeSession {
  open = false;
  hasEnded = false;
  /** Taken at the attempt's first read or write; unset until then. */
  snapshot: number | undefined;
  attempt: { isActive: true } | undefined;
  staged = new Map<string, { name: FakePayoutCollection; row: Row }>();

  constructor(private readonly store: FakeStore) {}

  /** The driver's transaction of this attempt; `mongoTokenFor` reads it. */
  get transaction(): { isActive: true } | undefined {
    return this.open ? this.attempt : undefined;
  }

  async withTransaction(work: () => Promise<unknown>): Promise<unknown> {
    for (let attempt = 1; ; attempt += 1) {
      this.open = true;
      this.attempt = { isActive: true };
      this.snapshot = undefined;
      this.staged = new Map();
      try {
        const answer = await work();
        this.store.commit(this);
        return answer;
      } catch (error) {
        this.close();
        if (isTransient(error) && attempt < MAX_ATTEMPTS) continue;
        throw error;
      }
    }
  }

  close(): void {
    this.open = false;
    this.attempt = undefined;
    this.staged = new Map();
    this.store.settled();
  }

  async endSession(): Promise<void> {
    this.close();
    this.hasEnded = true;
  }
}

class FakeStore {
  clock = 0;
  recordsExist = false;
  indexes: FakeIndex[] = [];
  readonly rows: Record<FakePayoutCollection, Row[]> = {
    payout_records: [],
    conversions: [],
    walletadjustments: [],
  };
  readonly committedAt = new Map<string, number>();
  /** Every committed version of each row, oldest first, for snapshot reads. */
  readonly history = new Map<string, Array<{ at: number; row: Row }>>();
  readonly sessions = new Set<FakeSession>();

  /** Callers waiting for a running transaction to end. */
  private waiting: Array<() => void> = [];

  constructor(readonly broken: boolean) {}

  /** The transaction's snapshot, taken at its first read or write. */
  snapshotOf(session: FakeSession): number {
    session.snapshot ??= this.clock;
    return session.snapshot;
  }

  /** A transaction ended (committed or aborted): wake every waiting caller. */
  settled(): void {
    const waiting = this.waiting;
    this.waiting = [];
    for (const wake of waiting) wake();
  }

  /** Whether a running transaction staged `row`'s `_id` or a unique key of it. */
  stagedClash(name: FakePayoutCollection, row: Row): boolean {
    const unique = this.uniqueIndexes(name);
    return [...this.sessions].some(
      (session) =>
        session.open &&
        [...session.staged.values()].some(
          (one) =>
            one.name === name &&
            (idOf(one.row) === idOf(row) ||
              unique.some((index) => clashes(one.row, row, index))),
        ),
    );
  }

  /** Waits until `row` meets nothing a running transaction staged. */
  async untilUnstaged(name: FakePayoutCollection, row: Row): Promise<void> {
    while (this.stagedClash(name, row)) {
      await new Promise<void>((wake) => this.waiting.push(wake));
    }
  }

  /** The session a call runs in: an open transaction, or null (at once). */
  sessionOf(value: unknown): FakeSession | null {
    if (value === undefined) return null;
    if (!(value instanceof FakeSession) || !this.sessions.has(value)) {
      return refuse('session that this store did not start');
    }
    if (value.hasEnded) {
      throw new mongo.MongoExpiredSessionError(
        'Use of expired sessions is not permitted',
      );
    }
    if (!value.open) return null;
    // Every read and write of an open transaction comes here: the first one
    // takes its snapshot, whatever rows it then meets.
    this.snapshotOf(value);
    return value;
  }

  slot(name: FakePayoutCollection, id: string): string {
    return `${name}:${id}`;
  }

  /**
   * The rows `session` sees: outside a transaction the committed ones; in a
   * transaction those committed by its snapshot (as MongoDB's snapshot read
   * concern does), with its own staged writes over them.
   */
  view(name: FakePayoutCollection, session: FakeSession | null): Row[] {
    const committed = session
      ? this.rows[name].flatMap((row) => {
          const versions = this.history.get(this.slot(name, idOf(row))) ?? [];
          const at = this.snapshotOf(session);
          const seen = versions.filter((one) => one.at <= at);
          return seen.length ? [seen[seen.length - 1].row] : [];
        })
      : this.rows[name];
    const overlaid = committed.map((row) => {
      const staged = session?.staged.get(this.slot(name, idOf(row)));
      return staged ? staged.row : row;
    });
    const added = [...(session?.staged.values() ?? [])]
      .filter(
        (one) =>
          one.name === name &&
          !committed.some((row) => idOf(row) === idOf(one.row)),
      )
      .map((one) => one.row);
    return [...overlaid, ...added];
  }

  /** The unique indexes of `name` (only `payout_records` has indexes). */
  uniqueIndexes(name: FakePayoutCollection): FakeIndex[] {
    return name === RECORDS ? this.indexes.filter((index) => index.unique) : [];
  }

  /** Stages (or, with no open transaction, applies) one row's new version. */
  write(name: FakePayoutCollection, row: Row, session: FakeSession | null) {
    const id = idOf(row);
    const slot = this.slot(name, id);
    const unique = this.uniqueIndexes(name);
    for (const other of this.sessions) {
      if (other === session || !other.open) continue;
      if (other.staged.has(slot)) throw writeConflict();
      if (
        [...other.staged.values()].some(
          (one) =>
            one.name === name &&
            unique.some((index) => clashes(one.row, row, index)),
        )
      ) {
        throw writeConflict();
      }
    }
    if (
      session &&
      (this.committedAt.get(slot) ?? 0) > this.snapshotOf(session)
    ) {
      throw writeConflict();
    }
    // A row with the same unique key committed after the snapshot: MongoDB
    // meets its key in the unique index and fails the write as a conflict.
    if (
      session &&
      this.rows[name].some(
        (other) =>
          unique.some((index) => clashes(other, row, index)) &&
          (this.committedAt.get(this.slot(name, idOf(other))) ?? 0) >
            this.snapshotOf(session),
      )
    ) {
      throw writeConflict();
    }
    for (const index of unique) {
      const clash = this.view(name, session).some((other) =>
        clashes(other, row, index),
      );
      if (clash) throw duplicateKey(index.name);
    }
    if (session) {
      session.staged.set(slot, { name, row });
      return;
    }
    this.apply(name, row);
  }

  apply(name: FakePayoutCollection, row: Row): void {
    this.clock += 1;
    const id = idOf(row);
    const at = this.rows[name].findIndex((one) => idOf(one) === id);
    if (at === -1) this.rows[name].push(row);
    else this.rows[name][at] = row;
    this.committedAt.set(this.slot(name, id), this.clock);
    const versions = this.history.get(this.slot(name, id)) ?? [];
    versions.push({ at: this.clock, row });
    this.history.set(this.slot(name, id), versions);
    if (name === RECORDS) this.recordsExist = true;
  }

  commit(session: FakeSession): void {
    for (const { name, row } of session.staged.values()) this.apply(name, row);
    session.close();
  }

  createIndex(
    key: Record<string, number>,
    options: { name: string; unique?: boolean },
  ): string {
    refuseKeys(options, ['name', 'unique'], 'createIndex option');
    const wanted: FakeIndex = {
      name: options.name,
      key: { ...key },
      ...(options.unique ? { unique: true as const } : {}),
    };
    const sameKey = (index: FakeIndex) =>
      JSON.stringify(index.key) === JSON.stringify(wanted.key);
    const byName = this.indexes.find((index) => index.name === wanted.name);
    if (byName) {
      if (!sameKey(byName)) {
        throw coded('index name in use', 86, 'IndexKeySpecsConflict');
      }
      if (Boolean(byName.unique) !== Boolean(wanted.unique)) {
        throw coded(
          'index exists with other options',
          85,
          'IndexOptionsConflict',
        );
      }
      return wanted.name;
    }
    // MongoDB keeps a unique and a non-unique index on one key side by side;
    // the same key with the same options under another name is refused.
    if (
      this.indexes.some(
        (index) =>
          sameKey(index) && Boolean(index.unique) === Boolean(wanted.unique),
      )
    ) {
      throw coded('index exists with another name', 85, 'IndexOptionsConflict');
    }
    if (wanted.unique) {
      const keys = this.rows[RECORDS].map((row) => keyOf(row, wanted.key));
      if (new Set(keys).size !== keys.length) throw duplicateKey(wanted.name);
    }
    this.indexes.push(wanted);
    this.recordsExist = true;
    return wanted.name;
  }
}

const UPDATE_OPERATORS = ['$set', '$setOnInsert'] as const;

function collectionOf(store: FakeStore, name: FakePayoutCollection) {
  return {
    find(filter: Row, options: Row = {}) {
      refuseKeys(
        options,
        ['projection', 'sort', 'limit', 'session'],
        'find option',
      );
      if (
        options.sort !== undefined &&
        JSON.stringify(options.sort) !== JSON.stringify({ _id: 1 })
      ) {
        refuse(`sort ${JSON.stringify(options.sort)}`);
      }
      return {
        async toArray(): Promise<Row[]> {
          if (store.broken) throw readRefused();
          const session = store.sessionOf(options.session);
          let rows = store
            .view(name, session)
            .filter((row) => matches(row, filter));
          if (options.sort !== undefined) {
            rows = [...rows].sort((left, right) =>
              Buffer.compare(
                (left._id as Types.ObjectId).id,
                (right._id as Types.ObjectId).id,
              ),
            );
          }
          // As MongoDB: 0 is no limit, and a negative limit takes its size.
          if (typeof options.limit === 'number' && options.limit !== 0) {
            rows = rows.slice(0, Math.abs(options.limit));
          }
          return rows.map((row) =>
            copy(
              options.projection
                ? (projectFields(row, options.projection) as Row)
                : row,
            ),
          );
        },
      };
    },
    async updateOne(filter: Row, update: Row, options: Row = {}) {
      refuseKeys(options, ['upsert', 'session'], 'updateOne option');
      refuseKeys(update, UPDATE_OPERATORS, 'update operator');
      if (store.broken) throw writeRefused();
      if (name !== RECORDS) refuse(`write to ${name}`);
      const session = store.sessionOf(options.session);
      const found = store
        .view(name, session)
        .find((row) => matches(row, filter));
      if (found) {
        const next = copy(found);
        for (const [field, value] of Object.entries(
          (update.$set ?? {}) as Row,
        )) {
          next[field] = value;
        }
        const changed = Object.keys(next).some(
          (field) => !sameValue(next[field], found[field]),
        );
        if (changed) store.write(name, copy(next), session);
        return {
          acknowledged: true,
          matchedCount: 1,
          modifiedCount: changed ? 1 : 0,
          upsertedCount: 0,
          upsertedId: null,
        };
      }
      if (options.upsert !== true) {
        return {
          acknowledged: true,
          matchedCount: 0,
          modifiedCount: 0,
          upsertedCount: 0,
          upsertedId: null,
        };
      }
      const inserted: Row = { _id: new Types.ObjectId() };
      for (const [field, value] of Object.entries(filter)) {
        if (field.startsWith('$')) refuse(`upsert from ${field}`);
        inserted[field] = value;
      }
      for (const operator of ['$setOnInsert', '$set'] as const) {
        for (const [field, value] of Object.entries(
          (update[operator] ?? {}) as Row,
        )) {
          inserted[field] = value;
        }
      }
      store.write(name, copy(inserted), session);
      return {
        acknowledged: true,
        matchedCount: 0,
        modifiedCount: 0,
        upsertedCount: 1,
        upsertedId: inserted._id,
      };
    },
    listIndexes() {
      if (name !== RECORDS) refuse(`listIndexes on ${name}`);
      return {
        async toArray(): Promise<Row[]> {
          if (store.broken) throw writeRefused();
          if (!store.recordsExist) {
            throw coded('ns does not exist', 26, 'NamespaceNotFound');
          }
          return [
            { v: 2, key: { _id: 1 }, name: '_id_' },
            ...store.indexes.map((index) => ({
              v: 2,
              key: { ...index.key },
              name: index.name,
              ...(index.unique ? { unique: true } : {}),
            })),
          ];
        },
      };
    },
    async createIndex(
      key: Record<string, number>,
      options: { name: string; unique?: boolean },
    ): Promise<string> {
      if (name !== RECORDS) refuse(`createIndex on ${name}`);
      if (store.broken) throw writeRefused();
      return store.createIndex(key, options);
    },
  };
}

/** The payout record store over in-memory rows (#6405 Part 7). */
export function fakePayoutRecordStore(broken = false) {
  const store = new FakeStore(broken);
  /** Every collection name the adapter asked for, in order. */
  const names: string[] = [];
  const db = {
    collection(name: string) {
      names.push(name);
      if (!(NAMES as readonly string[]).includes(name)) {
        refuse(`collection ${name}`);
      }
      return collectionOf(store, name as FakePayoutCollection);
    },
  };
  const connection = {
    db,
    async startSession(): Promise<FakeSession> {
      const session = new FakeSession(store);
      store.sessions.add(session);
      return session;
    },
  };
  return {
    db,
    connection,
    names,
    async reset(): Promise<void> {
      for (const name of NAMES) store.rows[name].length = 0;
      store.indexes = [];
      store.recordsExist = false;
      store.committedAt.clear();
      store.history.clear();
      names.length = 0;
    },
    async seed(rows: Partial<Record<FakePayoutCollection, Row[]>>) {
      for (const name of NAMES) {
        for (const row of rows[name] ?? []) {
          const stored = copy(row);
          const id = idOf(stored);
          await store.untilUnstaged(name, stored);
          if (store.rows[name].some((one) => idOf(one) === id)) {
            throw duplicateKey('_id_');
          }
          for (const index of store.uniqueIndexes(name)) {
            if (store.rows[name].some((one) => clashes(one, stored, index))) {
              throw duplicateKey(index.name);
            }
          }
          store.apply(name, stored);
        }
      }
    },
    /** The committed rows of one collection, by ascending `_id`. */
    async stored(name: FakePayoutCollection): Promise<Row[]> {
      return [...store.rows[name]]
        .sort((left, right) =>
          Buffer.compare(
            (left._id as Types.ObjectId).id,
            (right._id as Types.ObjectId).id,
          ),
        )
        .map((row) => copy(row));
    },
    /** The built indexes of `payout_records`, `_id_` left out. */
    async indexes(): Promise<FakeIndex[]> {
      return store.indexes.map((index) => ({
        ...index,
        key: { ...index.key },
      }));
    },
    async buildIndex(
      key: Record<string, number>,
      options: { name: string; unique?: boolean },
    ): Promise<void> {
      store.createIndex(key, options);
    },
    async recordsCollectionExists(): Promise<boolean> {
      return store.recordsExist;
    },
    /**
     * Writes one source row in the open transaction of `session` (the money
     * write a dual-write follows); the adapter never writes a source row.
     */
    async stageSource(
      session: unknown,
      name: Exclude<FakePayoutCollection, 'payout_records'>,
      row: Row,
    ): Promise<void> {
      const open = store.sessionOf(session);
      if (!open) refuse('source write outside a transaction');
      store.write(name, copy(row), open);
    },
  };
}
