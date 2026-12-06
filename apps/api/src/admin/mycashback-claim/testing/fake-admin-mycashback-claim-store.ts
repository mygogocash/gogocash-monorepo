import mongoose, { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import {
  MyCashbackClaimOtp,
  MyCashbackClaimOtpSchema,
} from 'src/user/schemas/mycashback-claim-otp.schema';

/**
 * #6405 Part Q1b, PR B: an in-memory stand-in for the three models
 * `MongoAdminMyCashbackClaimAdapter` holds (the link codes, the members and
 * the MyCashback accounts) and for the connection its transaction runner
 * takes, so the claim port's contract runs on the real adapter in CI, where
 * the real-MongoDB spec skips.
 *
 * It answers the calls the adapter makes, the way the models and MongoDB do:
 * - the code schema is the real one, on a Mongoose instance with no
 *   connection: a non-lean `findOne` answers a real hydrated document, and
 *   its save checks the whole row, writes only the paths that changed with
 *   `updatedAt`, and adds one to the version when it replaces a list, as
 *   Mongoose does; a save that replaces a list of a row whose stored
 *   version is no longer the one read fails as Mongoose's VersionError,
 *   writing nothing; a save of a row no longer stored fails as Mongoose's
 *   DocumentNotFoundError;
 * - `findOneAndUpdate` with `upsert` replaces the `$set` fields of the first
 *   match with `updatedAt`, or stores a new code built from the filter's
 *   fields and `$set` with the schema's defaults, the times and version 0;
 * - a filter is read by `mongoFilterMatches`, with no casts; collation
 *   strength 2 compares text in any letter case;
 * - the codes' unique key is (member, channel, contact), and the hash
 *   while the contract's hash fence is up (the schema's live-contact key
 *   exists on no server: MongoDB refuses `$ne` in a partial index); the
 *   members' unique key is each linked account id. A write that breaks one
 *   with a committed row fails with MongoDB's duplicate-key error (11000);
 * - a write made with the session of a running transaction is seen only by
 *   reads made with that session until the transaction commits, and is
 *   undone when it fails. A write that meets a row another running
 *   transaction wrote, or one committed after its transaction began, fails
 *   as MongoDB's WriteConflict (112, a transient transaction error), and the
 *   transaction runs its work again, as the driver's `withTransaction` does;
 * - a lean read answers plain copies of the stored rows (a projection's
 *   fields only, with `_id`), in stored order, cut at `limit`.
 * A filter operator, a query step, an update operator or a write option the
 * adapter never sends is refused with an error, so a mutant that sends one
 * fails here for that reason; the real-MongoDB spec is the judge of such a
 * mutant.
 */
type Row = Record<string, unknown>;

export const BROKEN_ADMIN_MYCASHBACK_CLAIM_STORE_MESSAGE =
  'the in-memory MyCashback claim store is down';

const offline = new mongoose.Mongoose();
const Otp = offline.model<MyCashbackClaimOtp>(
  MyCashbackClaimOtp.name,
  MyCashbackClaimOtpSchema.clone(),
);

const TRANSIENT = 'TransientTransactionError';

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

function same(left: unknown, right: unknown): boolean {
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

function refuse(what: string): never {
  throw new Error(`the in-memory MyCashback claim store has no ${what}`);
}

function refuseKeys(value: unknown, known: readonly string[], what: string) {
  for (const key of Object.keys((value ?? {}) as Row)) {
    if (!known.includes(key)) refuse(`${what} ${key}`);
  }
}

function duplicateKey(index: string): Error {
  return Object.assign(
    new Error(`E11000 duplicate key error index: ${index}`),
    { code: 11000 },
  );
}

function writeConflict(): Error {
  return Object.assign(new Error('WriteConflict error'), {
    code: 112,
    codeName: 'WriteConflict',
    errorLabels: [TRANSIENT],
  });
}

/** Lower-cases every text in a value, for collation strength 2. */
function folded(value: unknown): unknown {
  if (typeof value === 'string') return value.toLowerCase();
  if (value instanceof Types.ObjectId || value instanceof Date) return value;
  if (Array.isArray(value)) return value.map(folded);
  if (value !== null && typeof value === 'object') {
    const out: Row = {};
    for (const [key, inner] of Object.entries(value)) out[key] = folded(inner);
    return out;
  }
  return value;
}

type FakeSession = {
  readonly fake: 'admin-mycashback-claim-session';
  open: boolean;
  /** The commit count when the running attempt began. */
  snapshot: number;
  touched: Set<Slot>;
};

/** One stored row: its committed version and a running transaction's. */
type Slot = {
  committed: Row | null;
  pending?: { session: FakeSession; row: Row | null };
  /** The commit count of the committed version's write. */
  committedAt: number;
};

type QueryState = {
  projection?: Row;
  limit?: number;
  lean: boolean;
  collation?: Row;
  session?: unknown;
};

/** A chainable query: its steps, then `exec` (or `then`) runs it. */
class FakeQuery {
  private readonly state: QueryState = { lean: false };
  constructor(private readonly run: (state: QueryState) => Promise<unknown>) {}
  select(projection: Row): this {
    if (typeof projection !== 'object')
      refuse('projection that is not an object');
    this.state.projection = projection;
    return this;
  }
  limit(limit: number): this {
    this.state.limit = limit;
    return this;
  }
  lean(): this {
    this.state.lean = true;
    return this;
  }
  collation(collation: Row): this {
    if (collation.locale !== 'en' || collation.strength !== 2) {
      refuse('collation but English at strength 2');
    }
    refuseKeys(collation, ['locale', 'strength'], 'collation option');
    this.state.collation = collation;
    return this;
  }
  session(session: unknown): this {
    this.state.session = session;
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

/** A lean read's rows: limited and projected. */
function leanAnswer(rows: Row[], state: QueryState): Row[] {
  const out = state.limit ? rows.slice(0, state.limit) : rows;
  return out.map((row) => {
    if (!state.projection) return clone(row) as Row;
    const picked: Row = { _id: row._id };
    for (const [field, keep] of Object.entries(state.projection)) {
      if (keep !== 1) refuse('projection that leaves a field out');
      if (field in row) picked[field] = clone(row[field]);
    }
    return picked;
  });
}

function matches(row: Row, filter: Row, collation?: Row): boolean {
  return collation
    ? mongoFilterMatches(folded(row) as Row, folded(filter) as Row)
    : mongoFilterMatches(row, filter);
}

/** The unique keys of a row, by index name; a clash on one is a duplicate. */
type UniqueKeys = (row: Row) => Array<[string, string]>;

/**
 * The codes' unique keys: (member, channel, contact), and the hash while
 * `hashFence` is up. The schema's live-contact key exists on no server
 * (MongoDB refuses `$ne` in a partial index), so it is not kept here either.
 */
const otpKeys =
  (hashFence: () => boolean): UniqueKeys =>
  (row) => {
    const keys: Array<[string, string]> = [
      [
        'uniq_mycashback_claim_target',
        JSON.stringify([String(row.userId), row.channel, row.target]),
      ],
    ];
    if (hashFence()) keys.push(['contract_unique_hash', String(row.otpHash)]);
    return keys;
  };

const memberKeys: UniqueKeys = (row) => {
  const linked = row.mycashback_linked_ids;
  if (!Array.isArray(linked) || linked.length === 0) return [];
  return linked.map((id) => ['uniq_user_mycashback_linked_id', String(id)]);
};

export function fakeAdminMyCashbackClaimStore() {
  let commits = 0;

  /** A collection of slots, with the transaction rules above. */
  const table = (keysOf: UniqueKeys) => {
    let slots: Slot[] = [];
    const visible = (slot: Slot, session?: unknown): Row | null =>
      slot.pending && slot.pending.session === session
        ? slot.pending.row
        : slot.committed;
    const openSession = (session: unknown): FakeSession | undefined => {
      const fake = session as FakeSession | undefined;
      return fake?.fake === 'admin-mycashback-claim-session' && fake.open
        ? fake
        : undefined;
    };
    const t = {
      clear() {
        slots = [];
      },
      /** The rows a read made with `session` (or none) sees, as slots. */
      seenBy(session?: unknown): Array<[Slot, Row]> {
        const out: Array<[Slot, Row]> = [];
        for (const slot of slots) {
          const row = visible(slot, openSession(session));
          if (row) out.push([slot, row]);
        }
        return out;
      },
      rows(session?: unknown): Row[] {
        return t.seenBy(session).map(([, row]) => row);
      },
      /** Fails when `next` in `slot` clashes with another row's unique key. */
      checkUnique(slot: Slot | null, next: Row, session?: FakeSession) {
        const wanted = new Map(
          keysOf(next).map(([index, key]) => [key, index]),
        );
        if (wanted.size === 0) return;
        const clash = (row: Row | null) =>
          row ? keysOf(row).find(([, key]) => wanted.has(key)) : undefined;
        for (const other of slots) {
          if (other === slot) continue;
          const mine = other.pending?.session === session && session;
          const seen = mine ? other.pending!.row : other.committed;
          const found = clash(seen);
          if (found) {
            if (session && !mine && other.committedAt > session.snapshot) {
              throw writeConflict();
            }
            throw duplicateKey(found[0]);
          }
          if (other.pending && !mine && clash(other.pending.row)) {
            throw writeConflict();
          }
        }
      },
      /** Writes `next` (null deletes) into `slot`, in `session` when open. */
      write(slot: Slot, next: Row | null, sessionLike?: unknown) {
        const session = openSession(sessionLike);
        if (slot.pending && slot.pending.session !== session) {
          throw writeConflict();
        }
        if (session && !slot.pending && slot.committedAt > session.snapshot) {
          throw writeConflict();
        }
        if (next) t.checkUnique(slot, next, session);
        if (session) {
          slot.pending = { session, row: next };
          session.touched.add(slot);
          return;
        }
        slot.committed = next;
        slot.committedAt = ++commits;
        if (!next) slots = slots.filter((held) => held !== slot);
      },
      insert(row: Row, sessionLike?: unknown) {
        const session = openSession(sessionLike);
        t.checkUnique(null, row, session);
        const slot: Slot = { committed: null, committedAt: 0 };
        slots.push(slot);
        if (session) {
          slot.pending = { session, row };
          session.touched.add(slot);
        } else {
          slot.committed = row;
          slot.committedAt = ++commits;
        }
      },
      /** Ends `session`'s writes: committed, or undone. */
      settle(session: FakeSession, commit: boolean) {
        for (const slot of slots.filter((held) => session.touched.has(held))) {
          if (slot.pending?.session !== session) continue;
          if (commit) {
            slot.committed = slot.pending.row;
            slot.committedAt = ++commits;
          }
          slot.pending = undefined;
        }
        slots = slots.filter((slot) => slot.committed || slot.pending);
      },
    };
    return t;
  };

  let hashFence = false;
  const otps = table(otpKeys(() => hashFence));
  const members = table(memberKeys);
  const accounts = table(() => []);
  const sessions = new Set<FakeSession>();

  const sessionOf = (options: unknown) => {
    refuseKeys(options, ['session'], 'option');
    return (options as { session?: unknown } | undefined)?.session;
  };

  /** A hydrated code whose save writes back to the store. */
  const hydrated = (row: Row) => {
    const doc = Otp.hydrate(clone(row) as Row);
    const save = async (options?: Row) => {
      const session = sessionOf(options);
      await doc.validate();
      const paths = doc.modifiedPaths();
      if (paths.length === 0) return doc;
      const found = otps
        .seenBy(session)
        .find(([, held]) => same(held._id, doc._id));
      if (!found) {
        throw Object.assign(
          new Error(
            `No document found for query "{ _id: ${String(doc._id)} }"`,
          ),
          { name: 'DocumentNotFoundError' },
        );
      }
      const [slot, before] = found;
      const next = clone(before) as Row;
      const plain = doc.toObject() as unknown as Row;
      // A save that replaces a list sends the version the document holds in
      // its filter (when it holds one), so a row another write moved on
      // matches nothing and Mongoose fails with VersionError, writing nothing.
      const held = doc.get('__v') as unknown;
      if (
        held != null &&
        before.__v !== held &&
        paths.some((path) => Array.isArray(plain[path]))
      ) {
        throw Object.assign(
          new Error(
            `No matching document found for id "${String(doc._id)}" version ${String(held)} modifiedPaths "${paths.join(', ')}"`,
          ),
          { name: 'VersionError' },
        );
      }
      for (const path of paths) {
        if (plain[path] === undefined) delete next[path];
        else next[path] = clone(plain[path]);
      }
      if (paths.some((path) => Array.isArray(plain[path]))) {
        next.__v = Number(before.__v ?? 0) + 1;
      }
      next.updatedAt = new Date();
      otps.write(slot, next, session);
      doc.set('updatedAt', next.updatedAt);
      if (next.__v !== before.__v) doc.set('__v', next.__v);
      return doc;
    };
    return Object.assign(doc, { save });
  };

  const otpModel = {
    deleteMany(filter: Row) {
      return new FakeQuery(async () => {
        const doomed = otps.seenBy().filter(([, row]) => matches(row, filter));
        for (const [slot] of doomed) otps.write(slot, null);
        return { acknowledged: true, deletedCount: doomed.length };
      });
    },
    deleteOne(filter: Row) {
      return new FakeQuery(async () => {
        const found = otps.seenBy().find(([, row]) => matches(row, filter));
        if (found) otps.write(found[0], null);
        return { acknowledged: true, deletedCount: found ? 1 : 0 };
      });
    },
    findOne(filter: Row) {
      return new FakeQuery(async (state) => {
        if (state.collation) refuse('collation on the codes');
        const found = otps
          .rows(state.session)
          .find((row) => matches(row, filter));
        if (!found) return null;
        if (state.lean) return leanAnswer([found], state)[0];
        if (state.projection) refuse('hydrated read with a projection');
        return hydrated(found);
      });
    },
    findOneAndUpdate(filter: Row, update: Row, options: Row) {
      refuseKeys(update, ['$set'], 'update operator');
      if (
        options?.upsert !== true ||
        options.returnDocument !== 'after' ||
        options.setDefaultsOnInsert !== true
      ) {
        refuse('findOneAndUpdate but an upsert answering the code after');
      }
      refuseKeys(
        options,
        ['upsert', 'returnDocument', 'setDefaultsOnInsert'],
        'option',
      );
      return new FakeQuery(async (state) => {
        if (state.collation || state.session) refuse('step on an upsert');
        const now = new Date();
        const set = clone(update.$set) as Row;
        const found = otps.seenBy().find(([, row]) => matches(row, filter));
        if (found) {
          const next = { ...(clone(found[1]) as Row), ...set, updatedAt: now };
          otps.write(found[0], next);
          return Otp.hydrate(clone(next) as Row);
        }
        const fields: Row = { ...set };
        for (const [key, value] of Object.entries(filter)) {
          if (key.startsWith('$')) refuse(`upsert filter ${key}`);
          if (value !== null && typeof value === 'object') {
            if (!(value instanceof Types.ObjectId))
              refuse('upsert filter operator');
          }
          fields[key] = value;
        }
        const doc = new Otp(fields);
        doc.set({ createdAt: now, updatedAt: now, __v: 0 });
        const row = clone(doc.toObject()) as Row;
        otps.insert(row);
        return Otp.hydrate(clone(row) as Row);
      });
    },
    /**
     * An atomic `$inc` on the first match, with `updatedAt` as Mongoose's
     * timestamps stamp it. No adapter sends it today: it is here so that a
     * mutant counting a wrong attempt this way fails the contract on an
     * assertion, as it does on MongoDB, not on a missing method (#7943).
     */
    updateOne(filter: Row, update: Row, options?: Row) {
      refuseKeys(update, ['$inc'], 'update operator');
      if (options !== undefined) refuse('option on a code update');
      return new FakeQuery(async (state) => {
        if (state.collation || state.session) refuse('step on a code update');
        const found = otps.seenBy().find(([, row]) => matches(row, filter));
        if (!found) {
          return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
        }
        const [slot, before] = found;
        const next = clone(before) as Row;
        for (const [field, by] of Object.entries(update.$inc as Row)) {
          next[field] = Number(next[field] ?? 0) + Number(by);
        }
        next.updatedAt = new Date();
        otps.write(slot, next);
        return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
      });
    },
  };

  const userModel = {
    findOne(filter: Row) {
      return new FakeQuery(async (state) => {
        if (!state.lean) refuse('hydrated member read');
        const found = members
          .rows(state.session)
          .find((row) => matches(row, filter));
        return found ? leanAnswer([found], state)[0] : null;
      });
    },
    updateOne(filter: Row, update: Row, options?: Row) {
      refuseKeys(update, ['$addToSet', '$set', '$unset'], 'update operator');
      const session = sessionOf(options);
      return new FakeQuery(async () => {
        const found = members
          .seenBy(session)
          .find(([, row]) => matches(row, filter));
        if (!found) {
          return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
        }
        const [slot, before] = found;
        const next = clone(before) as Row;
        for (const [field, value] of Object.entries(
          (update.$addToSet ?? {}) as Row,
        )) {
          const list = Array.isArray(next[field])
            ? (next[field] as unknown[])
            : [];
          if (!list.some((held) => same(held, value))) list.push(clone(value));
          next[field] = list;
        }
        Object.assign(next, clone(update.$set ?? {}));
        for (const field of Object.keys((update.$unset ?? {}) as Row)) {
          delete next[field];
        }
        next.updatedAt = new Date();
        members.write(slot, next, session);
        return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
      });
    },
  };

  const myCashbackModel = {
    find(filter: Row) {
      return new FakeQuery(async (state) => {
        if (!state.lean) refuse('hydrated account read');
        if (state.session) refuse('account read in a transaction');
        return leanAnswer(
          accounts
            .rows()
            .filter((row) => matches(row, filter, state.collation)),
          state,
        );
      });
    },
  };

  /**
   * The connection `MongoTransactionAdapter` takes: one session per run,
   * whose `withTransaction` runs the work again on a transient error.
   */
  const connection = {
    async startSession() {
      const session: FakeSession & {
        withTransaction(work: () => Promise<unknown>): Promise<void>;
        endSession(): Promise<void>;
      } = {
        fake: 'admin-mycashback-claim-session',
        open: false,
        snapshot: 0,
        touched: new Set(),
        async withTransaction(work) {
          for (let attempt = 1; ; attempt += 1) {
            session.open = true;
            session.snapshot = commits;
            session.touched = new Set();
            sessions.add(session);
            try {
              await work();
              otps.settle(session, true);
              members.settle(session, true);
              return;
            } catch (error) {
              otps.settle(session, false);
              members.settle(session, false);
              const labels = (error as { errorLabels?: unknown } | null)
                ?.errorLabels;
              const transient =
                Array.isArray(labels) && labels.includes(TRANSIENT);
              if (!transient || attempt >= 50) throw error;
            } finally {
              session.open = false;
              sessions.delete(session);
            }
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
        },
        async endSession() {},
      };
      return session;
    },
  };

  return {
    otpModel,
    userModel,
    myCashbackModel,
    connection,
    clear(): void {
      for (const session of sessions) session.open = false;
      sessions.clear();
      hashFence = false;
      otps.clear();
      members.clear();
      accounts.clear();
    },
    insertCodes(stored: Row[]): void {
      for (const row of stored) otps.insert(clone(row) as Row);
    },
    insertMembers(stored: Row[]): void {
      for (const row of stored) members.insert(clone(row) as Row);
    },
    insertAccounts(stored: Row[]): void {
      for (const row of stored) accounts.insert(clone(row) as Row);
    },
    storedCodes(): Row[] {
      return otps.rows().map((row) => clone(row) as Row);
    },
    storedMembers(): Row[] {
      return members.rows().map((row) => clone(row) as Row);
    },
    fenceCodeHashes(): void {
      hashFence = true;
    },
    removeCode(id: Types.ObjectId): void {
      const found = otps.seenBy().find(([, row]) => same(row._id, id));
      if (found) otps.write(found[0], null);
    },
  };
}

/** The three models of a store that is down: every call fails. */
export function brokenAdminMyCashbackClaimModels() {
  const down = () =>
    new FakeQuery(() =>
      Promise.reject(new Error(BROKEN_ADMIN_MYCASHBACK_CLAIM_STORE_MESSAGE)),
    );
  return {
    otpModel: {
      deleteMany: down,
      deleteOne: down,
      findOne: down,
      findOneAndUpdate: down,
    },
    userModel: { findOne: down, updateOne: down },
    myCashbackModel: { find: down },
  };
}
