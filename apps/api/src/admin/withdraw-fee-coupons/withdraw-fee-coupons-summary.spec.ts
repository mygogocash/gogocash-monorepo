import { ForbiddenException, Logger } from '@nestjs/common';
import { ADMIN_V2_OUT_OF_SCOPE_MESSAGE } from '@gogocash/contracts';
import { Types } from 'mongoose';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { MongoWithdrawFeeCouponsAdapter } from './withdraw-fee-coupons.mongo.adapter';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import {
  WithdrawFeeCouponsService,
  feeCouponListStatus,
} from './withdraw-fee-coupons.service';

/*
 * #4361 (BE-02, page 49): the frames above the withdraw fee coupon list.
 * The fake collections evaluate the very filters the service sends (and
 * throw on any other operator), keep only the selected fields as a lean
 * read does, and record every query option, so each test runs the list's
 * own filter over stored coupons, their uses and those uses' withdrawals.
 */

type Doc = Record<string, unknown>;
type Read = {
  filter: Doc;
  fields: string[] | null;
  lean?: boolean;
  bound?: number;
  sort?: Record<string, number>;
  skip?: number;
  limit?: number;
  options?: Doc;
};
type Frames = {
  live: number;
  ended: number;
  used_this_month: number;
  waived: number;
};

const NOW = new Date('2026-11-15T05:00:00.000Z');
const ASOF = '2026-11-15T05:00:00.000Z';
const at = (iso: string) => new Date(iso);
// 24 hex digits: a kind (c0 coupon, d0 use, e0 withdrawal, a0 member), then n.
const id = (kind: string, n: number) =>
  new Types.ObjectId(`${kind}${String(n).padStart(22, '0')}`);
const K = (n: number) => String(id('c0', n));
const W = (n: number) => String(id('e0', n));
const item = (used: number, waived: number) => ({
  counts: { used_this_month: used },
  totals: { waived: { amount: waived, currency: 'THB' } },
});

const coupon = (n: number, fields: Doc): Doc => ({
  _id: id('c0', n),
  discount_mode: 'waive',
  discount_value: 0,
  currency: 'THB',
  start_at: at('2026-10-01T00:00:00.000Z'),
  end_at: at('2026-12-31T16:59:59.000Z'),
  disabled: false,
  quantity_used: 0,
  unlimited_quantity: true,
  usage_per_user: 12,
  applies_to: ['bank_transfer'],
  createdAt: at(`2026-09-${String(n).padStart(2, '0')}T00:00:00.000Z`),
  ...fields,
});

/*
 * The coupon list as stored. Each comment is the word the admin list shows
 * for the row at NOW, 15 Nov 2026 12:00 in Bangkok.
 */
const COUPONS: Doc[] = [
  // K1 Active.
  coupon(1, {
    code: 'TEAM12',
    name: 'Team 12 free withdrawals',
    quantity_used: 5,
  }),
  // K2 Active: 3 of 100 used.
  coupon(2, {
    code: 'THIRD',
    name: 'A third off',
    discount_mode: 'percent',
    discount_value: 33.32,
    unlimited_quantity: false,
    quantity: 100,
    quantity_used: 3,
  }),
  // K3 Expired: its window closed at the end of 31 Oct in Bangkok.
  coupon(3, {
    code: 'OCTFREE',
    name: 'October free',
    end_at: at('2026-10-31T16:59:59.000Z'),
    quantity_used: 2,
  }),
  // K4 Scheduled: it opens on 1 Dec in Bangkok.
  coupon(4, {
    code: 'DECFREE',
    name: 'December free',
    start_at: at('2026-11-30T17:00:00.000Z'),
  }),
  // K5 Disabled, though its window has also closed: Disabled comes first.
  coupon(5, {
    code: 'OLDTEAM',
    name: 'Old team code',
    disabled: true,
    start_at: at('2026-09-01T00:00:00.000Z'),
    end_at: at('2026-09-30T16:59:59.000Z'),
    quantity_used: 1,
  }),
  // K6 Exhausted: 2 of 2 used.
  coupon(6, {
    code: 'TWOONLY',
    name: 'Two free withdrawals',
    unlimited_quantity: false,
    quantity: 2,
    quantity_used: 2,
  }),
  // K7 Active, a USD coupon.
  coupon(7, {
    code: 'USDHALF',
    name: 'Half a dollar off',
    discount_mode: 'fixed',
    discount_value: 0.5,
    currency: 'USD',
    quantity_used: 2,
  }),
  // K8 Active: it opens at this very instant.
  coupon(8, { code: 'STARTSNOW', name: 'Starts now', start_at: NOW }),
  // K9 Active: it closes at this very instant.
  coupon(9, { code: 'ENDSNOW', name: 'Ends now', end_at: NOW }),
  // K10 Active on the admin list: limited, but no quantity stored (an old
  // partial row; the server's redeem check treats it as used up).
  coupon(10, {
    code: 'LEGACY',
    name: 'Legacy limited',
    unlimited_quantity: false,
  }),
];

const use = (
  n: number,
  couponN: number,
  discount: number,
  made: string,
): Doc => ({
  _id: id('d0', n),
  coupon_id: id('c0', couponN),
  user_id: id('a0', n),
  withdraw_id: id('e0', n),
  code_snapshot: `CODE${couponN}`,
  base_fee: 20,
  discount_amount: discount,
  final_fee: 0,
  createdAt: at(made),
});

/*
 * The standing uses: one redemption per withdrawal that still holds its
 * coupon (a reject or a return deletes it). Bangkok November runs from
 * 2026-10-31T17:00Z up to 2026-11-30T17:00Z.
 */
const USES: Doc[] = [
  use(1, 1, 20, '2026-11-02T03:00:00.000Z'),
  use(2, 1, 20, '2026-11-10T03:00:00.000Z'),
  // U3: the last instant of October in Bangkok.
  use(3, 1, 20, '2026-10-31T16:59:59.999Z'),
  // U4: the first instant of November in Bangkok, still 31 Oct in UTC.
  use(4, 1, 20, '2026-10-31T17:00:00.000Z'),
  // U5: its withdrawal row cannot be read.
  use(5, 1, 20, '2026-11-12T03:00:00.000Z'),
  // U6, U7: old rows stored with part of a satang.
  use(6, 2, 12.345, '2026-11-05T03:00:00.000Z'),
  use(7, 2, 7.005, '2026-11-06T03:00:00.000Z'),
  // U8: the first instant of December in Bangkok.
  use(8, 2, 6.67, '2026-11-30T17:00:00.000Z'),
  use(9, 3, 20, '2026-10-15T03:00:00.000Z'),
  use(10, 3, 20, '2026-10-25T03:00:00.000Z'),
  use(11, 5, 20, '2026-09-15T03:00:00.000Z'),
  use(12, 6, 20, '2026-11-07T03:00:00.000Z'),
  use(13, 6, 20, '2026-11-08T03:00:00.000Z'),
  // U14, U15: USD withdrawals.
  use(14, 7, 0.5, '2026-11-03T03:00:00.000Z'),
  use(15, 7, 0.5, '2026-11-04T03:00:00.000Z'),
];

const withdrawal = (n: number, currency: string, fields: Doc = {}): Doc => ({
  _id: id('e0', n),
  user_id: id('a0', n),
  currency,
  market: 'TH',
  status: 'paid',
  method: 'bank_transfer',
  account_name: `Member ${n}`,
  account_number: `12345678${String(n).padStart(2, '0')}`,
  ...fields,
});

const WITHDRAWALS: Doc[] = [
  ...[1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13].map((n) => withdrawal(n, 'THB')),
  withdrawal(14, 'USD'),
  withdrawal(15, 'USD'),
  // W16 was rejected: its redemption was deleted, though the row keeps the
  // coupon and the discount.
  withdrawal(16, 'THB', {
    status: 'rejected',
    coupon_id: id('c0', 1),
    withdraw_fee_discount: 20,
  }),
];

// Ids compare by value after Mongoose casting: `_id` is cast, but `coupon_id`
// is a Mixed path and is not, which the reads pin checks. A missing field
// matches no value.
const same = (value: unknown, wanted: unknown) =>
  value instanceof Types.ObjectId || wanted instanceof Types.ObjectId
    ? String(value) === String(wanted)
    : value === wanted;

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Doc[]).some((branch) => matches(doc, branch));
    }
    const value = doc[key];
    if (
      condition === null ||
      typeof condition !== 'object' ||
      condition instanceof Types.ObjectId
    ) {
      return same(value, condition);
    }
    const ops = condition as Doc;
    return Object.entries(ops).every(([op, arg]) => {
      switch (op) {
        case '$in':
          return (arg as unknown[]).some((wanted) => same(value, wanted));
        case '$regex':
          return (
            typeof value === 'string' &&
            new RegExp(arg as string, String(ops.$options ?? '')).test(value)
          );
        case '$options':
          return true;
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

// A Mongoose model over stored docs. find(filter, projection?, options?)
// answers a query that records select, sort, skip, limit, lean, maxTimeMS
// and the options argument, applies the sort, skip and limit (never the
// options, which the reads pin requires absent), and runs on exec() or
// when awaited (the list awaits it); countDocuments(filter) is awaited the
// same way.
function collection(docs: readonly Doc[]) {
  const reads: Read[] = [];
  const find: jest.Mock = jest.fn(
    (filter: Doc, projection?: string, options?: Doc) => {
      const read: Read = { filter, fields: fieldsOf(projection), options };
      reads.push(read);
      const run = async () => {
        const rows = docs.filter((doc) => matches(doc, filter));
        for (const [key, direction] of Object.entries(read.sort ?? {})) {
          rows.sort(
            (x, y) =>
              direction *
              ((x[key] as Date).getTime() - (y[key] as Date).getTime()),
          );
        }
        const start = read.skip ?? 0;
        const end = read.limit === undefined ? undefined : start + read.limit;
        return rows.slice(start, end).map((doc) => projected(doc, read.fields));
      };
      const query = {
        select: (fields: string) => {
          read.fields = fieldsOf(fields);
          return query;
        },
        sort: (sort: Record<string, number>) => {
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
        exec: run,
        then: (
          resolve: (rows: Doc[]) => unknown,
          reject?: (error: unknown) => unknown,
        ) => run().then(resolve, reject),
      };
      return query;
    },
  );
  const countDocuments: jest.Mock = jest.fn((filter: Doc) => {
    const run = async () => docs.filter((doc) => matches(doc, filter)).length;
    return {
      exec: run,
      then: (
        resolve: (count: number) => unknown,
        reject?: (error: unknown) => unknown,
      ) => run().then(resolve, reject),
    };
  });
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

function makeService(
  stored: { coupons?: Doc[]; uses?: Doc[]; withdrawals?: Doc[] } = {},
) {
  const coupons = collection(stored.coupons ?? COUPONS);
  const uses = collection(stored.uses ?? USES);
  const withdrawals = collection(stored.withdrawals ?? WITHDRAWALS);
  const activity = {
    append: jest.fn(),
    appendRead: jest.fn(),
    appendRequiredInTx: jest.fn(),
  };
  // #6405 Part Q1a, PR B: the models go behind the port's MongoDB adapter.
  const service = new WithdrawFeeCouponsService(
    new MongoWithdrawFeeCouponsAdapter(
      coupons as never,
      uses as never,
      withdrawals as never,
    ),
    activity as never,
    new MongoTransactionAdapter({} as never),
  );
  return { service, coupons, uses, withdrawals, activity };
}

const frames = async (service: WithdrawFeeCouponsService, search?: string) =>
  (await service.summary(search, NOW, HQ_ACCESS)).summary;

// The one warning a summary logs when uses' withdrawals cannot be read: their
// count, and no id or amount (#4744 review LOW-3).
const UNREAD = (count: number) =>
  `${count} fee coupon use(s) have no readable withdrawal; they count but add nothing to a THB total.`;

// A summary of the stored list warns about U5: kept quiet here, and read by
// the tests that pin the warning.
let warn: jest.SpyInstance;
beforeEach(() => {
  warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

describe('WithdrawFeeCouponsService.summary (#4361)', () => {
  it('answers one block: Live and Ended by the word each row shows, the uses this Bangkok month and the THB they waived, and one item per coupon', async () => {
    const { service } = makeService();
    const answer = await service.summary(undefined, NOW, HQ_ACCESS);
    expect(answer).toEqual({
      summary: {
        counts: { live: 6, ended: 1, used_this_month: 10 },
        totals: { waived_this_month: { amount: 119.34, currency: 'THB' } },
        items: {
          [K(1)]: item(4, 80),
          [K(2)]: item(2, 26.01),
          [K(3)]: item(0, 40),
          [K(4)]: item(0, 0),
          [K(5)]: item(0, 20),
          [K(6)]: item(2, 40),
          [K(7)]: item(2, 0),
          [K(8)]: item(0, 0),
          [K(9)]: item(0, 0),
          [K(10)]: item(0, 0),
        },
        asOf: ASOF,
      },
    });
    expect(Object.keys(answer.summary.counts)).toEqual([
      'live',
      'ended',
      'used_this_month',
    ]);
  });

  const SCENARIOS: Array<[string, string | undefined, Frames, number[]]> = [
    [
      'no search: every coupon',
      undefined,
      { live: 6, ended: 1, used_this_month: 10, waived: 119.34 },
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    ],
    [
      'an empty search, as the list reads it',
      '',
      { live: 6, ended: 1, used_this_month: 10, waived: 119.34 },
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    ],
    [
      "'free' in a code or a name, any case",
      'free',
      { live: 1, ended: 1, used_this_month: 6, waived: 100 },
      [1, 3, 4, 6],
    ],
    [
      "'TEAM': a live coupon and a switched-off one",
      'TEAM',
      { live: 1, ended: 0, used_this_month: 4, waived: 60 },
      [1, 5],
    ],
    [
      'a padded search, trimmed as the list trims it',
      '  third  ',
      { live: 1, ended: 0, used_this_month: 2, waived: 19.34 },
      [2],
    ],
    [
      'a coupon used in USD',
      'half',
      { live: 1, ended: 0, used_this_month: 2, waived: 0 },
      [7],
    ],
    [
      'a search that matches nothing',
      'zzz',
      { live: 0, ended: 0, used_this_month: 0, waived: 0 },
      [],
    ],
  ];

  it.each(SCENARIOS)(
    'each frame and item follows the list rows for the same search (%s)',
    async (_label, search, expected, listed) => {
      const { service } = makeService();
      const summary = await frames(service, search);
      expect({
        ...summary.counts,
        waived: summary.totals.waived_this_month.amount,
      }).toEqual(expected);
      expect(summary.totals.waived_this_month.currency).toBe('THB');
      // The list itself for the same search, every row on one page.
      const page = await service.list({ search, limit: 100 }, HQ_ACCESS);
      const rows = page.data as unknown as Doc[];
      expect(page.total).toBe(listed.length);
      expect(rows.map((row) => String(row._id)).sort()).toEqual(
        listed.map(K).sort(),
      );
      expect(Object.keys(summary.items).sort()).toEqual(listed.map(K).sort());
      const words = rows.map((row) => feeCouponListStatus(row as never, NOW));
      expect(summary.counts.live).toBe(
        words.filter((word) => word === 'Active').length,
      );
      expect(summary.counts.ended).toBe(
        words.filter((word) => word === 'Expired').length,
      );
      // This month's uses are the items' uses added up.
      expect(summary.counts.used_this_month).toBe(
        Object.values(summary.items).reduce(
          (sum, one) => sum + one.counts.used_this_month,
          0,
        ),
      );
    },
  );

  // The admin list's own cases (WithdrawFeeCouponTable.test.tsx:231-243),
  // then the edges in this file's list.
  const ADMIN_ROW: Doc = {
    disabled: false,
    start_at: at('2026-07-01T00:00:00.000Z'),
    end_at: at('2026-08-01T23:59:59.000Z'),
    quantity: 100,
    quantity_used: 2,
    unlimited_quantity: false,
  };
  const ADMIN_NOW = at('2026-07-18T12:00:00.000Z');
  const WORDS: Array<[string, string, Doc, Date]> = [
    ['switched off', 'Disabled', { ...ADMIN_ROW, disabled: true }, ADMIN_NOW],
    [
      'not started',
      'Scheduled',
      { ...ADMIN_ROW, start_at: at('2026-07-19T00:00:00.000Z') },
      ADMIN_NOW,
    ],
    [
      'past its end',
      'Expired',
      { ...ADMIN_ROW, end_at: at('2026-07-17T23:59:59.000Z') },
      ADMIN_NOW,
    ],
    [
      'all used',
      'Exhausted',
      { ...ADMIN_ROW, quantity: 2, quantity_used: 2 },
      ADMIN_NOW,
    ],
    ['in its window', 'Active', ADMIN_ROW, ADMIN_NOW],
    ['switched off after its window closed', 'Disabled', COUPONS[4], NOW],
    ['opening this instant', 'Active', COUPONS[7], NOW],
    ['closing this instant', 'Active', COUPONS[8], NOW],
    ['limited with no quantity stored', 'Active', COUPONS[9], NOW],
  ];

  it.each(WORDS)(
    'a coupon %s reads %s, as on the admin list',
    (_label, word, row, now) => {
      expect(feeCouponListStatus(row as never, now)).toBe(word);
    },
  );

  it('counts a use in the Bangkok month it was made: from the first instant of the month, up to the first instant of the next', async () => {
    const { service } = makeService({
      coupons: [COUPONS[0], COUPONS[1]],
      uses: [USES[2], USES[3], USES[7]],
    });
    const summary = await frames(service);
    // U3 is 31 Oct 23:59:59.999 and U8 is 1 Dec 00:00 in Bangkok; U4 is
    // 1 Nov 00:00 in Bangkok, still 31 Oct in UTC.
    expect(summary.counts.used_this_month).toBe(1);
    expect(summary.totals.waived_this_month).toEqual({
      amount: 20,
      currency: 'THB',
    });
    expect(summary.items).toEqual({
      [K(1)]: item(1, 40),
      [K(2)]: item(0, 6.67),
    });
  });

  it('adds each THB use cut to whole satang, never a float sum', async () => {
    const { service } = makeService({
      coupons: [COUPONS[1]],
      uses: [USES[5], USES[6]],
    });
    const summary = await frames(service);
    // 12.345 and 7.005 are cut to 12.34 and 7.00 before they are added. A
    // float sum cut once would answer 19.35.
    expect(summary.totals.waived_this_month).toEqual({
      amount: 19.34,
      currency: 'THB',
    });
    expect(summary.items).toEqual({ [K(2)]: item(2, 19.34) });
  });

  it("counts a use paid in USD but adds none of it to a THB total, by the withdrawal's currency even after the coupon was saved again as THB", async () => {
    // The classic form saves every coupon as THB, so a USD coupon edited
    // there reads THB; its uses keep their withdrawal's currency.
    const resaved = { ...COUPONS[6], currency: 'THB' };
    const { service } = makeService({
      coupons: [resaved],
      uses: [USES[13], USES[14]],
    });
    const summary = await frames(service);
    expect(summary.counts).toEqual({ live: 1, ended: 0, used_this_month: 2 });
    expect(summary.totals.waived_this_month).toEqual({
      amount: 0,
      currency: 'THB',
    });
    expect(summary.items).toEqual({ [K(7)]: item(2, 0) });
    // A USD withdrawal is read, so nothing is logged.
    expect(warn).not.toHaveBeenCalled();
  });

  it('counts a use whose withdrawal cannot be read, adds nothing to a THB total, and logs one warning with the count only', async () => {
    const { service } = makeService({
      coupons: [COUPONS[0]],
      uses: [USES[4]],
    });
    const summary = await frames(service);
    expect(summary.counts.used_this_month).toBe(1);
    expect(summary.totals.waived_this_month.amount).toBe(0);
    expect(summary.items).toEqual({ [K(1)]: item(1, 0) });
    // The whole message: no coupon, use, withdrawal or member id, no amount.
    expect(warn.mock.calls).toEqual([[UNREAD(1)]]);
  });

  it('logs one warning for all the uses whose withdrawal cannot be read, this month or before, with their count', async () => {
    // U1's withdrawal is read. U5 and U17 (November) and U18 (October in
    // Bangkok) name withdrawals that are not stored.
    const { service } = makeService({
      coupons: [COUPONS[0]],
      uses: [
        USES[0],
        USES[4],
        use(17, 1, 20, '2026-11-13T03:00:00.000Z'),
        use(18, 1, 20, '2026-10-20T03:00:00.000Z'),
      ],
    });
    const summary = await frames(service);
    expect(summary.counts.used_this_month).toBe(3);
    expect(summary.items).toEqual({ [K(1)]: item(3, 20) });
    expect(warn.mock.calls).toEqual([[UNREAD(3)]]);
  });

  it.each<[string, string | undefined]>([
    ['no search', undefined],
    ['an empty search', ''],
    ['a padded search', '  free  '],
    ['regex characters', 'SAVE.*'],
    ['a search over 100 characters', 'a'.repeat(150)],
  ])(
    'reads the coupons with the very filter the list counts them with (%s)',
    async (_label, search) => {
      const listed = makeService();
      await listed.service.list({ search }, HQ_ACCESS);
      const counted = makeService();
      await counted.service.summary(search, NOW, HQ_ACCESS);
      const list = listed.coupons.countDocuments.mock.calls.map(([f]) => f);
      const read = counted.coupons.find.mock.calls.map(([f]) => f);
      expect(read).toHaveLength(1);
      expect(read).toEqual(list);
    },
  );

  it('cuts the search at 100 characters and escapes it, as the list does', async () => {
    const both = (q: string) => ({
      $or: [
        { code: { $regex: q, $options: 'i' } },
        { name: { $regex: q, $options: 'i' } },
      ],
    });
    const long = makeService();
    await long.service.summary(`  ${'a'.repeat(150)}  `, NOW, HQ_ACCESS);
    expect(long.coupons.reads[0].filter).toEqual(both('a'.repeat(100)));
    const escaped = makeService();
    await escaped.service.summary('SAVE.*', NOW, HQ_ACCESS);
    expect(escaped.coupons.reads[0].filter).toEqual(both('SAVE\\.\\*'));
  });

  it("reads the coupons once, their uses once and those uses' withdrawals once: lean, bounded at 5 s, never sorted, skipped or capped, with only the fields the frames need", async () => {
    const { service, coupons, uses, withdrawals } = makeService();
    await service.summary('free', NOW, HQ_ACCESS);
    expect(coupons.find.mock.calls).toEqual([
      [
        {
          $or: [
            { code: { $regex: 'free', $options: 'i' } },
            { name: { $regex: 'free', $options: 'i' } },
          ],
        },
        'disabled start_at end_at quantity quantity_used unlimited_quantity',
      ],
    ]);
    expect(uses.find).toHaveBeenCalledTimes(1);
    const [useFilter, useFields] = uses.find.mock.calls[0];
    expect(Object.keys(useFilter)).toEqual(['coupon_id']);
    expect(Object.keys(useFilter.coupon_id)).toEqual(['$in']);
    expect(useFilter.coupon_id.$in.map(String)).toEqual([1, 3, 4, 6].map(K));
    // coupon_id is a Mixed path (audit/mixed-object-id-paths.ts): Mongoose
    // never casts a string, and MongoDB never matches one to an ObjectId.
    for (const value of useFilter.coupon_id.$in) {
      expect(value).toBeInstanceOf(Types.ObjectId);
    }
    expect(useFields).toBe('coupon_id withdraw_id discount_amount createdAt');
    expect(withdrawals.find).toHaveBeenCalledTimes(1);
    const [withdrawalFilter, withdrawalFields] = withdrawals.find.mock.calls[0];
    expect(Object.keys(withdrawalFilter)).toEqual(['_id']);
    expect(Object.keys(withdrawalFilter._id)).toEqual(['$in']);
    // The uses' withdrawals only: W16 was rejected and holds no use.
    expect(withdrawalFilter._id.$in.map(String)).toEqual(
      [1, 2, 3, 4, 5, 9, 10, 12, 13].map(W),
    );
    expect(withdrawalFields).toBe('currency');
    for (const model of [coupons, uses, withdrawals]) {
      expect(model.reads).toHaveLength(1);
      expect(model.reads[0]).toMatchObject({ lean: true, bound: 5_000 });
      expect(model.reads[0].sort).toBeUndefined();
      expect(model.reads[0].skip).toBeUndefined();
      expect(model.reads[0].limit).toBeUndefined();
      expect(model.reads[0].options).toBeUndefined();
      expect(model.countDocuments).not.toHaveBeenCalled();
    }
  });

  it('reads no use and no withdrawal when no coupon is listed, and no withdrawal when the listed coupons have no use', async () => {
    const none = makeService();
    expect((await frames(none.service, 'zzz')).items).toEqual({});
    expect(none.uses.find).not.toHaveBeenCalled();
    expect(none.withdrawals.find).not.toHaveBeenCalled();
    const unused = makeService({ coupons: [COUPONS[3]] });
    expect((await frames(unused.service)).items).toEqual({
      [K(4)]: item(0, 0),
    });
    expect(unused.uses.find).toHaveBeenCalledTimes(1);
    expect(unused.withdrawals.find).not.toHaveBeenCalled();
  });

  it.each(['coupons', 'uses', 'withdrawals'] as const)(
    'a read that times out (%s) fails the summary instead of answering zeros',
    async (which) => {
      const fakes = makeService();
      const timedOut = Object.assign(
        new Error('operation exceeded time limit'),
        { code: 50, codeName: 'MaxTimeMSExpired' },
      );
      fakes[which].find.mockImplementationOnce(() => failing(timedOut));
      await expect(
        fakes.service.summary(undefined, NOW, HQ_ACCESS),
      ).rejects.toBe(timedOut);
    },
  );

  it.each<[string, number]>([
    ['the redemption model', 3],
    ['the Withdraw model', 4],
  ])(
    'refuses to answer without %s, rather than counting no uses, and reads nothing',
    async (_label, missing) => {
      const { coupons, uses, withdrawals } = makeService();
      const deps: unknown[] = [coupons, {}, {}, uses, withdrawals];
      deps[missing] = undefined;
      const service = new WithdrawFeeCouponsService(
        new MongoWithdrawFeeCouponsAdapter(
          deps[0] as never,
          deps[3] as never,
          deps[4] as never,
        ),
        deps[1] as never,
        new MongoTransactionAdapter(deps[2] as never),
      );
      await expect(service.summary(undefined, NOW, HQ_ACCESS)).rejects.toThrow(
        /is not injected/,
      );
      expect(coupons.find).not.toHaveBeenCalled();
    },
  );

  it('writes no read row, as the list writes none', async () => {
    const { service, activity } = makeService();
    await service.summary('free', NOW, HQ_ACCESS);
    await service.list({ search: 'free' }, HQ_ACCESS);
    expect(activity.append).not.toHaveBeenCalled();
    expect(activity.appendRead).not.toHaveBeenCalled();
    expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
  });

  it('leaves the list as it was: the same rows, newest first, paged, with the total (PIN)', async () => {
    const { service } = makeService();
    const page = await service.list(
      { page: 2, limit: 3, search: 'free' },
      HQ_ACCESS,
    );
    expect(page.data.map((row) => String(row._id))).toEqual([K(1)]);
    expect({ total: page.total, page: page.page, limit: page.limit }).toEqual({
      total: 4,
      page: 2,
      limit: 3,
    });
  });
});

/*
 * #4361: the coupon list and its frames are Thailand only, refused like the
 * referral payout ledger. A region reads as the union of its countries.
 */
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const VN_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};
const EMPTY_ASSIGNMENT: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};
const SEA_REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN', 'PH', 'LA'],
};
const REGION_WITHOUT_TH: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['mekong'] },
  countrySet: ['VN', 'LA'],
};

describe('WithdrawFeeCouponsService list and summary are Thailand only (#4361)', () => {
  it.each<[string, AdminGeoAccess]>([
    ['head office', HQ_ACCESS],
    ['a country admin with Thailand', TH_ONLY],
    ['a region admin whose region has Thailand', SEA_REGION],
  ])(
    'answers %s the same rows and frames as head office',
    async (_label, access) => {
      const { service, coupons } = makeService();
      const page = await service.list({ search: 'free', limit: 100 }, access);
      expect(page.total).toBe(4);
      expect(page.data.map((row) => String(row._id)).sort()).toEqual(
        [1, 3, 4, 6].map(K).sort(),
      );
      const answer = await service.summary('free', NOW, access);
      expect(answer.summary.counts).toEqual({
        live: 1,
        ended: 1,
        used_this_month: 6,
      });
      expect(answer.summary.totals.waived_this_month.amount).toBe(100);
      expect(coupons.find).toHaveBeenCalledTimes(2);
    },
  );

  it.each<[string, AdminGeoAccess]>([
    ['a country admin without Thailand', VN_ONLY],
    ['an admin with an empty assignment', EMPTY_ASSIGNMENT],
    ['a region admin whose region lacks Thailand', REGION_WITHOUT_TH],
  ])(
    'refuses %s on the list and the frames, before any read',
    async (_label, access) => {
      const { service, coupons, uses, withdrawals } = makeService();
      for (const model of [coupons, uses, withdrawals]) {
        model.find.mockImplementation(() => {
          throw new Error('a refused admin read the store');
        });
        model.countDocuments.mockImplementation(() => {
          throw new Error('a refused admin read the store');
        });
      }
      const refused = new ForbiddenException(ADMIN_V2_OUT_OF_SCOPE_MESSAGE);
      await expect(service.list({ search: 'free' }, access)).rejects.toThrow(
        refused,
      );
      await expect(service.summary('free', NOW, access)).rejects.toThrow(
        refused,
      );
      for (const model of [coupons, uses, withdrawals]) {
        expect(model.find).not.toHaveBeenCalled();
        expect(model.countDocuments).not.toHaveBeenCalled();
      }
    },
  );
});
