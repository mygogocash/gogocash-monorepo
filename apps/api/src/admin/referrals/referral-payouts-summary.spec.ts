import { ForbiddenException, Logger } from '@nestjs/common';
import { ADMIN_V2_OUT_OF_SCOPE_MESSAGE } from '@gogocash/contracts';
import { Types } from 'mongoose';

import { cutMoneyToMinor } from 'src/withdraw/cut-money';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { ReferralsService } from './referrals.service';

/*
 * #4361 (BE-02, page 13): the Paid and Not paid frames and the paid total
 * above the referral payout ledger. The fake collections evaluate the very
 * filters the service sends (and throw on any other operator) and keep only
 * the selected fields, as a lean read does, so each test runs the ledger's
 * own filter and state rule over stored rows, for the ledger and the frames
 * alike.
 */

type Doc = Record<string, unknown>;
type LedgerQuery = {
  search?: string;
  from?: string;
  to?: string;
  page?: string;
  limit?: string;
};
type Frames = { paid: number; not_paid: number; amount: number };
type Read = {
  filter: Doc;
  fields: string[] | null;
  bound?: number;
  lean?: boolean;
  sort?: Doc;
  skip: number;
  limit?: number;
};

const NOW = new Date('2026-12-15T05:00:00.000Z');
const ASOF = '2026-12-15T05:00:00.000Z';
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const TH_AND_VN: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH', 'VN'] },
  countrySet: ['TH', 'VN'],
};
const VN_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};
const EMPTY_ASSIGNMENT: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};
// The boot-seeded SEA region, and a region an HQ admin could create without
// Thailand. A region reads as the union of its countries.
const SEA_REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN', 'PH', 'LA'],
};
const REGION_WITHOUT_TH: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['mekong'] },
  countrySet: ['VN', 'LA'],
};
const NOVEMBER = { from: '2026-11-01', to: '2026-11-30' };

const hex = (tail: string) => `66${'0'.repeat(20)}${tail}`;
const oid = (tail: string) => new Types.ObjectId(hex(tail));
const at = (iso: string) => new Date(iso);
const keyOf = (n: number) => `referral:bonus:v1:p${n}`;
// Member A invited three friends (P1, P2, P5) and was invited by C (P7).
const A = hex('a1');

const payout = (n: number, fields: Doc): Doc => ({
  _id: oid(`b${n}`),
  idempotency_key: keyOf(n),
  source_conversion_id: 700000 + n,
  ...fields,
});

/*
 * The ledger as stored. The partner-paid cut-over is 28 Oct 2026 00:00
 * Bangkok (2026-10-27T17:00Z). With no bonus row, a payout minted before it
 * was paid at mint, and one minted after it is damaged data and waits.
 */
const LEDGER: Doc[] = [
  // Paid: minted in October, paid in November.
  payout(1, {
    referrer_id: oid('a1'),
    referee_id: oid('f1'),
    bonus_amount: 12.345,
    createdAt: at('2026-10-29T03:00:00.000Z'),
    paid_at: at('2026-11-02T04:00:00.000Z'),
  }),
  // Paid on 4 November, six hours into the day.
  payout(2, {
    referrer_id: oid('a1'),
    referee_id: oid('f2'),
    bonus_amount: 7.005,
    createdAt: at('2026-11-03T05:00:00.000Z'),
    paid_at: at('2026-11-04T06:00:00.000Z'),
  }),
  // Waiting for the partner.
  payout(3, {
    referrer_id: oid('a2'),
    referee_id: oid('f3'),
    bonus_amount: 20,
    createdAt: at('2026-11-05T00:00:00.000Z'),
  }),
  // Voided: the friend's purchase was rejected.
  payout(4, {
    referrer_id: oid('a2'),
    referee_id: oid('f4'),
    bonus_amount: 9,
    createdAt: at('2026-11-06T00:00:00.000Z'),
    voided_at: at('2026-11-08T00:00:00.000Z'),
  }),
  // Paid at mint before the cut-over, with no paid stamp.
  payout(5, {
    referrer_id: oid('a1'),
    referee_id: oid('f5'),
    bonus_amount: 30.5,
    createdAt: at('2026-10-10T00:00:00.000Z'),
  }),
  // Voided before the cut-over, with no bonus row.
  payout(6, {
    referrer_id: oid('a3'),
    referee_id: oid('f6'),
    bonus_amount: 4,
    createdAt: at('2026-10-12T00:00:00.000Z'),
    voided_at: at('2026-10-20T00:00:00.000Z'),
  }),
  // Minted after the cut-over with no bonus row: damaged, so it waits.
  payout(7, {
    referrer_id: oid('a3'),
    referee_id: oid('a1'),
    bonus_amount: 3,
    createdAt: at('2026-11-07T00:00:00.000Z'),
  }),
  // Minted in November, paid in December.
  payout(8, {
    referrer_id: oid('a2'),
    referee_id: oid('f7'),
    bonus_amount: 5.555,
    createdAt: at('2026-11-10T00:00:00.000Z'),
    paid_at: at('2026-12-01T02:00:00.000Z'),
  }),
  // Paid in November.
  payout(9, {
    referrer_id: oid('a3'),
    referee_id: oid('f8'),
    bonus_amount: 1.5,
    createdAt: at('2026-11-08T00:00:00.000Z'),
    paid_at: at('2026-11-09T00:00:00.000Z'),
  }),
];

const bonusRow = (n: number, conversion_status: string, fields: Doc = {}) => ({
  _id: oid(`c${n}`),
  referral_bonus_payout_key: keyOf(n),
  conversion_status,
  currency: 'THB',
  ...fields,
});

const BONUS_ROWS: Doc[] = [
  bonusRow(1, 'approved', {
    referral_bonus_settled_at: at('2026-11-02T04:00:00.000Z'),
  }),
  bonusRow(2, 'approved', {
    referral_bonus_settled_at: at('2026-11-04T06:00:00.000Z'),
  }),
  bonusRow(3, 'pending'),
  bonusRow(4, 'rejected'),
  // Minted approved before the cut-over. Every bonus row here is THB.
  bonusRow(5, 'approved'),
  bonusRow(8, 'approved', {
    referral_bonus_settled_at: at('2026-12-01T02:00:00.000Z'),
  }),
  bonusRow(9, 'approved', {
    referral_bonus_settled_at: at('2026-11-09T00:00:00.000Z'),
  }),
  // A purchase, not a bonus: it carries no payout key.
  { _id: oid('c0'), conversion_status: 'approved', currency: 'THB' },
];

// #4361: the stored bonus rows with payout n's credited in another currency
// (undefined: the row stores none).
const creditedIn = (n: number, currency: unknown, rows: Doc[] = BONUS_ROWS) =>
  rows.map((row) =>
    row.referral_bonus_payout_key === keyOf(n) ? { ...row, currency } : row,
  );
// #4361: the stored bonus rows without payout n's, as for a payout paid at
// mint before the cut-over whose bonus row is missing.
const withoutBonusRow = (n: number, rows: Doc[] = BONUS_ROWS) =>
  rows.filter((row) => row.referral_bonus_payout_key !== keyOf(n));

const MEMBERS = ['a1', 'a2', 'a3', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7'];
const USERS: Doc[] = [...MEMBERS, 'f8'].map((tail) => ({
  _id: oid(tail),
  username: `member_${tail}`,
}));

// As MongoDB: ids compare by value, dates by time, and null also matches a
// missing field.
function same(value: unknown, wanted: unknown): boolean {
  if (wanted === null) return value === null || value === undefined;
  if (value instanceof Types.ObjectId || wanted instanceof Types.ObjectId) {
    return String(value) === String(wanted);
  }
  if (value instanceof Date && wanted instanceof Date) {
    return value.getTime() === wanted.getTime();
  }
  return value === wanted;
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Doc[]).some((branch) => matches(doc, branch));
    }
    if (key === '$and') {
      return (condition as Doc[]).every((branch) => matches(doc, branch));
    }
    const value = doc[key];
    if (
      condition === null ||
      typeof condition !== 'object' ||
      condition instanceof Types.ObjectId ||
      condition instanceof Date
    ) {
      return same(value, condition);
    }
    return Object.entries(condition as Doc).every(([op, arg]) => {
      switch (op) {
        case '$gte':
          return (
            value instanceof Date && value.getTime() >= (arg as Date).getTime()
          );
        case '$lte':
          return (
            value instanceof Date && value.getTime() <= (arg as Date).getTime()
          );
        case '$in':
          return (arg as unknown[]).some((item) => same(value, item));
        case '$type':
          if (arg !== 'string') throw new Error(`fake: $type ${String(arg)}`);
          return typeof value === 'string';
        default:
          throw new Error(`fake: unsupported operator ${op}`);
      }
    });
  });
}

const fieldsOf = (projection: unknown): string[] | null =>
  typeof projection === 'string'
    ? projection.split(/\s+/).filter(Boolean)
    : null;

// What a lean read answers: `_id` and the selected fields only.
const projected = (doc: Doc, fields: string[] | null): Doc =>
  fields
    ? Object.fromEntries(
        Object.entries(doc).filter(
          ([key]) => key === '_id' || fields.includes(key),
        ),
      )
    : { ...doc };

// A Mongoose model over stored docs: find(filter, projection?) with select,
// sort, skip, limit, lean, maxTimeMS (recorded) and exec; countDocuments.
function collection(docs: readonly Doc[]) {
  const reads: Read[] = [];
  const find: jest.Mock = jest.fn((filter: Doc, projection?: string) => {
    const read: Read = { filter, fields: fieldsOf(projection), skip: 0 };
    reads.push(read);
    const query = {
      select: (fields: string) => {
        read.fields = fieldsOf(fields);
        return query;
      },
      sort: (sort: Doc) => {
        read.sort = sort;
        return query;
      },
      skip: (count: number) => {
        read.skip = count;
        return query;
      },
      limit: (count: number) => {
        read.limit = count;
        return query;
      },
      lean: () => {
        read.lean = true;
        return query;
      },
      maxTimeMS: (ms: number) => {
        read.bound = ms;
        return query;
      },
      exec: async () => {
        const rows = docs.filter((doc) => matches(doc, filter));
        if (read.sort?.createdAt === -1) {
          rows.sort(
            (x, y) =>
              (y.createdAt as Date).getTime() - (x.createdAt as Date).getTime(),
          );
        }
        const end =
          read.limit === undefined ? undefined : read.skip + read.limit;
        return rows
          .slice(read.skip, end)
          .map((doc) => projected(doc, read.fields));
      },
    };
    return query;
  });
  const countDocuments: jest.Mock = jest.fn((filter: Doc) => ({
    exec: async () => docs.filter((doc) => matches(doc, filter)).length,
  }));
  return { find, countDocuments, reads };
}

// A read the server stopped at its time limit: the driver rejects exec().
function failing(error: Error) {
  const query = {
    select: () => query,
    sort: () => query,
    skip: () => query,
    limit: () => query,
    lean: () => query,
    maxTimeMS: () => query,
    exec: () => Promise.reject(error),
  };
  return query;
}

function makeService(ledger: Doc[] = LEDGER, bonus: Doc[] = BONUS_ROWS) {
  const payouts = collection(ledger);
  const bonusRows = collection(bonus);
  const users = collection(USERS);
  const service = new ReferralsService(
    users as never,
    payouts as never,
    {} as never,
    undefined,
    undefined,
    undefined,
    undefined,
    bonusRows as never,
  );
  return { service, payouts, bonusRows, users };
}

const frames = async (
  service: ReferralsService,
  query: LedgerQuery,
  access: AdminGeoAccess = HQ_ACCESS,
) => (await service.referralPayoutsSummary(query, access, NOW)).summary;

// #4361: the one bonus-row read the ledger, the insights and the frames share,
// for the state and the currency of each bonus row.
const STATE_AND_CURRENCY =
  'referral_bonus_payout_key conversion_status referral_bonus_settled_at currency referral_bonus_reversal_open_at referral_bonus_reversal_final_at';

// #4361: the insights over the same stored rows. Their people figures come
// from a member aggregate that is not under test here, so it answers none.
function insightsService(bonus: Doc[] = BONUS_ROWS) {
  const made = makeService(LEDGER, bonus);
  Object.assign(made.users, { aggregate: jest.fn(async () => []) });
  return made;
}

// #4361: ledger rows without their currency, to compare everything else.
const withoutCurrency = (rows: Doc[]) =>
  rows.map((row) => {
    const rest = { ...row };
    delete rest.bonus_currency;
    return rest;
  });

describe('ReferralsService.referralPayoutsSummary (#4361)', () => {
  let warn: jest.SpyInstance;
  beforeAll(() => {
    // The damaged payout (P7) makes the state read warn, a count only.
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });
  afterAll(() => warn.mockRestore());

  it('answers one block: the Paid and Not paid counts of the whole ledger and the paid total in THB', async () => {
    const { service } = makeService();
    const answer = await service.referralPayoutsSummary({}, HQ_ACCESS, NOW);
    expect(answer).toEqual({
      summary: {
        counts: { paid: 5, not_paid: 4 },
        totals: { paid: { amount: 56.89, currency: 'THB' } },
        items: {},
        asOf: ASOF,
      },
    });
    expect(Object.keys(answer.summary.counts)).toEqual(['paid', 'not_paid']);
  });

  const SCENARIOS: Array<[string, AdminGeoAccess, LedgerQuery, Frames]> = [
    [
      'the whole ledger',
      HQ_ACCESS,
      {},
      { paid: 5, not_paid: 4, amount: 56.89 },
    ],
    ['a Thailand admin', TH_ONLY, {}, { paid: 5, not_paid: 4, amount: 56.89 }],
    [
      'a Thailand and Vietnam admin',
      TH_AND_VN,
      {},
      { paid: 5, not_paid: 4, amount: 56.89 },
    ],
    [
      'a region that includes Thailand',
      SEA_REGION,
      {},
      { paid: 5, not_paid: 4, amount: 56.89 },
    ],
    [
      'November: paid in it, or minted in it and not paid',
      HQ_ACCESS,
      NOVEMBER,
      { paid: 3, not_paid: 3, amount: 20.84 },
    ],
    [
      'October',
      HQ_ACCESS,
      { from: '2026-10-01', to: '2026-10-31' },
      { paid: 1, not_paid: 1, amount: 30.5 },
    ],
    [
      'from 5 November on',
      HQ_ACCESS,
      { from: '2026-11-05' },
      { paid: 2, not_paid: 3, amount: 7.05 },
    ],
    [
      'up to the end of 4 November',
      HQ_ACCESS,
      { to: '2026-11-04' },
      { paid: 3, not_paid: 1, amount: 49.84 },
    ],
    [
      'a period with nothing in it',
      HQ_ACCESS,
      { from: '2027-01-01', to: '2027-01-31' },
      { paid: 0, not_paid: 0, amount: 0 },
    ],
    [
      'an unreadable date, ignored as on the ledger',
      HQ_ACCESS,
      { from: 'November' },
      { paid: 5, not_paid: 4, amount: 56.89 },
    ],
    [
      'a member id, on either side of the payment',
      HQ_ACCESS,
      { search: A },
      { paid: 3, not_paid: 1, amount: 49.84 },
    ],
    [
      'a member id in November',
      HQ_ACCESS,
      { search: A, ...NOVEMBER },
      { paid: 2, not_paid: 1, amount: 19.34 },
    ],
    [
      'a conversion id',
      HQ_ACCESS,
      { search: '700003' },
      { paid: 0, not_paid: 1, amount: 0 },
    ],
  ];

  it.each(SCENARIOS)(
    "each count and the paid total follow the ledger's rows (%s)",
    async (_label, access, query, expected) => {
      const { service } = makeService();
      const summary = await frames(service, query, access);
      expect({
        ...summary.counts,
        amount: summary.totals.paid.amount,
      }).toEqual(expected);
      expect(summary.totals.paid.currency).toBe('THB');
      // The ledger itself, every row on one page.
      const listed = await service.listPayouts(
        { ...query, limit: '1000' },
        access,
      );
      const rows = listed.data as Array<{ state: string; bonus: number }>;
      const paid = rows.filter((row) => row.state === 'paid');
      expect(summary.counts.paid).toBe(paid.length);
      expect(summary.counts.not_paid).toBe(rows.length - paid.length);
      expect(summary.counts.paid + summary.counts.not_paid).toBe(
        listed.meta.total,
      );
      // Each paid bonus cut to whole satang, then added.
      const satang = paid.reduce(
        (sum, row) => sum + cutMoneyToMinor(row.bonus),
        0,
      );
      expect(summary.totals.paid.amount).toBe(satang / 100);
    },
  );

  it('ignores paging, and lists no row: no count read and no names', async () => {
    const { service, payouts, users } = makeService();
    const query = { page: '3', limit: '1' };
    const summary = await frames(service, query);
    expect(summary.counts).toEqual({ paid: 5, not_paid: 4 });
    expect(payouts.reads[0].limit).toBeUndefined();
    expect(payouts.countDocuments).not.toHaveBeenCalled();
    expect(users.find).not.toHaveBeenCalled();
  });

  it('a search that is neither an order number nor an id counts nothing and reads nothing, like the ledger', async () => {
    const { service, payouts, bonusRows } = makeService();
    const summary = await frames(service, { search: 'charlie' });
    expect(summary.counts).toEqual({ paid: 0, not_paid: 0 });
    expect(summary.totals.paid).toEqual({ amount: 0, currency: 'THB' });
    await expect(
      service.listPayouts({ search: 'charlie' }, HQ_ACCESS),
    ).resolves.toMatchObject({ meta: { total: 0 } });
    expect(payouts.find).not.toHaveBeenCalled();
    expect(bonusRows.find).not.toHaveBeenCalled();
  });

  it('reads the payouts with the very filter the ledger counts them with', async () => {
    const query = { search: `  ${A}  `, ...NOVEMBER };
    const ledger = makeService();
    await ledger.service.listPayouts(query, HQ_ACCESS);
    const counted = makeService();
    await counted.service.referralPayoutsSummary(query, HQ_ACCESS, NOW);
    const listed = ledger.payouts.countDocuments.mock.calls.map(([f]) => f);
    const read = counted.payouts.find.mock.calls.map(([f]) => f);
    expect(read).toHaveLength(1);
    expect(read).toEqual(listed);
  });

  it('reads the payouts once, then their bonus rows once for the states and the currency together, each bounded at 5 s and lean, with the fields each needs', async () => {
    const { service, payouts, bonusRows, users } = makeService();
    await service.referralPayoutsSummary(NOVEMBER, HQ_ACCESS, NOW);
    const window = {
      $gte: at('2026-11-01T00:00:00.000Z'),
      $lte: at('2026-11-30T23:59:59.999Z'),
    };
    expect(payouts.find.mock.calls).toEqual([
      [
        {
          $and: [
            {
              $or: [{ paid_at: window }, { paid_at: null, createdAt: window }],
            },
          ],
        },
        'idempotency_key bonus_amount voided_at createdAt',
      ],
    ]);
    expect(payouts.reads[0].bound).toBe(5_000);
    // A hydrated document loses `bonus_amount` in the state spread, which
    // would make the paid total 0.00.
    expect(payouts.reads[0].lean).toBe(true);
    expect(payouts.countDocuments).not.toHaveBeenCalled();
    expect(bonusRows.find.mock.calls).toEqual([
      [
        {
          referral_bonus_payout_key: {
            $in: [1, 2, 3, 4, 7, 9].map(keyOf),
            $type: 'string',
          },
        },
        // #4361: the currency comes with the state, in this one read.
        STATE_AND_CURRENCY,
      ],
    ]);
    for (const read of [...payouts.reads, ...bonusRows.reads]) {
      expect(read.bound).toBe(5_000);
      expect(read.lean).toBe(true);
      expect(read.limit).toBeUndefined();
      expect(read.skip).toBe(0);
      expect(read.sort).toBeUndefined();
    }
    expect(users.find).not.toHaveBeenCalled();
  });

  it('adds each paid bonus cut to whole satang, and a paid bonus with no amount adds nothing', async () => {
    const unvalued = { ...LEDGER[4] };
    delete unvalued.bonus_amount;
    const { service } = makeService([LEDGER[0], LEDGER[1], unvalued]);
    const summary = await frames(service, {});
    expect(summary.counts).toEqual({ paid: 3, not_paid: 0 });
    // 12.345 and 7.005 are cut to 12.34 and 7.00 before they are added. A
    // float sum cut once would answer 19.35.
    expect(summary.totals.paid).toEqual({ amount: 19.34, currency: 'THB' });
  });

  it.each([
    ['an admin who cannot see Thailand', VN_ONLY],
    ['an admin with no countries assigned', EMPTY_ASSIGNMENT],
    ['a region without Thailand', REGION_WITHOUT_TH],
  ])('refuses %s like the ledger, before any read', async (_label, access) => {
    const { service, payouts, bonusRows } = makeService();
    const refused = new ForbiddenException(ADMIN_V2_OUT_OF_SCOPE_MESSAGE);
    await expect(
      service.referralPayoutsSummary({}, access, NOW),
    ).rejects.toThrow(refused);
    await expect(service.listPayouts({}, access)).rejects.toThrow(refused);
    expect(payouts.find).not.toHaveBeenCalled();
    expect(bonusRows.find).not.toHaveBeenCalled();
  });

  it.each(['the payouts', 'their bonus rows'])(
    'a read that times out (%s) fails the summary instead of answering zeros',
    async (which) => {
      const { service, payouts, bonusRows } = makeService();
      const timedOut = Object.assign(
        new Error('operation exceeded time limit'),
        { code: 50, codeName: 'MaxTimeMSExpired' },
      );
      const model = which === 'the payouts' ? payouts : bonusRows;
      model.find.mockImplementationOnce(() => failing(timedOut));
      await expect(
        service.referralPayoutsSummary({}, HQ_ACCESS, NOW),
      ).rejects.toBe(timedOut);
    },
  );

  it('refuses to answer without the Conversion model, rather than reading every payout as paid or waiting', async () => {
    const { payouts, users } = makeService();
    const service = new ReferralsService(
      users as never,
      payouts as never,
      {} as never,
    );
    await expect(
      service.referralPayoutsSummary({}, HQ_ACCESS, NOW),
    ).rejects.toThrow(/Conversion model/);
  });

  it('keeps a bonus credited in USD out of the THB total and reports it under USD, never converted', async () => {
    const { service } = makeService(LEDGER, creditedIn(9, 'USD'));
    const answer = await service.referralPayoutsSummary({}, HQ_ACCESS, NOW);
    expect(answer).toEqual({
      summary: {
        counts: { paid: 5, not_paid: 4 },
        totals: { paid: { amount: 55.39, currency: 'THB' } },
        items: {
          USD: {
            counts: { paid: 1 },
            totals: { paid: { amount: 1.5, currency: 'USD' } },
          },
        },
        asOf: ASOF,
      },
    });
    // #4361: the ledger row names P9's currency, from its bonus row.
    const listed = await service.listPayouts({ search: '700009' }, HQ_ACCESS);
    expect(listed.data).toEqual([
      expect.objectContaining({
        state: 'paid',
        bonus: 1.5,
        bonus_currency: 'USD',
      }),
    ]);
  });

  it('a mixed set: each currency totals apart, A to Z, each bonus cut to the cent before it is added', async () => {
    // P1 in lower-case usd, P2 in USD, P9 in EUR; P5 and P8 stay THB.
    const rows = creditedIn(
      9,
      'EUR',
      creditedIn(2, 'USD', creditedIn(1, 'usd')),
    );
    const summary = await frames(makeService(LEDGER, rows).service, {});
    expect(summary.counts).toEqual({ paid: 5, not_paid: 4 });
    expect(summary.totals.paid).toEqual({ amount: 36.05, currency: 'THB' });
    // 12.345 and 7.005 are cut to 12.34 and 7.00 before they are added; a
    // float sum would answer 19.35.
    expect(summary.items).toEqual({
      EUR: {
        counts: { paid: 1 },
        totals: { paid: { amount: 1.5, currency: 'EUR' } },
      },
      USD: {
        counts: { paid: 2 },
        totals: { paid: { amount: 19.34, currency: 'USD' } },
      },
    });
    expect(Object.keys(summary.items)).toEqual(['EUR', 'USD']);
  });

  it('counts a paid bonus with no bonus row apart: in no total, never as THB', async () => {
    // P5, paid at mint before the cut-over, has lost its bonus row.
    const { service } = makeService(LEDGER, withoutBonusRow(5));
    const summary = await frames(service, {});
    expect(summary.counts).toEqual({
      paid: 5,
      not_paid: 4,
      paid_currency_unknown: 1,
    });
    expect(summary.totals.paid).toEqual({ amount: 26.39, currency: 'THB' });
    expect(summary.items).toEqual({});
    const listed = await service.listPayouts({ search: '700005' }, HQ_ACCESS);
    expect(listed.data).toEqual([
      expect.objectContaining({
        state: 'paid',
        bonus: 30.5,
        bonus_currency: null,
      }),
    ]);
  });

  it.each<[string, Doc[], LedgerQuery, Doc]>([
    [
      'only a USD bonus',
      creditedIn(9, 'USD'),
      { search: '700009' },
      {
        counts: { paid: 1, not_paid: 0 },
        items: {
          USD: {
            counts: { paid: 1 },
            totals: { paid: { amount: 1.5, currency: 'USD' } },
          },
        },
      },
    ],
    [
      'only a payout with no bonus row',
      withoutBonusRow(5),
      { from: '2026-10-01', to: '2026-10-31' },
      {
        counts: { paid: 1, not_paid: 1, paid_currency_unknown: 1 },
        items: {},
      },
    ],
  ])(
    'a period with no THB bonus paid (%s) answers a THB total of 0.00',
    async (_label, bonus, query, expected) => {
      const summary = await frames(makeService(LEDGER, bonus).service, query);
      expect(summary.counts).toEqual(expected.counts);
      expect(summary.totals.paid).toEqual({ amount: 0, currency: 'THB' });
      expect(summary.items).toEqual(expected.items);
    },
  );

  it.each<[string, unknown]>([
    ['a number', 764],
    ['four letters', 'BAHT'],
    // The payout writer refuses ' USD' (legacy-purchase-writer.ts), so it
    // never wrote one: unknown, never USD or THB.
    ['a padded code', ' USD'],
  ])(
    'counts a paid bonus whose currency cannot be read (%s) apart, never as THB',
    async (_label, currency) => {
      const { service } = makeService(LEDGER, creditedIn(8, currency));
      const summary = await frames(service, {});
      expect(summary.counts).toEqual({
        paid: 5,
        not_paid: 4,
        paid_currency_unknown: 1,
      });
      expect(summary.totals.paid).toEqual({ amount: 51.34, currency: 'THB' });
      expect(summary.items).toEqual({});
    },
  );

  it('counts every paid bonus whose currency cannot be read, not only the first', async () => {
    // P5 has lost its bonus row and P8's code is four letters: two unknown.
    const { service } = makeService(
      LEDGER,
      withoutBonusRow(5, creditedIn(8, 'BAHT')),
    );
    const summary = await frames(service, {});
    expect(summary.counts).toEqual({
      paid: 5,
      not_paid: 4,
      paid_currency_unknown: 2,
    });
    expect(summary.totals.paid).toEqual({ amount: 20.84, currency: 'THB' });
    expect(summary.items).toEqual({});
  });

  it.each<[string, unknown]>([
    ['an empty code', ''],
    ['a null code', null],
    ['no code', undefined],
  ])(
    'reads an empty or missing code on a bonus row (%s) as THB, as the payout writer does',
    async (_label, currency) => {
      const { service } = makeService(LEDGER, creditedIn(8, currency));
      const summary = await frames(service, {});
      expect(Object.keys(summary.counts)).toEqual(['paid', 'not_paid']);
      expect(summary.counts).toEqual({ paid: 5, not_paid: 4 });
      expect(summary.totals.paid).toEqual({ amount: 56.89, currency: 'THB' });
      expect(summary.items).toEqual({});
    },
  );

  it('each ledger row names the currency its bonus row was credited in, null when it cannot be read, the rest as before', async () => {
    const page = { limit: '1000' };
    const allThb = (await makeService().service.listPayouts(page, HQ_ACCESS))
      .data as Doc[];
    // Newest first: P8, P9, P7, P4, P3, P2, P1, P6, P5. P7 and P6 have no
    // bonus row, so their currency cannot be read.
    expect(allThb.map((row) => row.bonus_currency)).toEqual([
      'THB',
      'THB',
      null,
      'THB',
      'THB',
      'THB',
      'THB',
      null,
      'THB',
    ]);
    expect(allThb[1]).toEqual({
      _id: String(oid('b9')),
      state: 'paid',
      paid_at: at('2026-11-09T00:00:00.000Z'),
      conversion_id: 700009,
      inviter: { _id: String(oid('a3')), username: 'member_a3' },
      friend: { _id: String(oid('f8')), username: 'member_f8' },
      bonus: 1.5,
      bonus_currency: 'THB',
    });
    // P9 credited in USD and P5 without its bonus row: only their currency
    // changes.
    const mixed = (
      await makeService(
        LEDGER,
        withoutBonusRow(5, creditedIn(9, 'USD')),
      ).service.listPayouts(page, HQ_ACCESS)
    ).data as Doc[];
    expect(mixed.map((row) => row.bonus_currency)).toEqual([
      'THB',
      'USD',
      null,
      'THB',
      'THB',
      'THB',
      'THB',
      null,
      null,
    ]);
    expect(withoutCurrency(mixed)).toEqual(withoutCurrency(allThb));
  });

  it('the ledger reads one page, then the bonus rows of that page once for the states and the currency, with every option recorded', async () => {
    const { service, payouts, bonusRows } = makeService();
    await service.listPayouts({ page: '2', limit: '4' }, HQ_ACCESS);
    expect(payouts.reads).toEqual([
      {
        filter: {},
        fields: [
          'referrer_id',
          'referee_id',
          'source_conversion_id',
          'bonus_amount',
          'idempotency_key',
          'voided_at',
          'createdAt',
        ],
        sort: { createdAt: -1 },
        skip: 4,
        limit: 4,
        lean: true,
      },
    ]);
    expect(payouts.countDocuments).toHaveBeenCalledTimes(1);
    // Page 2, newest first: P3, P2, P1 and P6. Lean, and as before #4361 no
    // cap, page, sort or time bound of its own.
    expect(bonusRows.reads).toEqual([
      {
        filter: {
          referral_bonus_payout_key: {
            $in: [3, 2, 1, 6].map(keyOf),
            $type: 'string',
          },
        },
        fields: STATE_AND_CURRENCY.split(' '),
        skip: 0,
        lean: true,
      },
    ]);
  });

  it('the insights answer an all-THB window as before: Bonus paid in THB, and no other key', async () => {
    const insights = await insightsService().service.getInsights(
      { range: 'all' },
      HQ_ACCESS,
    );
    expect(insights).toEqual({
      range: 'all',
      currency: 'THB',
      inviters: 0,
      friends_joined: 0,
      friends_shopped: 0,
      join_to_shop_percent: null,
      bonus_paid: 56.89,
    });
    expect(Object.keys(insights)).toEqual([
      'range',
      'currency',
      'inviters',
      'friends_joined',
      'friends_shopped',
      'join_to_shop_percent',
      'bonus_paid',
    ]);
  });

  it.each<[string, Doc[], string, Doc]>([
    [
      'a bonus credited in USD',
      creditedIn(9, 'USD'),
      'all',
      {
        bonus_paid: 55.39,
        bonus_paid_other_currencies: [
          { currency: 'USD', count: 1, amount: 1.5 },
        ],
      },
    ],
    [
      'a mixed set, each bonus cut to the cent before it is added',
      creditedIn(9, 'EUR', creditedIn(2, 'USD', creditedIn(1, 'usd'))),
      'all',
      {
        bonus_paid: 36.05,
        bonus_paid_other_currencies: [
          { currency: 'EUR', count: 1, amount: 1.5 },
          { currency: 'USD', count: 2, amount: 19.34 },
        ],
      },
    ],
    [
      'a paid bonus with no bonus row',
      withoutBonusRow(5),
      'all',
      { bonus_paid: 26.39, bonus_paid_currency_unknown: 1 },
    ],
    [
      'four letters',
      creditedIn(8, 'BAHT'),
      'all',
      { bonus_paid: 51.34, bonus_paid_currency_unknown: 1 },
    ],
    [
      'a padded code',
      creditedIn(8, ' USD'),
      'all',
      { bonus_paid: 51.34, bonus_paid_currency_unknown: 1 },
    ],
    [
      'an empty code, read as THB as the payout writer does',
      creditedIn(8, ''),
      'all',
      { bonus_paid: 56.89 },
    ],
    [
      'a window whose only paid bonus is in USD',
      creditedIn(9, 'USD'),
      'custom:2026-11-09:2026-11-09',
      {
        bonus_paid: 0,
        bonus_paid_other_currencies: [
          { currency: 'USD', count: 1, amount: 1.5 },
        ],
      },
    ],
    [
      'a window whose only paid bonus has no bonus row',
      withoutBonusRow(5),
      'custom:2026-10-01:2026-10-31',
      { bonus_paid: 0, bonus_paid_currency_unknown: 1 },
    ],
    [
      'two paid bonuses whose currency cannot be read',
      withoutBonusRow(5, creditedIn(8, 'BAHT')),
      'all',
      { bonus_paid: 20.84, bonus_paid_currency_unknown: 2 },
    ],
  ])(
    'the insights keep Bonus paid to THB (%s): other currencies apart, unknown counted',
    async (_label, bonus, range, money) => {
      const { service } = insightsService(bonus);
      expect(await service.getInsights({ range }, HQ_ACCESS)).toEqual({
        range,
        currency: 'THB',
        inviters: 0,
        friends_joined: 0,
        friends_shopped: 0,
        join_to_shop_percent: null,
        ...money,
      });
    },
  );

  it('the insights read the window once, then its bonus rows once for the states and the currency, with every option recorded', async () => {
    const { service, payouts, bonusRows } = insightsService();
    await service.getInsights({ range: 'all' }, HQ_ACCESS);
    // All time, read whole: lean, and as before #4361 no cap, page, sort or
    // time bound (Limits).
    expect(payouts.reads).toEqual([
      {
        filter: {},
        fields: [
          'idempotency_key',
          'bonus_amount',
          'voided_at',
          'createdAt',
          'paid_at',
        ],
        skip: 0,
        lean: true,
      },
    ]);
    expect(bonusRows.reads).toEqual([
      {
        filter: {
          referral_bonus_payout_key: {
            $in: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(keyOf),
            $type: 'string',
          },
        },
        fields: STATE_AND_CURRENCY.split(' '),
        skip: 0,
        lean: true,
      },
    ]);
  });
});

/**
 * 18B (#4812) slice 3b (founder, R119): a paid bonus taken back stays paid, in
 * the ledger, the summary frames and the insights, and its row says so. The
 * bonus-row read projects the clawback's markers; the fake reads only the
 * projected fields, so a dropped projection reads as plain paid.
 */
describe('ReferralsService > a taken-back bonus stays paid and gross (18B slice 3b, #4812)', () => {
  const TAKEN_BACK_ROWS: Doc[] = BONUS_ROWS.map((row) =>
    row.referral_bonus_payout_key === keyOf(1)
      ? {
          ...row,
          referral_bonus_reversal_open_at: at('2026-11-20T00:00:00.000Z'),
        }
      : row.referral_bonus_payout_key === keyOf(2)
        ? {
            ...row,
            referral_bonus_reversal_open_at: at('2026-11-20T00:00:00.000Z'),
            referral_bonus_reversal_final_at: at('2026-11-20T00:00:00.000Z'),
          }
        : row,
  );

  it('ledger > each taken-back row stays paid and carries open or final', async () => {
    const { service } = makeService(LEDGER, TAKEN_BACK_ROWS);
    const listed = await service.listPayouts({ limit: '1000' }, HQ_ACCESS);
    const marked = (listed.data as Doc[]).filter((row) => row.taken_back);
    expect(marked.map((row) => [row.state, row.taken_back]).sort()).toEqual([
      ['paid', 'final'],
      ['paid', 'open'],
    ]);
  });

  it('summary frames > the paid count and the paid amount are the same as without a take-back', async () => {
    const plain = await frames(makeService().service, {}, HQ_ACCESS);
    const taken = await frames(
      makeService(LEDGER, TAKEN_BACK_ROWS).service,
      {},
      HQ_ACCESS,
    );
    expect(taken.counts).toEqual(plain.counts);
    expect(taken.totals).toEqual(plain.totals);
  });

  it('insights > Bonus paid stays gross, and says how many of them were taken back', async () => {
    const insights = await insightsService(TAKEN_BACK_ROWS).service.getInsights(
      { range: 'all' },
      HQ_ACCESS,
    );
    expect(insights).toMatchObject({
      bonus_paid: 56.89,
      bonus_paid_taken_back: 2,
    });
  });

  // #4361 (R107): Bonus paid is THB only, and each other currency is listed
  // apart. The taken-back count follows the same split.
  it('insights > a bonus taken back in another currency is counted under that currency, never under the THB Bonus paid', async () => {
    const insights = (await insightsService(
      creditedIn(2, 'USD', TAKEN_BACK_ROWS),
    ).service.getInsights({ range: 'all' }, HQ_ACCESS)) as unknown as Doc;
    expect(insights.bonus_paid_taken_back).toBe(1);
    expect(insights.bonus_paid_other_currencies).toEqual([
      expect.objectContaining({
        currency: 'USD',
        count: 1,
        taken_back_count: 1,
      }),
    ]);
  });

  it('insights > with no THB bonus taken back the THB count is not sent, and one whose currency cannot be read joins no count', async () => {
    const insights = (await insightsService(
      creditedIn(1, 'BAHT', creditedIn(2, 'USD', TAKEN_BACK_ROWS)),
    ).service.getInsights({ range: 'all' }, HQ_ACCESS)) as unknown as Doc;
    expect(insights).not.toHaveProperty('bonus_paid_taken_back');
    expect(insights.bonus_paid_other_currencies).toEqual([
      expect.objectContaining({
        currency: 'USD',
        count: 1,
        taken_back_count: 1,
      }),
    ]);
  });

  it('insights > an other-currency line with nothing taken back is as before', async () => {
    const insights = (await insightsService(
      creditedIn(9, 'USD', TAKEN_BACK_ROWS),
    ).service.getInsights({ range: 'all' }, HQ_ACCESS)) as unknown as Doc;
    expect(insights.bonus_paid_taken_back).toBe(2);
    expect(insights.bonus_paid_other_currencies).toEqual([
      { currency: 'USD', count: 1, amount: expect.any(Number) },
    ]);
  });
});

/*
 * #4195 BE-30b (page 13): the ledger's `state` filter, the split the Paid and
 * "Waiting or voided" frames count (`ADMIN_V2_REFERRAL_PAYOUT_STATES`). A
 * row's state is read from its bonus row, another collection, so the ledger
 * narrows in memory: it reads every payout the search and period match, keeps
 * the asked state, then cuts the page. Over the stored ledger above, newest
 * first: P8 paid, P9 paid, P7 waiting (damaged), P4 voided, P3 waiting,
 * P2 paid, P1 paid, P6 voided, P5 paid.
 */
describe('ReferralsService.listPayouts by state (#4195 BE-30b)', () => {
  type StateQuery = LedgerQuery & { state?: string };
  const list = (
    service: ReferralsService,
    query: StateQuery,
    access: AdminGeoAccess = HQ_ACCESS,
  ) => service.listPayouts(query, access);
  const idsOf = (answer: { data: unknown[] }) =>
    (answer.data as Doc[]).map((row) => row._id);
  const ids = (...tails: number[]) => tails.map((n) => String(oid(`b${n}`)));

  let warn: jest.SpyInstance;
  beforeAll(() => {
    // The damaged payout (P7) makes the state read warn, a count only.
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });
  afterAll(() => warn.mockRestore());

  it('paid keeps only the paid rows, newest first, and counts only them', async () => {
    const { service } = makeService();
    const listed = await list(service, { state: 'paid' });
    expect(idsOf(listed)).toEqual(ids(8, 9, 2, 1, 5));
    expect((listed.data as Doc[]).map((row) => row.state)).toEqual(
      Array(5).fill('paid'),
    );
    expect(listed.meta).toEqual({
      total: 5,
      page: 1,
      limit: 20,
      totalPages: 1,
    });
  });

  it('not_paid keeps the waiting and the voided rows, the damaged one included, and counts only them', async () => {
    const { service } = makeService();
    const listed = await list(service, { state: 'not_paid' });
    expect(idsOf(listed)).toEqual(ids(7, 4, 3, 6));
    expect((listed.data as Doc[]).map((row) => row.state)).toEqual([
      'pending',
      'voided',
      'pending',
      'voided',
    ]);
    expect(listed.meta.total).toBe(4);
  });

  it('narrows before the page is cut: page 2 of the paid rows, two a page', async () => {
    const { service } = makeService();
    const listed = await list(service, {
      state: 'paid',
      page: '2',
      limit: '2',
    });
    // Unnarrowed, page 2 of two would be P7 and P4, neither of them paid.
    expect(idsOf(listed)).toEqual(ids(2, 1));
    expect(listed.meta).toEqual({
      total: 5,
      page: 2,
      limit: 2,
      totalPages: 3,
    });
  });

  it('a page past the end of the narrowed rows is empty and still counts them', async () => {
    const { service } = makeService();
    const listed = await list(service, {
      state: 'not_paid',
      page: '3',
      limit: '2',
    });
    expect(listed.data).toEqual([]);
    expect(listed.meta).toEqual({
      total: 4,
      page: 3,
      limit: 2,
      totalPages: 2,
    });
  });

  it('only narrows: each kept row is the unfiltered row, unchanged, names and currency included', async () => {
    const { service } = makeService();
    const all = (await list(service, { limit: '1000' })).data as Doc[];
    const paid = (await list(service, { state: 'paid', limit: '1000' }))
      .data as Doc[];
    const notPaid = (await list(service, { state: 'not_paid', limit: '1000' }))
      .data as Doc[];
    expect(paid).toEqual(all.filter((row) => row.state === 'paid'));
    expect(notPaid).toEqual(all.filter((row) => row.state !== 'paid'));
    expect(paid[0]).toEqual(
      expect.objectContaining({
        inviter: { _id: hex('a2'), username: 'member_a2' },
        friend: { _id: hex('f7'), username: 'member_f7' },
        bonus_currency: 'THB',
      }),
    );
  });

  const FRAME_QUERIES: Array<[string, AdminGeoAccess, LedgerQuery]> = [
    ['the whole ledger', HQ_ACCESS, {}],
    ['a Thailand admin', TH_ONLY, {}],
    ['a region that includes Thailand', SEA_REGION, {}],
    ['November', HQ_ACCESS, NOVEMBER],
    ['from 5 November on', HQ_ACCESS, { from: '2026-11-05' }],
    ['a period with nothing in it', HQ_ACCESS, { from: '2027-01-01' }],
    ['a member id, on either side of the payment', HQ_ACCESS, { search: A }],
    ['a member id in November', HQ_ACCESS, { search: A, ...NOVEMBER }],
    ['a conversion id', HQ_ACCESS, { search: '700003' }],
  ];

  it.each(FRAME_QUERIES)(
    'each state lists exactly the rows its frame counts (%s)',
    async (_label, access, query) => {
      const { service } = makeService();
      const summary = await frames(service, query, access);
      const paid = await list(
        service,
        { ...query, state: 'paid', limit: '1000' },
        access,
      );
      const notPaid = await list(
        service,
        { ...query, state: 'not_paid', limit: '1000' },
        access,
      );
      expect(paid.meta.total).toBe(summary.counts.paid);
      expect(paid.data).toHaveLength(summary.counts.paid);
      expect(notPaid.meta.total).toBe(summary.counts.not_paid);
      expect(notPaid.data).toHaveLength(summary.counts.not_paid);
      const all = await list(service, { ...query, limit: '1000' }, access);
      expect(new Set([...idsOf(paid), ...idsOf(notPaid)])).toEqual(
        new Set(idsOf(all)),
      );
    },
  );

  it('reads every matching payout once, newest first, then their bonus rows once, both lean and bounded at 5 s, and names only the page', async () => {
    const { service, payouts, bonusRows, users } = makeService();
    await list(service, { search: A, state: 'paid', page: '2', limit: '1' });
    expect(payouts.reads).toEqual([
      {
        filter: {
          $or: [{ referrer_id: oid('a1') }, { referee_id: oid('a1') }],
        },
        fields: [
          'referrer_id',
          'referee_id',
          'source_conversion_id',
          'bonus_amount',
          'idempotency_key',
          'voided_at',
          'createdAt',
        ],
        sort: { createdAt: -1 },
        skip: 0,
        lean: true,
        bound: 5_000,
      },
    ]);
    // The rows are counted in memory, after the state is read.
    expect(payouts.countDocuments).not.toHaveBeenCalled();
    // Member A's payouts, newest first: P7 (A was invited), P2, P1 and P5.
    expect(bonusRows.reads).toEqual([
      {
        filter: {
          referral_bonus_payout_key: {
            $in: [7, 2, 1, 5].map(keyOf),
            $type: 'string',
          },
        },
        fields: STATE_AND_CURRENCY.split(' '),
        skip: 0,
        lean: true,
        bound: 5_000,
      },
    ]);
    // Page 2 of A's paid rows (P2, P1, P5), one a page: P1 only.
    const named = users.find.mock.calls[0]?.[0] as {
      _id: { $in: string[] };
    };
    expect([...named._id.$in].sort()).toEqual([hex('a1'), hex('f1')].sort());
  });

  it('with no state reads one page and counts in Mongo, as before', async () => {
    const { service, payouts } = makeService();
    await list(service, { page: '2', limit: '4' });
    expect(payouts.reads[0]).toEqual(
      expect.objectContaining({ skip: 4, limit: 4 }),
    );
    expect(payouts.reads[0].bound).toBeUndefined();
    expect(payouts.countDocuments).toHaveBeenCalledTimes(1);
  });

  it('a search that is neither an order number nor an id lists nothing in either state and reads nothing', async () => {
    const { service, payouts, bonusRows } = makeService();
    for (const state of ['paid', 'not_paid']) {
      await expect(
        list(service, { search: 'charlie', state }),
      ).resolves.toEqual({
        data: [],
        meta: { total: 0, page: 1, limit: 20, totalPages: 1 },
      });
    }
    expect(payouts.find).not.toHaveBeenCalled();
    expect(bonusRows.find).not.toHaveBeenCalled();
  });

  it.each([
    ['an admin who cannot see Thailand', VN_ONLY],
    ['an admin with no countries assigned', EMPTY_ASSIGNMENT],
    ['a region without Thailand', REGION_WITHOUT_TH],
  ])('refuses %s with a state, before any read', async (_label, access) => {
    const { service, payouts, bonusRows } = makeService();
    await expect(list(service, { state: 'paid' }, access)).rejects.toThrow(
      new ForbiddenException(ADMIN_V2_OUT_OF_SCOPE_MESSAGE),
    );
    expect(payouts.find).not.toHaveBeenCalled();
    expect(bonusRows.find).not.toHaveBeenCalled();
  });

  it.each(['pending', 'voided', 'PAID', ''])(
    'an internal caller asking for state %p is refused before any read, never read as every row',
    async (state) => {
      const { service, payouts, bonusRows } = makeService();
      await expect(list(service, { state })).rejects.toThrow(/state filter/);
      expect(payouts.find).not.toHaveBeenCalled();
      expect(bonusRows.find).not.toHaveBeenCalled();
    },
  );

  it.each(['the payouts', 'their bonus rows'])(
    'a read that times out (%s) fails the list instead of answering an empty page',
    async (which) => {
      const { service, payouts, bonusRows } = makeService();
      const timedOut = Object.assign(
        new Error('operation exceeded time limit'),
        { code: 50, codeName: 'MaxTimeMSExpired' },
      );
      const model = which === 'the payouts' ? payouts : bonusRows;
      model.find.mockImplementationOnce(() => failing(timedOut));
      await expect(list(service, { state: 'paid' })).rejects.toBe(timedOut);
    },
  );

  it('the summary ignores the state: both frames keep their counts whatever the list filters', async () => {
    const { service } = makeService();
    const plain = await frames(service, {});
    for (const state of ['paid', 'not_paid']) {
      const query: StateQuery = { state };
      expect(await frames(service, query)).toEqual(plain);
    }
  });
});
