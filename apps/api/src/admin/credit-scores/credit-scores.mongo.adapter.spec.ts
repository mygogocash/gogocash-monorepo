import { Types } from 'mongoose';

import { MongoCreditScoresAdapter } from './credit-scores.mongo.adapter';
import type {
  CreditScoreListQuery,
  CreditScoresPort,
} from './credit-scores.port';

/**
 * #6402 Part 23a: what each read of the MongoDB adapter sends, written out
 * from `CreditScoresService` on main before the move: the model, the method,
 * the filters with their keys in the same order, the projections, sorts,
 * windows, `maxTimeMS`, the lean flag, `.exec()` (or none, where the service
 * awaited the query itself) and the pipelines, step by step. The recordings
 * replay the same commands on a real replica set; this runs them in CI.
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
  ]) {
    model[method] = (...args: unknown[]) => start(method, args);
  }
  return { queries, model };
}

type Models = {
  users: Model;
  configs: Model;
  audits: Model;
  conversions: Model;
};

function adapterWith(models: Partial<Models>): CreditScoresPort {
  return new MongoCreditScoresAdapter(
    (models.users ?? {}) as never,
    (models.configs ?? {}) as never,
    (models.audits ?? {}) as never,
    (models.conversions ?? {}) as never,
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
];

describe('MongoCreditScoresAdapter: when a read is sent, and a read that cannot be built (#6402 Part 23a)', () => {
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
});
