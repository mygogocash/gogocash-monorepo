import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { MongoCreditScoresAdapter } from './credit-scores.mongo.adapter';
import {
  CreditScoresService,
  type CreditScoreListFilters,
} from './credit-scores.service';

/*
 * #4361 (BE-02, page 25): the tier counts beside the credit-score list. The
 * fake users collection evaluates the very filters the service sends (and
 * throws on any other operator), so each test runs the real filter builder
 * against stored members, for the rows and the counts alike.
 */

type Row = Record<string, unknown>;

const NOW = new Date('2026-10-30T05:00:00.000Z');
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

const member = (fields: Row): Row => ({
  _id: new Types.ObjectId(),
  credit_score: 0,
  ...fields,
});

// No `credit_tier` key: an account that never stored a score. No `market`
// key: an account read as the home market (TH).
const MEMBERS: Row[] = [
  member({
    username: 'ann',
    email: 'ann@gogocash.co',
    credit_score: 650,
    credit_tier: 'Gold',
    market: 'TH',
  }),
  member({
    username: 'anna',
    email: 'anna@gogocash.co',
    credit_score: 300,
    credit_tier: 'Silver',
    market: 'TH',
  }),
  member({
    username: 'bob',
    email: 'bob@gogocash.co',
    credit_score: 700,
    credit_tier: 'Gold',
    market: 'TH',
  }),
  member({
    username: 'annie',
    email: 'annie@gogocash.co',
    credit_score: 120,
    credit_tier: 'none',
    market: 'TH',
  }),
  member({
    username: 'anouk',
    email: 'anouk@gogocash.co',
    credit_score: 0,
    market: 'TH',
  }),
  member({
    username: 'annvn',
    email: 'ann.vn@gogocash.co',
    credit_score: 640,
    credit_tier: 'Gold',
    market: 'VN',
  }),
  member({
    username: 'annlegacy',
    email: 'ann.legacy@gogocash.co',
    credit_score: 90,
    credit_tier: 'gold',
  }),
  member({
    username: 'zed',
    email: 'zed@gogocash.co',
    credit_score: 950,
    credit_tier: 'Platinum',
    market: 'VN',
  }),
];

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Row[]).some((branch) => matches(row, branch));
    }
    if (key === '$and') {
      return (condition as Row[]).every((branch) => matches(row, branch));
    }
    const value = row[key];
    if (condition === null || typeof condition !== 'object') {
      return value === condition;
    }
    const operators = condition as Row;
    return Object.entries(operators).every(([op, arg]) => {
      switch (op) {
        case '$eq':
          return value === arg;
        case '$in':
          // As MongoDB: null in $in also matches a missing field.
          return (arg as unknown[]).some((item) =>
            item === null ? value == null : value === item,
          );
        case '$gte':
          return typeof value === 'number' && value >= (arg as number);
        case '$lte':
          return typeof value === 'number' && value <= (arg as number);
        case '$regex':
          return (
            typeof value === 'string' &&
            new RegExp(arg as string, String(operators.$options ?? '')).test(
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

function makeService(members: Row[] = MEMBERS) {
  const chainOf = (rows: Row[]) => {
    const chain = {
      select: () => chain,
      sort: () => chain,
      skip: () => chain,
      limit: () => chain,
      maxTimeMS: () => chain,
      // Awaitable as `await find().lean()` and also as `.lean().exec()`.
      lean: () =>
        Object.assign(Promise.resolve(rows), { exec: async () => rows }),
      exec: async () => rows,
    };
    return chain;
  };
  const userModel = {
    find: jest.fn((filter: Row) =>
      chainOf(members.filter((row) => matches(row, filter))),
    ),
    countDocuments: jest.fn((filter: Row) => ({
      exec: async () => members.filter((row) => matches(row, filter)).length,
    })),
    // What `aggregate(...).exec()` answers: one `{ _id, count }` per group,
    // a missing field grouped under null, as MongoDB does.
    aggregate: jest.fn((pipeline: Row[], _options?: Row) => ({
      exec: async () => {
        const [match, group, ...rest] = pipeline;
        if (rest.length > 0 || !match?.$match || !group?.$group) {
          throw new Error('fake: unexpected pipeline');
        }
        const field = String((group.$group as Row)._id).slice(1);
        const counted = new Map<unknown, number>();
        for (const row of members) {
          if (!matches(row, match.$match as Row)) continue;
          const key = row[field] ?? null;
          counted.set(key, (counted.get(key) ?? 0) + 1);
        }
        return [...counted].map(([_id, count]) => ({ _id, count }));
      },
    })),
  };
  const service = new CreditScoresService(
    userModel as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    new MongoCreditScoresAdapter(
      userModel as never,
      {} as never,
      {} as never,
      {} as never,
    ),
  );
  return { service, userModel };
}

const countsOf = async (
  service: CreditScoresService,
  query: CreditScoreListFilters,
  access: AdminGeoAccess,
) => (await service.summary(query, access, NOW)).summary.counts;

describe('CreditScoresService.summary (#4361)', () => {
  it('answers one block: members per stored tier, case as stored, a missing tier added to none', async () => {
    const { service } = makeService();
    await expect(service.summary({}, HQ_ACCESS, NOW)).resolves.toEqual({
      summary: {
        counts: { Gold: 3, Silver: 1, none: 2, gold: 1, Platinum: 1 },
        totals: {},
        items: {},
        asOf: '2026-10-30T05:00:00.000Z',
      },
    });
  });

  it('drops only the tier filter, so a tier frame never zeroes the others', async () => {
    const { service } = makeService();
    const picked = await service.summary(
      { search: 'ann', tier: 'Silver' },
      TH_ONLY,
      NOW,
    );
    const unpicked = await service.summary({ search: 'ann' }, TH_ONLY, NOW);
    expect(picked).toEqual(unpicked);
    expect(picked.summary.counts).toEqual({
      Gold: 1,
      Silver: 1,
      none: 1,
      gold: 1,
    });
  });

  const SCENARIOS: Array<[string, AdminGeoAccess, CreditScoreListFilters]> = [
    ['head office, no filter', HQ_ACCESS, {}],
    ['TH, no filter', TH_ONLY, {}],
    [
      'TH, search and a score ceiling',
      TH_ONLY,
      { search: 'an', maxScore: '650' },
    ],
    ['VN, no filter', VN_ONLY, {}],
  ];

  it.each(SCENARIOS)(
    'every count equals the total of the list its tier frame opens (%s)',
    async (_label, access, query) => {
      const { service } = makeService();
      const counts = await countsOf(service, query, access);
      expect(Object.keys(counts).length).toBeGreaterThan(0);
      for (const [tier, count] of Object.entries(counts)) {
        const rows = await service.findAll({ ...query, tier }, access);
        expect([tier, rows.meta.total]).toEqual([tier, count]);
      }
      const all = await service.findAll(query, access);
      const sum = Object.values(counts).reduce((total, n) => total + n, 0);
      expect(sum).toBe(all.meta.total);
    },
  );

  it('a filter changes the rows and the counts the same way, through one filter', async () => {
    const { service, userModel } = makeService();
    await expect(countsOf(service, {}, TH_ONLY)).resolves.toEqual({
      Gold: 2,
      Silver: 1,
      none: 2,
      gold: 1,
    });
    await expect(
      countsOf(service, { search: 'ann', minScore: '100' }, TH_ONLY),
    ).resolves.toEqual({ Gold: 1, Silver: 1, none: 1 });
    const rows = await service.findAll(
      { search: 'ann', minScore: '100' },
      TH_ONLY,
    );
    expect(rows.meta.total).toBe(3);
    expect(rows.data.map((row) => row.username).sort()).toEqual([
      'ann',
      'anna',
      'annie',
    ]);
    // One builder: the counts read the very filter the rows were read with.
    expect(userModel.aggregate.mock.calls[1][0][0]).toEqual({
      $match: userModel.find.mock.calls[0][0],
    });
    expect(userModel.countDocuments.mock.calls[0][0]).toEqual(
      userModel.find.mock.calls[0][0],
    );
  });

  it('a country admin counts only their markets, a member with no market in the home market', async () => {
    const { service } = makeService();
    await expect(countsOf(service, {}, TH_ONLY)).resolves.toEqual({
      Gold: 2,
      Silver: 1,
      none: 2,
      gold: 1,
    });
    await expect(countsOf(service, {}, VN_ONLY)).resolves.toEqual({
      Gold: 1,
      Platinum: 1,
    });
  });

  it('counts a tier named constructor, __proto__ or toString as its own key', async () => {
    const { service } = makeService([
      member({
        username: 'ctor',
        email: 'ctor@gogocash.co',
        credit_score: 500,
        credit_tier: 'constructor',
        market: 'TH',
      }),
      member({
        username: 'proto',
        email: 'proto@gogocash.co',
        credit_score: 510,
        credit_tier: '__proto__',
        market: 'TH',
      }),
      member({
        username: 'str',
        email: 'str@gogocash.co',
        credit_score: 520,
        credit_tier: 'toString',
        market: 'TH',
      }),
    ]);
    const counts = await countsOf(service, {}, TH_ONLY);
    const oneEach = [
      ['constructor', 1],
      ['__proto__', 1],
      ['toString', 1],
    ];
    expect(Object.entries(counts)).toEqual(expect.arrayContaining(oneEach));
    const numbers = Object.values(counts).every((n) => typeof n === 'number');
    expect(numbers).toBe(true);
    expect(Object.entries(JSON.parse(JSON.stringify(counts)))).toEqual(
      expect.arrayContaining(oneEach),
    );
  });

  it('an empty country assignment counts nothing and reads nothing', async () => {
    const { service, userModel } = makeService();
    await expect(
      service.summary({ search: 'ann' }, EMPTY_ASSIGNMENT, NOW),
    ).resolves.toEqual({
      summary: {
        counts: {},
        totals: {},
        items: {},
        asOf: '2026-10-30T05:00:00.000Z',
      },
    });
    expect(userModel.aggregate).not.toHaveBeenCalled();
  });

  it('refuses an unreadable score bound with 400 before any read, like the list', async () => {
    const { service, userModel } = makeService();
    await expect(
      service.summary({ minScore: 'abc' }, HQ_ACCESS, NOW),
    ).rejects.toThrow(
      new BadRequestException('The min score you provided is not valid.'),
    );
    expect(userModel.aggregate).not.toHaveBeenCalled();
  });

  it('reads one bounded aggregate: the list filter with the market scope, grouped by the stored tier', async () => {
    const { service, userModel } = makeService();
    await service.summary(
      { search: 'ann', minScore: '100', maxScore: '700', tier: 'Gold' },
      TH_ONLY,
      NOW,
    );
    expect(userModel.aggregate.mock.calls).toEqual([
      [
        [
          {
            $match: {
              $or: [
                { email: { $regex: 'ann', $options: 'i' } },
                { username: { $regex: 'ann', $options: 'i' } },
              ],
              credit_score: { $gte: 100, $lte: 700 },
              market: { $in: ['TH', null] },
            },
          },
          { $group: { _id: '$credit_tier', count: { $sum: 1 } } },
        ],
        { maxTimeMS: 5_000 },
      ],
    ]);
  });
});

describe('CreditScoresService.summaryMatchedIds (#5041)', () => {
  it('reads nothing and names no member without a search, or with one blank after the trim', async () => {
    const { service, userModel } = makeService();

    await expect(service.summaryMatchedIds({}, HQ_ACCESS)).resolves.toEqual([]);
    await expect(
      service.summaryMatchedIds({ search: '   ' }, HQ_ACCESS),
    ).resolves.toEqual([]);
    expect(userModel.find).not.toHaveBeenCalled();
  });

  it('reads nothing and names no member for an empty country assignment', async () => {
    const { service, userModel } = makeService();

    await expect(
      service.summaryMatchedIds({ search: 'ann' }, EMPTY_ASSIGNMENT),
    ).resolves.toEqual([]);
    expect(userModel.find).not.toHaveBeenCalled();
  });
});

describe('CreditScoresService.findAll tier=none (#4361)', () => {
  it('lists members with no stored tier under none, as the rows show them; other tiers stay exact', async () => {
    const { service, userModel } = makeService();
    const none = await service.findAll({ tier: 'none' }, HQ_ACCESS);
    expect(none.meta.total).toBe(2);
    expect(none.data.map((row) => row.credit_tier)).toEqual(['none', 'none']);
    expect(userModel.find.mock.calls[0][0]).toEqual({
      credit_tier: { $in: ['none', null] },
    });
    const gold = await service.findAll({ tier: ' Gold ' }, HQ_ACCESS);
    expect(gold.meta.total).toBe(3);
    expect(userModel.find.mock.calls[1][0]).toEqual({
      credit_tier: { $eq: 'Gold' },
    });
  });
});
