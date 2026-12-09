import { ERASED_MEMBER_MESSAGE } from 'src/user/erased-member-refusal';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { MongoCreditScoresAdapter } from './credit-scores.mongo.adapter';
import {
  DEFAULT_CREDIT_SCORE_TIERS,
  type CreditScoresPort,
} from './credit-scores.port';
import { CreditScoresService } from './credit-scores.service';
import { creditScoresModels } from './testing/fake-credit-scores-models';

/**
 * #6402 Parts 23a and 23b: `CreditScoresService` on a stub port. The service
 * takes no model (the wiring spec pins its three parameters), so it reaches
 * the store only through the port. Each read and write gets the arguments
 * main's query was built from, with its keys in main's order, and the four
 * `Promise.all` lists start and stop as main's inline queries did: a read
 * that cannot be built throws at once and stops the list there, while a read
 * that fails when it runs leaves the later reads started. Part 23b's writes
 * answer `'written'` or `'stale'`, and the service keeps main's answer for
 * each.
 */

const HEX = 'c5a10000000000000000000a';
const NOW = new Date('2026-11-15T05:00:00.000Z');
const OPENED = new Date('2025-06-10T05:00:00.000Z');

/** The RevenueCat terms the service holds (synthetic). */
const REVENUECAT = Object.freeze({
  acceptedEnvironment: 'production',
  entitlementId: 'gogopass',
  productIds: ['gogopass_annual_v2'],
  tierId: 'c5a600000000000000000003',
});

/** A model the moved reads must never touch. */
const untouchable = (name: string) =>
  new Proxy(
    {},
    {
      get(_target, key) {
        throw new Error(`the ${name} model was touched (${String(key)})`);
      },
    },
  );

type Stub = jest.Mocked<CreditScoresPort>;

function stubPort(): Stub {
  return {
    listMembers: jest.fn().mockResolvedValue([]),
    countMembers: jest.fn().mockResolvedValue(0),
    countMembersPerTier: jest.fn().mockResolvedValue([]),
    listMatchedMemberIds: jest.fn().mockResolvedValue([]),
    findConfig: jest.fn().mockResolvedValue(null),
    findDetailMember: jest
      .fn()
      .mockResolvedValue({ _id: HEX, createdAt: OPENED }),
    findAuditMember: jest.fn().mockResolvedValue({}),
    listScoreChanges: jest.fn().mockResolvedValue([]),
    findHistoryMember: jest.fn().mockResolvedValue({ createdAt: OPENED }),
    findScoreChangeBefore: jest.fn().mockResolvedValue(null),
    listScoreChangesFrom: jest.fn().mockResolvedValue([]),
    findScoredMember: jest.fn().mockResolvedValue({ createdAt: OPENED }),
    countConversions: jest.fn().mockResolvedValue(0),
    sumConversionSpend: jest.fn().mockResolvedValue(0),
    countReferredMembers: jest.fn().mockResolvedValue(0),
    saveConfig: jest.fn().mockResolvedValue(null),
    findOverrideMember: jest.fn().mockResolvedValue({
      market: 'TH',
      credit_score: 420,
      credit_tier: 'Silver',
    }),
    setOverrideScore: jest.fn().mockResolvedValue('written'),
    addScoreChange: jest.fn().mockResolvedValue({ _id: 'added' }),
    findRatedMember: jest.fn().mockResolvedValue({}),
    findBoostMembership: jest.fn().mockResolvedValue(null),
    findLatestScoreChange: jest.fn().mockResolvedValue(null),
    setCalculatedScore: jest.fn().mockResolvedValue('written'),
    findCurrentScore: jest.fn().mockResolvedValue(null),
    countConversionsSince: jest.fn().mockResolvedValue(0),
    sumConversionSpendSince: jest.fn().mockResolvedValue(0),
  } as unknown as Stub;
}

/**
 * The service on `port`. The reads never touch the activity log; a test of a
 * write passes one that records its rows.
 */
function serviceOn(
  port: CreditScoresPort,
  adminActivity: unknown = untouchable('AdminActivityService'),
): CreditScoresService {
  return new CreditScoresService(
    adminActivity as never,
    REVENUECAT as never,
    port,
  );
}

describe('CreditScoresService on its port (#6402 Part 23a)', () => {
  it('findAll: one query for the rows and the count, the page as a window', async () => {
    const port = stubPort();
    port.listMembers.mockResolvedValue([
      { _id: HEX, email: 'a@example.invalid', credit_score: 7 },
    ]);
    port.countMembers.mockResolvedValue(41);

    const answer = await serviceOn(port).findAll(
      {
        page: '3',
        limit: '20',
        search: ' ann ',
        tier: 'Gold',
        minScore: '1.5',
        maxScore: '',
      },
      { countrySet: ['VN', 'TH'] } as never,
    );

    const sent = {
      countrySet: ['VN', 'TH'],
      search: ' ann ',
      tier: 'Gold',
      minScore: 1.5,
      maxScore: undefined,
    };
    expect(port.listMembers.mock.calls).toStrictEqual([
      [sent, { skip: 40, limit: 20 }],
    ]);
    expect(port.countMembers.mock.calls).toStrictEqual([[sent]]);
    expect(port.listMembers.mock.calls[0][0]).toBe(
      port.countMembers.mock.calls[0][0],
    );
    expect(answer).toStrictEqual({
      data: [
        {
          _id: HEX,
          email: 'a@example.invalid',
          username: '',
          credit_score: 7,
          credit_tier: 'none',
          createdAt: undefined,
        },
      ],
      meta: { total: 41, page: 3, limit: 20, totalPages: 3 },
    });
  });

  it('findAll: an unreadable score bound is a 400 before any read', async () => {
    const port = stubPort();

    await expect(
      serviceOn(port).findAll({ maxScore: 'many' }, HQ_ACCESS),
    ).rejects.toMatchObject({ status: 400 });
    expect(port.listMembers).not.toHaveBeenCalled();
    expect(port.countMembers).not.toHaveBeenCalled();
  });

  it('summary and summaryMatchedIds: the filters without the tier; null and a stored none count as none', async () => {
    const port = stubPort();
    port.countMembersPerTier.mockResolvedValue([
      { tier: null, count: 2 },
      { tier: 'none', count: 1 },
      { tier: 'constructor', count: 4 },
    ]);
    port.listMatchedMemberIds.mockResolvedValue([HEX]);
    const service = serviceOn(port);
    const query = { search: 'ann', tier: 'Gold', minScore: '3' };

    const summary = await service.summary(query, HQ_ACCESS, NOW);
    const matched = await service.summaryMatchedIds(query, HQ_ACCESS);

    const sent = {
      countrySet: 'all',
      search: 'ann',
      tier: undefined,
      minScore: 3,
      maxScore: undefined,
    };
    expect(port.countMembersPerTier.mock.calls).toStrictEqual([[sent]]);
    expect(port.listMatchedMemberIds.mock.calls).toStrictEqual([[sent]]);
    expect(summary.summary.counts).toStrictEqual({ none: 3, constructor: 4 });
    expect(matched).toStrictEqual([HEX]);
  });

  it('getUserDetail, getAudit and getScoreHistory hand on the member id in lower case', async () => {
    const port = stubPort();
    const service = serviceOn(port);
    const upper = HEX.toUpperCase();

    await service.getUserDetail(upper, HQ_ACCESS);
    await service.getAudit(upper, HQ_ACCESS);
    await service.getScoreHistory(upper, { from: '2026-10' }, HQ_ACCESS, NOW);

    expect(port.findDetailMember.mock.calls).toStrictEqual([[HEX]]);
    expect(port.findScoredMember.mock.calls).toStrictEqual([[HEX]]);
    expect(port.countConversions.mock.calls).toStrictEqual([[HEX]]);
    expect(port.sumConversionSpend.mock.calls).toStrictEqual([[HEX]]);
    expect(port.countReferredMembers.mock.calls).toStrictEqual([[HEX]]);
    expect(port.findAuditMember.mock.calls).toStrictEqual([[HEX]]);
    expect(port.listScoreChanges.mock.calls).toStrictEqual([[HEX]]);
    expect(port.findHistoryMember.mock.calls).toStrictEqual([[HEX]]);
    const start = new Date('2026-09-30T17:00:00.000Z');
    expect(port.findScoreChangeBefore.mock.calls).toStrictEqual([[HEX, start]]);
    expect(port.listScoreChangesFrom.mock.calls).toStrictEqual([[HEX, start]]);
  });

  it("getAudit answers the port's rows as they are", async () => {
    const port = stubPort();
    const rows = [{ _id: HEX, user_id: HEX, new_score: 5 }];
    port.listScoreChanges.mockResolvedValue(rows);

    await expect(serviceOn(port).getAudit(HEX, HQ_ACCESS)).resolves.toBe(rows);
  });

  it("calculateScore: the score's four inputs as the port gives them", async () => {
    const port = stubPort();
    port.countConversions.mockResolvedValue(50);
    port.sumConversionSpend.mockResolvedValue(25_000);
    port.countReferredMembers.mockResolvedValue(10);
    port.findScoredMember.mockResolvedValue(null);

    const breakdown = await serviceOn(port).calculateScore(HEX);

    expect(breakdown).toMatchObject({
      conversion_count: 50,
      total_spend: 25_000,
      referral_count: 10,
      account_age_days: 0,
      final_score: 238,
    });
  });

  describe('a read that cannot be built stops its list; one that fails when it runs does not', () => {
    const cannotBuild = new Error('cannot build');
    const failsWhenRun = new Error('mongo down');

    it('findAll: the rows read', async () => {
      const port = stubPort();
      port.listMembers.mockImplementation(() => {
        throw cannotBuild;
      });
      await expect(serviceOn(port).findAll({}, HQ_ACCESS)).rejects.toBe(
        cannotBuild,
      );
      expect(port.countMembers).not.toHaveBeenCalled();

      const later = stubPort();
      later.listMembers.mockRejectedValue(failsWhenRun);
      await expect(serviceOn(later).findAll({}, HQ_ACCESS)).rejects.toBe(
        failsWhenRun,
      );
      expect(later.countMembers).toHaveBeenCalledTimes(1);
    });

    it('getScoreHistory: the read before the range', async () => {
      const port = stubPort();
      port.findScoreChangeBefore.mockImplementation(() => {
        throw cannotBuild;
      });
      await expect(
        serviceOn(port).getScoreHistory(HEX, {}, HQ_ACCESS, NOW),
      ).rejects.toBe(cannotBuild);
      expect(port.listScoreChangesFrom).not.toHaveBeenCalled();

      const later = stubPort();
      later.findScoreChangeBefore.mockRejectedValue(failsWhenRun);
      await expect(
        serviceOn(later).getScoreHistory(HEX, {}, HQ_ACCESS, NOW),
      ).rejects.toBe(failsWhenRun);
      expect(later.listScoreChangesFrom).toHaveBeenCalledTimes(1);
    });

    it("calculateScore: the conversion count, the second of the score's four reads", async () => {
      const port = stubPort();
      port.countConversions.mockImplementation(() => {
        throw cannotBuild;
      });
      await expect(serviceOn(port).calculateScore(HEX)).rejects.toBe(
        cannotBuild,
      );
      expect(port.findScoredMember).toHaveBeenCalledTimes(1);
      expect(port.sumConversionSpend).not.toHaveBeenCalled();
      expect(port.countReferredMembers).not.toHaveBeenCalled();

      const later = stubPort();
      later.countConversions.mockRejectedValue(failsWhenRun);
      await expect(serviceOn(later).calculateScore(HEX)).rejects.toBe(
        failsWhenRun,
      );
      expect(later.sumConversionSpend).toHaveBeenCalledTimes(1);
      expect(later.countReferredMembers).toHaveBeenCalledTimes(1);
    });
  });

  it('a bad member id in the score is refused before any read, as main refused it', async () => {
    const port = stubPort();

    await expect(serviceOn(port).calculateScore('not-an-id')).rejects.toThrow();
    expect(port.findConfig).not.toHaveBeenCalled();
    expect(port.findScoredMember).not.toHaveBeenCalled();
  });
});

describe('CreditScoresService on its port: the writes (#6402 Part 23b)', () => {
  const ACTOR = {
    id: 'synthetic-admin',
    label: 'admin@example.invalid',
    role: 'approver',
  };
  const BANDS = {
    tiers: [
      { name: 'Silver', min_score: 0, max_score: 500, color: '#101010' },
      { name: 'Gold', min_score: 501, max_score: 1000, color: '#202020' },
    ],
    weights: {
      conversion_count: 0.25,
      total_spend: 0.25,
      referral_count: 0.25,
      account_age_days: 0.25,
    },
    max_score: 1000,
  };
  const recordingActivity = () => ({
    append: jest.fn().mockResolvedValue(undefined),
  });
  /** The same values and types, and the same keys in the same order. */
  const expectSentInOrder = (actual: unknown, expected: unknown) => {
    expect(actual).toStrictEqual(expected);
    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
  };

  describe('updateConfig', () => {
    it('hands the merged patch to saveConfig as built and answers the saved config in its public shape', async () => {
      const port = stubPort();
      port.findConfig.mockResolvedValue({
        tiers: [
          {
            name: 'Low',
            min_score: 0,
            max_score: 300,
            color: '#101010',
            benefits: ['Synthetic'],
            benefit_keys: ['synthetic_key'],
          },
        ],
        weights: BANDS.weights,
        max_score: 1000,
      });
      const saved = {
        tiers: [
          { name: 'Low', min_score: 0, max_score: 300, color: '#1' },
          { name: 'High', min_score: 301, max_score: 1000, color: '#2' },
        ],
        weights: BANDS.weights,
        max_score: 1000,
      };
      // Bands stored before `benefits` existed: the answer backfills both.
      port.saveConfig.mockResolvedValue(saved as never);
      const activity = recordingActivity();

      const answer = await serviceOn(port, activity).updateConfig(
        {
          tiers: [
            { name: 'Low', min_score: 0, max_score: 300, color: '#1' },
            { name: 'High', min_score: 301, max_score: 1000, color: '#2' },
          ],
          weights: { conversion_count: 0.4, total_spend: 0.1 },
        },
        ACTOR,
      );

      expect(port.saveConfig).toHaveBeenCalledTimes(1);
      expectSentInOrder(port.saveConfig.mock.calls[0][0], {
        tiers: [
          {
            name: 'Low',
            min_score: 0,
            max_score: 300,
            color: '#1',
            benefits: ['Synthetic'],
            benefit_keys: ['synthetic_key'],
          },
          {
            name: 'High',
            min_score: 301,
            max_score: 1000,
            color: '#2',
            benefits: [],
            benefit_keys: [],
          },
        ],
        weights: {
          conversion_count: 0.4,
          total_spend: 0.1,
          referral_count: 0.25,
          account_age_days: 0.25,
        },
      });
      expect(activity.append).toHaveBeenCalledTimes(1);
      expect(activity.append.mock.calls[0][0]).toMatchObject({
        action: 'credit_score.config_updated',
        metadata: { changed_fields: ['tiers', 'weights'] },
      });
      expect(answer).toStrictEqual({
        tiers: [
          {
            name: 'Low',
            min_score: 0,
            max_score: 300,
            color: '#1',
            benefits: [],
            benefit_keys: [],
          },
          {
            name: 'High',
            min_score: 301,
            max_score: 1000,
            color: '#2',
            benefits: [],
            benefit_keys: [],
          },
        ],
        weights: BANDS.weights,
        max_score: 1000,
      });
    });

    it('answers null when the port answers no config, after the activity row', async () => {
      const port = stubPort();
      const activity = recordingActivity();

      const answer = await serviceOn(port, activity).updateConfig(
        { max_score: 1000 },
        ACTOR,
      );

      expectSentInOrder(port.saveConfig.mock.calls, [[{ max_score: 1000 }]]);
      expect(activity.append).toHaveBeenCalledTimes(1);
      expect(answer).toBeNull();
    });

    it('refuses a patch it cannot check before any write', async () => {
      const port = stubPort();
      const activity = recordingActivity();

      await expect(
        serviceOn(port, activity).updateConfig(
          { weights: { conversion_count: 0.5 } },
          ACTOR,
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(port.saveConfig).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('initializes default four tiers with benefit_keys on a first weights-only save when no config is stored (#5285)', async () => {
      const models = creditScoresModels();
      const adapter = new MongoCreditScoresAdapter(
        models.users as never,
        models.configs as never,
        models.audits as never,
        models.conversions as never,
        models.memberships as never,
      );
      const service = serviceOn(adapter, recordingActivity());

      const updated = await service.updateConfig(
        { weights: { conversion_count: 0.4, total_spend: 0.1 } },
        ACTOR,
      );
      const fetched = await service.getConfig();

      const expectedWeights = {
        conversion_count: 0.4,
        total_spend: 0.1,
        referral_count: 0.25,
        account_age_days: 0.25,
      };
      expect(updated).toStrictEqual({
        tiers: DEFAULT_CREDIT_SCORE_TIERS,
        weights: expectedWeights,
        max_score: 1000,
      });
      expect(fetched).toStrictEqual(updated);
      expect(models.configs.collection.docs).toHaveLength(1);
    });
  });

  describe('override', () => {
    it("reads and writes the member by its id in lower case, sets the tier the bands name, adds the audit row as built and answers the port's row", async () => {
      const port = stubPort();
      port.findConfig.mockResolvedValue(BANDS as never);
      const added = { _id: 'c5a200000000000000000001', new_score: 650 };
      port.addScoreChange.mockResolvedValue(added);
      const activity = recordingActivity();
      const calls: string[] = [];
      for (const method of [
        'findOverrideMember',
        'findConfig',
        'setOverrideScore',
        'addScoreChange',
      ] as const) {
        const real = port[method].getMockImplementation();
        port[method].mockImplementation(((...args: never[]) => {
          calls.push(method);
          return (real as (...a: never[]) => unknown)(...args);
        }) as never);
      }

      const answer = await serviceOn(port, activity).override(
        HEX.toUpperCase(),
        650,
        '  Synthetic reason  ',
        ACTOR,
      );

      expect(calls).toStrictEqual([
        'findOverrideMember',
        'findConfig',
        'setOverrideScore',
        'addScoreChange',
      ]);
      expect(port.findOverrideMember.mock.calls).toStrictEqual([[HEX]]);
      expectSentInOrder(port.setOverrideScore.mock.calls, [
        [HEX, { credit_score: 650, credit_tier: 'Gold' }],
      ]);
      expectSentInOrder(port.addScoreChange.mock.calls, [
        [
          HEX,
          {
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
          },
        ],
      ]);
      expect(activity.append).toHaveBeenCalledTimes(1);
      expect(activity.append.mock.calls[0][0]).toMatchObject({
        action: 'credit_score.overridden',
        entity_id: HEX.toUpperCase(),
      });
      expect(answer).toBe(added);
    });

    it('starts from 0 and none for a member with no score or tier stored', async () => {
      const port = stubPort();
      port.findConfig.mockResolvedValue(BANDS as never);
      port.findOverrideMember.mockResolvedValue({});

      await serviceOn(port, recordingActivity()).override(
        HEX,
        10,
        'reason',
        ACTOR,
      );

      expect(port.addScoreChange.mock.calls[0][1]).toMatchObject({
        previous_score: 0,
        previous_tier: 'none',
        new_tier: 'Silver',
      });
    });

    it('answers a stale write with the erased refusal (409) and adds no audit or activity row', async () => {
      const port = stubPort();
      port.setOverrideScore.mockResolvedValue('stale');
      const activity = recordingActivity();

      await expect(
        serviceOn(port, activity).override(HEX, 650, 'reason', ACTOR),
      ).rejects.toMatchObject({ status: 409, message: ERASED_MEMBER_MESSAGE });
      expect(port.setOverrideScore).toHaveBeenCalledTimes(1);
      expect(port.addScoreChange).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('refuses newScore above config.max_score with 400 and writes neither user nor audit nor activity (#5285)', async () => {
      const port = stubPort();
      port.findConfig.mockResolvedValue(BANDS as never);
      const activity = recordingActivity();

      await expect(
        serviceOn(port, activity).override(HEX, 1001, 'reason', ACTOR),
      ).rejects.toMatchObject({
        status: 400,
        message: 'newScore (1001) must not exceed max_score (1000)',
      });
      expect(port.setOverrideScore).not.toHaveBeenCalled();
      expect(port.addScoreChange).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
    });

    it.each<[string, unknown, number, unknown]>([
      ['a member that is not stored', null, 404, HQ_ACCESS],
      [
        'an erased member',
        { market: 'TH', anonymized_at: OPENED },
        409,
        HQ_ACCESS,
      ],
      [
        "a member outside the admin's markets",
        { market: 'TH' },
        403,
        {
          countrySet: ['VN'],
        },
      ],
    ])('refuses %s before any write', async (_case, member, status, access) => {
      const port = stubPort();
      port.findOverrideMember.mockResolvedValue(member);
      const activity = recordingActivity();

      await expect(
        serviceOn(port, activity).override(
          HEX,
          650,
          'reason',
          ACTOR,
          access as never,
        ),
      ).rejects.toMatchObject({ status });
      expect(port.setOverrideScore).not.toHaveBeenCalled();
      expect(port.addScoreChange).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
    });
  });

  describe('getOrRefreshCustomerRating', () => {
    /** Every port call of one rating, in order, by name (`setup` first). */
    function loggedPort(setup: (port: Stub) => void = () => undefined) {
      const port = stubPort();
      setup(port);
      const calls: string[] = [];
      for (const method of Object.keys(port) as Array<keyof Stub>) {
        const mock = port[method] as jest.Mock;
        const real = mock.getMockImplementation();
        mock.mockImplementation((...args: unknown[]) => {
          calls.push(method);
          return real?.(...args);
        });
      }
      return { port, calls };
    }

    it("sends main's reads and writes in main's order, by the member's id in lower case", async () => {
      const { port, calls } = loggedPort();

      await serviceOn(port).getOrRefreshCustomerRating(HEX.toUpperCase());

      expect(calls).toStrictEqual([
        'findRatedMember',
        'findConfig',
        'findConfig',
        'findScoredMember',
        'countConversions',
        'sumConversionSpend',
        'countReferredMembers',
        'findBoostMembership',
        'findLatestScoreChange',
        'setCalculatedScore',
        'addScoreChange',
        'countConversionsSince',
        'sumConversionSpendSince',
      ]);
      for (const method of [
        'findRatedMember',
        'findLatestScoreChange',
      ] as const) {
        expect(port[method].mock.calls).toStrictEqual([[HEX]]);
      }
    });

    it("reads the boost with the service's RevenueCat terms at the instant read, and boosts on the port's row when it qualifies", async () => {
      const port = stubPort();
      const now = Date.now();
      port.findBoostMembership.mockResolvedValue({
        _id: 'c5a500000000000000000001',
        user_id: HEX,
        tier_id: REVENUECAT.tierId,
        source: 'revenuecat',
        status: 'active',
        provider_entitlement_id: 'gogopass',
        provider_environment: 'production',
        provider_product_id: 'gogopass_annual_v2',
        start_date: new Date('2026-01-01T00:00:00.000Z'),
        end_date: new Date('2099-01-01T00:00:00.000Z'),
        last_verified_at: new Date(now - 60_000),
        provider_entitlement_periods: [],
      });
      const before = Date.now();

      const boosted = await serviceOn(port).getOrRefreshCustomerRating(HEX);

      const after = Date.now();
      expect(port.findBoostMembership).toHaveBeenCalledTimes(1);
      const [id, terms, at] = port.findBoostMembership.mock.calls[0];
      expect(id).toBe(HEX);
      expect(terms).toBe(REVENUECAT);
      expect(at).toBeInstanceOf(Date);
      expect(at.getTime()).toBeGreaterThanOrEqual(before);
      expect(at.getTime()).toBeLessThanOrEqual(after);
      expect(boosted.breakdown.gogopass_bonus_score).toBeGreaterThan(0);

      const plain = stubPort();
      const unboosted = await serviceOn(plain).getOrRefreshCustomerRating(HEX);
      expect(unboosted.breakdown.gogopass_bonus_score).toBe(0);
    });

    it('writes the computed score only while the member holds the score and tier read, a null for none, and adds the calculated audit row as built', async () => {
      const port = stubPort();

      const answer = await serviceOn(port).getOrRefreshCustomerRating(HEX);

      expectSentInOrder(port.setCalculatedScore.mock.calls, [
        [
          HEX,
          { credit_score: null, credit_tier: null },
          { credit_score: answer.score, credit_tier: answer.tier },
        ],
      ]);
      expect(port.addScoreChange).toHaveBeenCalledTimes(1);
      const [id, row] = port.addScoreChange.mock.calls[0];
      expect(id).toBe(HEX);
      expect(Object.keys(row)).toStrictEqual([
        'previous_score',
        'new_score',
        'previous_tier',
        'new_tier',
        'change_type',
        'reason',
        'admin_id',
        'score_breakdown',
      ]);
      expect(row).toMatchObject({
        previous_score: 0,
        new_score: answer.score,
        previous_tier: 'none',
        new_tier: answer.tier,
        change_type: 'calculated',
        reason: 'auto_recompute_on_read',
        admin_id: null,
      });
      expect(row.score_breakdown).toBe(answer.breakdown);
      expect(port.findCurrentScore).not.toHaveBeenCalled();
    });

    it('hands the stored score and tier to the compare-and-set as they were read', async () => {
      const port = stubPort();
      port.findRatedMember.mockResolvedValue({
        credit_score: 7,
        credit_tier: 'Gold',
      });

      await serviceOn(port).getOrRefreshCustomerRating(HEX);

      expect(port.setCalculatedScore.mock.calls[0][1]).toStrictEqual({
        credit_score: 7,
        credit_tier: 'Gold',
      });
    });

    it('answers a stale write with the score and tier stored now, 0 and none for none, and adds no audit row', async () => {
      const port = stubPort();
      port.setCalculatedScore.mockResolvedValue('stale');
      port.findCurrentScore.mockResolvedValue({
        credit_score: 77,
        credit_tier: 'Gold',
      });

      const answer = await serviceOn(port).getOrRefreshCustomerRating(HEX);

      expect(port.findCurrentScore.mock.calls).toStrictEqual([[HEX]]);
      expect(port.addScoreChange).not.toHaveBeenCalled();
      expect(answer).toMatchObject({ score: 77, tier: 'Gold' });

      const gone = stubPort();
      gone.setCalculatedScore.mockResolvedValue('stale');
      expect(
        await serviceOn(gone).getOrRefreshCustomerRating(HEX),
      ).toMatchObject({ score: 0, tier: 'none' });
    });

    it("writes nothing while the newest audit row is an admin's override of the score held", async () => {
      const port = stubPort();
      port.findRatedMember.mockResolvedValue({
        credit_score: 640,
        credit_tier: 'Gold',
      });
      port.findLatestScoreChange.mockResolvedValue({
        change_type: 'manual_override',
        new_score: 640,
      });

      const answer = await serviceOn(port).getOrRefreshCustomerRating(HEX);

      expect(port.setCalculatedScore).not.toHaveBeenCalled();
      expect(port.addScoreChange).not.toHaveBeenCalled();
      expect(answer).toMatchObject({ score: 640, tier: 'Gold' });
    });

    it("reads the month's conversions and spend from the first instant of the UTC month, and answers them", async () => {
      const port = stubPort();
      port.countConversionsSince.mockResolvedValue(3);
      port.sumConversionSpendSince.mockResolvedValue(450.5);

      const answer = await serviceOn(port).getOrRefreshCustomerRating(HEX);

      const [countId, countStart] = port.countConversionsSince.mock.calls[0];
      const [sumId, sumStart] = port.sumConversionSpendSince.mock.calls[0];
      expect([countId, sumId]).toStrictEqual([HEX, HEX]);
      expect(sumStart).toStrictEqual(countStart);
      const firstOfMonth = new Date();
      firstOfMonth.setUTCDate(1);
      firstOfMonth.setUTCHours(0, 0, 0, 0);
      expect(countStart).toStrictEqual(firstOfMonth);
      expect(answer.monthly).toStrictEqual({ spend: 450.5, transactions: 3 });
    });

    it('a member that is not stored answers 404 before any other read, and a bad id before any read', async () => {
      const { port, calls } = loggedPort((stub) =>
        stub.findRatedMember.mockResolvedValue(null),
      );

      await expect(
        serviceOn(port).getOrRefreshCustomerRating(HEX),
      ).rejects.toMatchObject({ status: 404 });
      expect(calls).toStrictEqual(['findRatedMember']);

      const bad = loggedPort();
      await expect(
        serviceOn(bad.port).getOrRefreshCustomerRating('not-an-id'),
      ).rejects.toMatchObject({ status: 400 });
      expect(bad.calls).toStrictEqual([]);
    });

    it("the month's conversion count: a read that cannot be built stops its list, one that fails when it runs does not", async () => {
      const cannotBuild = new Error('cannot build');
      const port = stubPort();
      port.countConversionsSince.mockImplementation(() => {
        throw cannotBuild;
      });
      await expect(
        serviceOn(port).getOrRefreshCustomerRating(HEX),
      ).rejects.toBe(cannotBuild);
      expect(port.sumConversionSpendSince).not.toHaveBeenCalled();

      const failsWhenRun = new Error('mongo down');
      const later = stubPort();
      later.countConversionsSince.mockRejectedValue(failsWhenRun);
      await expect(
        serviceOn(later).getOrRefreshCustomerRating(HEX),
      ).rejects.toBe(failsWhenRun);
      expect(later.sumConversionSpendSince).toHaveBeenCalledTimes(1);
    });
  });
});
