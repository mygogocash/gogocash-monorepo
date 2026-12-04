import { ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';
import {
  ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
  resolveMarketAvailability,
} from '@gogocash/contracts';

import { HQ_ACCESS, type AdminGeoAccess } from '../admin/scope/admin-geo-scope';
import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../admin/summary/admin-v2-summary';
import { MongoMarketAvailabilityAdapter } from './market-availability.mongo.adapter';
import { MarketAvailabilityService } from './market-availability.service';
import { MongoMarketsSummaryAdapter } from './markets-summary.mongo.adapter';
import { MarketsSummaryService } from './markets-summary.service';

/*
 * #4361 (BE-02, page 71): the counts behind the Markets confirm pop-ups.
 * The fake collections evaluate the `$match` each read sends, with
 * MongoDB's rules for the operators used (any other operator throws), and
 * group by the field the `$group` names, a missing field under null as
 * MongoDB does. Every aggregate call, option and chained method is
 * recorded for the reads pin.
 */

type Row = Record<string, unknown>;
type Counts = {
  members: number;
  signups_7d: number;
  withdrawals_in_review: number;
};

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-10-15T05:00:00.000Z');
const SINCE = new Date(NOW.getTime() - 7 * DAY);
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const LISTED = ['LA', 'PH', 'SG', 'TH', 'VN'];
const GROUP = { $group: { _id: '$market', count: { $sum: 1 } } };
const BOUND = { maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS };
const ZERO: Counts = { members: 0, signups_7d: 0, withdrawals_in_review: 0 };
const TIMED_OUT = Object.assign(new Error('operation exceeded time limit'), {
  code: 50,
  codeName: 'MaxTimeMSExpired',
});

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

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$and') {
      return (condition as Row[]).every((branch) => matches(row, branch));
    }
    const value = row[key];
    // As MongoDB: `{ field: null }` also matches a missing field.
    if (condition === null) return value == null;
    if (typeof condition !== 'object' || condition instanceof Date) {
      return value === condition;
    }
    return Object.entries(condition as Row).every(([op, arg]) => {
      const time = value instanceof Date ? value.getTime() : undefined;
      const bound = arg instanceof Date ? arg.getTime() : undefined;
      switch (op) {
        case '$ne':
          // As MongoDB: `$ne` also matches a missing field.
          return value !== arg;
        case '$in':
          // As MongoDB: null in `$in` also matches a missing field.
          return (arg as unknown[]).some((item) =>
            item === null ? value == null : value === item,
          );
        case '$exists':
          return (value !== undefined) === arg;
        case '$gt':
          return time !== undefined && bound !== undefined && time > bound;
        case '$gte':
          return time !== undefined && bound !== undefined && time >= bound;
        case '$lt':
          return time !== undefined && bound !== undefined && time < bound;
        case '$lte':
          return time !== undefined && bound !== undefined && time <= bound;
        default:
          throw new Error(`fake: unsupported operator ${op}`);
      }
    });
  });
}

const CHAIN_METHODS = [
  'option',
  'allowDiskUse',
  'limit',
  'skip',
  'sort',
  'read',
  'hint',
  'session',
];

/*
 * What `Model.aggregate(pipeline, options)` answers: an Aggregate whose
 * `exec()` resolves `{ _id, count }` per group. Any chained method is
 * recorded (and is otherwise a no-op), so the reads pin sees it.
 */
function countModel(rows: Row[]) {
  const chains: string[][] = [];
  let open = true;
  const aggregate = jest.fn((pipeline: Row[], _options?: Row) => {
    if (!open) throw new Error('a refused admin was counted');
    const calls: string[] = [];
    chains.push(calls);
    const query: Record<string, unknown> = {};
    for (const method of CHAIN_METHODS) {
      query[method] = () => {
        calls.push(method);
        return query;
      };
    }
    query.exec = async () => {
      calls.push('exec');
      const [match, group, ...rest] = pipeline;
      const spec = (group?.$group ?? {}) as Row;
      const id = spec._id;
      if (
        rest.length > 0 ||
        !match?.$match ||
        typeof id !== 'string' ||
        !id.startsWith('$') ||
        JSON.stringify(spec.count) !== JSON.stringify({ $sum: 1 })
      ) {
        throw new Error('fake: unexpected pipeline');
      }
      const field = id.slice(1);
      const counted = new Map<unknown, number>();
      for (const row of rows) {
        if (!matches(row, match.$match as Row)) continue;
        const key = row[field] ?? null;
        counted.set(key, (counted.get(key) ?? 0) + 1);
      }
      return [...counted].map(([_id, count]) => ({ _id, count }));
    };
    return query;
  });
  return {
    model: { aggregate },
    aggregate,
    chains,
    setOpen: (value: boolean) => {
      open = value;
    },
  };
}

const USERS: Row[] = [
  // TH: stored as 'TH', null, or with no market key at all.
  { market: 'TH', disabled: false, createdAt: ago(30 * DAY) }, // member
  { createdAt: ago(1 * DAY) }, // member, sign-up (no market, no disabled key)
  { market: null, disabled: true, createdAt: ago(2 * DAY) }, // sign-up only
  { market: 'TH', disabled: true, createdAt: ago(40 * DAY) }, // neither
  { market: 'TH', disabled: false, createdAt: SINCE }, // member, sign-up
  { market: 'TH', disabled: false, createdAt: ago(7 * DAY + 1) }, // member
  { market: 'TH', country: 'VN', disabled: false, createdAt: NOW }, // member, sign-up
  {
    market: 'TH',
    disabled: false,
    createdAt: new Date(NOW.getTime() + 1),
  }, // member
  { market: 'TH', disabled: false }, // member (no createdAt)
  // VN
  { market: 'VN', country: 'TH', disabled: false, createdAt: ago(3 * DAY) }, // member, sign-up
  { market: 'VN', disabled: true, createdAt: ago(10 * DAY) }, // neither
  { market: 'VN', disabled: false, createdAt: ago(20 * DAY) }, // member
  // SG
  { market: 'SG', disabled: false, createdAt: ago(6 * DAY) }, // member, sign-up
  // Counted nowhere: not folded, or not a listed country.
  { market: 'th', disabled: false, createdAt: ago(1 * DAY) },
  { market: ' TH', disabled: false, createdAt: ago(1 * DAY) },
  { market: '', disabled: false, createdAt: ago(1 * DAY) },
  { market: 'XX', disabled: false, createdAt: ago(1 * DAY) },
];

const PARENT = new Types.ObjectId();
const WITHDRAWS: Row[] = [
  { market: 'TH', status: 'pending' }, // counted
  { status: 'pending', parent_withdraw_id: null }, // counted (no market)
  { market: null, status: 'pending' }, // counted
  { market: 'TH', status: 'pending', parent_withdraw_id: PARENT }, // companion
  { market: 'TH', status: 'awaiting_payout_details' },
  { market: 'TH', status: 'approved' },
  { market: 'TH', status: 'paid' },
  { market: 'TH', status: 'rejected' },
  { market: 'VN', status: 'pending' }, // counted
  { market: 'VN', status: 'pending', parent_withdraw_id: PARENT }, // companion
  { market: 'VN', status: 'completed' },
  { market: 'th', status: 'pending' },
  { market: 'XX', status: 'pending' },
];

const HQ_ITEMS: Record<string, { counts: Counts }> = {
  LA: { counts: ZERO },
  PH: { counts: ZERO },
  SG: { counts: { members: 1, signups_7d: 1, withdrawals_in_review: 0 } },
  TH: { counts: { members: 7, signups_7d: 4, withdrawals_in_review: 3 } },
  VN: { counts: { members: 2, signups_7d: 1, withdrawals_in_review: 1 } },
};
const pick = (codes: string[]) =>
  Object.fromEntries(codes.map((code) => [code, HQ_ITEMS[code]]));

function makeService(users: Row[] = USERS, withdraws: Row[] = WITHDRAWS) {
  const availability = {
    getAvailability: jest.fn(async () => resolveMarketAvailability([], LISTED)),
  };
  const userStore = countModel(users);
  const withdrawStore = countModel(withdraws);
  // #6396 Part 9: the counts go through the real adapter over the fakes.
  const service = new MarketsSummaryService(
    availability as never,
    new MongoMarketsSummaryAdapter(
      userStore.model as never,
      withdrawStore.model as never,
    ),
  );
  return { service, availability, userStore, withdrawStore };
}

const itemsOf = async (
  service: MarketsSummaryService,
  access: AdminGeoAccess = HQ_ACCESS,
) => (await service.summary(access, NOW)).summary.items;

describe('MarketsSummaryService.summary (#4361)', () => {
  it('answers one block for head office: one item per listed country, zeros included, and the four keys only', async () => {
    const { service } = makeService();
    await expect(service.summary(HQ_ACCESS, NOW)).resolves.toEqual({
      summary: {
        counts: {},
        totals: {},
        items: HQ_ITEMS,
        asOf: '2026-10-15T05:00:00.000Z',
      },
    });
  });

  it('lists every country the Markets list holds, a recorded market outside the registry included, and nothing else', async () => {
    const entryModel = {
      find: jest.fn(() => ({
        lean: () => ({
          exec: async () => [
            { market: 'mm', launched: true },
            { market: 'VN', launched: true },
          ],
        }),
      })),
    };
    const feeRateModel = {
      findOne: jest.fn(() => ({ lean: () => ({ exec: async () => null }) })),
    };
    const legalModel = {
      find: jest.fn(() => ({ lean: () => ({ exec: async () => [] }) })),
    };
    const countries = {
      list: jest.fn(async () => ({
        countries: LISTED.map((iso2) => ({
          iso2,
          fee_lane: iso2 === 'TH' ? 'THB' : 'USD',
        })),
      })),
    };
    const availability = new MarketAvailabilityService(
      new MongoMarketAvailabilityAdapter(
        entryModel as never,
        feeRateModel as never,
        legalModel as never,
      ),
      {} as never,
      countries as never,
    );
    const userStore = countModel([{ market: 'MM', createdAt: ago(DAY) }]);
    const withdrawStore = countModel([]);
    const service = new MarketsSummaryService(
      availability,
      new MongoMarketsSummaryAdapter(
        userStore.model as never,
        withdrawStore.model as never,
      ),
    );
    const listShows = Object.keys(
      (await availability.getView()).availability,
    ).sort();
    expect(listShows).toEqual(['LA', 'MM', 'PH', 'SG', 'TH', 'VN']);
    const items = await itemsOf(service);
    expect(Object.keys(items).sort()).toEqual(listShows);
    expect(items.MM.counts).toEqual({
      members: 1,
      signups_7d: 1,
      withdrawals_in_review: 0,
    });
  });

  it('counts a row with no market, missing or null, under TH; a lower-case, padded or blank market counts nowhere', async () => {
    const old = ago(30 * DAY);
    const { service } = makeService(
      [
        { market: 'TH', createdAt: old },
        { createdAt: old },
        { market: null, createdAt: old },
        { market: 'th', createdAt: old },
        { market: ' TH', createdAt: old },
        { market: '', createdAt: old },
      ],
      [
        { market: 'TH', status: 'pending' },
        { status: 'pending' },
        { market: null, status: 'pending' },
        { market: 'th', status: 'pending' },
        { market: '', status: 'pending' },
      ],
    );
    const items = await itemsOf(service);
    expect(Object.keys(items).sort()).toEqual(LISTED);
    expect(items.TH.counts).toEqual({
      members: 3,
      signups_7d: 0,
      withdrawals_in_review: 3,
    });
    for (const code of ['LA', 'PH', 'SG', 'VN']) {
      expect(items[code].counts).toEqual(ZERO);
    }
  });

  it('counts as members the accounts that can sign in: disabled true is left out; false, missing and null count', async () => {
    const old = ago(30 * DAY);
    const { service } = makeService(
      [
        { market: 'TH', disabled: true, createdAt: old },
        { market: 'TH', disabled: false, createdAt: old },
        { market: 'TH', createdAt: old },
        { market: 'TH', disabled: null, createdAt: old },
      ],
      [],
    );
    expect((await itemsOf(service)).TH.counts).toEqual({
      members: 3,
      signups_7d: 0,
      withdrawals_in_review: 0,
    });
  });

  const EDGES: Array<[string, Row, number]> = [
    ['1 ms before the window', { createdAt: ago(7 * DAY + 1) }, 0],
    ['at the first instant, 7 x 24 h before asOf', { createdAt: SINCE }, 1],
    ['1 ms inside the window', { createdAt: ago(7 * DAY - 1) }, 1],
    ['at the instant of asOf', { createdAt: NOW }, 1],
    ['1 ms after asOf', { createdAt: new Date(NOW.getTime() + 1) }, 0],
    ['with no createdAt', {}, 0],
  ];

  it.each(EDGES)(
    'counts an account made %s (%j) as %d sign-up',
    async (_label, fields, expected) => {
      const { service } = makeService([{ market: 'TH', ...fields }], []);
      expect((await itemsOf(service)).TH.counts).toEqual({
        members: 1,
        signups_7d: expected,
        withdrawals_in_review: 0,
      });
    },
  );

  it('counts a switched-off account made in the window as a sign-up, not as a member', async () => {
    const { service } = makeService(
      [{ market: 'TH', disabled: true, createdAt: ago(DAY) }],
      [],
    );
    expect((await itemsOf(service)).TH.counts).toEqual({
      members: 0,
      signups_7d: 1,
      withdrawals_in_review: 0,
    });
  });

  const STATUSES: Array<[string, Row, number]> = [
    ['pending', { status: 'pending' }, 1],
    [
      'awaiting_payout_details (its own tab)',
      { status: 'awaiting_payout_details' },
      0,
    ],
    ['approved', { status: 'approved' }, 0],
    ['paid', { status: 'paid' }, 0],
    ['completed (legacy)', { status: 'completed' }, 0],
    ['rejected', { status: 'rejected' }, 0],
    ['returned', { status: 'returned' }, 0],
    [
      "'Pending' (exact values only, as the list filters)",
      { status: 'Pending' },
      0,
    ],
    ["' pending'", { status: ' pending' }, 0],
    ['missing', {}, 0],
  ];

  it.each(STATUSES)(
    'counts a withdrawal whose status is %s (%j) as %d in review',
    async (_label, fields, expected) => {
      const { service } = makeService([], [{ market: 'TH', ...fields }]);
      expect((await itemsOf(service)).TH.counts).toEqual({
        ...ZERO,
        withdrawals_in_review: expected,
      });
    },
  );

  it('counts parent withdrawals only: a MyCashback companion row is left out', async () => {
    const { service } = makeService(
      [],
      [
        { market: 'TH', status: 'pending' },
        { market: 'TH', status: 'pending', parent_withdraw_id: null },
        {
          market: 'TH',
          status: 'pending',
          parent_withdraw_id: new Types.ObjectId(),
        },
      ],
    );
    expect((await itemsOf(service)).TH.counts).toEqual({
      ...ZERO,
      withdrawals_in_review: 2,
    });
  });

  it("counts a withdrawal under its own market, not its member's placement", async () => {
    const member = new Types.ObjectId();
    const { service } = makeService(
      [{ _id: member, market: 'TH', createdAt: ago(30 * DAY) }],
      [{ market: 'VN', status: 'pending', user_id: member }],
    );
    const items = await itemsOf(service);
    expect(items.TH.counts).toEqual({ ...ZERO, members: 1 });
    expect(items.VN.counts).toEqual({ ...ZERO, withdrawals_in_review: 1 });
  });

  it('counts a member by placement market, never by phone country', async () => {
    const old = ago(30 * DAY);
    const { service } = makeService(
      [
        { market: 'TH', country: 'VN', createdAt: old },
        { market: 'TH', country: 'VN', createdAt: old },
        { market: 'VN', country: 'TH', createdAt: old },
      ],
      [],
    );
    const items = await itemsOf(service);
    expect(items.TH.counts).toEqual({ ...ZERO, members: 2 });
    expect(items.VN.counts).toEqual({ ...ZERO, members: 1 });
  });

  const SCOPES: Array<[string, AdminGeoAccess, string[], unknown]> = [
    ['head office', HQ_ACCESS, LISTED, undefined],
    ['a TH country admin', TH_ONLY, ['TH'], { $in: ['TH', null] }],
    ['a VN country admin', VN_ONLY, ['VN'], { $in: ['VN'] }],
    [
      'a region admin whose region has TH',
      SEA,
      ['LA', 'PH', 'TH', 'VN'],
      { $in: ['TH', 'VN', 'PH', 'LA', null] },
    ],
    [
      'a region admin whose region lacks TH',
      MEKONG,
      ['LA', 'VN'],
      { $in: ['VN', 'LA'] },
    ],
    [
      'a country admin whose country the list does not hold',
      KH_ONLY,
      [],
      { $in: ['KH'] },
    ],
  ];

  it.each(SCOPES)(
    'gives %s the items of its own countries only, and reads only its markets',
    async (_label, access, codes, market) => {
      const { service, userStore, withdrawStore } = makeService();
      expect(await itemsOf(service, access)).toEqual(pick(codes));
      const scoped = (filter: Row) =>
        market === undefined ? filter : { ...filter, market };
      expect(userStore.aggregate.mock.calls).toEqual([
        [[{ $match: scoped({ disabled: { $ne: true } }) }, GROUP], BOUND],
        [
          [
            { $match: scoped({ createdAt: { $gte: SINCE, $lte: NOW } }) },
            GROUP,
          ],
          BOUND,
        ],
      ]);
      expect(withdrawStore.aggregate.mock.calls).toEqual([
        [
          [
            { $match: scoped({ status: 'pending', parent_withdraw_id: null }) },
            GROUP,
          ],
          BOUND,
        ],
      ]);
    },
  );

  it.each([
    ['an empty country assignment', EMPTY_COUNTRY],
    ['a region whose record is gone', GONE_REGION],
  ])('refuses %s with 403 before any read', async (_label, access) => {
    const { service, availability, userStore, withdrawStore } = makeService();
    userStore.setOpen(false);
    withdrawStore.setOpen(false);
    const refused = service.summary(access, NOW);
    await expect(refused).rejects.toBeInstanceOf(ForbiddenException);
    await expect(refused).rejects.toThrow(ADMIN_V2_OUT_OF_SCOPE_MESSAGE);
    expect(availability.getAvailability).not.toHaveBeenCalled();
    expect(userStore.aggregate).not.toHaveBeenCalled();
    expect(withdrawStore.aggregate).not.toHaveBeenCalled();
  });

  it('makes three reads, each one bounded aggregate with no cap, sort or other option (reads pin)', async () => {
    expect(ADMIN_V2_SUMMARY_MAX_TIME_MS).toBe(5000);
    const { service, availability, userStore, withdrawStore } = makeService();
    await service.summary(HQ_ACCESS, NOW);
    expect(availability.getAvailability).toHaveBeenCalledTimes(1);
    expect(userStore.aggregate.mock.calls).toEqual([
      [[{ $match: { disabled: { $ne: true } } }, GROUP], BOUND],
      [[{ $match: { createdAt: { $gte: SINCE, $lte: NOW } } }, GROUP], BOUND],
    ]);
    expect(withdrawStore.aggregate.mock.calls).toEqual([
      [
        [{ $match: { status: 'pending', parent_withdraw_id: null } }, GROUP],
        BOUND,
      ],
    ]);
    expect(userStore.chains).toEqual([['exec'], ['exec']]);
    expect(withdrawStore.chains).toEqual([['exec']]);
  });

  it.each([
    ['members', 'users', 0],
    ['sign-ups', 'users', 1],
    ['withdrawals in review', 'withdraws', 0],
  ] as const)(
    'a timed-out %s read fails the call, never answers zeros',
    async (_label, store, index) => {
      const built = makeService();
      const fake = store === 'users' ? built.userStore : built.withdrawStore;
      const real = fake.aggregate.getMockImplementation()!;
      for (let call = 0; call < index; call += 1) {
        fake.aggregate.mockImplementationOnce(real);
      }
      fake.aggregate.mockImplementationOnce(() => ({
        exec: () => Promise.reject(TIMED_OUT),
      }));
      await expect(built.service.summary(HQ_ACCESS, NOW)).rejects.toBe(
        TIMED_OUT,
      );
    },
  );

  it('fails the call when the Markets list cannot be read, before any count', async () => {
    const { service, availability, userStore, withdrawStore } = makeService();
    const lost = new Error('market_availability read failed');
    availability.getAvailability.mockRejectedValueOnce(lost);
    await expect(service.summary(HQ_ACCESS, NOW)).rejects.toBe(lost);
    expect(userStore.aggregate).not.toHaveBeenCalled();
    expect(withdrawStore.aggregate).not.toHaveBeenCalled();
  });
});
