import { Types } from 'mongoose';

import { TRACKED_PENDING_POLICY } from './quest-provisional-score.policy';
import {
  QuestProvisionalScoreService,
  resolveQuestScoreConversionAt,
} from './quest-provisional-score.service';

const questId = '6a43f952106c296bf96389be';

describe('QuestProvisionalScoreService Point refresh', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      QUEST_PROVISIONAL_SCORE_MODE: 'shadow',
      QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED: 'true',
      QUEST_PROVISIONAL_SCORE_QUEST_IDS: questId,
    };
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  // Grace is judged at the later of the point's time and now, so each test
  // pins the clock (the dates below are in 2026's past).
  const pinClock = (at: Date) =>
    jest.useFakeTimers({
      now: at,
      doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
    });

  it('transactionally rebuilds an in-window referral projection', async () => {
    const pointId = new Types.ObjectId('68886cf00000000000000001');
    const userId = new Types.ObjectId('68886cf00000000000000002');
    const observedAt = new Date('2026-07-28T05:00:00.000Z');
    pinClock(observedAt);
    const point = {
      _id: pointId,
      user_id: userId,
      point: 20,
      type: 'add',
      action: 'referral',
      createdAt: new Date('2026-07-20T05:00:00.000Z'),
      updatedAt: observedAt,
    };
    const scoring = {
      policy: TRACKED_PENDING_POLICY,
      state: 'shadow' as const,
      projection_version: 1,
      window_start_at: new Date('2026-06-30T17:00:00.000Z'),
      window_end_exclusive_at: new Date('2026-07-31T17:00:00.000Z'),
      arrival_grace_end_at: new Date('2026-08-07T17:00:00.000Z'),
      frozen_at: null,
    };
    const quest = {
      _id: new Types.ObjectId(questId),
      provisional_scoring: scoring,
    };
    const questFind = jest.fn().mockReturnValue(query([quest]));
    const questModel = {
      find: questFind,
      findById: jest.fn().mockReturnValue(query(quest)),
    };
    const pointModel = {
      findById: jest.fn().mockReturnValue(query(point)),
    };
    const session = {
      withTransaction: jest.fn(async (operation) => operation()),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    const projectionModel = {
      db: {
        startSession: jest.fn().mockResolvedValue(session),
      },
    };
    const service = new QuestProvisionalScoreService(
      questModel as never,
      {} as never,
      pointModel as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      projectionModel as never,
      {} as never,
      {} as never,
    );
    const rebuild = jest
      .spyOn(service, 'rebuildUserProjectionInSession')
      .mockResolvedValue({ score: 20 } as never);

    await expect(
      service.refreshPointDerivedProjection(pointId, observedAt),
    ).resolves.toBe(1);

    expect(questFind).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: { $in: [new Types.ObjectId(questId)] },
        'provisional_scoring.window_start_at': {
          $lte: point.createdAt,
        },
        'provisional_scoring.window_end_exclusive_at': {
          $gt: point.createdAt,
        },
        'provisional_scoring.arrival_grace_end_at': {
          $gt: observedAt,
        },
      }),
    );
    expect(rebuild).toHaveBeenCalledWith(quest, userId, 1, observedAt, session);
    expect(session.withTransaction).toHaveBeenCalledTimes(1);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('opens the refresh transaction with one read, then the next (#4940)', async () => {
    // Two operations at once at the start of a transaction both try to start
    // it, and a replica set refuses the second. Real Mongo proof:
    // src/point/quest-referral-leaderboard.mongo.spec.ts.
    const pointId = new Types.ObjectId('68886cf00000000000000001');
    const userId = new Types.ObjectId('68886cf00000000000000002');
    const observedAt = new Date('2026-07-28T05:00:00.000Z');
    pinClock(observedAt);
    const point = {
      _id: pointId,
      user_id: userId,
      point: 20,
      type: 'add',
      action: 'referral',
      createdAt: new Date('2026-07-20T05:00:00.000Z'),
      updatedAt: observedAt,
    };
    const quest = {
      _id: new Types.ObjectId(questId),
      provisional_scoring: {
        policy: TRACKED_PENDING_POLICY,
        state: 'shadow' as const,
        projection_version: 1,
        window_start_at: new Date('2026-06-30T17:00:00.000Z'),
        window_end_exclusive_at: new Date('2026-07-31T17:00:00.000Z'),
        arrival_grace_end_at: new Date('2026-08-07T17:00:00.000Z'),
        frozen_at: null,
      },
    };
    let releasePoint!: (value: unknown) => void;
    const pointInTransaction = new Promise((resolve) => {
      releasePoint = resolve;
    });
    const questModel = {
      find: jest.fn().mockReturnValue(query([quest])),
      findById: jest.fn().mockReturnValue(query(quest)),
    };
    const pointModel = {
      findById: jest
        .fn()
        .mockReturnValueOnce(query(point))
        .mockReturnValueOnce({ lean: () => pointInTransaction }),
    };
    const session = {
      withTransaction: jest.fn(async (operation) => operation()),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    const service = new QuestProvisionalScoreService(
      questModel as never,
      {} as never,
      pointModel as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { db: { startSession: jest.fn().mockResolvedValue(session) } } as never,
      {} as never,
      {} as never,
    );
    jest
      .spyOn(service, 'rebuildUserProjectionInSession')
      .mockResolvedValue({ score: 20 } as never);

    const refreshed = service.refreshPointDerivedProjection(
      pointId,
      observedAt,
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(pointModel.findById).toHaveBeenCalledTimes(2);
    expect(questModel.findById).not.toHaveBeenCalled();

    releasePoint(point);
    await expect(refreshed).resolves.toBe(1);
    expect(questModel.findById).toHaveBeenCalledTimes(1);
    // Both reads are inside the transaction, not only the first.
    expect(pointModel.findById).toHaveBeenNthCalledWith(2, pointId, null, {
      session,
    });
    expect(questModel.findById).toHaveBeenCalledWith(quest._id, null, {
      session,
    });
  });

  it('refreshes nothing for a quest past its grace, though the point is older (#4940 review)', async () => {
    // A September social point that the gap scan first reaches in November:
    // its own time is inside September's grace, the clock is not.
    const pointId = new Types.ObjectId('68886cf00000000000000001');
    const userId = new Types.ObjectId('68886cf00000000000000002');
    const pointAt = new Date('2026-09-20T05:00:00.000Z');
    const graceEnd = new Date('2026-10-06T17:00:00.000Z');
    const scanAt = new Date('2026-11-06T03:00:00.000Z');
    pinClock(scanAt);
    const point = {
      _id: pointId,
      user_id: userId,
      point: 30,
      type: 'add',
      action: 'reward_quest_social:follow',
      createdAt: pointAt,
      updatedAt: pointAt,
    };
    const quest = {
      _id: new Types.ObjectId(questId),
      provisional_scoring: {
        policy: TRACKED_PENDING_POLICY,
        state: 'live' as const,
        projection_version: 1,
        window_start_at: new Date('2026-08-31T17:00:00.000Z'),
        window_end_exclusive_at: new Date('2026-09-30T17:00:00.000Z'),
        arrival_grace_end_at: graceEnd,
        frozen_at: null,
      },
    };
    // The quest read ignores its filter here, so the check inside the
    // transaction is proved on its own.
    const questFind = jest.fn().mockReturnValue(query([quest]));
    const questModel = {
      find: questFind,
      findById: jest.fn().mockReturnValue(query(quest)),
    };
    const pointModel = { findById: jest.fn().mockReturnValue(query(point)) };
    const session = {
      withTransaction: jest.fn(async (operation) => operation()),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    const service = new QuestProvisionalScoreService(
      questModel as never,
      {} as never,
      pointModel as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { db: { startSession: jest.fn().mockResolvedValue(session) } } as never,
      {} as never,
      {} as never,
    );
    const rebuild = jest
      .spyOn(service, 'rebuildUserProjectionInSession')
      .mockResolvedValue({ score: 30 } as never);

    await expect(
      service.refreshPointDerivedProjection(pointId, pointAt),
    ).resolves.toBe(0);
    expect(questFind).toHaveBeenCalledWith(
      expect.objectContaining({
        'provisional_scoring.arrival_grace_end_at': { $gt: scanAt },
      }),
    );
    expect(rebuild).not.toHaveBeenCalled();
  });

  it('does no Point or projection work while the consumer kill switch is off', async () => {
    process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'false';
    const pointModel = { findById: jest.fn() };
    const service = new QuestProvisionalScoreService(
      {} as never,
      {} as never,
      pointModel as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.refreshPointDerivedProjection(
        new Types.ObjectId('68886cf00000000000000001'),
      ),
    ).resolves.toBe(0);
    expect(pointModel.findById).not.toHaveBeenCalled();
  });

  it('treats observations at the grace boundary as audit-only', async () => {
    const graceEnd = new Date('2026-08-07T17:00:00.000Z');
    const scoring = {
      policy: TRACKED_PENDING_POLICY,
      state: 'live' as const,
      projection_version: 1,
      window_start_at: new Date('2026-06-30T17:00:00.000Z'),
      window_end_exclusive_at: new Date('2026-07-31T17:00:00.000Z'),
      arrival_grace_end_at: graceEnd,
      frozen_at: null,
    };
    const service = new QuestProvisionalScoreService(
      {
        findById: jest.fn().mockReturnValue(
          query({
            _id: new Types.ObjectId(questId),
            provisional_scoring: scoring,
          }),
        ),
      } as never,
      {
        findById: jest.fn().mockReturnValue(
          query({
            _id: new Types.ObjectId('68886cf00000000000000003'),
          }),
        ),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.prepare({
        quest_id: new Types.ObjectId(questId),
        conversion_id: new Types.ObjectId('68886cf00000000000000003'),
        observed_at: graceEnd,
      } as never),
    ).resolves.toEqual({ outcome: 'grace_closed' });
  });

  it('prepares an exact removal when an active source loses its purchase time', async () => {
    const userId = new Types.ObjectId('68886cf00000000000000002');
    const conversionId = new Types.ObjectId('68886cf00000000000000003');
    const priorConversionAt = new Date('2026-07-15T04:00:00.000Z');
    const sourcePayloadHash = 'b'.repeat(64);
    const scoring = {
      policy: TRACKED_PENDING_POLICY,
      state: 'live' as const,
      projection_version: 1,
      window_start_at: new Date('2026-06-30T17:00:00.000Z'),
      window_end_exclusive_at: new Date('2026-07-31T17:00:00.000Z'),
      arrival_grace_end_at: new Date('2026-08-07T17:00:00.000Z'),
      frozen_at: null,
    };
    const previous = {
      canonical_provider_identity: 'involve:default:123',
      user_id: userId,
      source_payload_hash: 'a'.repeat(64),
      score_active: true,
      frozen_score: 100,
      epoch: 1,
      fx_currency: 'THB',
      fx_rate_to_thb: 1,
      fx_source: 'legacy_purchase_point',
      fx_as_of: priorConversionAt,
      score_input_hash: 'c'.repeat(64),
      score_conversion_at: priorConversionAt,
    };
    const service = new QuestProvisionalScoreService(
      {
        findById: jest.fn().mockReturnValue(
          query({
            _id: new Types.ObjectId(questId),
            provisional_scoring: scoring,
          }),
        ),
      } as never,
      {
        findById: jest.fn().mockReturnValue(
          query({
            _id: conversionId,
            conversion_id: 123,
            source: 'involve',
            provider_account: 'default',
            user_id: userId,
            conversion_status: 'pending',
            datetime_conversion: 'not-a-date',
            currency: 'THB',
            sale_amount: 100,
            payout: 5,
            merchant_id: 9,
          }),
        ),
      } as never,
      {} as never,
      {} as never,
      {
        exists: jest.fn().mockResolvedValue(true),
      } as never,
      {} as never,
      {
        findOne: jest.fn().mockReturnValue(query(previous)),
      } as never,
      {} as never,
      {} as never,
      {
        sourcePayloadHash: jest.fn().mockReturnValue(sourcePayloadHash),
      } as never,
    );

    const prepared = await service.prepare({
      quest_id: new Types.ObjectId(questId),
      conversion_id: conversionId,
      source_payload_hash: sourcePayloadHash,
      source_authoritative: true,
      observed_at: new Date('2026-07-28T05:00:00.000Z'),
    } as never);

    expect(prepared).toMatchObject({
      outcome: 'apply',
      classification: 'quarantined',
      reason: 'missing_conversion_time',
      score_active: false,
      score: 100,
      score_conversion_at: priorConversionAt,
    });
  });

  it.each([undefined, '', '   '])(
    'fails closed when a first-seen eligible conversion has no currency evidence (%p)',
    async (currency) => {
      const userId = new Types.ObjectId('68886cf00000000000000002');
      const conversionId = new Types.ObjectId('68886cf00000000000000003');
      const sourcePayloadHash = 'b'.repeat(64);
      const pointModel = { find: jest.fn() };
      const service = new QuestProvisionalScoreService(
        {
          findById: jest.fn().mockReturnValue(
            query({
              _id: new Types.ObjectId(questId),
              provisional_scoring: {
                policy: TRACKED_PENDING_POLICY,
                state: 'shadow',
                projection_version: 1,
                window_start_at: new Date('2026-06-30T17:00:00.000Z'),
                window_end_exclusive_at: new Date('2026-07-31T17:00:00.000Z'),
                arrival_grace_end_at: new Date('2026-08-07T17:00:00.000Z'),
                frozen_at: null,
              },
            }),
          ),
        } as never,
        {
          findById: jest.fn().mockReturnValue(
            query({
              _id: conversionId,
              conversion_id: 123,
              source: 'involve',
              provider_account: 'default',
              user_id: userId,
              conversion_status: 'pending',
              datetime_conversion: new Date('2026-07-15T04:00:00.000Z'),
              currency,
              sale_amount: 100,
              payout: 5,
              merchant_id: 9,
            }),
          ),
        } as never,
        pointModel as never,
        {} as never,
        {
          exists: jest.fn().mockResolvedValue(true),
        } as never,
        {} as never,
        {
          findOne: jest.fn().mockReturnValue(query(null)),
        } as never,
        {} as never,
        {} as never,
        {
          sourcePayloadHash: jest.fn().mockReturnValue(sourcePayloadHash),
        } as never,
      );

      await expect(
        service.prepare({
          quest_id: new Types.ObjectId(questId),
          conversion_id: conversionId,
          source_payload_hash: sourcePayloadHash,
          source_authoritative: true,
          observed_at: new Date('2026-07-28T05:00:00.000Z'),
        } as never),
      ).rejects.toThrow('unsupported_or_unavailable_fx');
      expect(pointModel.find).not.toHaveBeenCalled();
    },
  );

  it('prepares an exact removal when an active score loses supported FX evidence', async () => {
    const userId = new Types.ObjectId('68886cf00000000000000002');
    const conversionId = new Types.ObjectId('68886cf00000000000000003');
    const priorConversionAt = new Date('2026-07-15T04:00:00.000Z');
    const sourcePayloadHash = 'b'.repeat(64);
    const previous = {
      canonical_provider_identity: 'involve:default:123',
      user_id: userId,
      source_payload_hash: 'a'.repeat(64),
      score_active: true,
      frozen_score: 100,
      epoch: 1,
      fx_currency: 'USD',
      fx_rate_to_thb: 35,
      fx_source: 'exchange-rate-api',
      fx_as_of: priorConversionAt,
      score_input_hash: 'c'.repeat(64),
      score_conversion_at: priorConversionAt,
    };
    const service = new QuestProvisionalScoreService(
      {
        findById: jest.fn().mockReturnValue(
          query({
            _id: new Types.ObjectId(questId),
            provisional_scoring: {
              policy: TRACKED_PENDING_POLICY,
              state: 'live',
              projection_version: 1,
              window_start_at: new Date('2026-06-30T17:00:00.000Z'),
              window_end_exclusive_at: new Date('2026-07-31T17:00:00.000Z'),
              arrival_grace_end_at: new Date('2026-08-07T17:00:00.000Z'),
              frozen_at: null,
            },
          }),
        ),
      } as never,
      {
        findById: jest.fn().mockReturnValue(
          query({
            _id: conversionId,
            conversion_id: 123,
            source: 'involve',
            provider_account: 'default',
            user_id: userId,
            conversion_status: 'pending',
            datetime_conversion: priorConversionAt,
            currency: 'ZZZ',
            sale_amount: 100,
            payout: 5,
            merchant_id: 9,
          }),
        ),
      } as never,
      {} as never,
      {} as never,
      {
        exists: jest.fn().mockResolvedValue(true),
      } as never,
      {} as never,
      {
        findOne: jest.fn().mockReturnValue(query(previous)),
      } as never,
      {} as never,
      {
        quoteToThb: jest.fn().mockResolvedValue(null),
      } as never,
      {
        sourcePayloadHash: jest.fn().mockReturnValue(sourcePayloadHash),
      } as never,
    );

    await expect(
      service.prepare({
        quest_id: new Types.ObjectId(questId),
        conversion_id: conversionId,
        source_payload_hash: sourcePayloadHash,
        source_authoritative: true,
        observed_at: new Date('2026-07-28T05:00:00.000Z'),
      } as never),
    ).resolves.toMatchObject({
      outcome: 'apply',
      classification: 'quarantined',
      reason: 'unsupported_or_unavailable_fx',
      score_active: false,
      score: 100,
      fx: {
        currency: 'USD',
        rate: 35,
        source: 'exchange-rate-api',
      },
    });
  });
});

describe('resolveQuestScoreConversionAt', () => {
  it('uses the prior valid purchase time when a later payload loses it', () => {
    const previous = new Date('2026-07-15T04:00:00.000Z');

    expect(resolveQuestScoreConversionAt('not-a-date', previous)).toEqual(
      previous,
    );
  });

  it('fails closed when neither source has a valid purchase time', () => {
    expect(resolveQuestScoreConversionAt('not-a-date', undefined)).toBeNull();
  });
});

describe('QuestProvisionalScoreService merchant bonuses', () => {
  const buildService = (offerFind: jest.Mock) =>
    new QuestProvisionalScoreService(
      {} as never,
      {} as never,
      {} as never,
      { find: offerFind } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

  const bonusesFor = (
    offerFind: jest.Mock,
    tasks: unknown[],
    merchantIds: number[],
  ) =>
    (
      buildService(offerFind) as unknown as {
        merchantBonuses: (
          quest: unknown,
          merchantIds: number[],
          session: unknown,
        ) => Promise<number>;
      }
    ).merchantBonuses({ tasks }, merchantIds, undefined);

  /**
   * A mock that actually honours `_id: { $nin }`, so the assertion is about
   * points paid rather than about the shape of a query object. A filter the
   * service forgets simply pays the hidden brand, which is the failure this
   * exists to catch.
   */
  const filteringQuery = (rows: Record<string, unknown>[]) =>
    jest.fn((filter: Record<string, any>) => {
      const excluded = new Set(
        (filter?._id?.$nin ?? []).map((id: unknown) => String(id)),
      );
      return query(rows.filter((row) => !excluded.has(String(row._id))));
    });

  /**
   * The operator switched this brand off in the Quest editor. Removing it from
   * the customer's screen without removing it from their score would pay
   * points for a row nobody can see.
   */
  it('given a hidden backup brand > then it pays nothing', async () => {
    const hidden = '68e360b9d1a55e0e7f455bb9';
    const offerFind = filteringQuery([
      { _id: hidden, merchant_id: 1, extra_point: 50 },
      { _id: '68e360b9d1a55e0e7f455bba', merchant_id: 3, extra_point: 50 },
    ]);

    await expect(
      (
        buildService(offerFind) as unknown as {
          merchantBonuses: (
            quest: unknown,
            merchantIds: number[],
            session: unknown,
          ) => Promise<number>;
        }
      ).merchantBonuses(
        { tasks: [], hidden_backup_offer_ids: [hidden] },
        [1, 3],
        undefined,
      ),
    ).resolves.toBe(50);
  });

  it('given nothing hidden > then every qualifying brand still pays', async () => {
    // The production state today. Hiding must be opt-in per quest.
    const offerFind = filteringQuery([
      { _id: '68e360b9d1a55e0e7f455bb9', merchant_id: 1, extra_point: 50 },
      { _id: '68e360b9d1a55e0e7f455bba', merchant_id: 3, extra_point: 50 },
    ]);

    await expect(bonusesFor(offerFind, [], [1, 3])).resolves.toBe(100);
  });

  it('given no stored tasks > then every merchant prices from the live offer catalogue', async () => {
    const offerFind = jest.fn().mockReturnValue(
      query([
        { merchant_id: 1, extra_point: 50 },
        { merchant_id: 3, extra_point: 50 },
      ]),
    );

    await expect(bonusesFor(offerFind, [], [1, 3])).resolves.toBe(100);
  });

  // Product rule, 6 Dec 2026: from the January 2027 GGQ only that month's
  // task brands give extra points, once each. A brand's own extra_point never pays.
  it('given the January 2027 quest > then only its task brand pays and no brand is read', async () => {
    const offerFind = jest
      .fn()
      .mockReturnValue(query([{ merchant_id: 3, extra_point: 150 }]));
    await expect(
      (
        buildService(offerFind) as unknown as {
          merchantBonuses: (
            quest: unknown,
            merchantIds: number[],
            session: unknown,
          ) => Promise<number>;
        }
      ).merchantBonuses(
        {
          start_date: new Date('2026-12-31T17:00:00.000Z'),
          tasks: [{ task_type: 'brand_purchase', merchant_id: 1, points: 200 }],
        },
        [1, 3],
        undefined,
      ),
    ).resolves.toBe(200);
    expect(offerFind).not.toHaveBeenCalled();
  });

  it('given the December 2026 quest > then a brand outside the tasks still pays from its own number', async () => {
    const offerFind = jest
      .fn()
      .mockReturnValue(query([{ merchant_id: 3, extra_point: 150 }]));

    await expect(
      (
        buildService(offerFind) as unknown as {
          merchantBonuses: (
            quest: unknown,
            merchantIds: number[],
            session: unknown,
          ) => Promise<number>;
        }
      ).merchantBonuses(
        {
          start_date: new Date('2026-11-30T17:00:00.000Z'),
          tasks: [{ task_type: 'brand_purchase', merchant_id: 1, points: 200 }],
        },
        [1, 3],
        undefined,
      ),
    ).resolves.toBe(350);
  });

  it('given a task covering one merchant > then the other merchant still pays from its offer', async () => {
    const offerFind = jest
      .fn()
      .mockReturnValue(query([{ merchant_id: 3, extra_point: 50 }]));

    // The old all-or-nothing rule scored 70 here: one matching task suppressed
    // the Offer fallback for the user's whole basket.
    await expect(
      bonusesFor(
        offerFind,
        [{ task_type: 'brand_purchase', merchant_id: 1, points: 70 }],
        [1, 3],
      ),
    ).resolves.toBe(120);
    // Only the uncovered merchant is queried for.
    expect(offerFind.mock.calls[0][0].merchant_id).toEqual({ $in: [3] });
  });

  it('given tasks covering every merchant > then no offer query is issued at all', async () => {
    const offerFind = jest.fn();

    await expect(
      bonusesFor(
        offerFind,
        [
          { task_type: 'brand_purchase', merchant_id: 1, points: 70 },
          { task_type: 'brand_purchase', merchant_id: 3, points: 30 },
        ],
        [1, 3],
      ),
    ).resolves.toBe(100);
    expect(offerFind).not.toHaveBeenCalled();
  });
});

function query(value: unknown) {
  const result = {
    select: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(value),
  };
  return result;
}
