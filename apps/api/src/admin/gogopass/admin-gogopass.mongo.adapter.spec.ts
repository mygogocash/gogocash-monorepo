import { Types } from 'mongoose';

import { MongoAdminGoGoPassAdapter } from './admin-gogopass.mongo.adapter';
import type {
  AdminGoGoPassPort,
  GoGoPassMembersPageQuery,
} from './admin-gogopass.port';

/**
 * #6402 Part 9b: what each read of the MongoDB adapter sends, written out from
 * `AdminGoGoPassService` on main before the move: the filters and pipelines
 * with their keys in the same order, the projections, the lean reads, the
 * 5-second `maxTimeMS` and `.exec()`, step by step. The recordings replay the
 * same commands on a real replica set; this runs them in CI. It also pins how
 * a read fails when its query cannot even be built (#6819 review F1): it
 * rejects with that error, never throws at once.
 */

type Step = { method: string; args: unknown[] };
type Models = {
  memberships: Record<string, unknown>;
  redemptions: Record<string, unknown>;
  points: Record<string, unknown>;
};

/** A model that records each query it builds, step by step, and answers `answer` when run. */
function recordingModel(answer: unknown = []) {
  const queries: Step[][] = [];
  const start = (method: string, args: unknown[]) => {
    const steps: Step[] = [{ method, args }];
    queries.push(steps);
    const query = {
      select: (...a: unknown[]) => {
        steps.push({ method: 'select', args: a });
        return query;
      },
      lean: (...a: unknown[]) => {
        steps.push({ method: 'lean', args: a });
        return query;
      },
      maxTimeMS: (...a: unknown[]) => {
        steps.push({ method: 'maxTimeMS', args: a });
        return query;
      },
      exec: (...a: unknown[]) => {
        steps.push({ method: 'exec', args: a });
        return Promise.resolve(answer);
      },
    };
    return query;
  };
  return {
    queries,
    model: {
      aggregate: (...args: unknown[]) => start('aggregate', args),
      findOne: (...args: unknown[]) => start('findOne', args),
      find: (...args: unknown[]) => start('find', args),
    },
  };
}

function adapterWith(models: Partial<Models>): AdminGoGoPassPort {
  return new MongoAdminGoGoPassAdapter(
    (models.memberships ?? {}) as never,
    (models.redemptions ?? {}) as never,
    (models.points ?? {}) as never,
  );
}

/** The same values and types, and the same keys in the same order. */
function expectSent(actual: Step[][], expected: Step[][]): void {
  expect(actual).toStrictEqual(expected);
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
}

const HEX_A = '9b0a00000000000000000001';
const HEX_B = '9b0a00000000000000000002';
const MONTH_A = new Date('2026-11-12T03:30:00.000Z');
const MONTH_B = new Date('2026-10-30T10:00:00.000Z');

/* ---- main's literals (`admin-gogopass.service.ts` before #6402 Part 9b) ---- */

const STATUSES = [
  'active',
  'billing_issue',
  'cancelled',
  'expired',
  'grace_period',
];
const memberSet = (environment: string) => ({
  source: 'revenuecat',
  provider_entitlement_id: 'gogopass',
  provider_environment: environment,
  provider_status: { $in: STATUSES },
});
const lookup = (match: Record<string, unknown>) => ({
  $lookup: {
    from: 'users',
    localField: 'user_id',
    foreignField: '_id',
    pipeline: [{ $match: match }, { $project: { username: 1 } }],
    as: 'user',
  },
});
const UNWIND = { $unwind: '$user' };
const MEMBER_FIELDS = {
  _id: 0,
  user_id: 1,
  provider_status: 1,
  provider_store: 1,
  start_date: 1,
  end_date: 1,
  original_purchase_at: 1,
  will_renew: 1,
  'user.username': 1,
};
const SORT = { $sort: { start_date: -1, user_id: 1 } };
const facet = (skip: number, limit: number) => ({
  $facet: {
    data: [{ $skip: skip }, { $limit: limit }, { $project: MEMBER_FIELDS }],
    total: [{ $count: 'count' }],
  },
});
const BOUND = { maxTimeMS: 5000 };
const EXEC: Step = { method: 'exec', args: [] };
const LEAN: Step = { method: 'lean', args: [] };
const MAX_TIME: Step = { method: 'maxTimeMS', args: [5000] };

const pageQuery = (
  overrides: Partial<GoGoPassMembersPageQuery> = {},
): GoGoPassMembersPageQuery => ({
  countrySet: 'all',
  environment: 'production',
  search: '',
  page: 1,
  limit: 20,
  ...overrides,
});

describe('MongoAdminGoGoPassAdapter: the queries main sent (#6402 Part 9b)', () => {
  describe('listMembers (the summary)', () => {
    it("sends main's pipeline for head office, bounded at 5 seconds, and runs it with exec", async () => {
      const memberships = recordingModel();
      await adapterWith({ memberships: memberships.model }).listMembers(
        'all',
        'production',
      );
      expectSent(memberships.queries, [
        [
          {
            method: 'aggregate',
            args: [
              [
                { $match: memberSet('production') },
                lookup({ anonymized_at: null }),
                UNWIND,
                { $project: MEMBER_FIELDS },
              ],
              BOUND,
            ],
          },
          EXEC,
        ],
      ]);
    });

    it("puts a country team's markets in the join, with the null market when the home market is in the set, and reads the sandbox set", async () => {
      const memberships = recordingModel();
      await adapterWith({ memberships: memberships.model }).listMembers(
        ['VN', 'TH'],
        'sandbox',
      );
      expectSent(memberships.queries, [
        [
          {
            method: 'aggregate',
            args: [
              [
                { $match: memberSet('sandbox') },
                lookup({
                  anonymized_at: null,
                  market: { $in: ['VN', 'TH', null] },
                }),
                UNWIND,
                { $project: MEMBER_FIELDS },
              ],
              BOUND,
            ],
          },
          EXEC,
        ],
      ]);
    });

    it('answers each row without a store type: the member id as text, every other field as stored', async () => {
      const memberships = recordingModel([
        {
          user_id: new Types.ObjectId(HEX_A),
          provider_status: 'active',
          user: {},
        },
      ]);
      await expect(
        adapterWith({ memberships: memberships.model }).listMembers(
          'all',
          'production',
        ),
      ).resolves.toStrictEqual([
        { user_id: HEX_A, provider_status: 'active', user: {} },
      ]);
    });
  });

  describe('pageMembers (the members table)', () => {
    it("sends main's pipeline with no search and no status: the first page of 20", async () => {
      const memberships = recordingModel([{ data: [], total: [] }]);
      await adapterWith({ memberships: memberships.model }).pageMembers(
        pageQuery(),
      );
      expectSent(memberships.queries, [
        [
          {
            method: 'aggregate',
            args: [
              [
                { $match: memberSet('production') },
                lookup({ anonymized_at: null }),
                UNWIND,
                SORT,
                facet(0, 20),
              ],
              BOUND,
            ],
          },
          EXEC,
        ],
      ]);
    });

    it('narrows the set clause to the status in its own place, matches a search that is not an id by username alone, and skips to the page', async () => {
      const memberships = recordingModel([{ data: [], total: [] }]);
      await adapterWith({ memberships: memberships.model }).pageMembers(
        pageQuery({
          countrySet: ['TH'],
          environment: 'sandbox',
          status: 'cancelled',
          search: 'Abc.',
          page: 3,
          limit: 7,
        }),
      );
      expectSent(memberships.queries, [
        [
          {
            method: 'aggregate',
            args: [
              [
                {
                  $match: {
                    source: 'revenuecat',
                    provider_entitlement_id: 'gogopass',
                    provider_environment: 'sandbox',
                    provider_status: 'cancelled',
                  },
                },
                lookup({ anonymized_at: null, market: { $in: ['TH', null] } }),
                UNWIND,
                {
                  $match: {
                    $or: [
                      { 'user.username': { $regex: 'Abc\\.', $options: 'i' } },
                    ],
                  },
                },
                SORT,
                facet(14, 7),
              ],
              BOUND,
            ],
          },
          EXEC,
        ],
      ]);
    });

    it('also matches the member id for a search of 24 hex characters, the id in lower case', async () => {
      const memberships = recordingModel([{ data: [], total: [] }]);
      await adapterWith({ memberships: memberships.model }).pageMembers(
        pageQuery({ search: HEX_A.toUpperCase() }),
      );
      expectSent(memberships.queries, [
        [
          {
            method: 'aggregate',
            args: [
              [
                { $match: memberSet('production') },
                lookup({ anonymized_at: null }),
                UNWIND,
                {
                  $match: {
                    $or: [
                      {
                        'user.username': {
                          $regex: HEX_A.toUpperCase(),
                          $options: 'i',
                        },
                      },
                      { user_id: new Types.ObjectId(HEX_A) },
                    ],
                  },
                },
                SORT,
                facet(0, 20),
              ],
              BOUND,
            ],
          },
          EXEC,
        ],
      ]);
    });

    it('answers the rows of the data facet and the count of the total facet, the member id as text', async () => {
      const memberships = recordingModel([
        {
          data: [
            { user_id: new Types.ObjectId(HEX_B), user: { username: 'b' } },
          ],
          total: [{ count: 9 }],
        },
      ]);
      await expect(
        adapterWith({ memberships: memberships.model }).pageMembers(
          pageQuery(),
        ),
      ).resolves.toStrictEqual({
        rows: [{ user_id: HEX_B, user: { username: 'b' } }],
        total: 9,
      });
    });

    it('answers no rows and a total of 0 when the store answers no facet, or empty ones', async () => {
      for (const answer of [[], [{}], [{ data: [], total: [] }]]) {
        const memberships = recordingModel(answer);
        await expect(
          adapterWith({ memberships: memberships.model }).pageMembers(
            pageQuery(),
          ),
        ).resolves.toStrictEqual({ rows: [], total: 0 });
      }
    });
  });

  describe('findMembership (one member)', () => {
    it("sends main's lean findOne by the member's ObjectId and the set, its projection and its bound", async () => {
      const memberships = recordingModel(null);
      await expect(
        adapterWith({ memberships: memberships.model }).findMembership(
          HEX_A,
          'production',
        ),
      ).resolves.toBeNull();
      expectSent(memberships.queries, [
        [
          {
            method: 'findOne',
            args: [
              {
                user_id: new Types.ObjectId(HEX_A),
                ...memberSet('production'),
              },
            ],
          },
          {
            method: 'select',
            args: [
              'user_id provider_status provider_store start_date end_date original_purchase_at will_renew',
            ],
          },
          LEAN,
          MAX_TIME,
          EXEC,
        ],
      ]);
    });

    it('answers the row without its _id, the member id as text', async () => {
      const memberships = recordingModel({
        _id: new Types.ObjectId(HEX_B),
        user_id: new Types.ObjectId(HEX_A),
        provider_status: 'grace_period',
        will_renew: null,
      });
      await expect(
        adapterWith({ memberships: memberships.model }).findMembership(
          HEX_A,
          'sandbox',
        ),
      ).resolves.toStrictEqual({
        user_id: HEX_A,
        provider_status: 'grace_period',
        will_renew: null,
      });
    });
  });

  describe('waiverRedemptions', () => {
    it("sends main's lean find: one clause per member and month, keys in order, slots 1 and 2", async () => {
      const redemptions = recordingModel();
      await adapterWith({ redemptions: redemptions.model }).waiverRedemptions([
        { user_id: HEX_A, period_start: MONTH_A },
        { user_id: HEX_B, period_start: MONTH_B },
      ]);
      expectSent(redemptions.queries, [
        [
          {
            method: 'find',
            args: [
              {
                $or: [
                  {
                    user_id: new Types.ObjectId(HEX_A),
                    benefit_key: 'withdraw_fee_waiver_v1',
                    period_start: MONTH_A,
                  },
                  {
                    user_id: new Types.ObjectId(HEX_B),
                    benefit_key: 'withdraw_fee_waiver_v1',
                    period_start: MONTH_B,
                  },
                ],
                slot: { $in: [1, 2] },
              },
            ],
          },
          { method: 'select', args: ['user_id discount_amount'] },
          LEAN,
          MAX_TIME,
          EXEC,
        ],
      ]);
    });

    it('builds no query at all for no members', async () => {
      const redemptions = recordingModel();
      await expect(
        adapterWith({ redemptions: redemptions.model }).waiverRedemptions([]),
      ).resolves.toStrictEqual([]);
      expect(redemptions.queries).toEqual([]);
    });

    it('answers each row without its _id, the member id as text', async () => {
      const redemptions = recordingModel([
        {
          _id: new Types.ObjectId(HEX_B),
          user_id: new Types.ObjectId(HEX_A),
          discount_amount: 12.4,
        },
      ]);
      await expect(
        adapterWith({ redemptions: redemptions.model }).waiverRedemptions([
          { user_id: HEX_A, period_start: MONTH_A },
        ]),
      ).resolves.toStrictEqual([{ user_id: HEX_A, discount_amount: 12.4 }]);
    });
  });

  describe('bonusPoints', () => {
    it("sends main's lean find for the members as given, a repeated one included, of both types and the bonus action", async () => {
      const points = recordingModel();
      await adapterWith({ points: points.model }).bonusPoints([
        HEX_A,
        HEX_B,
        HEX_A,
      ]);
      expectSent(points.queries, [
        [
          {
            method: 'find',
            args: [
              {
                user_id: {
                  $in: [
                    new Types.ObjectId(HEX_A),
                    new Types.ObjectId(HEX_B),
                    new Types.ObjectId(HEX_A),
                  ],
                },
                type: { $in: ['add', 'remove'] },
                action: 'quest_task_v2_gogopass_bonus',
              },
            ],
          },
          { method: 'select', args: ['user_id type point'] },
          LEAN,
          MAX_TIME,
          EXEC,
        ],
      ]);
    });

    it('builds no query at all for no members', async () => {
      const points = recordingModel();
      await expect(
        adapterWith({ points: points.model }).bonusPoints([]),
      ).resolves.toStrictEqual([]);
      expect(points.queries).toEqual([]);
    });

    it('answers each row without its _id, the member id as text', async () => {
      const points = recordingModel([
        {
          _id: new Types.ObjectId(HEX_B),
          user_id: new Types.ObjectId(HEX_A),
          type: 'remove',
          point: 3,
        },
      ]);
      await expect(
        adapterWith({ points: points.model }).bonusPoints([HEX_A]),
      ).resolves.toStrictEqual([{ user_id: HEX_A, type: 'remove', point: 3 }]);
    });
  });

  describe('a read that fails', () => {
    const BUILD = new Error('the query cannot be built');
    const RUN = new Error('the store is down');
    const buildThrows = () => {
      throw BUILD;
    };
    const runRejects = () => {
      const query = {
        select: () => query,
        lean: () => query,
        maxTimeMS: () => query,
        exec: () => Promise.reject(RUN),
      };
      return query;
    };
    const READS: Array<
      [
        string,
        keyof Models,
        string,
        (port: AdminGoGoPassPort) => Promise<unknown>,
      ]
    > = [
      [
        'listMembers',
        'memberships',
        'aggregate',
        (p) => p.listMembers('all', 'production'),
      ],
      [
        'pageMembers',
        'memberships',
        'aggregate',
        (p) => p.pageMembers(pageQuery()),
      ],
      [
        'findMembership',
        'memberships',
        'findOne',
        (p) => p.findMembership(HEX_A, 'production'),
      ],
      [
        'waiverRedemptions',
        'redemptions',
        'find',
        (p) => p.waiverRedemptions([{ user_id: HEX_A, period_start: MONTH_A }]),
      ],
      ['bonusPoints', 'points', 'find', (p) => p.bonusPoints([HEX_A])],
    ];

    it.each(READS)(
      '%s rejects with the error of a query that cannot even be built, and does not throw at once',
      async (_name, model, method, read) => {
        const port = adapterWith({ [model]: { [method]: buildThrows } });
        let answer: Promise<unknown> | undefined;
        expect(() => {
          answer = read(port);
        }).not.toThrow();
        await expect(answer).rejects.toBe(BUILD);
      },
    );

    it.each(READS)(
      '%s rejects with the error of a query that fails when it runs',
      async (_name, model, method, read) => {
        const port = adapterWith({ [model]: { [method]: runRejects } });
        await expect(read(port)).rejects.toBe(RUN);
      },
    );
  });
});
