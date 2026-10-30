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
  // Paid at mint before the cut-over: no bonus row and no paid stamp.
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
  // Paid in November; its bonus row was credited in USD (decision 3).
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
  bonusRow(8, 'approved', {
    referral_bonus_settled_at: at('2026-12-01T02:00:00.000Z'),
  }),
  bonusRow(9, 'approved', {
    referral_bonus_settled_at: at('2026-11-09T00:00:00.000Z'),
    currency: 'USD',
  }),
  // A purchase, not a bonus: it carries no payout key.
  { _id: oid('c0'), conversion_status: 'approved', currency: 'THB' },
];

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

  it('reads the payouts once and their bonus rows once, each bounded at 5 s, with the fields the states and the total need', async () => {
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
        'referral_bonus_payout_key conversion_status referral_bonus_settled_at',
      ],
    ]);
    expect(bonusRows.reads[0].bound).toBe(5_000);
    expect(bonusRows.reads[0].lean).toBe(true);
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

  it('adds a bonus credited in another currency as the ledger shows it, under THB (decision 3)', async () => {
    const { service } = makeService();
    const query = { search: '700009' };
    const summary = await frames(service, query);
    const listed = await service.listPayouts(query, HQ_ACCESS);
    // The payout row stores no currency and the ledger prints every bonus
    // under THB; only the bonus row of P9 says USD.
    expect(listed.data).toEqual([
      expect.objectContaining({ state: 'paid', bonus: 1.5 }),
    ]);
    expect(summary.counts).toEqual({ paid: 1, not_paid: 0 });
    expect(summary.totals.paid).toEqual({ amount: 1.5, currency: 'THB' });
  });
});
