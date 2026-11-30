import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { MissionOrderSchema } from '../schemas/missing-order.schema';

/**
 * In-memory stand-ins for the five models `MongoMissingOrderClaimAdapter`
 * holds, for the claims port's contract on a store CI can run (#6463 Part 12;
 * Part 18 adds the conversions and the member read).
 * The real MongoDB specs skip in CI.
 *
 * Each model answers exactly the calls the adapter sends, and a call or option
 * outside that list is a missing method, so an adapter that adds a `hint` or a
 * `populate` fails instead of being ignored:
 *
 * - `MissionOrder` (the claims): a constructor with `save()`, `hydrate`,
 *   `find` with `skip`, `limit` and `lean`, `findOne` with `select` and `lean`,
 *   and `countDocuments`. The collection's unique `dedupe_key` (partial: only
 *   a text value counts) refuses a second claim, as the server does, with an
 *   error that carries the code 11000. `hydrate(row).toObject()` fills in what
 *   the schema defaults, as a document read from the store does: `status`,
 *   `currency`, `remarks`, `evidence_refs` and `notes`. Its `toObject()` shows
 *   every stored field, as a document's does, and the model carries the claim
 *   schema.
 * - `Offer`: `findById` and `find` with `select` and `lean`.
 * - `User`: `find` and `findOne` with `select` and `lean`.
 * - `TrackingTap`: `findOne` with `sort`, `select`, `maxTimeMS` and `lean`.
 * - `Conversion`: `find` with `select`, `limit` and `lean`.
 *
 * Filters run through `mongoFilterMatches`, which reads values as MongoDB does
 * and throws on an operator it does not know. An `_id` named as text is read as
 * the ObjectId Mongoose casts it to; text that is not an id fails the query, as
 * Mongoose's cast does. A `find` holds at most its `limit` (zero is no limit,
 * as on the server). Every query is recorded in `calls` when it is built, with
 * the options it was given, and in `started` each time its answer is asked
 * for (`then`): each `then` sends a Mongoose query, and Mongoose 9 refuses a
 * second send ("Query was already executed"), so a read sent twice shows here
 * twice.
 */

type Row = Record<string, unknown>;

export type FakeClaimCall = {
  model: 'MissionOrder' | 'Offer' | 'User' | 'TrackingTap' | 'Conversion';
  method: 'save' | 'find' | 'findOne' | 'findById' | 'countDocuments';
  filter?: Row;
  document?: Row;
  select?: string;
  sort?: Record<string, 1 | -1>;
  maxTimeMS?: number;
  skip?: number;
  limit?: number;
  lean?: boolean;
};

type FakeQuery<T> = {
  select(fields: string): FakeQuery<T>;
  sort(order: Record<string, 1 | -1>): FakeQuery<T>;
  maxTimeMS(ms: number): FakeQuery<T>;
  skip(count: number): FakeQuery<T>;
  limit(count: number): FakeQuery<T>;
  lean(): FakeQuery<T>;
  then(
    onFulfilled?: (value: T) => unknown,
    onRejected?: (reason: unknown) => unknown,
  ): Promise<unknown>;
};

export type FakeClaimStores = {
  /** What an adapter holds in place of each Mongoose model. */
  missionOrderModel: unknown;
  offerModel: unknown;
  userModel: unknown;
  trackingTapModel: unknown;
  conversionModel: unknown;
  /** Every query and write since the last `clear`, in the order sent. */
  calls: FakeClaimCall[];
  /**
   * Every send since the last `clear`, in order: one entry each time a query's
   * answer is asked for (`then`), which is when a Mongoose query is sent.
   */
  started: FakeClaimCall[];
  clear(): void;
  /** Store rows outside the models, as they are. */
  insertClaims(rows: readonly Row[]): void;
  insertOffers(rows: readonly Row[]): void;
  insertUsers(rows: readonly Row[]): void;
  insertTaps(rows: readonly Row[]): void;
  insertConversions(rows: readonly Row[]): void;
  claims(): Row[];
};

/** What the schema fills in for a claim row that lacks it. */
const CLAIM_DEFAULTS = () => ({
  status: 'pending',
  currency: 'THB',
  remarks: '',
  evidence_refs: [] as unknown[],
  notes: [] as unknown[],
});

const HEX_ID = /^[a-f0-9]{24}$/i;

/** The error the server raises for a unique key, with its code. */
function duplicateKeyError(index: string): Error {
  return Object.assign(
    new Error(
      `E11000 duplicate key error collection: missionorders index: ${index}`,
    ),
    { code: 11000 },
  );
}

export function fakeClaimStores(): FakeClaimStores {
  const calls: FakeClaimCall[] = [];
  const started: FakeClaimCall[] = [];
  const claims: Row[] = [];
  const offers: Row[] = [];
  const users: Row[] = [];
  const taps: Row[] = [];
  const conversions: Row[] = [];

  const castId = (value: unknown): unknown => {
    if (typeof value !== 'string') return value;
    if (!HEX_ID.test(value)) {
      throw new Error(
        `Cast to ObjectId failed for value "${value}" (type string) at path "_id"`,
      );
    }
    return new Types.ObjectId(value);
  };
  const castIdCondition = (condition: unknown): unknown => {
    if (Array.isArray(condition)) return condition.map(castId);
    if (
      condition !== null &&
      typeof condition === 'object' &&
      !(condition instanceof Types.ObjectId)
    ) {
      return Object.fromEntries(
        Object.entries(condition).map(([operator, operand]) => [
          operator,
          castIdCondition(operand),
        ]),
      );
    }
    return castId(condition);
  };
  const matching = (rows: Row[], filter: Row): Row[] => {
    const cast: Row =
      '_id' in filter
        ? { ...filter, _id: castIdCondition(filter._id) }
        : filter;
    return rows.filter((row) => mongoFilterMatches(row, cast));
  };

  function query<T>(call: FakeClaimCall, answer: () => T): FakeQuery<T> {
    calls.push(call);
    const q: FakeQuery<T> = {
      select(fields) {
        call.select = fields;
        return q;
      },
      sort(order) {
        call.sort = order;
        return q;
      },
      maxTimeMS(ms) {
        call.maxTimeMS = ms;
        return q;
      },
      skip(count) {
        call.skip = count;
        return q;
      },
      limit(count) {
        call.limit = count;
        return q;
      },
      lean() {
        call.lean = true;
        return q;
      },
      then: (onFulfilled, onRejected) => {
        started.push(call);
        return Promise.resolve().then(answer).then(onFulfilled, onRejected);
      },
    };
    return q;
  }

  const project = (row: Row, fields: string | undefined): Row => {
    if (fields === undefined) return clonePlain(row) as Row;
    const keep = new Set(['_id', ...fields.split(/\s+/).filter(Boolean)]);
    return clonePlain(
      Object.fromEntries(Object.entries(row).filter(([key]) => keep.has(key))),
    ) as Row;
  };

  /** A hydrated document: `toObject()` is the row with the schema's defaults. */
  class FakeClaimDocument {
    constructor(protected row: Row) {}

    toObject(): Row {
      const defaults = CLAIM_DEFAULTS();
      // As `toObject()` of a document read from the store: every stored field,
      // the ones its schema does not declare included.
      const filled: Row = { ...(clonePlain(this.row) as Row) };
      for (const [key, value] of Object.entries(defaults)) {
        if (filled[key] === undefined) filled[key] = value;
      }
      return filled;
    }
  }

  class FakeMissionOrderModel extends FakeClaimDocument {
    constructor(document: Row) {
      super({ ...document });
      this.sent = { ...document };
    }

    private readonly sent: Row;

    /** The claim schema a model carries, which the adapter reads its fields from. */
    static readonly schema = MissionOrderSchema;

    async save(): Promise<this> {
      calls.push({
        model: 'MissionOrder',
        method: 'save',
        document: clonePlain(this.sent) as Row,
      });
      const key = this.sent.dedupe_key;
      if (
        typeof key === 'string' &&
        claims.some((row) => row.dedupe_key === key)
      ) {
        throw duplicateKeyError('missionorder_dedupe_key_unique');
      }
      const now = new Date();
      this.row = {
        ...CLAIM_DEFAULTS(),
        ...(clonePlain(this.sent) as Row),
        _id: new Types.ObjectId(),
        createdAt: now,
        updatedAt: now,
        __v: 0,
      };
      claims.push(clonePlain(this.row) as Row);
      return this;
    }

    static hydrate(row: Row) {
      return new FakeClaimDocument(row);
    }

    static find(filter: Row) {
      const call: FakeClaimCall = {
        model: 'MissionOrder',
        method: 'find',
        filter,
      };
      return query(call, () => {
        const skipped = matching(claims, filter).slice(call.skip ?? 0);
        const page =
          call.limit && call.limit > 0 ? skipped.slice(0, call.limit) : skipped;
        return page.map((row) => project(row, undefined));
      });
    }

    static findOne(filter: Row) {
      const call: FakeClaimCall = {
        model: 'MissionOrder',
        method: 'findOne',
        filter,
      };
      return query(call, () => {
        const [row] = matching(claims, filter);
        return row ? project(row, call.select) : null;
      });
    }

    static countDocuments(filter: Row) {
      return query(
        { model: 'MissionOrder', method: 'countDocuments', filter },
        () => matching(claims, filter).length,
      );
    }
  }

  const readModel = (
    name: FakeClaimCall['model'],
    rows: Row[],
    methods: ReadonlyArray<'find' | 'findOne' | 'findById'>,
  ) => {
    const model: Record<string, unknown> = {};
    if (methods.includes('find')) {
      model.find = (filter: Row) => {
        const call: FakeClaimCall = { model: name, method: 'find', filter };
        return query(call, () => {
          const found = matching(rows, filter);
          const page =
            call.limit && call.limit > 0 ? found.slice(0, call.limit) : found;
          return page.map((row) => project(row, call.select));
        });
      };
    }
    if (methods.includes('findById')) {
      model.findById = (id: unknown) => {
        const call: FakeClaimCall = {
          model: name,
          method: 'findById',
          filter: { _id: id },
        };
        return query(call, () => {
          const [row] = matching(rows, { _id: id });
          return row ? project(row, call.select) : null;
        });
      };
    }
    if (methods.includes('findOne')) {
      model.findOne = (filter: Row) => {
        const call: FakeClaimCall = { model: name, method: 'findOne', filter };
        return query(call, () => {
          const found = matching(rows, filter);
          if (call.sort) {
            const [[field, direction]] = Object.entries(call.sort);
            found.sort(
              (left, right) =>
                direction * (time(left[field]) - time(right[field])),
            );
          }
          const [row] = found;
          return row ? project(row, call.select) : null;
        });
      };
    }
    return model;
  };

  const insertInto = (rows: Row[]) => (docs: readonly Row[]) => {
    for (const doc of docs) rows.push(clonePlain(doc) as Row);
  };

  return {
    calls,
    started,
    missionOrderModel: FakeMissionOrderModel,
    offerModel: readModel('Offer', offers, ['find', 'findById']),
    userModel: readModel('User', users, ['find', 'findOne']),
    trackingTapModel: readModel('TrackingTap', taps, ['findOne']),
    conversionModel: readModel('Conversion', conversions, ['find']),
    clear() {
      for (const rows of [claims, offers, users, taps, conversions]) {
        rows.length = 0;
      }
      calls.length = 0;
      started.length = 0;
    },
    insertClaims: insertInto(claims),
    insertOffers: insertInto(offers),
    insertUsers: insertInto(users),
    insertTaps: insertInto(taps),
    insertConversions: insertInto(conversions),
    claims: () => claims.map((row) => clonePlain(row) as Row),
  };
}

/**
 * Five models whose every read and write fails, as a database that is down.
 * The failure is one error, `BROKEN_CLAIM_STORE_MESSAGE`, so a contract can
 * tell the store's own failure from any other, a `TypeError` from a missing
 * method included. Every chain method exists for the same reason.
 */
export const BROKEN_CLAIM_STORE_MESSAGE = 'database unavailable';

export function brokenClaimStores(): {
  missionOrderModel: unknown;
  offerModel: unknown;
  userModel: unknown;
  trackingTapModel: unknown;
  conversionModel: unknown;
} {
  const failure = () => Promise.reject(new Error(BROKEN_CLAIM_STORE_MESSAGE));
  const brokenQuery = () => {
    const q: Record<string, unknown> = {
      then: (
        onFulfilled?: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) => failure().then(onFulfilled, onRejected),
    };
    for (const method of [
      'select',
      'sort',
      'maxTimeMS',
      'skip',
      'limit',
      'lean',
    ]) {
      q[method] = () => q;
    }
    return q;
  };
  class BrokenMissionOrderModel {
    save = failure;
    static hydrate = () => {
      throw new Error(BROKEN_CLAIM_STORE_MESSAGE);
    };
    static find = brokenQuery;
    static findOne = brokenQuery;
    static countDocuments = brokenQuery;
  }
  return {
    missionOrderModel: BrokenMissionOrderModel,
    offerModel: { find: brokenQuery, findById: brokenQuery },
    userModel: { find: brokenQuery, findOne: brokenQuery },
    trackingTapModel: { findOne: brokenQuery },
    conversionModel: { find: brokenQuery },
  };
}

const time = (value: unknown): number =>
  value instanceof Date ? value.getTime() : 0;

/** A deep copy of plain data, ObjectIds and dates kept as such. */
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
