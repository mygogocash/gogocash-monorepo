import { Types } from 'mongoose';

import type { RevenueCatOptions } from 'src/customer-billing/revenuecat.types';
import { MongoCreditScoresAdapter } from './credit-scores.mongo.adapter';
import {
  DEFAULT_CREDIT_SCORE_TIERS,
  type CreditScoreListQuery,
  type CreditScoresPort,
  type ScoreChangeInput,
} from './credit-scores.port';

/**
 * #6402 Parts 23a and 23b: what each read and write of the MongoDB adapter
 * sends, written out from `CreditScoresService` on main before the move: the
 * model, the method, the filters and updates with their keys in the same
 * order, the options, projections, sorts, windows, `maxTimeMS`, the lean
 * flag, `.exec()` (or none, where the service awaited the query itself) and
 * the pipelines, step by step. The recordings replay the same commands on a
 * real replica set; this runs them in CI, where the recordings do not run,
 * and it alone sees key order, which the recordings compare without.
 *
 * It also pins when a read is sent and how it fails to be built (#6819
 * review F1, #6848 review I3): each read is sent as the method is called,
 * before its promise is awaited, and a read whose query cannot be built
 * throws at once, never a rejected promise, as the service's inline query
 * did inside its `Promise.all` lists.
 */

type Step = { method: string; args: unknown[] };
type Model = Record<string, (...args: unknown[]) => unknown>;

/** A model that records each query it builds, step by step, and answers `answer` when run. */
function recordingModel(answer: unknown = []) {
  const queries: Step[][] = [];
  const start = (method: string, args: unknown[]) => {
    const steps: Step[] = [{ method, args }];
    queries.push(steps);
    const query: Record<string, unknown> = {};
    for (const name of [
      'select',
      'sort',
      'skip',
      'limit',
      'maxTimeMS',
      'lean',
    ]) {
      query[name] = (...a: unknown[]) => {
        steps.push({ method: name, args: a });
        return query;
      };
    }
    query.exec = (...a: unknown[]) => {
      steps.push({ method: 'exec', args: a });
      return Promise.resolve(answer);
    };
    query.then = (...a: Array<(value: unknown) => unknown>) => {
      steps.push({ method: 'then', args: [] });
      return Promise.resolve(answer).then(...a);
    };
    return query;
  };
  const model: Model = {};
  for (const method of [
    'find',
    'findOne',
    'findById',
    'countDocuments',
    'aggregate',
    'findOneAndUpdate',
    'updateOne',
  ]) {
    model[method] = (...args: unknown[]) => start(method, args);
  }
  // `Model.create` answers a promise of the new document, not a query.
  model.create = (...args: unknown[]) => {
    queries.push([{ method: 'create', args }]);
    return Promise.resolve(answer);
  };
  return { queries, model };
}

type Models = {
  users: Model;
  configs: Model;
  audits: Model;
  conversions: Model;
  memberships: Model;
};

function adapterWith(models: Partial<Models>): CreditScoresPort {
  return new MongoCreditScoresAdapter(
    (models.users ?? {}) as never,
    (models.configs ?? {}) as never,
    (models.audits ?? {}) as never,
    (models.conversions ?? {}) as never,
    (models.memberships ?? {}) as never,
  );
}

/** The same values and types, and the same keys in the same order. */
function expectSent(actual: Step[][], expected: Step[][]): void {
  expect(actual).toStrictEqual(expected);
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
}

const HEX = 'c5a100000000000000000007';
const START = new Date('2026-10-31T17:00:00.000Z');
const LEAN: Step = { method: 'lean', args: [] };
const EXEC: Step = { method: 'exec', args: [] };

/* ---- main's literals (`credit-scores.service.ts` before #6402 Part 23a) ---- */

/** Every filter of the list, in the order `listFilter` set them. */
const FULL_QUERY: CreditScoreListQuery = {
  countrySet: ['VN', 'TH'],
  search: ' A.b ',
  tier: ' Gold ',
  minScore: 10,
  maxScore: 20,
};
const FULL_FILTER = {
  $or: [
    { email: { $regex: 'A\\.b', $options: 'i' } },
    { username: { $regex: 'A\\.b', $options: 'i' } },
  ],
  credit_tier: { $eq: 'Gold' },
  credit_score: { $gte: 10, $lte: 20 },
  market: { $in: ['VN', 'TH', null] },
};
const LIST_FIELDS = 'email username credit_score credit_tier createdAt';
const TIER_GROUP = { $group: { _id: '$credit_tier', count: { $sum: 1 } } };
const SPEND_GROUP = { $group: { _id: null, total: { $sum: '$sale_amount' } } };
const BEFORE_FIELDS = { _id: 0, new_score: 1, new_tier: 1, createdAt: 1 };
const ROW_FIELDS = {
  _id: 0,
  previous_score: 1,
  previous_tier: 1,
  new_score: 1,
  new_tier: 1,
  createdAt: 1,
};

describe('MongoCreditScoresAdapter: the queries main sent (#6402 Part 23a)', () => {
  describe('the list filter', () => {
    it.each<[string, CreditScoreListQuery, Record<string, unknown>]>([
      ['no filter, every market', { countrySet: 'all' }, {}],
      ['every filter, a mixed market set', FULL_QUERY, FULL_FILTER],
      [
        'tier none',
        { countrySet: 'all', tier: 'none' },
        { credit_tier: { $in: ['none', null] } },
      ],
      [
        'a minimum alone',
        { countrySet: ['SG'], minScore: 5 },
        { credit_score: { $gte: 5 }, market: { $in: ['SG'] } },
      ],
      [
        'a maximum alone, and a search of spaces',
        { countrySet: [], search: '  ', maxScore: 0 },
        {
          $or: [
            { email: { $regex: '', $options: 'i' } },
            { username: { $regex: '', $options: 'i' } },
          ],
          credit_score: { $lte: 0 },
          market: { $in: [] },
        },
      ],
      [
        'an empty search and an empty tier',
        { countrySet: 'all', search: '', tier: '' },
        {},
      ],
    ])('%s', async (_name, query, filter) => {
      const users = recordingModel([]);
      await adapterWith({ users: users.model }).countMembers(query);

      expectSent(users.queries, [
        [{ method: 'countDocuments', args: [filter] }, EXEC],
      ]);
    });
  });

  it('listMembers: find, the list fields, the highest score first, skip, limit, lean, exec', async () => {
    const users = recordingModel([]);
    await adapterWith({ users: users.model }).listMembers(FULL_QUERY, {
      skip: 40,
      limit: 20,
    });

    expectSent(users.queries, [
      [
        { method: 'find', args: [FULL_FILTER] },
        { method: 'select', args: [LIST_FIELDS] },
        { method: 'sort', args: [{ credit_score: -1 }] },
        { method: 'skip', args: [40] },
        { method: 'limit', args: [20] },
        LEAN,
        EXEC,
      ],
    ]);
  });

  it('countMembers: countDocuments of the filter, exec', async () => {
    const users = recordingModel(0);
    await adapterWith({ users: users.model }).countMembers(FULL_QUERY);

    expectSent(users.queries, [
      [{ method: 'countDocuments', args: [FULL_FILTER] }, EXEC],
    ]);
  });

  it('countMembersPerTier: the filter as a $match, the stored tier as a $group, maxTimeMS 5000, exec', async () => {
    const users = recordingModel([]);
    const { tier: _tier, ...countQuery } = FULL_QUERY;
    const { credit_tier: _creditTier, ...countFilter } = FULL_FILTER;
    await adapterWith({ users: users.model }).countMembersPerTier(countQuery);

    expectSent(users.queries, [
      [
        {
          method: 'aggregate',
          args: [[{ $match: countFilter }, TIER_GROUP], { maxTimeMS: 5000 }],
        },
        EXEC,
      ],
    ]);
  });

  it('countMembersPerTier: one entry per group, the stored tier as text, a null group as null, a count as a whole number', async () => {
    const users = recordingModel([
      { _id: 'Gold', count: 2 },
      { _id: null, count: 3 },
      { _id: new Types.ObjectId(HEX), count: 1 },
      { _id: 7, count: '4' },
    ]);

    await expect(
      adapterWith({ users: users.model }).countMembersPerTier({
        countrySet: 'all',
      }),
    ).resolves.toStrictEqual([
      { tier: 'Gold', count: 2 },
      { tier: null, count: 3 },
      { tier: HEX, count: 1 },
      { tier: '7', count: 4 },
    ]);
  });

  it('listMatchedMemberIds: find, _id alone, the highest id first, 100, maxTimeMS 5000, lean, awaited with no exec', async () => {
    const users = recordingModel([{ _id: new Types.ObjectId(HEX) }]);
    const { tier: _tier, ...countQuery } = FULL_QUERY;
    const { credit_tier: _creditTier, ...countFilter } = FULL_FILTER;

    const ids = await adapterWith({ users: users.model }).listMatchedMemberIds(
      countQuery,
    );

    expect(ids).toStrictEqual([HEX]);
    expectSent(users.queries, [
      [
        { method: 'find', args: [countFilter] },
        { method: 'select', args: ['_id'] },
        { method: 'sort', args: [{ _id: -1 }] },
        { method: 'limit', args: [100] },
        { method: 'maxTimeMS', args: [5000] },
        LEAN,
        { method: 'then', args: [] },
      ],
    ]);
  });

  it('findConfig: findOne with no filter, lean, exec', async () => {
    const configs = recordingModel(null);
    await adapterWith({ configs: configs.model }).findConfig();

    expectSent(configs.queries, [
      [{ method: 'findOne', args: [] }, LEAN, EXEC],
    ]);
  });

  it.each(['findDetailMember', 'findAuditMember'] as const)(
    '%s: findById of the store id, lean, exec',
    async (method) => {
      const users = recordingModel(null);
      await adapterWith({ users: users.model })[method](HEX);

      expectSent(users.queries, [
        [{ method: 'findById', args: [new Types.ObjectId(HEX)] }, LEAN, EXEC],
      ]);
      expect(users.queries[0][0].args[0]).toBeInstanceOf(Types.ObjectId);
    },
  );

  it("listScoreChanges: find by the member's store id, the newest first, lean, exec", async () => {
    const audits = recordingModel([]);
    await adapterWith({ audits: audits.model }).listScoreChanges(HEX);

    expectSent(audits.queries, [
      [
        { method: 'find', args: [{ user_id: new Types.ObjectId(HEX) }] },
        { method: 'sort', args: [{ createdAt: -1 }] },
        LEAN,
        EXEC,
      ],
    ]);
  });

  it('findHistoryMember: findById of the store id, the four history fields, lean, exec', async () => {
    const users = recordingModel(null);
    await adapterWith({ users: users.model }).findHistoryMember(HEX);

    expectSent(users.queries, [
      [
        { method: 'findById', args: [new Types.ObjectId(HEX)] },
        {
          method: 'select',
          args: ['createdAt credit_score credit_tier market'],
        },
        LEAN,
        EXEC,
      ],
    ]);
  });

  it('findScoreChangeBefore: findOne before the start, the newest and the higher id first, its three fields, lean, exec', async () => {
    const audits = recordingModel(null);
    await adapterWith({ audits: audits.model }).findScoreChangeBefore(
      HEX,
      START,
    );

    expectSent(audits.queries, [
      [
        {
          method: 'findOne',
          args: [
            { user_id: new Types.ObjectId(HEX), createdAt: { $lt: START } },
          ],
        },
        { method: 'sort', args: [{ createdAt: -1, _id: -1 }] },
        { method: 'select', args: [BEFORE_FIELDS] },
        LEAN,
        EXEC,
      ],
    ]);
  });

  it('listScoreChangesFrom: find from the start on, the oldest and the lower id first, its five fields, lean, exec', async () => {
    const audits = recordingModel([]);
    await adapterWith({ audits: audits.model }).listScoreChangesFrom(
      HEX,
      START,
    );

    expectSent(audits.queries, [
      [
        {
          method: 'find',
          args: [
            { user_id: new Types.ObjectId(HEX), createdAt: { $gte: START } },
          ],
        },
        { method: 'sort', args: [{ createdAt: 1, _id: 1 }] },
        { method: 'select', args: [ROW_FIELDS] },
        LEAN,
        EXEC,
      ],
    ]);
  });

  it('findScoredMember: findById of the id text as given, lean, exec', async () => {
    const users = recordingModel(null);
    await adapterWith({ users: users.model }).findScoredMember(HEX);

    expectSent(users.queries, [
      [{ method: 'findById', args: [HEX] }, LEAN, EXEC],
    ]);
  });

  it("countConversions and sumConversionSpend: the member's store id, a count and a $sum of sale_amount with no options, exec", async () => {
    const conversions = recordingModel([]);
    const adapter = adapterWith({ conversions: conversions.model });
    await adapter.countConversions(HEX);
    await adapter.sumConversionSpend(HEX);

    expectSent(conversions.queries, [
      [
        {
          method: 'countDocuments',
          args: [{ user_id: new Types.ObjectId(HEX) }],
        },
        EXEC,
      ],
      [
        {
          method: 'aggregate',
          args: [
            [{ $match: { user_id: new Types.ObjectId(HEX) } }, SPEND_GROUP],
          ],
        },
        EXEC,
      ],
    ]);
  });

  it.each<[string, unknown, number]>([
    ['the total of the one group', [{ total: 350.5 }], 350.5],
    ['0 for no group', [], 0],
    ['0 for a group with no total', [{}], 0],
  ])('sumConversionSpend answers %s', async (_name, answer, sum) => {
    const conversions = recordingModel(answer);

    await expect(
      adapterWith({ conversions: conversions.model }).sumConversionSpend(HEX),
    ).resolves.toBe(sum);
  });

  it('countReferredMembers: countDocuments of referred_by as the text given, exec', async () => {
    const users = recordingModel(0);
    await adapterWith({ users: users.model }).countReferredMembers(HEX);

    expectSent(users.queries, [
      [{ method: 'countDocuments', args: [{ referred_by: HEX }] }, EXEC],
    ]);
  });
});

/* ---- main's literals (`credit-scores.service.ts` before #6402 Part 23b) ---- */

const MEMBER = () => new Types.ObjectId(HEX);
const BOOST_AT = new Date('2026-11-15T05:00:00.000Z');
/** The RevenueCat terms of the boost (synthetic). */
const TERMS = {
  acceptedEnvironment: 'production',
  entitlementId: 'gogopass',
  productIds: ['gogopass_annual_v2', 'gogopass_monthly_v2'],
  tierId: 'c5a600000000000000000003',
} as unknown as RevenueCatOptions;
/** `revenueCatBenefitMembershipFilter(TERMS, BOOST_AT)` as main sent it, after the member. */
const BOOST_FILTER = {
  user_id: MEMBER(),
  end_date: { $gt: BOOST_AT },
  last_verified_at: { $gte: new Date('2026-11-14T05:00:00.000Z') },
  provider_entitlement_id: 'gogopass',
  provider_environment: 'production',
  provider_product_id: { $in: ['gogopass_annual_v2', 'gogopass_monthly_v2'] },
  source: 'revenuecat',
  start_date: { $lte: BOOST_AT },
  status: 'active',
  tier_id: 'c5a600000000000000000003',
};
const CHANGE: ScoreChangeInput = {
  previous_score: 420,
  new_score: 650,
  previous_tier: 'Silver',
  new_tier: 'Gold',
  change_type: 'manual_override',
  reason: 'Synthetic reason',
  admin_id: 'synthetic-admin',
  admin_label: 'admin@example.invalid',
  admin_role: 'approver',
  score_breakdown: {},
};
/** A whole stored member, with fields no Part 23b read hands on. */
const WHOLE_MEMBER = {
  _id: MEMBER(),
  email: 'member@example.invalid',
  username: 'member',
  credit_score: 420,
  credit_tier: 'Silver',
  market: 'TH',
  anonymized_at: null,
  email_verified: true,
  mobile: 'synthetic-mobile',
  birthdate: '1990-01-02',
  id_firebase: 'synthetic-firebase',
  createdAt: START,
  __v: 0,
};

describe('MongoCreditScoresAdapter: the writes and the reads main sent for them (#6402 Part 23b)', () => {
  it('saveConfig: findOneAndUpdate of the one config, the patch under $set as given, returnDocument after, upsert; lean, exec', async () => {
    const configs = recordingModel(null);
    const patch = {
      tiers: [
        {
          name: 'Low',
          min_score: 0,
          max_score: 1000,
          color: '#101010',
          benefits: [],
          benefit_keys: [],
        },
      ],
      weights: { conversion_count: 1 },
      max_score: 1000,
    };

    await adapterWith({ configs: configs.model }).saveConfig(patch);

    expectSent(configs.queries, [
      [
        {
          method: 'findOneAndUpdate',
          args: [
            {},
            { $set: patch },
            { returnDocument: 'after', upsert: true },
          ],
        },
        LEAN,
        EXEC,
      ],
    ]);
    const update = configs.queries[0][0].args[1] as { $set: unknown };
    expect(update.$set).toBe(patch);
  });

  it('saveConfig: partial patch without tiers sets $setOnInsert default four tiers (#5285)', async () => {
    const configs = recordingModel(null);
    const patch = { weights: { conversion_count: 1 } };

    await adapterWith({ configs: configs.model }).saveConfig(patch);

    expectSent(configs.queries, [
      [
        {
          method: 'findOneAndUpdate',
          args: [
            {},
            {
              $set: patch,
              $setOnInsert: { tiers: DEFAULT_CREDIT_SCORE_TIERS },
            },
            { returnDocument: 'after', upsert: true },
          ],
        },
        LEAN,
        EXEC,
      ],
    ]);
  });

  it.each<[string, unknown, unknown]>([
    [
      'the saved bands, weights and ceiling, and nothing else',
      {
        _id: MEMBER(),
        tiers: [],
        weights: { total_spend: 1 },
        max_score: 900,
        createdAt: START,
        __v: 0,
      },
      { tiers: [], weights: { total_spend: 1 }, max_score: 900 },
    ],
    ['null for no row', null, null],
  ])('saveConfig answers %s', async (_name, row, answer) => {
    const configs = recordingModel(row);

    await expect(
      adapterWith({ configs: configs.model }).saveConfig({ max_score: 900 }),
    ).resolves.toStrictEqual(answer);
  });

  it.each<[string, (port: CreditScoresPort) => Promise<unknown>]>([
    ['findOverrideMember', (port) => port.findOverrideMember(HEX)],
    ['findRatedMember', (port) => port.findRatedMember(HEX)],
    ['findCurrentScore', (port) => port.findCurrentScore(HEX)],
  ])(
    '%s: findById of the member as a store id, lean, exec',
    async (_method, read) => {
      const users = recordingModel(null);

      await read(adapterWith({ users: users.model }));

      expectSent(users.queries, [
        [{ method: 'findById', args: [MEMBER()] }, LEAN, EXEC],
      ]);
    },
  );

  it.each<[string, (port: CreditScoresPort) => Promise<unknown>, unknown]>([
    [
      'findOverrideMember: the market, the erasure stamp, the score and the tier',
      (port) => port.findOverrideMember(HEX),
      {
        market: 'TH',
        anonymized_at: null,
        credit_score: 420,
        credit_tier: 'Silver',
      },
    ],
    [
      'findRatedMember: the score, the tier and the profile checks',
      (port) => port.findRatedMember(HEX),
      {
        credit_score: 420,
        credit_tier: 'Silver',
        email_verified: true,
        mobile: 'synthetic-mobile',
        username: 'member',
        birthdate: '1990-01-02',
      },
    ],
    [
      'findCurrentScore: the score and the tier',
      (port) => port.findCurrentScore(HEX),
      { credit_score: 420, credit_tier: 'Silver' },
    ],
  ])('%s, from a whole member, and null for none', async (_name, read, row) => {
    await expect(
      read(adapterWith({ users: recordingModel(WHOLE_MEMBER).model })),
    ).resolves.toStrictEqual(row);
    await expect(
      read(adapterWith({ users: recordingModel(null).model })),
    ).resolves.toBeNull();
  });

  it('the member reads read each field by name, so a Mongoose document gives the same row as a lean one (#4786)', async () => {
    const document = Object.create({
      market: 'TH',
      anonymized_at: START,
      credit_score: 420,
      credit_tier: 'Silver',
    }) as object;

    await expect(
      adapterWith({
        users: recordingModel(document).model,
      }).findOverrideMember(HEX),
    ).resolves.toStrictEqual({
      market: 'TH',
      anonymized_at: START,
      credit_score: 420,
      credit_tier: 'Silver',
    });
  });

  it('setOverrideScore: updateOne of the member as a store id and not erased, $set of the score then the tier, exec', async () => {
    const users = recordingModel({ matchedCount: 1 });

    await adapterWith({ users: users.model }).setOverrideScore(HEX, {
      credit_score: 650,
      credit_tier: 'Gold',
    });

    expectSent(users.queries, [
      [
        {
          method: 'updateOne',
          args: [
            { _id: MEMBER(), anonymized_at: null },
            { $set: { credit_score: 650, credit_tier: 'Gold' } },
          ],
        },
        EXEC,
      ],
    ]);
  });

  it('setCalculatedScore: updateOne of the member as a store id, the score then the tier held, $set of the score then the tier, exec', async () => {
    const users = recordingModel({ matchedCount: 1 });

    await adapterWith({ users: users.model }).setCalculatedScore(
      HEX,
      { credit_score: null, credit_tier: 'none' },
      { credit_score: 63, credit_tier: 'Bronze' },
    );

    expectSent(users.queries, [
      [
        {
          method: 'updateOne',
          args: [
            { _id: MEMBER(), credit_score: null, credit_tier: 'none' },
            { $set: { credit_score: 63, credit_tier: 'Bronze' } },
          ],
        },
        EXEC,
      ],
    ]);
  });

  it.each<[string, unknown, string]>([
    [
      'a matched row, changed',
      { matchedCount: 1, modifiedCount: 1 },
      'written',
    ],
    [
      'a matched row that already held the values',
      { matchedCount: 1, modifiedCount: 0 },
      'written',
    ],
    ['no matched row', { matchedCount: 0, modifiedCount: 0 }, 'stale'],
  ])('a score write answers %s as %s', async (_name, result, named) => {
    const next = { credit_score: 1, credit_tier: 'none' };
    const held = { credit_score: null, credit_tier: null };

    await expect(
      adapterWith({
        users: recordingModel(result).model,
      }).setOverrideScore(HEX, next),
    ).resolves.toBe(named);
    await expect(
      adapterWith({
        users: recordingModel(result).model,
      }).setCalculatedScore(HEX, held, next),
    ).resolves.toBe(named);
  });

  it('addScoreChange: create of one row, the member as a store id first, then the change as given', async () => {
    const audits = recordingModel({ toObject: () => ({}) });

    await adapterWith({ audits: audits.model }).addScoreChange(HEX, CHANGE);

    expectSent(audits.queries, [
      [{ method: 'create', args: [{ user_id: MEMBER(), ...CHANGE }] }],
    ]);
  });

  it('addScoreChange answers the new document as an object, every store id as text, its keys in order', async () => {
    const stored = {
      user_id: MEMBER(),
      previous_score: 420,
      reason: 'Synthetic reason',
      score_breakdown: { nested: MEMBER() },
      _id: new Types.ObjectId('c5a200000000000000000001'),
      createdAt: START,
      __v: 0,
    };
    const audits = recordingModel({ toObject: () => stored });

    const added = await adapterWith({ audits: audits.model }).addScoreChange(
      HEX,
      CHANGE,
    );

    expectSent(
      [[added]] as never,
      [
        [
          {
            user_id: HEX,
            previous_score: 420,
            reason: 'Synthetic reason',
            score_breakdown: { nested: HEX },
            _id: 'c5a200000000000000000001',
            createdAt: START,
            __v: 0,
          },
        ],
      ] as never,
    );
  });

  it('findBoostMembership: findOne of the member as a store id, then the RevenueCat filter of the terms at the instant, lean, exec', async () => {
    const memberships = recordingModel(null);

    await adapterWith({
      memberships: memberships.model,
    }).findBoostMembership(HEX, TERMS, BOOST_AT);

    expectSent(memberships.queries, [
      [{ method: 'findOne', args: [BOOST_FILTER] }, LEAN, EXEC],
    ]);
  });

  it('findBoostMembership: terms with no tier read no row', async () => {
    const memberships = recordingModel(null);

    await adapterWith({
      memberships: memberships.model,
    }).findBoostMembership(
      HEX,
      { ...TERMS, tierId: '' } as RevenueCatOptions,
      BOOST_AT,
    );

    expectSent(memberships.queries, [
      [
        {
          method: 'findOne',
          args: [{ user_id: MEMBER(), _id: { $exists: false } }],
        },
        LEAN,
        EXEC,
      ],
    ]);
  });

  it('findBoostMembership answers the row whole, every store id as text, and null for none', async () => {
    const row = {
      _id: new Types.ObjectId('c5a500000000000000000001'),
      user_id: MEMBER(),
      tier_id: new Types.ObjectId('c5a600000000000000000003'),
      provider_entitlement_periods: [
        { tier_id: new Types.ObjectId('c5a600000000000000000003') },
      ],
      end_date: BOOST_AT,
    };

    await expect(
      adapterWith({
        memberships: recordingModel(row).model,
      }).findBoostMembership(HEX, TERMS, BOOST_AT),
    ).resolves.toStrictEqual({
      _id: 'c5a500000000000000000001',
      user_id: HEX,
      tier_id: 'c5a600000000000000000003',
      provider_entitlement_periods: [{ tier_id: 'c5a600000000000000000003' }],
      end_date: BOOST_AT,
    });
    await expect(
      adapterWith({
        memberships: recordingModel(null).model,
      }).findBoostMembership(HEX, TERMS, BOOST_AT),
    ).resolves.toBeNull();
  });

  it('findLatestScoreChange: findOne of the member as a store id, the newest createdAt then the highest id, lean, exec; the kind and the score set', async () => {
    const audits = recordingModel({
      _id: MEMBER(),
      change_type: 'manual_override',
      new_score: 650,
      reason: 'not read',
    });

    await expect(
      adapterWith({ audits: audits.model }).findLatestScoreChange(HEX),
    ).resolves.toStrictEqual({
      change_type: 'manual_override',
      new_score: 650,
    });
    expectSent(audits.queries, [
      [
        { method: 'findOne', args: [{ user_id: MEMBER() }] },
        { method: 'sort', args: [{ createdAt: -1, _id: -1 }] },
        LEAN,
        EXEC,
      ],
    ]);
  });

  it('countConversionsSince: countDocuments of the member as a store id from the start on, exec', async () => {
    const conversions = recordingModel(4);

    await expect(
      adapterWith({ conversions: conversions.model }).countConversionsSince(
        HEX,
        START,
      ),
    ).resolves.toBe(4);
    expectSent(conversions.queries, [
      [
        {
          method: 'countDocuments',
          args: [{ user_id: MEMBER(), createdAt: { $gte: START } }],
        },
        EXEC,
      ],
    ]);
  });

  it('sumConversionSpendSince: a $match of the member as a store id from the start on, a $group of the sale amounts, exec', async () => {
    const conversions = recordingModel([]);

    await adapterWith({
      conversions: conversions.model,
    }).sumConversionSpendSince(HEX, START);

    expectSent(conversions.queries, [
      [
        {
          method: 'aggregate',
          args: [
            [
              {
                $match: { user_id: MEMBER(), createdAt: { $gte: START } },
              },
              SPEND_GROUP,
            ],
          ],
        },
        EXEC,
      ],
    ]);
  });

  it.each<[string, unknown, number]>([
    ['the total of the one group', [{ total: 350.5 }], 350.5],
    ['0 for no group', [], 0],
    ['0 for a group with no total', [{}], 0],
  ])('sumConversionSpendSince answers %s', async (_name, answer, sum) => {
    await expect(
      adapterWith({
        conversions: recordingModel(answer).model,
      }).sumConversionSpendSince(HEX, START),
    ).resolves.toBe(sum);
  });
});

/** Each read, its model and how to call it. */
const READS: Array<
  [keyof CreditScoresPort, keyof Models, (port: CreditScoresPort) => unknown]
> = [
  [
    'listMembers',
    'users',
    (p) => p.listMembers(FULL_QUERY, { skip: 0, limit: 1 }),
  ],
  ['countMembers', 'users', (p) => p.countMembers(FULL_QUERY)],
  [
    'countMembersPerTier',
    'users',
    (p) => p.countMembersPerTier({ countrySet: 'all' }),
  ],
  [
    'listMatchedMemberIds',
    'users',
    (p) => p.listMatchedMemberIds({ countrySet: 'all' }),
  ],
  ['findConfig', 'configs', (p) => p.findConfig()],
  ['findDetailMember', 'users', (p) => p.findDetailMember(HEX)],
  ['findAuditMember', 'users', (p) => p.findAuditMember(HEX)],
  ['listScoreChanges', 'audits', (p) => p.listScoreChanges(HEX)],
  ['findHistoryMember', 'users', (p) => p.findHistoryMember(HEX)],
  [
    'findScoreChangeBefore',
    'audits',
    (p) => p.findScoreChangeBefore(HEX, START),
  ],
  ['listScoreChangesFrom', 'audits', (p) => p.listScoreChangesFrom(HEX, START)],
  ['findScoredMember', 'users', (p) => p.findScoredMember(HEX)],
  ['countConversions', 'conversions', (p) => p.countConversions(HEX)],
  ['sumConversionSpend', 'conversions', (p) => p.sumConversionSpend(HEX)],
  ['countReferredMembers', 'users', (p) => p.countReferredMembers(HEX)],
  // Part 23b
  ['saveConfig', 'configs', (p) => p.saveConfig({ max_score: 1000 })],
  ['findOverrideMember', 'users', (p) => p.findOverrideMember(HEX)],
  [
    'setOverrideScore',
    'users',
    (p) => p.setOverrideScore(HEX, { credit_score: 1, credit_tier: 'none' }),
  ],
  ['findRatedMember', 'users', (p) => p.findRatedMember(HEX)],
  [
    'findBoostMembership',
    'memberships',
    (p) => p.findBoostMembership(HEX, TERMS, BOOST_AT),
  ],
  ['findLatestScoreChange', 'audits', (p) => p.findLatestScoreChange(HEX)],
  [
    'setCalculatedScore',
    'users',
    (p) =>
      p.setCalculatedScore(
        HEX,
        { credit_score: null, credit_tier: null },
        { credit_score: 1, credit_tier: 'none' },
      ),
  ],
  ['findCurrentScore', 'users', (p) => p.findCurrentScore(HEX)],
  [
    'countConversionsSince',
    'conversions',
    (p) => p.countConversionsSince(HEX, START),
  ],
  [
    'sumConversionSpendSince',
    'conversions',
    (p) => p.sumConversionSpendSince(HEX, START),
  ],
];

/** Part 23b's one write that is not a query: `Model.create`. */
const ADD_CHANGE: (port: CreditScoresPort) => unknown = (p) =>
  p.addScoreChange(HEX, CHANGE);

describe('MongoCreditScoresAdapter: when a read or write is sent, and one that cannot be built (#6402 Parts 23a and 23b)', () => {
  it.each(READS)(
    '%s is sent as it is called, before its promise is awaited',
    (_method, store, read) => {
      const recording = recordingModel([]);

      void (read(
        adapterWith({ [store]: recording.model }),
      ) as Promise<unknown>);

      const steps = recording.queries[0].map((step) => step.method);
      expect(steps[steps.length - 1]).toMatch(/^(exec|then)$/);
    },
  );

  it('addScoreChange is sent as it is called, before its promise is awaited', () => {
    const recording = recordingModel({ toObject: () => ({}) });

    void (ADD_CHANGE(
      adapterWith({ audits: recording.model }),
    ) as Promise<unknown>);

    expect(recording.queries.map((query) => query[0].method)).toStrictEqual([
      'create',
    ]);
  });

  it.each(READS)(
    '%s throws at once, with no promise, when its query cannot be built',
    (_method, store, read) => {
      const broken = new Error('cannot build');
      const model: Model = {};
      for (const method of [
        'find',
        'findOne',
        'findById',
        'countDocuments',
        'aggregate',
        'findOneAndUpdate',
        'updateOne',
      ]) {
        model[method] = () => {
          throw broken;
        };
      }

      // A promise it hands back instead is caught here, so an `async` method
      // fails this assertion rather than crashing the worker on a rejection
      // nobody awaits.
      let outcome: unknown = 'nothing';
      try {
        const answer = read(
          adapterWith({ [store]: model }),
        ) as Promise<unknown>;
        outcome = 'a promise';
        void answer.catch(() => undefined);
      } catch (error) {
        outcome = error;
      }

      expect(outcome).toBe(broken);
    },
  );

  it('addScoreChange throws at once, with no promise, when its row cannot be built', () => {
    const broken = new Error('cannot build');
    const model: Model = {
      create: () => {
        throw broken;
      },
    };

    let outcome: unknown = 'nothing';
    try {
      const answer = ADD_CHANGE(
        adapterWith({ audits: model }),
      ) as Promise<unknown>;
      outcome = 'a promise';
      void answer.catch(() => undefined);
    } catch (error) {
      outcome = error;
    }

    expect(outcome).toBe(broken);
  });
});
