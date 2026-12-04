import { Types } from 'mongoose';

import { AFFILIATE_MINT_RESERVATION_COLLECTION } from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * An in-memory stand-in for what `MongoStuckReservationsAdapter` holds (the
 * Deeplink model, its raw `collection` and the reservations' raw collection
 * on the model's `db`) and for the connection the real
 * `MongoTransactionAdapter` opens sessions on, so the REAL adapter and the
 * real transaction adapter run the port's contract in CI, where the
 * real-MongoDB specs skip (#6402 Part 32).
 *
 * It answers exactly the calls the adapter sends, the way the driver answers
 * them, and refuses any other method, argument shape or chain step:
 * - cached links: `collection.find(filter, { session }).limit(n).toArray()`,
 *   `session` a session of this store or `undefined`;
 * - reservations, through `db.collection(name)` for their one name:
 *   `find(filter).toArray()`; `findOne(filter)` and
 *   `findOne(filter, { session })`; `updateOne(filter, update, { session })`
 *   with `$set` and `$unset`, answering the driver's counts. It never
 *   inserts (no upsert), writes the first stored row the filter matches, and
 *   counts a write that changes nothing as matched and not modified.
 *
 * A filter is compared as MongoDB compares it (`mongoFilterMatches`: a null
 * matches a missing field, a date only a date, an id only an id, a text never
 * a number). Rows are kept as given; a read answers copies, in stored order.
 *
 * A session's transaction reads both collections as they were at its first
 * use and keeps its writes apart until it commits: a read in the session sees
 * them, a read outside it does not, and a callback that throws leaves the
 * store as it was. At commit, a reservation this transaction wrote that
 * another write changed since its first use is a write conflict, and the
 * callback runs again on a fresh view, as the driver retries a transient
 * conflict. A broken store fails every call when it runs.
 */
type Row = Record<string, unknown>;

const STORE_DOWN = 'stuck reservations unavailable';
const MAX_ATTEMPTS = 10;

/** Whether `error` is the failure a broken store raises. */
export function isFakeStuckReservationsDown(error: unknown): boolean {
  return error instanceof Error && error.message === STORE_DOWN;
}

function refuse(what: string): never {
  throw new Error(`the fake stuck-reservations store does not take ${what}`);
}

/** A deep copy: plain objects and lists copied, dates and ids kept. */
function copy<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Types.ObjectId) return new Types.ObjectId(value) as T;
  if (Array.isArray(value)) return value.map((item) => copy(item)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, copy(inner)]),
    ) as T;
  }
  return value;
}

/** A text that differs whenever two rows differ in a value or its type. */
function fingerprint(value: unknown): string {
  if (value instanceof Date) return `date:${value.getTime()}`;
  if (value instanceof Types.ObjectId) return `id:${value.toHexString()}`;
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) return `[${value.map(fingerprint).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .map(([key, inner]) => `${key}=${fingerprint(inner)}`)
      .join(',')}}`;
  }
  return `${typeof value}:${String(value)}`;
}

type Store = {
  reservations: Row[];
  deeplinks: Row[];
  /** Raised by every committed reservation write. */
  clock: number;
  /** The clock of each reservation's last committed write, by `_id`. */
  writtenAt: Map<string, number>;
};

type View = { reservations: Row[]; deeplinks: Row[]; clock: number };

class FakeSession {
  private view: View | null = null;
  private readonly wrote = new Set<string>();
  /** The driver's open transaction: replaced on every attempt. */
  transaction: { isActive: boolean } | undefined;
  constructor(private readonly store: Store) {}

  /** The transaction's rows, copied from the stored rows at its first use. */
  get pending(): View | null {
    if (this.transaction?.isActive !== true) return null;
    this.view ??= {
      reservations: this.store.reservations.map((row) => copy(row)),
      deeplinks: this.store.deeplinks.map((row) => copy(row)),
      clock: this.store.clock,
    };
    return this.view;
  }

  markWritten(id: string): void {
    this.wrote.add(id);
  }

  async withTransaction(fn: () => Promise<unknown>): Promise<unknown> {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      this.transaction = { isActive: true };
      this.view = null;
      this.wrote.clear();
      try {
        const result = await fn();
        const view = this.view as View | null;
        if (view && this.wrote.size > 0) {
          const conflict = [...this.wrote].some(
            (id) => (this.store.writtenAt.get(id) ?? 0) > view.clock,
          );
          if (conflict) continue;
          this.store.clock += 1;
          for (const id of this.wrote) {
            const staged = view.reservations.find(
              (row) => String(row._id) === id,
            );
            const at = this.store.reservations.findIndex(
              (row) => String(row._id) === id,
            );
            if (staged && at >= 0) this.store.reservations[at] = staged;
            this.store.writtenAt.set(id, this.store.clock);
          }
        }
        return result;
      } finally {
        if (this.transaction) this.transaction.isActive = false;
        this.transaction = undefined;
        this.view = null;
        this.wrote.clear();
      }
    }
    throw new Error('the fake store kept conflicting on every attempt');
  }

  async endSession(): Promise<void> {
    if (this.transaction) this.transaction.isActive = false;
    this.transaction = undefined;
    this.view = null;
  }
}

/** The one option the adapter passes: `{ session }`. */
function sessionOf(options: unknown): FakeSession | undefined {
  const given = options as Row | undefined;
  if (
    !given ||
    typeof given !== 'object' ||
    Object.keys(given).join() !== 'session'
  ) {
    refuse(`options ${JSON.stringify(given && Object.keys(given))}`);
  }
  if (given.session === undefined) return undefined;
  if (!(given.session instanceof FakeSession)) refuse('a session not its own');
  return given.session;
}

function applyUpdate(row: Row, update: Row): Row {
  const keys = Object.keys(update);
  if (keys.some((key) => key !== '$set' && key !== '$unset')) {
    refuse(`the update ${JSON.stringify(keys)}`);
  }
  const next: Row = { ...row, ...copy((update.$set ?? {}) as Row) };
  for (const key of Object.keys((update.$unset ?? {}) as Row)) {
    delete next[key];
  }
  return next;
}

export function fakeStuckReservationsStore() {
  const store: Store = {
    reservations: [],
    deeplinks: [],
    clock: 0,
    writtenAt: new Map(),
  };

  const reservationsIn = (session: FakeSession | undefined): Row[] =>
    session?.pending?.reservations ?? store.reservations;
  const deeplinksIn = (session: FakeSession | undefined): Row[] =>
    session?.pending?.deeplinks ?? store.deeplinks;

  const reservationCollection = {
    find: (...args: unknown[]) => {
      if (args.length !== 1) refuse(`${args.length} arguments to find`);
      const [filter] = args as [Row];
      return {
        toArray: async () =>
          store.reservations
            .filter((row) => mongoFilterMatches(row, filter))
            .map((row) => copy(row)),
      };
    },
    findOne: async (...args: unknown[]) => {
      if (args.length !== 1 && args.length !== 2) {
        refuse(`${args.length} arguments to findOne`);
      }
      const [filter, options] = args as [Row, unknown];
      const session = args.length === 2 ? sessionOf(options) : undefined;
      if (args.length === 2 && session === undefined) {
        refuse('findOne with an empty session');
      }
      const row = reservationsIn(session).find((each) =>
        mongoFilterMatches(each, filter),
      );
      return row ? copy(row) : null;
    },
    updateOne: async (...args: unknown[]) => {
      if (args.length !== 3) refuse(`${args.length} arguments to updateOne`);
      const [filter, update, options] = args as [Row, Row, unknown];
      const session = sessionOf(options);
      if (session === undefined) refuse('a write outside a session');
      const rows = reservationsIn(session);
      const at = rows.findIndex((row) => mongoFilterMatches(row, filter));
      const answer = (matched: number, modified: number) => ({
        acknowledged: true,
        matchedCount: matched,
        modifiedCount: modified,
        upsertedCount: 0,
        upsertedId: null,
      });
      if (at < 0) return answer(0, 0);
      const next = applyUpdate(rows[at], update);
      const changed = fingerprint(next) !== fingerprint(rows[at]);
      rows[at] = next;
      if (changed) session.markWritten(String(next._id));
      return answer(1, changed ? 1 : 0);
    },
  };

  const deeplinkCollection = {
    find: (...args: unknown[]) => {
      if (args.length !== 2) refuse(`${args.length} arguments to find`);
      const [filter, options] = args as [Row, unknown];
      const session = sessionOf(options);
      return {
        limit: (max: number) => ({
          toArray: async () =>
            deeplinksIn(session)
              .filter((row) => mongoFilterMatches(row, filter))
              .slice(0, max)
              .map((row) => copy(row)),
        }),
      };
    },
  };

  const down = () => Promise.reject(new Error(STORE_DOWN));
  const brokenReservations = {
    find: () => ({ toArray: down }),
    findOne: down,
    updateOne: down,
  };
  const brokenDeeplinks = {
    find: () => ({ limit: () => ({ toArray: down }) }),
  };

  const modelOf = (
    reservations: object,
    deeplinks: object,
  ): { collection: object; db: { collection: (name: string) => object } } => ({
    collection: deeplinks,
    db: {
      collection: (name: string) => {
        if (name !== AFFILIATE_MINT_RESERVATION_COLLECTION) {
          refuse(`the collection ${name}`);
        }
        return reservations;
      },
    },
  });

  return {
    model: modelOf(reservationCollection, deeplinkCollection),
    /** A model whose every call fails when it runs. */
    brokenModel: modelOf(brokenReservations, brokenDeeplinks),
    /** What `MongoTransactionAdapter` holds in place of a connection. */
    connection: { startSession: async () => new FakeSession(store) },
    clear(): void {
      store.reservations = [];
      store.deeplinks = [];
      store.writtenAt.clear();
    },
    insertReservations(rows: Row[]): void {
      for (const row of rows) store.reservations.push(copy(row));
    },
    insertDeeplinks(rows: Row[]): void {
      for (const row of rows) store.deeplinks.push(copy(row));
    },
    changeReservation(id: string, set: Row, unset: string[] = []): void {
      const at = store.reservations.findIndex((row) => String(row._id) === id);
      if (at < 0) return;
      store.reservations[at] = applyUpdate(store.reservations[at], {
        $set: set,
        $unset: Object.fromEntries(unset.map((key) => [key, ''])),
      });
      store.clock += 1;
      store.writtenAt.set(id, store.clock);
    },
    storedReservations(): Row[] {
      return store.reservations.map((row) => copy(row));
    },
  };
}
