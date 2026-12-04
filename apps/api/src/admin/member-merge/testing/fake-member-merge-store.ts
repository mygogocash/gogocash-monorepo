import { Types } from 'mongoose';

/**
 * #4336 slice A test support: the collections the merge preview reads, held
 * in memory. Filters are evaluated, not ignored, and the matcher is strict:
 * an operator the preview is not expected to build throws. Equality follows
 * Mongo, not Mongoose: an ObjectId never equals its hex string, so a filter
 * that names only one form of a Mixed id path (#2867) misses the other rows,
 * as it would in production.
 *
 * Read-only on purpose: the models have no write methods, so a preview that
 * tried to write would fail with "is not a function". Every read is recorded,
 * and `.select()` is applied to what a read returns (`projected`).
 *
 * Used only by the specs next to this folder; nothing in the API imports it.
 */

export type Doc = Record<string, unknown>;

export type ReadCall = {
  model: string;
  method: string;
  filter: Doc;
  /** What `.select()` asked for, when it was called. */
  projection?: unknown;
};

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return (
      a instanceof Types.ObjectId && b instanceof Types.ObjectId && a.equals(b)
    );
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  if (b === null) return a === null || a === undefined;
  return a === b;
}

function isOperatorObject(cond: unknown): cond is Doc {
  return (
    cond !== null &&
    typeof cond === 'object' &&
    !(cond instanceof Types.ObjectId) &&
    !(cond instanceof Date) &&
    !Array.isArray(cond)
  );
}

function compare(value: unknown, arg: unknown): number | null {
  if (value instanceof Date && arg instanceof Date) {
    return value.getTime() - arg.getTime();
  }
  return null;
}

function matchesValue(value: unknown, cond: unknown): boolean {
  if (!isOperatorObject(cond)) return same(value, cond);
  return Object.entries(cond).every(([op, arg]) => {
    switch (op) {
      case '$in':
        return (arg as unknown[]).some((item) => same(value, item));
      case '$gte': {
        const diff = compare(value, arg);
        return diff !== null && diff >= 0;
      }
      case '$lt': {
        const diff = compare(value, arg);
        return diff !== null && diff < 0;
      }
      default:
        throw new Error(`fake store: unexpected operator ${op}`);
    }
  });
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '$or') {
      return (cond as Doc[]).some((clause) => matches(doc, clause));
    }
    if (key.startsWith('$')) {
      throw new Error(`fake store: unexpected top-level operator ${key}`);
    }
    return matchesValue(doc[key], cond);
  });
}

function query<T>(produce: () => T, call?: ReadCall) {
  const finished = {
    exec: () => Promise.resolve(produce()),
    then: <R1 = T, R2 = never>(
      onFulfilled?: ((result: T) => R1 | PromiseLike<R1>) | null,
      onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
    ) => Promise.resolve(produce()).then(onFulfilled, onRejected),
  };
  const chain: Record<string, unknown> = {
    exec: finished.exec,
    then: finished.then,
    select: (projection: unknown) => {
      if (call) call.projection = projection;
      return chain;
    },
    sort: () => chain,
    limit: () => chain,
    maxTimeMS: () => chain,
    lean: () => chain,
  };
  return chain;
}

export type FakeModel = {
  rows: Doc[];
  find: (filter: Doc) => ReturnType<typeof query>;
  findOne: (filter: Doc) => ReturnType<typeof query>;
  findById: (id: unknown) => ReturnType<typeof query>;
  countDocuments: (filter: Doc) => ReturnType<typeof query>;
};

/**
 * A row as Mongo returns it for `.select(projection)` (#5199 security review
 * P1): an inclusion projection keeps only the fields it names (and `_id`
 * unless `_id: 0`); an exclusion projection drops the fields it names. So a
 * field the code forgot to project is missing here, as in production. Only
 * object projections are expected; anything else throws.
 */
function projected(row: Doc, projection: unknown): Doc {
  if (projection === undefined) return { ...row };
  if (
    projection === null ||
    typeof projection !== 'object' ||
    Array.isArray(projection)
  ) {
    throw new Error('fake store: only object projections are expected');
  }
  const spec = projection as Record<string, unknown>;
  const includes = Object.entries(spec).filter(
    ([key, value]) => key !== '_id' && (value === 1 || value === true),
  );
  if (includes.length === 0) {
    const kept = { ...row };
    for (const [key, value] of Object.entries(spec)) {
      if (value === 0 || value === false) delete kept[key];
    }
    return kept;
  }
  const kept: Doc = {};
  if (spec._id !== 0 && spec._id !== false && '_id' in row) kept._id = row._id;
  for (const [key] of includes) {
    if (key in row) kept[key] = row[key];
  }
  return kept;
}

function fakeModel(name: string, rows: Doc[], calls: ReadCall[]): FakeModel {
  // Applied when the query runs, after `.select()` was chained.
  const read = (row: Doc, call: ReadCall) => projected(row, call.projection);
  return {
    rows,
    find: (filter) => {
      const call: ReadCall = { model: name, method: 'find', filter };
      calls.push(call);
      return query(
        () =>
          rows
            .filter((row) => matches(row, filter))
            .map((row) => read(row, call)),
        call,
      );
    },
    findOne: (filter) => {
      const call: ReadCall = { model: name, method: 'findOne', filter };
      calls.push(call);
      return query(() => {
        const row = rows.find((candidate) => matches(candidate, filter));
        return row ? read(row, call) : null;
      }, call);
    },
    findById: (id) => {
      const call: ReadCall = {
        model: name,
        method: 'findById',
        filter: { _id: id },
      };
      calls.push(call);
      return query(() => {
        const row = rows.find((candidate) => same(candidate._id, id));
        return row ? read(row, call) : null;
      }, call);
    },
    countDocuments: (filter) => {
      calls.push({ model: name, method: 'countDocuments', filter });
      return query(() => rows.filter((row) => matches(row, filter)).length);
    },
  };
}

/** Fixed ids so assertions can name them. */
export const IDS = {
  alice: new Types.ObjectId('665f0c0ffee0000000000001'),
  ben: new Types.ObjectId('665f0c0ffee0000000000002'),
  nok: new Types.ObjectId('665f0c0ffee0000000000003'),
  linh: new Types.ObjectId('665f0c0ffee0000000000004'),
  kept: new Types.ObjectId('665f0c0ffee0000000000005'),
  missing: new Types.ObjectId('665f0c0ffee00000000000ff'),
  tierBasic: new Types.ObjectId('665f0c0ffee0000000000a01'),
  adminKrit: new Types.ObjectId('665f0c0ffee0000000000b01'),
} as const;

/** The admin mock's clock (1 Nov 2026, 10:00 Bangkok). */
export const FIXTURE_NOW = new Date('2026-11-01T03:00:00.000Z');

export type MemberMergeStore = {
  calls: ReadCall[];
  users: FakeModel;
  withdraws: FakeModel;
  withdrawMethods: FakeModel;
  conversions: FakeModel;
  points: FakeModel;
  memberships: FakeModel;
  tiers: FakeModel;
  admins: FakeModel;
  /** Each member's raw THB wallet total, as checkWithdraw's `totalPayoutTHB`. */
  balances: Map<string, number>;
  withdrawService: {
    checkWithdraw: jest.Mock;
  };
};

/**
 * Alice (kept side of the mock's story) and Ben: Thailand accounts that can
 * merge. Alice renews GoGoPass; Ben has one pending withdrawal, a string
 * user id on one conversion (#2867) and an `aff_sub1`-only legacy row.
 */
export function memberMergeStore(): MemberMergeStore {
  const calls: ReadCall[] = [];
  const aliceHex = IDS.alice.toHexString();
  const benHex = IDS.ben.toHexString();
  const users: Doc[] = [
    {
      _id: IDS.alice,
      username: 'Alice Smith',
      email: 'alice.merge@example.com',
      mobile: '+66812345001',
      id_firebase: 'firebase-alice',
      provider: 'google.com',
      id_password: 'firebase-alice-password',
      credit_score: 200,
      wallet_frozen: false,
      market: 'TH',
      anonymized_at: null,
      deletion_requested_at: null,
      deletion_scheduled_for: null,
      createdAt: new Date('2021-03-25T17:00:00.587Z'),
    },
    {
      _id: IDS.ben,
      username: 'Ben Lee',
      email: 'ben.merge@example.com',
      mobile: '0812345004',
      verified_phone_e164: '+66812345004',
      id_firebase: 'line_ben',
      provider: 'line',
      id_line: 'U-ben',
      credit_score: 480,
      wallet_frozen: false,
      // A pre-#1890 account: no market stored, read as Thailand.
      anonymized_at: null,
      deletion_requested_at: null,
      deletion_scheduled_for: null,
      createdAt: new Date('2024-06-01T03:00:00.000Z'),
    },
    {
      _id: IDS.nok,
      username: 'Nok P.',
      email: 'nok.frozen@example.com',
      mobile: '+66812345002',
      id_firebase: 'firebase-nok',
      provider: 'phone',
      credit_score: 210,
      wallet_frozen: true,
      wallet_frozen_by: IDS.adminKrit.toHexString(),
      wallet_frozen_at: new Date('2026-10-11T04:00:00.000Z'),
      market: 'TH',
      anonymized_at: null,
      deletion_requested_at: null,
      deletion_scheduled_for: null,
      createdAt: new Date('2024-02-01T00:00:00.000Z'),
    },
    {
      _id: IDS.linh,
      username: 'Linh V.',
      email: 'linh.vn@example.com',
      mobile: '+84912345009',
      id_firebase: 'firebase-linh',
      provider: 'apple.com',
      credit_score: 190,
      wallet_frozen: false,
      market: 'VN',
      anonymized_at: null,
      deletion_requested_at: null,
      deletion_scheduled_for: null,
      createdAt: new Date('2025-01-01T00:00:00.000Z'),
    },
    {
      _id: IDS.kept,
      username: 'Kept Account',
      email: 'kept@example.com',
      id_firebase: 'firebase-kept',
      provider: 'password',
      credit_score: 300,
      wallet_frozen: false,
      market: 'TH',
      anonymized_at: null,
      deletion_requested_at: null,
      deletion_scheduled_for: null,
      createdAt: new Date('2023-01-01T00:00:00.000Z'),
    },
    // Friends: `referred_by` holds the inviter's hex id.
    { _id: new Types.ObjectId(), referred_by: aliceHex },
    { _id: new Types.ObjectId(), referred_by: aliceHex },
    { _id: new Types.ObjectId(), referred_by: benHex },
    { _id: new Types.ObjectId(), referred_by: benHex },
    { _id: new Types.ObjectId(), referred_by: benHex },
  ];
  const conversions: Doc[] = [
    { user_id: IDS.alice, aff_sub1: `user_id:${aliceHex}` },
    { user_id: IDS.alice },
    { user_id: IDS.alice },
    { user_id: IDS.alice },
    { user_id: IDS.ben, aff_sub1: `user_id:${benHex}` },
    // #2867: a string id on a Mixed path.
    { user_id: benHex },
    // A legacy row known only by aff_sub1.
    { aff_sub1: `user_id:${benHex}` },
    { user_id: IDS.nok },
  ];
  const withdraws: Doc[] = [
    { user_id: IDS.alice, status: 'paid' },
    { user_id: IDS.ben, status: 'approved' },
    { user_id: benHex, status: ' Pending ' },
    { user_id: IDS.ben, status: 'rejected' },
  ];
  const withdrawMethods: Doc[] = [
    { user_id: IDS.alice, account_no: '111' },
    { user_id: IDS.ben, account_no: '222' },
    { user_id: benHex, account_no: '333' },
  ];
  const monthStart = new Date('2026-10-31T17:00:00.000Z');
  const points: Doc[] = [
    { user_id: IDS.alice, type: 'add', point: 100, createdAt: monthStart },
    {
      user_id: IDS.alice,
      type: 'add',
      point: 30,
      createdAt: new Date('2026-11-01T02:00:00.000Z'),
    },
    {
      user_id: IDS.alice,
      type: 'remove',
      point: 10,
      createdAt: new Date('2026-11-01T02:30:00.000Z'),
    },
    // Last Bangkok month: stays out of this month's points.
    {
      user_id: IDS.alice,
      type: 'add',
      point: 999,
      createdAt: new Date('2026-10-31T16:59:59.999Z'),
    },
    {
      user_id: benHex,
      type: 'add',
      point: 15.9,
      createdAt: new Date('2026-11-01T01:00:00.000Z'),
    },
  ];
  const memberships: Doc[] = [
    {
      user_id: IDS.alice,
      source: 'revenuecat',
      status: 'active',
      provider_entitlement_id: 'gogopass',
      provider_environment: 'production',
      provider_status: 'active',
      provider_store: 'APP_STORE',
      will_renew: true,
      end_date: new Date('2027-01-15T00:00:00.000Z'),
    },
    {
      user_id: benHex,
      source: 'admin',
      status: 'active',
      tier_id: IDS.tierBasic.toHexString(),
      end_date: new Date('2027-06-01T00:00:00.000Z'),
    },
  ];
  const tiers: Doc[] = [{ _id: IDS.tierBasic, name: 'Basic' }];
  const admins: Doc[] = [{ _id: IDS.adminKrit, username: 'krit.n' }];
  const balances = new Map<string, number>([
    [aliceHex, 1375.509],
    [benHex, 10.239],
    [IDS.nok.toHexString(), 50],
    [IDS.linh.toHexString(), 12],
    [IDS.kept.toHexString(), 0],
  ]);
  const checkWithdraw = jest.fn(async (id: string) => ({
    totalPayoutTHB: balances.get(id) ?? 0,
    // The clamped figure the wallet shows; the preview must not use it.
    netAmountTHB: Math.max(0, balances.get(id) ?? 0),
  }));
  return {
    calls,
    users: fakeModel('users', users, calls),
    withdraws: fakeModel('withdraws', withdraws, calls),
    withdrawMethods: fakeModel('withdrawmethods', withdrawMethods, calls),
    conversions: fakeModel('conversions', conversions, calls),
    points: fakeModel('points', points, calls),
    memberships: fakeModel('memberships', memberships, calls),
    tiers: fakeModel('membershiptiers', tiers, calls),
    admins: fakeModel('useradmins', admins, calls),
    balances,
    withdrawService: { checkWithdraw },
  };
}

/** A user row by id, to change a fixture in one test. */
export function userRow(store: MemberMergeStore, id: Types.ObjectId): Doc {
  const row = store.users.rows.find(
    (candidate) =>
      candidate._id instanceof Types.ObjectId && candidate._id.equals(id),
  );
  if (!row) throw new Error(`no user ${id.toHexString()}`);
  return row;
}
