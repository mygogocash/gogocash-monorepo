import mongoose, { Types } from 'mongoose';

import {
  WithdrawFeeCoupon,
  WithdrawFeeCouponSchema,
} from 'src/withdraw/schemas/withdraw-fee-coupon.schema';

/**
 * #6405 Part Q1a, PR B: an in-memory stand-in for the three models
 * `MongoWithdrawFeeCouponsAdapter` holds (the coupons, their uses and the
 * withdrawals) and for the connection its transaction runner takes, so the
 * coupon port's contract runs on the real adapter in CI, where the
 * real-MongoDB spec skips.
 *
 * It answers the calls the adapter makes, the way the models and MongoDB do:
 * - the coupon schema is the real one, on a Mongoose instance with no
 *   connection: `create` builds and validates a real document (the code
 *   upper case and trimmed, the defaults) and stores its `toObject()` with
 *   the times and the version key; `findById` answers a real hydrated
 *   document, and its save checks the whole row, writes only the paths that
 *   changed (a path set to undefined is removed) with `updatedAt`, and adds
 *   one to the version when it replaces a list, as Mongoose does;
 * - a filter is field equality, `$in`, or an `$or` of `$regex` clauses, with
 *   no casts: an ObjectId matches only an equal ObjectId, a string only an
 *   equal string; `findById` casts its text id, as Mongoose does;
 * - `code` is unique: a create or a stored row of a code already stored
 *   fails with MongoDB's duplicate-key error (11000);
 * - a lean read answers plain copies of the stored rows (a projection's
 *   fields only, with `_id`); `sort` takes one field, Dates by time;
 * - the slow store's every read takes longer than any time limit: a read
 *   that sets `maxTimeMS` fails with MaxTimeMSExpired (50), one that does
 *   not answers;
 * - a coupon created with the session of a running transaction is seen
 *   only by reads made with that session until the transaction commits;
 * - a write made with the session of a running transaction is undone when
 *   the transaction fails; a write without it is not.
 * A filter operator, a query step or a write option that the adapter never
 * sends is refused with an error, so a mutant that sends one fails here for
 * that reason; the real-MongoDB spec is the judge of such a mutant.
 */
type Row = Record<string, unknown>;

export const BROKEN_WITHDRAW_FEE_COUPONS_STORE_MESSAGE =
  'the in-memory withdrawal fee coupon store is down';

const offline = new mongoose.Mongoose();
const Coupon = offline.model<WithdrawFeeCoupon>(
  WithdrawFeeCoupon.name,
  WithdrawFeeCouponSchema.clone(),
);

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
  throw new Error(`the in-memory withdrawal fee coupon store has no ${what}`);
}

function clauseMatches(value: unknown, wanted: unknown): boolean {
  if (
    wanted !== null &&
    typeof wanted === 'object' &&
    !(wanted instanceof Types.ObjectId) &&
    !(wanted instanceof Date)
  ) {
    const entries = Object.entries(wanted as Row);
    if (entries.length === 1 && entries[0][0] === '$in') {
      const list = entries[0][1];
      if (!Array.isArray(list)) refuse('$in without a list');
      return list.some((item) => same(value, item));
    }
    const keys = Object.keys(wanted as Row)
      .sort()
      .join(',');
    if (keys === '$options,$regex' || keys === '$regex') {
      const { $regex, $options } = wanted as {
        $regex: string;
        $options?: string;
      };
      if ($options !== undefined && $options !== 'i') refuse('regex option');
      return (
        typeof value === 'string' && new RegExp($regex, $options).test(value)
      );
    }
    refuse(`operator ${keys}`);
  }
  return same(value, wanted);
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, wanted]) => {
    if (key === '$or') {
      if (!Array.isArray(wanted)) refuse('$or without a list');
      return wanted.some((clause) => matches(row, clause as Row));
    }
    if (key.startsWith('$')) refuse(key);
    return clauseMatches(row[key], wanted);
  });
}

function duplicateCode(): Error {
  return Object.assign(
    new Error(
      'E11000 duplicate key error collection: withdraw_fee_coupons index: code_1',
    ),
    { code: 11000 },
  );
}

function timeLimitPassed(): Error {
  return Object.assign(new Error('operation exceeded time limit'), {
    code: 50,
  });
}

type FakeSession = {
  readonly fake: 'withdraw-fee-coupons-session';
  undo: Array<() => void>;
  commit: Array<() => void>;
  open: boolean;
};

type QueryState = {
  projection?: string[];
  sort?: Record<string, number>;
  skip?: number;
  limit?: number;
  lean: boolean;
  maxTimeMS?: number;
};

/** A chainable query: its steps, then `exec` (or `then`) runs it. */
class FakeQuery {
  private readonly state: QueryState = { lean: false };
  constructor(private readonly run: (state: QueryState) => Promise<unknown>) {}
  sort(sort: Record<string, number>): this {
    this.state.sort = sort;
    return this;
  }
  skip(skip: number): this {
    this.state.skip = skip;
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
  maxTimeMS(ms: number): this {
    this.state.maxTimeMS = ms;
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

function fieldsOf(projection: unknown): string[] | undefined {
  if (projection === undefined || projection === null) return undefined;
  if (typeof projection !== 'string') refuse('projection that is not text');
  return projection.split(' ').filter(Boolean);
}

function sorted(rows: Row[], sort?: Record<string, number>): Row[] {
  if (!sort) return rows;
  const entries = Object.entries(sort);
  if (entries.length !== 1) refuse('sort by more than one field');
  const [[field, direction]] = entries;
  const key = (value: unknown) =>
    value instanceof Date ? value.getTime() : String(value ?? '');
  return [...rows].sort((a, b) => {
    const left = key(a[field]);
    const right = key(b[field]);
    const order = left < right ? -1 : left > right ? 1 : 0;
    return direction === -1 ? -order : order;
  });
}

/** A lean read's rows: sorted, skipped, limited and projected. */
function leanAnswer(rows: Row[], state: QueryState): Row[] {
  if (!state.lean) refuse('read that is not lean');
  let out = sorted(rows, state.sort);
  if (state.skip) out = out.slice(state.skip);
  if (state.limit) out = out.slice(0, state.limit);
  return out.map((row) => {
    if (!state.projection) return clone(row) as Row;
    const picked: Row = { _id: row._id };
    for (const field of state.projection) {
      if (field in row) picked[field] = clone(row[field]);
    }
    return picked;
  });
}

function refuseOptions(options: unknown, known: readonly string[]): void {
  for (const key of Object.keys((options ?? {}) as Row)) {
    if (!known.includes(key)) refuse(`option ${key}`);
  }
}

export function fakeWithdrawFeeCouponsStore() {
  let coupons: Row[] = [];
  let uses: Row[] = [];
  let withdrawals: Row[] = [];

  /** Coupons created in a transaction not yet committed, by its session. */
  const pending = new Map<Row, FakeSession>();
  const openSessionOf = (options: unknown): FakeSession | undefined => {
    const session = (options as { session?: FakeSession } | undefined)?.session;
    return session?.fake === 'withdraw-fee-coupons-session' && session.open
      ? session
      : undefined;
  };
  /** The coupons a read made with `session` (or none) sees. */
  const couponsSeenBy = (session?: unknown): Row[] =>
    coupons.filter((row) => {
      const by = pending.get(row);
      return by === undefined || by === session;
    });
  /** Moves a pending mark from one stored object to its replacement. */
  const replaced = (from: Row, to: Row) => {
    const by = pending.get(from);
    if (by === undefined) return;
    pending.delete(from);
    pending.set(to, by);
  };

  /** Records a write's undo when it runs with an open transaction's session. */
  const write = (options: unknown, undo: () => void) => {
    openSessionOf(options)?.undo.push(undo);
  };

  /** A lean `find` and a `countDocuments` over `rows()`, slow or not. */
  const readModel = (rows: () => Row[], slow: boolean) => ({
    find(filter: Row, projection?: unknown) {
      return new FakeQuery(async (state) => {
        if (slow && state.maxTimeMS !== undefined) throw timeLimitPassed();
        return leanAnswer(
          rows().filter((row) => matches(row, filter)),
          { ...state, projection: fieldsOf(projection) },
        );
      });
    },
    countDocuments(filter: Row) {
      return new FakeQuery(
        async () => rows().filter((row) => matches(row, filter)).length,
      );
    },
  });

  /** A hydrated coupon whose save writes back to the store. */
  const hydrated = (row: Row) => {
    const doc = Coupon.hydrate(clone(row) as Row);
    const save = async (options?: Row) => {
      refuseOptions(options, ['session']);
      await doc.validate();
      const paths = doc.modifiedPaths();
      if (paths.length === 0) return doc;
      const index = coupons.findIndex((held) => same(held._id, doc._id));
      if (index < 0) {
        throw Object.assign(
          new Error(
            `No document found for query "{ _id: ${String(doc._id)} }"`,
          ),
          { name: 'DocumentNotFoundError' },
        );
      }
      const before = coupons[index];
      const next = clone(before) as Row;
      const plain = doc.toObject() as unknown as Row;
      for (const path of paths) {
        if (plain[path] === undefined) delete next[path];
        else next[path] = clone(plain[path]);
      }
      if (paths.some((path) => Array.isArray(plain[path]))) {
        next.__v = Number(before.__v ?? 0) + 1;
        doc.set('__v', next.__v);
      }
      const now = new Date();
      next.updatedAt = now;
      doc.set('updatedAt', now);
      coupons[index] = next;
      replaced(before, next);
      write(options, () => {
        const at = coupons.indexOf(next);
        if (at >= 0) coupons[at] = before;
        replaced(next, before);
      });
      return doc;
    };
    return Object.assign(doc, { save });
  };

  const couponModel = {
    ...readModel(() => couponsSeenBy(), false),
    findById(id: string, projection: unknown, options?: Row) {
      if (projection !== null) refuse('findById projection');
      refuseOptions(options, ['session']);
      return new FakeQuery(async (state) => {
        if (state.lean) refuse('lean findById');
        const wanted = new Types.ObjectId(id);
        const row = couponsSeenBy(options?.session).find((held) =>
          same(held._id, wanted),
        );
        return row ? hydrated(row) : null;
      });
    },
    async create(docs: Row[], options: Row) {
      if (!Array.isArray(docs)) refuse('create from one row');
      refuseOptions(options, ['session']);
      const created = [];
      for (const fields of docs) {
        const doc = new Coupon(fields);
        await doc.validate();
        if (coupons.some((row) => row.code === doc.code)) {
          throw duplicateCode();
        }
        const now = new Date();
        doc.set({ createdAt: now, updatedAt: now, __v: 0 });
        const row = clone(doc.toObject()) as Row;
        coupons.push(row);
        const session = openSessionOf(options);
        if (session) {
          pending.set(row, session);
          session.commit.push(() => {
            for (const [held, by] of pending) {
              if (by === session) pending.delete(held);
            }
          });
        }
        write(options, () => {
          const at = coupons.indexOf(row);
          if (at >= 0) coupons.splice(at, 1);
          pending.delete(row);
        });
        created.push(doc);
      }
      return created;
    },
  };

  /** The connection `MongoTransactionAdapter` takes: one session per run. */
  const connection = {
    async startSession() {
      const session: FakeSession & {
        withTransaction(work: () => Promise<unknown>): Promise<void>;
        endSession(): Promise<void>;
      } = {
        fake: 'withdraw-fee-coupons-session',
        undo: [],
        commit: [],
        open: false,
        async withTransaction(work) {
          session.open = true;
          session.undo = [];
          session.commit = [];
          try {
            await work();
            for (const commit of session.commit) commit();
          } catch (error) {
            for (const undo of session.undo.reverse()) undo();
            throw error;
          } finally {
            session.open = false;
            session.undo = [];
            session.commit = [];
          }
        },
        async endSession() {},
      };
      return session;
    },
  };

  return {
    couponModel,
    redemptionModel: readModel(() => uses, false),
    withdrawModel: readModel(() => withdrawals, false),
    connection,
    /** The three models of the slow store, over the rows stored so far. */
    slowModels() {
      return {
        couponModel: readModel(() => couponsSeenBy(), true),
        redemptionModel: readModel(() => uses, true),
        withdrawModel: readModel(() => withdrawals, true),
      };
    },
    clear(): void {
      pending.clear();
      coupons = [];
      uses = [];
      withdrawals = [];
    },
    insertCoupons(stored: Row[]): void {
      for (const row of stored) {
        if (coupons.some((held) => held.code === row.code)) {
          throw duplicateCode();
        }
        coupons.push(clone(row) as Row);
      }
    },
    insertUses(stored: Row[]): void {
      for (const row of stored) uses.push(clone(row) as Row);
    },
    insertWithdrawals(stored: Row[]): void {
      for (const row of stored) withdrawals.push(clone(row) as Row);
    },
    storedCoupons(): Row[] {
      return couponsSeenBy().map((row) => clone(row) as Row);
    },
  };
}

/** The three models of a store that is down: every call fails. */
export function brokenWithdrawFeeCouponsModels() {
  const down = () =>
    new FakeQuery(() =>
      Promise.reject(new Error(BROKEN_WITHDRAW_FEE_COUPONS_STORE_MESSAGE)),
    );
  return {
    couponModel: {
      find: down,
      countDocuments: down,
      findById: down,
      create: () =>
        Promise.reject(new Error(BROKEN_WITHDRAW_FEE_COUPONS_STORE_MESSAGE)),
    },
    redemptionModel: { find: down },
    withdrawModel: { find: down },
  };
}
