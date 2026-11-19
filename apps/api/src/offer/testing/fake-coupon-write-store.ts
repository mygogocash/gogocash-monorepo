import { Types } from 'mongoose';

/**
 * In-memory stand-ins for what `MongoOfferCouponWriteAdapter` and
 * `MongoTransactionAdapter` hold (#6463 Part 15): the `Coupon` and `Offer`
 * models, and a connection whose sessions run transactions. The coupon write
 * port's contract runs on them in CI; the real MongoDB specs skip there.
 *
 * Each model answers exactly the calls the adapter sends, and a call or an
 * option outside that list throws, so an adapter that adds a `populate`, an
 * upsert or another update operator fails instead of being ignored:
 *
 * - `Coupon`: `findById` with `session`, `select`, `lean` and `exec`;
 *   `findByIdAndUpdate` and `findOneAndUpdate` with a `$set` and the options
 *   `{ returnDocument: 'after', session }`; `create([doc], { session })`;
 *   `exists({ _id }).session()`;
 * - `Offer`: `findById` with `select`, `session`, `lean` and `exec`.
 *
 * A read that never called `lean()`, and every write, answers a document: an
 * object with `toObject()`, as Mongoose does, which fills in what the coupon
 * schema defaults (`quantity_used`, `disabled`). Ids are read as Mongoose
 * casts them for `findById`: an ObjectId, 24-hex text, an object's `_id` or
 * each element of a list; null or nothing finds none; anything else throws a
 * cast error. A write stamps `updatedAt` (and a create `createdAt` and
 * `__v`), as the schema's timestamps do. Nothing else is cast.
 *
 * A session's transaction keeps its writes apart until it commits: a read in
 * the session sees them, a read outside it does not, and a callback that
 * throws leaves the store as it was. Every call is kept in `calls`, with
 * whether it carried a session.
 */

type Row = Record<string, unknown>;

export const BROKEN_COUPON_WRITE_STORE_MESSAGE =
  'the coupon write store is down';

export type FakeCouponWriteCall = {
  model: 'Coupon' | 'Offer';
  method: string;
  /** The id or the filter the call was given, as given. */
  target: unknown;
  update?: Row;
  options?: Row;
  select?: string;
  lean?: boolean;
  /** The session the call carried, if any. */
  session?: unknown;
};

export type FakeCouponWriteStores = {
  couponModel: unknown;
  offerModel: unknown;
  /** What `MongoTransactionAdapter` holds in place of a connection. */
  connection: unknown;
  calls: FakeCouponWriteCall[];
  clear(): void;
  insertCoupons(rows: readonly Row[]): void;
  insertOffers(rows: readonly Row[]): void;
  /** A committed coupon as stored, or null. */
  storedCoupon(hex: string): Row | null;
  /** The 24-hex ids of the committed coupons, sorted. */
  storedCouponIds(): string[];
};

const HEX_ID = /^[a-f0-9]{24}$/i;
const COUPON_DEFAULTS = (): Row => ({ quantity_used: 0, disabled: false });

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

function castError(value: unknown): Error {
  const error = new Error(
    `Cast to ObjectId failed for value "${String(value)}" (type ${typeof value}) at path "_id"`,
  );
  error.name = 'CastError';
  return error;
}

/** One id as `findById` casts it. */
function castOne(value: unknown): Types.ObjectId {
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
    return castOne((value as { _id: unknown })._id);
  }
  throw castError(value);
}

/** The ids `findById(value)` can match: none for null or nothing. */
function idsFor(value: unknown): Types.ObjectId[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value.map(castOne);
  return [castOne(value)];
}

/** A hydrated document: `toObject()` is the row, with the coupon defaults. */
class FakeDocument {
  constructor(
    private readonly row: Row,
    private readonly defaults: Row,
  ) {}

  toObject(): Row {
    const filled: Row = {};
    for (const [key, value] of Object.entries(this.defaults)) {
      if (this.row[key] === undefined) filled[key] = value;
    }
    return { ...filled, ...(clonePlain(this.row) as Row) };
  }
}

type Collection = Map<string, Row>;

/** A session; `pending` holds a transaction's writes until it commits. */
class FakeSession {
  pending: { coupons: Collection; offers: Collection } | null = null;
  constructor(
    private readonly committed: { coupons: Collection; offers: Collection },
  ) {}

  async withTransaction(fn: () => Promise<unknown>): Promise<unknown> {
    this.pending = {
      coupons: new Map(this.committed.coupons),
      offers: new Map(this.committed.offers),
    };
    try {
      const result = await fn();
      // Commit: the transaction's view becomes the store.
      for (const name of ['coupons', 'offers'] as const) {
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
    if (!allowed.includes(key)) {
      throw new Error(`the fake coupon store takes no option "${key}"`);
    }
  }
}

function setOnly(update: Row): Row {
  const keys = Object.keys(update);
  if (keys.length !== 1 || keys[0] !== '$set') {
    throw new Error(`the fake coupon store takes only $set, got ${keys}`);
  }
  return update.$set as Row;
}

export function fakeCouponWriteStores(): FakeCouponWriteStores {
  const calls: FakeCouponWriteCall[] = [];
  const committed = {
    coupons: new Map<string, Row>(),
    offers: new Map<string, Row>(),
  };

  /** The rows a call sees: its transaction's when it carries one. */
  const view = (name: 'coupons' | 'offers', session: unknown): Collection =>
    session instanceof FakeSession && session.pending
      ? session.pending[name]
      : committed[name];

  const project = (row: Row, fields: string | undefined): Row => {
    if (fields === undefined) return clonePlain(row) as Row;
    const keep = new Set(['_id', ...fields.split(/\s+/).filter(Boolean)]);
    return clonePlain(
      Object.fromEntries(Object.entries(row).filter(([key]) => keep.has(key))),
    ) as Row;
  };

  const findOne = (rows: Collection, ids: Types.ObjectId[]): Row | null => {
    for (const id of ids) {
      const row = rows.get(id.toHexString());
      if (row) return row;
    }
    return null;
  };

  /** `findById`, chained as the adapter chains it. */
  const findById =
    (model: 'Coupon' | 'Offer', name: 'coupons' | 'offers', defaults: Row) =>
    (id: unknown) => {
      const call: FakeCouponWriteCall = {
        model,
        method: 'findById',
        target: id,
      };
      calls.push(call);
      const run = async () => {
        const row = findOne(view(name, call.session), idsFor(id));
        if (!row) return null;
        const shown = project(row, call.select);
        return call.lean ? shown : new FakeDocument(shown, defaults);
      };
      const query = {
        session(session: unknown) {
          call.session = session;
          return query;
        },
        select(fields: string) {
          call.select = fields;
          return query;
        },
        lean() {
          call.lean = true;
          return query;
        },
        exec: () => run(),
        then: (
          onFulfilled?: (value: unknown) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) => run().then(onFulfilled, onRejected),
      };
      return query;
    };

  /** Applies `$set` to a row in the call's view, stamping `updatedAt`. */
  const setOn = (rows: Collection, row: Row, set: Row): Row => {
    const next = { ...row, ...(clonePlain(set) as Row), updatedAt: new Date() };
    rows.set(String(row._id), next);
    return next;
  };

  const couponModel = {
    findById: findById('Coupon', 'coupons', COUPON_DEFAULTS()),
    async findByIdAndUpdate(id: unknown, update: Row, options: Row) {
      calls.push({
        model: 'Coupon',
        method: 'findByIdAndUpdate',
        target: id,
        update,
        options,
        session: options?.session,
      });
      only(options, ['returnDocument', 'session']);
      if (options?.returnDocument !== 'after') {
        throw new Error('the fake coupon store answers only the row after');
      }
      const set = setOnly(update);
      const rows = view('coupons', options.session);
      const row = findOne(rows, idsFor(id));
      if (!row) return null;
      return new FakeDocument(setOn(rows, row, set), COUPON_DEFAULTS());
    },
    async findOneAndUpdate(filter: Row, update: Row, options: Row) {
      calls.push({
        model: 'Coupon',
        method: 'findOneAndUpdate',
        target: filter,
        update,
        options,
        session: options?.session,
      });
      only(options, ['returnDocument', 'session']);
      if (options?.returnDocument !== 'after') {
        throw new Error('the fake coupon store answers only the row after');
      }
      const keys = Object.keys(filter);
      if (
        keys.join() !== '_id,archived_at' ||
        JSON.stringify(filter.archived_at) !== '{"$exists":false}'
      ) {
        throw new Error(
          `the fake coupon store reads no filter ${JSON.stringify(keys)}`,
        );
      }
      const set = setOnly(update);
      const rows = view('coupons', options.session);
      const row = findOne(rows, idsFor(filter._id));
      if (!row || 'archived_at' in row) return null;
      return new FakeDocument(setOn(rows, row, set), COUPON_DEFAULTS());
    },
    async create(docs: Row[], options: Row) {
      calls.push({
        model: 'Coupon',
        method: 'create',
        target: docs,
        options,
        session: options?.session,
      });
      only(options, ['session']);
      if (!Array.isArray(docs)) {
        throw new Error('the fake coupon store creates from a list only');
      }
      const rows = view('coupons', options?.session);
      return docs.map((doc) => {
        const now = new Date();
        const row: Row = {
          ...COUPON_DEFAULTS(),
          ...(clonePlain(doc) as Row),
          _id: new Types.ObjectId(),
          createdAt: now,
          updatedAt: now,
          __v: 0,
        };
        rows.set(String(row._id), row);
        return new FakeDocument(row, COUPON_DEFAULTS());
      });
    },
    exists(filter: Row) {
      const call: FakeCouponWriteCall = {
        model: 'Coupon',
        method: 'exists',
        target: filter,
      };
      calls.push(call);
      if (Object.keys(filter).join() !== '_id') {
        throw new Error('the fake coupon store checks only an _id');
      }
      const run = async () => {
        const row = findOne(view('coupons', call.session), idsFor(filter._id));
        return row ? { _id: row._id } : null;
      };
      const query = {
        session(session: unknown) {
          call.session = session;
          return query;
        },
        then: (
          onFulfilled?: (value: unknown) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) => run().then(onFulfilled, onRejected),
      };
      return query;
    },
  };

  const offerModel = {
    findById: findById('Offer', 'offers', {}),
  };

  const connection = {
    startSession: async () => new FakeSession(committed),
  };

  const insert = (name: 'coupons' | 'offers', rows: readonly Row[]) => {
    for (const row of rows) {
      committed[name].set(String(row._id), clonePlain(row) as Row);
    }
  };

  return {
    couponModel,
    offerModel,
    connection,
    calls,
    clear() {
      calls.length = 0;
      committed.coupons.clear();
      committed.offers.clear();
    },
    insertCoupons: (rows) => insert('coupons', rows),
    insertOffers: (rows) => insert('offers', rows),
    storedCoupon(hex) {
      const row = committed.coupons.get(hex);
      return row ? (clonePlain(row) as Row) : null;
    },
    storedCouponIds() {
      return [...committed.coupons.keys()].sort();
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
    Promise.reject(new Error(BROKEN_COUPON_WRITE_STORE_MESSAGE));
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

/** Models whose every call fails as a store that is down. */
export function brokenCouponWriteStores(): {
  couponModel: unknown;
  offerModel: unknown;
} {
  const model = new Proxy(
    {},
    { get: (_target, property) => (property === 'then' ? undefined : failing) },
  );
  return { couponModel: model, offerModel: model };
}
