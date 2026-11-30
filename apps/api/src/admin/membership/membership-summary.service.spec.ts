import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import { GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES } from 'src/customer-billing/gogopass-billing-ledger.contract';
import { GoGoPassBillingEventSchema } from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import { createFakeCollection } from 'src/user/testing/fake-gogopass-lifecycle';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../summary/admin-v2-summary';
import type { MembershipQueryDto } from './dto/membership.dto';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { MembershipService } from './membership.service';
import { MongoMembershipAdapter } from './membership.mongo.adapter';
import { MongoMembershipSummaryAdapter } from './membership-summary.mongo.adapter';
import { MembershipSummaryService } from './membership-summary.service';
import { MembershipSchema } from './schemas/membership.schema';

/*
 * #4361 (BE-02, page 26): the Membership page's two frames for this Bangkok
 * calendar month. The fake collections evaluate the very filters the service
 * sends, with MongoDB's rules for the operators used (null and $ne match a
 * missing field; ObjectIds and dates compare by value; a number never orders
 * against a date; any other operator throws), group a ledger $match by the
 * field its $group names, and record every query, option and chained method
 * for the reads pins. The same fakes run the real list
 * (MembershipService.getMembers) for the parity tests. `undefined` in a
 * fixture stands for a missing field.
 */

// ---- shared fakes (copied verbatim into membership-summary.http.spec.ts) ----

type Row = Record<string, unknown>;
type Call = {
  method: string;
  args: unknown[];
  chain: Array<[string, unknown[]]>;
};
type Stored = {
  users?: Row[];
  members?: Row[];
  ledger?: Row[];
  indexes?: unknown[];
};
type Failing = 'users' | 'left' | 'ledger' | 'paid';

const OCT_1 = new Date('2026-10-01T03:00:00.000Z');
const OCT_2 = new Date('2026-10-02T03:00:00.000Z');
const IN_MONTH = new Date('2026-10-05T03:00:00.000Z');
const LAST_MONTH = new Date('2026-09-20T03:00:00.000Z');
const LATER = new Date('2026-11-20T03:00:00.000Z');
const TIMED_OUT = Object.assign(new Error('operation exceeded time limit'), {
  code: 50,
  codeName: 'MaxTimeMSExpired',
});

// 24 hex digits: a kind (a0 account, b0 tier, c0 membership row), then n.
const oid = (kind: string, n: number) =>
  new Types.ObjectId(`${kind}${String(n).padStart(22, '0')}`);
const U = (n: number) => oid('a0', n);
const GOGOPASS_TIER = oid('b0', 1);
const LEGACY_TIER = oid('b0', 2);

function same(value: unknown, expected: unknown): boolean {
  if (expected instanceof Types.ObjectId) {
    return value instanceof Types.ObjectId && value.equals(expected);
  }
  if (expected instanceof Date) {
    return value instanceof Date && value.getTime() === expected.getTime();
  }
  return value === expected;
}

/** As MongoDB: only two dates or two numbers order against each other. */
function order(value: unknown, bound: unknown): number | null {
  if (value instanceof Date && bound instanceof Date) {
    return value.getTime() - bound.getTime();
  }
  if (typeof value === 'number' && typeof bound === 'number') {
    return value - bound;
  }
  return null;
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$and') {
      return (condition as Row[]).every((branch) => matches(row, branch));
    }
    if (key === '$or') {
      return (condition as Row[]).some((branch) => matches(row, branch));
    }
    if (key.startsWith('$')) throw new Error(`fake: unsupported ${key}`);
    const value = row[key];
    // As MongoDB: `{ field: null }` also matches a missing field.
    if (condition === null) return value == null;
    if (
      typeof condition !== 'object' ||
      condition instanceof Date ||
      condition instanceof Types.ObjectId
    ) {
      return same(value, condition);
    }
    const ops = condition as Row;
    return Object.entries(ops).every(([op, arg]) => {
      const diff = order(value, arg);
      switch (op) {
        case '$in':
          // As MongoDB: null in `$in` also matches a missing field.
          return (arg as unknown[]).some((item) =>
            item === null ? value == null : same(value, item),
          );
        case '$ne':
          // As MongoDB: `$ne` also matches a missing field.
          return arg === null ? value != null : !same(value, arg);
        case '$gt':
          return diff !== null && diff > 0;
        case '$gte':
          return diff !== null && diff >= 0;
        case '$lt':
          return diff !== null && diff < 0;
        case '$lte':
          return diff !== null && diff <= 0;
        case '$regex':
          return (
            typeof value === 'string' &&
            new RegExp(arg as string, (ops.$options as string) ?? '').test(
              value,
            )
          );
        case '$options':
          return true;
        default:
          throw new Error(`fake: unsupported operator ${op}`);
      }
    });
  });
}

const CHAIN_METHODS = [
  'select',
  'lean',
  'maxTimeMS',
  'limit',
  'skip',
  'sort',
  'populate',
  'session',
  'hint',
  'read',
  'collation',
  'allowDiskUse',
  'option',
];

/*
 * A query as Mongoose answers it: chainable, settled by `exec()`. Every
 * chained method is recorded with its arguments (and is otherwise a no-op),
 * so the reads pins see any cap, skip, sort or bound.
 */
function recorded(
  calls: Call[],
  method: string,
  args: unknown[],
  run: () => unknown,
) {
  const call: Call = { method, args, chain: [] };
  calls.push(call);
  const query: Record<string, unknown> = {};
  for (const name of CHAIN_METHODS) {
    query[name] = (...chained: unknown[]) => {
      call.chain.push([name, chained]);
      return query;
    };
  }
  query.exec = async () => {
    call.chain.push(['exec', []]);
    return run();
  };
  return query;
}

/** The driver's index list once the migration has run: `_id_` and the writer's four. */
function builtIndexes(): Row[] {
  return [
    { v: 2, key: { _id: 1 }, name: '_id_' },
    ...GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES.map((index) => ({
      v: 2,
      key: { ...index.key },
      name: index.name,
      ...(index.unique ? { unique: true } : {}),
      ...(index.partialFilterExpression
        ? { partialFilterExpression: index.partialFilterExpression }
        : {}),
    })),
  ];
}

function makeStores(stored: Stored = {}, failing?: Failing) {
  const users = stored.users ?? [];
  const memberships = createFakeCollection(MembershipSchema);
  const billing = createFakeCollection(GoGoPassBillingEventSchema);
  for (const member of stored.members ?? []) memberships.insert(member);
  for (const event of stored.ledger ?? []) billing.insert(event);
  const members = memberships.rows;
  const ledger = billing.rows;
  const userCalls: Call[] = [];
  const memberCalls: Call[] = [];
  const ledgerCalls: Call[] = [];
  const timeOut = (which: Failing) => {
    if (failing === which) throw TIMED_OUT;
  };
  const userModel = {
    find: jest.fn((filter: Row, ...rest: unknown[]) =>
      recorded(userCalls, 'find', [filter, ...rest], () => {
        timeOut('users');
        return users.filter((row) => matches(row, filter));
      }),
    ),
  };
  // The summary counts the left frame first and the paid frame second.
  let counted = 0;
  const membershipModel = {
    countDocuments: jest.fn((filter: Row, ...rest: unknown[]) => {
      const nth = counted++;
      return recorded(memberCalls, 'countDocuments', [filter, ...rest], () => {
        timeOut(nth === 0 ? 'left' : 'paid');
        return members.filter((row) => matches(row, filter)).length;
      });
    }),
    find: jest.fn((filter: Row, ...rest: unknown[]) =>
      recorded(memberCalls, 'find', [filter, ...rest], () =>
        members.filter((row) => matches(row, filter)),
      ),
    ),
  };
  const indexes = jest.fn(async () => stored.indexes ?? builtIndexes());
  const ledgerModel = {
    collection: { indexes },
    aggregate: jest.fn((pipeline: Row[], ...rest: unknown[]) =>
      recorded(ledgerCalls, 'aggregate', [pipeline, ...rest], () => {
        timeOut('ledger');
        const [match, group, ...more] = pipeline;
        const spec = (group?.$group ?? {}) as Row;
        const id = spec._id;
        if (
          more.length > 0 ||
          !match?.$match ||
          Object.keys(spec).length !== 1 ||
          typeof id !== 'string' ||
          !id.startsWith('$')
        ) {
          throw new Error('fake: unexpected pipeline');
        }
        const field = id.slice(1);
        const keys: unknown[] = [];
        for (const row of ledger) {
          if (!matches(row, match.$match as Row)) continue;
          // As MongoDB: a missing field groups under null.
          const key = row[field] ?? null;
          const seen = keys.some((known) =>
            known === null ? key === null : same(key, known),
          );
          if (!seen) keys.push(key);
        }
        return keys.map((_id) => ({ _id }));
      }),
    ),
  };
  const service = new MembershipSummaryService(
    new MongoMembershipSummaryAdapter(
      membershipModel as never,
      ledgerModel as never,
    ),
    new MongoUserReadAdapter(userModel as never),
  );
  const list = new MembershipService(
    new MongoMembershipAdapter(
      userModel as never,
      {} as never,
      membershipModel as never,
    ),
    {} as never,
    {} as never,
    new MongoTransactionAdapter({} as never),
  );
  return {
    service,
    list,
    userModel,
    membershipModel,
    ledgerModel,
    indexes,
    userCalls,
    memberCalls,
    ledgerCalls,
  };
}

const account = (n: number, fields: Row = {}): Row => ({
  _id: U(n),
  email: `member${n}@example.com`,
  username: `member${n}`,
  market: 'TH',
  ...fields,
});
/** A membership row: one per member (unique `user_id`). */
const member = (n: number, fields: Row = {}): Row => ({
  _id: oid('c0', n),
  user_id: U(n),
  tier_id: GOGOPASS_TIER,
  source: 'revenuecat',
  status: 'active',
  start_date: LAST_MONTH,
  end_date: LATER,
  cancelled_at: null,
  ...fields,
});
const active = (n: number, fields: Row = {}) =>
  member(n, { will_renew: true, ...fields });
/** The GoGoPass sync's expiry: status expired, end_date the store expiry. */
const expired = (n: number, end: Date | undefined, fields: Row = {}) =>
  member(n, { status: 'expired', end_date: end, will_renew: false, ...fields });
/** An admin cancel of a legacy admin-granted row: end_date stays as it was. */
const cancelled = (n: number, at: Date | undefined, fields: Row = {}) =>
  member(n, {
    source: 'admin',
    tier_id: LEGACY_TIER,
    status: 'cancelled',
    cancelled_at: at,
    cancellation_reason: 'support request',
    ...fields,
  });
/** A ledger row: a THB 49 renewal for member n, in production, this month. */
const charge = (
  n: number | null,
  { event_type = 'renewal', ...fields }: Row = {},
): Row => ({
  event_id: `synthetic-event-${n}-${String(event_type)}`,
  // An initial purchase and a renewal have separate transactions. A refund
  // can share the renewal's transaction because its event type differs.
  store_transaction_id: `synthetic-transaction-${n}${event_type === 'initial' ? '-initial' : ''}`,
  event_type,
  period_type: 'normal',
  environment: 'production',
  price_minor: 4900,
  currency: 'THB',
  store: 'play_store',
  purchased_at: IN_MONTH,
  observed_at: IN_MONTH,
  ...(n === null ? {} : { user_id: U(n), app_user_id: `rc-member-${n}` }),
  ...fields,
});

/*
 * Nine accounts in five countries (2 has no market, read as TH). Left this
 * month: 1, 2 (an admin cancel), 3 and 5. Charged this month: 4, 5 and 7
 * (7 twice), plus a charge with no member link and one for account 9, which
 * has no membership row. 6 has a sandbox charge only; 8 left and paid last
 * month.
 */
const FIX: Stored = {
  users: [
    account(1, { email: 'nok@example.com', username: 'nok' }),
    account(2, { market: undefined, username: 'pim' }),
    account(3, { market: 'VN', username: 'nokia' }),
    account(4, { market: 'LA', username: 'noknoi' }),
    account(5, { market: 'SG' }),
    account(6, { market: 'PH' }),
    account(7, { username: 'somchai' }),
    account(8, { market: 'VN' }),
    account(9),
  ],
  members: [
    expired(1, IN_MONTH),
    cancelled(2, IN_MONTH),
    expired(3, IN_MONTH),
    active(4),
    expired(5, IN_MONTH),
    active(6),
    active(7),
    expired(8, LAST_MONTH),
  ],
  ledger: [
    charge(4),
    charge(5, { purchased_at: OCT_2, observed_at: OCT_2 }),
    charge(6, { environment: 'sandbox' }),
    charge(7, {
      event_type: 'initial',
      purchased_at: OCT_1,
      observed_at: OCT_1,
    }),
    charge(7),
    charge(8, { purchased_at: LAST_MONTH, observed_at: LAST_MONTH }),
    charge(null),
    charge(9),
  ],
};
/** FIX where every membership that ended, ended this month (the list cannot filter by month). */
const ENDED_THIS_MONTH: Stored = {
  ...FIX,
  members: FIX.members!.filter(
    (row) => !(row.user_id as Types.ObjectId).equals(U(8)),
  ),
};

// ---- end of shared fakes ----

const DAY = 24 * 60 * 60 * 1000;
// 12:00 on 15 Oct 2026 in Bangkok.
const NOW = new Date('2026-10-15T05:00:00.000Z');
// 00:00 on 1 Oct and on 1 Nov in Bangkok (UTC+7, no daylight saving time).
const MONTH_START = new Date('2026-09-30T17:00:00.000Z');
const NEXT_MONTH = new Date('2026-10-31T17:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const ms = (at: Date, delta: number) => new Date(at.getTime() + delta);
const ON = { GOGOPASS_BILLING_LEDGER_ENABLED: '1' } as NodeJS.ProcessEnv;
const OFF = {} as NodeJS.ProcessEnv;
const BOUND = ADMIN_V2_SUMMARY_MAX_TIME_MS;
const IN_THIS_MONTH = { $gte: MONTH_START, $lt: NEXT_MONTH };
const LEFT = {
  $or: [
    { status: 'expired', end_date: IN_THIS_MONTH },
    { status: 'cancelled', cancelled_at: IN_THIS_MONTH },
  ],
};
const CHARGE = {
  event_type: { $in: ['initial', 'renewal'] },
  price_minor: { $gt: 0 },
  environment: 'production',
  $or: [
    { purchased_at: IN_THIS_MONTH },
    { purchased_at: null, observed_at: IN_THIS_MONTH },
  ],
};
const CHARGED_IDS = { user_id: { $in: [U(4), U(5), U(7), U(9)] } };

const countryAccess = (codes: string[]): AdminGeoAccess => ({
  scope: { kind: 'country', countryCodes: codes },
  countrySet: codes,
});
const TH_ONLY = countryAccess(['TH']);
const VN_ONLY = countryAccess(['VN']);
const KH_ONLY = countryAccess(['KH']);
const EMPTY_COUNTRY = countryAccess([]);
// A region resolves to the union of its countries (`resolveCountrySet`).
const SEA: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN', 'PH', 'LA'],
};
const MEKONG: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['mekong'] },
  countrySet: ['VN', 'LA'],
};
const GONE_REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['gone'] },
  countrySet: [],
};

const countsOf = async (
  service: MembershipSummaryService,
  query: MembershipQueryDto = {},
  access: AdminGeoAccess = HQ_ACCESS,
  env: NodeJS.ProcessEnv = ON,
  now: Date = NOW,
) => (await service.summary(query, access, now, env)).summary.counts;

describe('MembershipSummaryService.summary (#4361)', () => {
  it('answers one block: both counts, totals and items empty, asOf the instant counted', async () => {
    const { service } = makeStores({
      users: [account(1), account(2), account(3), account(4)],
      members: [
        expired(1, IN_MONTH),
        cancelled(2, IN_MONTH),
        active(3),
        active(4),
      ],
      ledger: [charge(3)],
    });
    await expect(service.summary({}, HQ_ACCESS, NOW, ON)).resolves.toEqual({
      summary: {
        counts: { left_this_month: 2, paid_this_month: 1 },
        totals: {},
        items: {},
        asOf: '2026-10-15T05:00:00.000Z',
      },
    });
  });

  const LEFT_ROWS: Array<[string, Row, number]> = [
    [
      'ran out of time this month (a free trial that was not continued reads the same)',
      expired(1, IN_MONTH),
      1,
    ],
    [
      'was closed with its account this month (end_date capped at the deletion)',
      expired(1, IN_MONTH, {
        provider_status: 'account_deleted',
        benefits_terminated_at: IN_MONTH,
      }),
      1,
    ],
    [
      'ran out last month and lost its account this month',
      expired(1, LAST_MONTH, {
        provider_status: 'account_deleted',
        benefits_terminated_at: IN_MONTH,
      }),
      0,
    ],
    [
      'an admin cancelled this month, with time still left',
      cancelled(1, IN_MONTH, { end_date: LATER }),
      1,
    ],
    [
      'an admin cancelled last month, its end date this month',
      cancelled(1, LAST_MONTH, { end_date: IN_MONTH }),
      0,
    ],
    [
      'is active, its time running out later this month',
      active(1, { end_date: ms(NEXT_MONTH, -DAY) }),
      0,
    ],
    [
      'came back: active again on a period that ends this month',
      active(1, { start_date: IN_MONTH, end_date: ms(NEXT_MONTH, -DAY) }),
      0,
    ],
    [
      'is active but still carries a cancelled_at from this month (a legacy row)',
      active(1, { cancelled_at: IN_MONTH }),
      0,
    ],
    ['expired with no end date', expired(1, undefined), 0],
    [
      'an admin cancelled with no cancelled_at (a legacy row)',
      cancelled(1, undefined),
      0,
    ],
    [
      "has status 'Expired' (exact values only, as the list filters)",
      expired(1, IN_MONTH, { status: 'Expired' }),
      0,
    ],
  ];

  it.each(LEFT_ROWS)(
    'counts a membership that %s as %d left',
    async (_label, row, expected) => {
      const { service } = makeStores({ users: [account(1)], members: [row] });
      expect(await countsOf(service, {}, HQ_ACCESS, OFF)).toEqual({
        left_this_month: expected,
        paid_this_month: null,
      });
    },
  );

  const EDGES: Array<[string, Date, number]> = [
    ['1 ms before 00:00 on 1 Oct in Bangkok', ms(MONTH_START, -1), 0],
    ['at 00:00 on 1 Oct in Bangkok (17:00 UTC on 30 Sep)', MONTH_START, 1],
    [
      'at 01:00 on 1 Oct in Bangkok, still 30 Sep in UTC',
      ms(MONTH_START, HOUR),
      1,
    ],
    ['at asOf', NOW, 1],
    [
      'after asOf, 1 ms before the month ends (the calendar month, not month to date)',
      ms(NEXT_MONTH, -1),
      1,
    ],
    ['at 00:00 on 1 Nov in Bangkok', NEXT_MONTH, 0],
  ];

  it.each(EDGES)(
    'counts a membership that ran out %s as %d left',
    async (_label, at, expected) => {
      const { service } = makeStores({ members: [expired(1, at)] });
      expect(
        (await countsOf(service, {}, HQ_ACCESS, OFF)).left_this_month,
      ).toBe(expected);
    },
  );

  it.each(EDGES)(
    'counts a membership an admin cancelled %s as %d left',
    async (_label, at, expected) => {
      const { service } = makeStores({ members: [cancelled(1, at)] });
      expect(
        (await countsOf(service, {}, HQ_ACCESS, OFF)).left_this_month,
      ).toBe(expected);
    },
  );

  const AROUND_NOV_1 = [
    expired(1, new Date('2026-10-20T03:00:00.000Z')),
    // 00:30 and 01:00 on 1 Nov in Bangkok.
    expired(2, ms(NEXT_MONTH, HOUR / 2)),
    expired(3, ms(NEXT_MONTH, HOUR)),
  ];

  it('reads the month asOf falls in, in Bangkok: at 00:00 on 1 Nov it is November, though UTC still says 31 Oct', async () => {
    const { service } = makeStores({ members: AROUND_NOV_1 });
    const { summary } = await service.summary({}, HQ_ACCESS, NEXT_MONTH, OFF);
    expect(summary.counts.left_this_month).toBe(2);
    expect(summary.asOf).toBe('2026-10-31T17:00:00.000Z');
  });

  it('is still October 1 ms before 00:00 on 1 Nov in Bangkok', async () => {
    const { service } = makeStores({ members: AROUND_NOV_1 });
    expect(
      (await countsOf(service, {}, HQ_ACCESS, OFF, ms(NEXT_MONTH, -1)))
        .left_this_month,
    ).toBe(1);
  });

  it.each([
    [
      'a status the list does not take',
      { status: 'paused' },
      'The status you provided is not valid.',
    ],
    [
      'a tier id that is not an id',
      { tierId: 'gold' },
      'The tier id you provided is not valid.',
    ],
    [
      'both: the status is checked first, as the list checks it',
      { status: 'paused', tierId: 'gold' },
      'The status you provided is not valid.',
    ],
  ] as Array<[string, MembershipQueryDto, string]>)(
    "refuses %s with the list's 400 words, before any member or ledger row is read",
    async (_label, query, message) => {
      const { service, list, userModel, membershipModel, ledgerModel } =
        makeStores(FIX);
      const refused = service.summary(query, HQ_ACCESS, NOW, ON);
      await expect(refused).rejects.toBeInstanceOf(BadRequestException);
      await expect(refused).rejects.toThrow(message);
      expect(userModel.find).not.toHaveBeenCalled();
      expect(membershipModel.countDocuments).not.toHaveBeenCalled();
      expect(ledgerModel.aggregate).not.toHaveBeenCalled();
      await expect(list.getMembers(query, HQ_ACCESS)).rejects.toThrow(message);
    },
  );

  const PARITY: Array<[string, MembershipQueryDto, AdminGeoAccess, number]> = [
    ['head office, no filter', {}, HQ_ACCESS, 4],
    ['a search', { search: 'nok' }, HQ_ACCESS, 2],
    ['a tier', { tierId: String(LEGACY_TIER) }, HQ_ACCESS, 1],
    ['auto-renew off', { autoRenew: 'false' }, HQ_ACCESS, 4],
    ['a TH country admin', {}, TH_ONLY, 2],
    ['a region admin whose region has TH', {}, SEA, 3],
    ['a VN country admin who searches', { search: 'nok' }, VN_ONLY, 1],
    [
      'an empty status and tier, which the list ignores',
      { status: '', tierId: '' },
      HQ_ACCESS,
      4,
    ],
  ];

  it.each(PARITY)(
    "equals the list's expired plus cancelled rows when every ending is this month: %s",
    async (_label, query, access, expected) => {
      const { service, list } = makeStores(ENDED_THIS_MONTH);
      const total = async (status: string) =>
        (await list.getMembers({ ...query, status }, access)).meta.total;
      expect((await total('expired')) + (await total('cancelled'))).toBe(
        expected,
      );
      expect(
        (await countsOf(service, query, access, OFF)).left_this_month,
      ).toBe(expected);
    },
  );

  const SCOPES: Array<[string, AdminGeoAccess, unknown, number, number]> = [
    ['head office', HQ_ACCESS, null, 4, 3],
    ['a TH country admin', TH_ONLY, { $in: ['TH', null] }, 2, 1],
    ['a VN country admin', VN_ONLY, { $in: ['VN'] }, 1, 0],
    [
      'a region admin whose region has TH',
      SEA,
      { $in: ['TH', 'VN', 'PH', 'LA', null] },
      3,
      2,
    ],
    [
      'a region admin whose region lacks TH',
      MEKONG,
      { $in: ['VN', 'LA'] },
      1,
      1,
    ],
    [
      'a country admin with no member in its country',
      KH_ONLY,
      { $in: ['KH'] },
      0,
      0,
    ],
  ];

  it.each(SCOPES)(
    'gives %s the counts of its own members, and reads only its markets',
    async (_label, access, market, left, paid) => {
      const { service, userCalls } = makeStores(FIX);
      expect(await countsOf(service, {}, access)).toEqual({
        left_this_month: left,
        paid_this_month: paid,
      });
      expect(userCalls.map((call) => call.args)).toEqual(
        market === null ? [] : [[{ market }]],
      );
    },
  );

  it.each([
    ['an empty country assignment', EMPTY_COUNTRY],
    ['a region whose record is gone', GONE_REGION],
  ])(
    'answers %s what the list answers, no rows: zeros, its filters not read, no member or ledger row read',
    async (_label, access) => {
      const query: MembershipQueryDto = { status: 'paused', search: 'nok' };
      const on = makeStores(FIX);
      expect(await countsOf(on.service, query, access, ON)).toEqual({
        left_this_month: 0,
        paid_this_month: 0,
      });
      expect(on.indexes).toHaveBeenCalledTimes(1);
      expect(on.userModel.find).not.toHaveBeenCalled();
      expect(on.membershipModel.countDocuments).not.toHaveBeenCalled();
      expect(on.ledgerModel.aggregate).not.toHaveBeenCalled();
      expect((await on.list.getMembers(query, access)).meta.total).toBe(0);
      const off = makeStores(FIX);
      expect(await countsOf(off.service, query, access, OFF)).toEqual({
        left_this_month: 0,
        paid_this_month: null,
      });
      expect(off.indexes).not.toHaveBeenCalled();
    },
  );

  const PAID_ROWS: Array<[string, Row, number]> = [
    ['a THB 49 renewal this month', charge(1), 1],
    ['a first payment this month', charge(1, { event_type: 'initial' }), 1],
    [
      'a free-trial start (an initial row at 0)',
      charge(1, {
        event_type: 'initial',
        period_type: 'trial',
        price_minor: 0,
      }),
      0,
    ],
    [
      'an intro-price renewal of THB 1',
      charge(1, { period_type: 'intro', price_minor: 100 }),
      1,
    ],
    ['a renewal at 0', charge(1, { price_minor: 0 }), 0],
    [
      'a renewal whose amount could not be read (no price_minor)',
      charge(1, { price_minor: undefined }),
      0,
    ],
    ['a refund', charge(1, { event_type: 'refund', price_minor: -4900 }), 0],
    [
      'a reversed refund',
      charge(1, { event_type: 'refund_reversed', price_minor: 4900 }),
      0,
    ],
    [
      'a plan change that repeats a price',
      charge(1, { event_type: 'product_change', price_minor: 4900 }),
      0,
    ],
    ['a sandbox renewal', charge(1, { environment: 'sandbox' }), 0],
    ['a renewal with no environment', charge(1, { environment: undefined }), 0],
    [
      'a renewal bought last month, reported this month',
      charge(1, { purchased_at: LAST_MONTH, observed_at: IN_MONTH }),
      0,
    ],
    [
      'a renewal bought this month, reported next month',
      charge(1, { purchased_at: IN_MONTH, observed_at: LATER }),
      1,
    ],
    [
      'a renewal with no purchase time, reported this month',
      charge(1, { purchased_at: undefined }),
      1,
    ],
    [
      'a renewal with a null purchase time, reported this month',
      charge(1, { purchased_at: null }),
      1,
    ],
    [
      'a renewal with no purchase time, reported last month',
      charge(1, { purchased_at: undefined, observed_at: LAST_MONTH }),
      0,
    ],
    [
      'a renewal with no member link (unlinked by an erasure, or written while the account was pending deletion)',
      charge(null),
      0,
    ],
    [
      'a renewal for an account the list holds no membership row for',
      charge(2),
      0,
    ],
    [
      'a renewal bought 1 ms before 00:00 on 1 Oct in Bangkok',
      charge(1, { purchased_at: ms(MONTH_START, -1) }),
      0,
    ],
    [
      'a renewal bought at 00:00 on 1 Oct in Bangkok',
      charge(1, { purchased_at: MONTH_START }),
      1,
    ],
    [
      'a renewal bought at 01:00 on 1 Oct in Bangkok, still 30 Sep in UTC',
      charge(1, { purchased_at: ms(MONTH_START, HOUR) }),
      1,
    ],
    [
      'a renewal bought 1 ms before the month ends',
      charge(1, { purchased_at: ms(NEXT_MONTH, -1) }),
      1,
    ],
    [
      'a renewal bought at 00:00 on 1 Nov in Bangkok',
      charge(1, { purchased_at: NEXT_MONTH }),
      0,
    ],
  ];

  it.each(PAID_ROWS)('counts %s as %d paid', async (_label, row, expected) => {
    const { service } = makeStores({
      users: [account(1), account(2)],
      members: [active(1)],
      ledger: [row],
    });
    expect(await countsOf(service)).toEqual({
      left_this_month: 0,
      paid_this_month: expected,
    });
  });

  it('counts each member once: a first payment and a renewal by one member are one paid member', async () => {
    const { service } = makeStores({
      users: [account(1), account(2)],
      members: [active(1), active(2)],
      ledger: [
        charge(1, {
          event_type: 'initial',
          purchased_at: OCT_1,
          observed_at: OCT_1,
        }),
        charge(1),
        charge(2),
      ],
    });
    expect((await countsOf(service)).paid_this_month).toBe(2);
  });

  it('still counts a charge refunded later this month: the refund is a row of its own', async () => {
    const { service } = makeStores({
      users: [account(1)],
      members: [active(1)],
      ledger: [
        charge(1),
        charge(1, {
          event_type: 'refund',
          price_minor: -4900,
          observed_at: ms(IN_MONTH, DAY),
        }),
      ],
    });
    expect((await countsOf(service)).paid_this_month).toBe(1);
  });

  it('counts a member charged this month who then left in both frames', async () => {
    const { service } = makeStores({
      users: [account(1)],
      members: [expired(1, IN_MONTH)],
      ledger: [charge(1, { purchased_at: OCT_2, observed_at: OCT_2 })],
    });
    expect(await countsOf(service)).toEqual({
      left_this_month: 1,
      paid_this_month: 1,
    });
  });

  const FILTERS: Array<[string, MembershipQueryDto, number, number]> = [
    ['no filter', {}, 4, 3],
    [
      'a search on email or username, any case, trimmed',
      { search: ' NOK ' },
      2,
      1,
    ],
    ['a tier', { tierId: String(LEGACY_TIER) }, 1, 0],
    ['auto-renew on', { autoRenew: 'true' }, 0, 2],
    [
      'auto-renew off (an admin row has no renewal, so it counts as off)',
      { autoRenew: 'false' },
      4,
      1,
    ],
    [
      'status active: left ignores it, paid keeps it',
      { status: 'active' },
      4,
      2,
    ],
    ['status expired', { status: 'expired' }, 4, 1],
    ['status cancelled', { status: 'cancelled' }, 4, 0],
    [
      'an empty status and tier, which the list ignores',
      { status: '', tierId: '' },
      4,
      3,
    ],
    ['paging, which is ignored', { page: '3', limit: '1' }, 4, 3],
  ];

  it.each(FILTERS)(
    "applies the list's query to both frames: %s",
    async (_label, query, left, paid) => {
      const { service } = makeStores(FIX);
      expect(await countsOf(service, query)).toEqual({
        left_this_month: left,
        paid_this_month: paid,
      });
    },
  );

  it.each([
    ['unset', {}],
    ["'0'", { GOGOPASS_BILLING_LEDGER_ENABLED: '0' }],
    ["'true'", { GOGOPASS_BILLING_LEDGER_ENABLED: 'true' }],
    [
      "' 1' (only the literal 1 turns it on)",
      { GOGOPASS_BILLING_LEDGER_ENABLED: ' 1' },
    ],
  ])(
    'answers paid as not recorded (null, never 0) while the billing switch is %s, and reads no ledger',
    async (_label, env) => {
      const { service, indexes, ledgerModel, memberCalls } = makeStores(FIX);
      expect(
        await countsOf(service, {}, HQ_ACCESS, env as NodeJS.ProcessEnv),
      ).toEqual({ left_this_month: 4, paid_this_month: null });
      expect(indexes).not.toHaveBeenCalled();
      expect(ledgerModel.aggregate).not.toHaveBeenCalled();
      expect(memberCalls.map((call) => call.method)).toEqual([
        'countDocuments',
      ]);
    },
  );

  it.each([
    ['no index at all', []],
    [
      'one index missing',
      builtIndexes().filter(
        (index) => index.name !== 'gogopass_billing_user_events',
      ),
    ],
    [
      'the event id index built without unique',
      builtIndexes().map((index) =>
        index.name === 'uniq_gogopass_billing_event_id'
          ? { v: 2, key: index.key, name: index.name }
          : index,
      ),
    ],
  ])(
    'answers paid as not recorded while the switch is on but the ledger has %s: its migration has not run',
    async (_label, built) => {
      const { service, ledgerModel } = makeStores({ ...FIX, indexes: built });
      expect(await countsOf(service)).toEqual({
        left_this_month: 4,
        paid_this_month: null,
      });
      expect(ledgerModel.aggregate).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['code 26', { code: 26 }],
    ["codeName 'NamespaceNotFound'", { codeName: 'NamespaceNotFound' }],
  ])(
    'answers paid as not recorded while the ledger collection does not exist yet (%s)',
    async (_label, fields) => {
      const { service, indexes, ledgerModel } = makeStores(FIX);
      indexes.mockRejectedValueOnce(
        Object.assign(new Error('ns does not exist'), fields),
      );
      expect(await countsOf(service)).toEqual({
        left_this_month: 4,
        paid_this_month: null,
      });
      expect(ledgerModel.aggregate).not.toHaveBeenCalled();
    },
  );

  it('fails the call when the index list cannot be read for another reason: never null, never 0', async () => {
    const { service, indexes } = makeStores(FIX);
    const lost = Object.assign(new Error('connection reset'), { code: 6 });
    indexes.mockRejectedValueOnce(lost);
    await expect(service.summary({}, HQ_ACCESS, NOW, ON)).rejects.toBe(lost);
  });

  it('answers 0, not null, while the ledger records and nobody was charged this month, without counting members for it', async () => {
    const { service, ledgerModel, memberCalls } = makeStores({
      users: [account(1)],
      members: [active(1)],
      ledger: [
        charge(1, { purchased_at: LAST_MONTH, observed_at: LAST_MONTH }),
      ],
    });
    expect(await countsOf(service)).toEqual({
      left_this_month: 0,
      paid_this_month: 0,
    });
    expect(ledgerModel.aggregate).toHaveBeenCalledTimes(1);
    expect(memberCalls.map((call) => call.method)).toEqual(['countDocuments']);
  });

  it('makes bounded reads with no cap, skip or sort, and reads only the account id (reads pin: a TH admin with every filter)', async () => {
    expect(ADMIN_V2_SUMMARY_MAX_TIME_MS).toBe(5000);
    const { service, userCalls, memberCalls, ledgerCalls, indexes } =
      makeStores(FIX);
    const query: MembershipQueryDto = {
      search: 'nok',
      tierId: String(GOGOPASS_TIER),
      autoRenew: 'false',
      status: 'expired',
      page: '2',
      limit: '5',
    };
    expect(await countsOf(service, query, TH_ONLY)).toEqual({
      left_this_month: 1,
      paid_this_month: 0,
    });
    const nok = { $regex: 'nok', $options: 'i' };
    const bounded = [
      ['maxTimeMS', [BOUND]],
      ['exec', []],
    ];
    const listed = {
      will_renew: { $ne: true },
      tier_id: GOGOPASS_TIER,
      user_id: { $in: [U(1)] },
    };
    expect(indexes).toHaveBeenCalledTimes(1);
    expect(userCalls).toEqual([
      {
        method: 'find',
        args: [
          {
            $or: [{ email: nok }, { username: nok }],
            market: { $in: ['TH', null] },
          },
        ],
        chain: [
          ['select', [{ _id: 1 }]],
          ['maxTimeMS', [BOUND]],
          ['lean', []],
          ['exec', []],
        ],
      },
    ]);
    expect(memberCalls).toEqual([
      {
        method: 'countDocuments',
        args: [{ $and: [listed, LEFT] }],
        chain: bounded,
      },
      {
        method: 'countDocuments',
        args: [{ $and: [{ status: 'expired', ...listed }, CHARGED_IDS] }],
        chain: bounded,
      },
    ]);
    expect(ledgerCalls).toEqual([
      {
        method: 'aggregate',
        args: [
          [{ $match: CHARGE }, { $group: { _id: '$user_id' } }],
          { maxTimeMS: BOUND },
        ],
        chain: [['exec', []]],
      },
    ]);
  });

  it("reads no account for head office with no search, and counts with the list's empty filter (reads pin)", async () => {
    const { service, userCalls, memberCalls } = makeStores(FIX);
    expect(await countsOf(service)).toEqual({
      left_this_month: 4,
      paid_this_month: 3,
    });
    expect(userCalls).toEqual([]);
    expect(memberCalls.map((call) => call.args)).toEqual([
      [{ $and: [{}, LEFT] }],
      [{ $and: [{}, CHARGED_IDS] }],
    ]);
  });

  it.each([
    ['the account read', 'users'],
    ['the left count', 'left'],
    ['the ledger read', 'ledger'],
    ['the paid count', 'paid'],
  ] as Array<[string, Failing]>)(
    'fails the call when %s times out: never zeros, never null',
    async (_label, failing) => {
      const { service } = makeStores(FIX, failing);
      await expect(
        service.summary({ search: 'o' }, HQ_ACCESS, NOW, ON),
      ).rejects.toBe(TIMED_OUT);
    },
  );
});
