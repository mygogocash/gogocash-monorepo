import { Types } from 'mongoose';

import {
  contributionFromConversion,
  contributionSnapshotForNonConversionEvent,
  conversionTransitionPolicy,
  customerOffer,
  deltaForNonConversionEvent,
  matchesBrandPurchaseTask,
  memoizeQuestFxRateProviderForEvent,
  membershipQualifiesAt,
  questEventSelectionDate,
  requalificationCanAward,
  QuestFxUnavailableError,
  QuestTaskProgressService,
  questAwardIdentity,
  referralScopeKey,
  referralStageAwardPoints,
  withinReferralPurchaseWindow,
  questTaskWindowDate,
  REFERRAL_PURCHASE_WINDOW_DAYS,
  referralJoinedAlreadyPaid,
} from './quest-task-progress.service';

describe('QuestTaskProgressService pure contracts', () => {
  describe('membership audience validity at immutable event time', () => {
    const tierId = new Types.ObjectId();
    const otherTierId = new Types.ObjectId();
    const at = new Date('2026-07-17T12:00:00.000Z');
    const membership = (overrides: Record<string, unknown> = {}) => ({
      tier_id: tierId,
      status: 'active',
      start_date: new Date('2026-07-01T00:00:00.000Z'),
      tier_assignment_started_at: new Date('2026-07-01T00:00:00.000Z'),
      end_date: new Date('2026-07-31T23:59:59.999Z'),
      cancelled_at: null,
      ...overrides,
    });

    it.each([
      ['active in-window membership', membership(), true],
      ['wrong tier', membership({ tier_id: otherTierId }), false],
      [
        'before current tier assignment',
        membership({
          tier_assignment_started_at: new Date('2026-07-18T00:00:00.000Z'),
        }),
        false,
      ],
      [
        'before membership start',
        membership({ start_date: new Date('2026-07-18T00:00:00.000Z') }),
        false,
      ],
      [
        'after membership expiry',
        membership({ end_date: new Date('2026-07-16T23:59:59.999Z') }),
        false,
      ],
      [
        'cancelled after event',
        membership({
          status: 'cancelled',
          cancelled_at: new Date('2026-07-18T00:00:00.000Z'),
        }),
        true,
      ],
      [
        'cancelled exactly at event',
        membership({ status: 'cancelled', cancelled_at: at }),
        false,
      ],
      [
        'cancelled before event',
        membership({
          status: 'cancelled',
          cancelled_at: new Date('2026-07-17T11:59:59.999Z'),
        }),
        false,
      ],
      [
        'cancelled without cancellation time',
        membership({ status: 'cancelled' }),
        false,
      ],
      [
        'expired with historical end boundary after event',
        membership({
          status: 'expired',
          end_date: new Date('2026-07-18T00:00:00.000Z'),
        }),
        true,
      ],
      [
        'expired without a valid end boundary',
        membership({ status: 'expired', end_date: 'not-a-date' }),
        false,
      ],
      ['pending membership', membership({ status: 'pending' }), false],
      ['paused membership', membership({ status: 'paused' }), false],
      ['unknown membership state', membership({ status: 'vip' }), false],
    ])('%s is evaluated deterministically', (_label, record, expected) => {
      expect(membershipQualifiesAt(record, [tierId.toHexString()], at)).toBe(
        expected,
      );
    });

    it('fails closed for missing membership, malformed configured ids, and malformed dates or assignment boundaries', () => {
      expect(membershipQualifiesAt(null, [tierId.toHexString()], at)).toBe(
        false,
      );
      expect(membershipQualifiesAt(membership(), ['gogopass'], at)).toBe(false);
      expect(
        membershipQualifiesAt(
          membership({ start_date: 'not-a-date' }),
          [tierId.toHexString()],
          at,
        ),
      ).toBe(false);
      expect(
        membershipQualifiesAt(
          membership({ tier_assignment_started_at: undefined }),
          [tierId.toHexString()],
          at,
        ),
      ).toBe(false);
      expect(
        membershipQualifiesAt(
          membership({ tier_assignment_started_at: 'not-a-date' }),
          [tierId.toHexString()],
          at,
        ),
      ).toBe(false);
    });

    it('denies historical tier-B replay before A-to-B assignment and admits post-switch events', () => {
      const tierB = new Types.ObjectId();
      const switchedAt = new Date('2026-07-17T12:00:00.000Z');
      const reassignedMembership = membership({
        tier_id: tierB,
        tier_assignment_started_at: switchedAt,
      });

      expect(
        membershipQualifiesAt(
          reassignedMembership,
          [tierB.toHexString()],
          new Date(switchedAt.getTime() - 1),
        ),
      ).toBe(false);
      expect(
        membershipQualifiesAt(
          reassignedMembership,
          [tierB.toHexString()],
          switchedAt,
        ),
      ).toBe(true);
    });

    it('uses provider period history for a delayed event after a lapse and resubscription', () => {
      const record = membership({
        start_date: new Date('2026-03-01T00:00:00.000Z'),
        end_date: new Date('2026-04-01T00:00:00.000Z'),
        provider_entitlement_periods: [
          {
            end_date: new Date('2026-02-01T00:00:00.000Z'),
            entitlement_id: 'gogopass',
            environment: 'production',
            product_id: 'gogopass_monthly_thb',
            start_date: new Date('2026-01-01T00:00:00.000Z'),
            tier_id: tierId,
          },
          {
            end_date: new Date('2026-04-01T00:00:00.000Z'),
            entitlement_id: 'gogopass',
            environment: 'production',
            product_id: 'gogopass_monthly_thb',
            start_date: new Date('2026-03-01T00:00:00.000Z'),
            tier_id: tierId,
          },
        ],
      });

      expect(
        membershipQualifiesAt(
          record,
          [tierId.toHexString()],
          new Date('2026-01-15T00:00:00.000Z'),
        ),
      ).toBe(true);
      expect(
        membershipQualifiesAt(
          record,
          [tierId.toHexString()],
          new Date('2026-02-15T00:00:00.000Z'),
        ),
      ).toBe(false);
    });

    it('treats account deletion as an exclusive historical-benefit cutoff', () => {
      const cutoff = new Date('2026-01-15T12:00:00.000Z');
      const record = membership({
        benefits_terminated_at: cutoff,
        provider_entitlement_periods: [
          {
            end_date: new Date('2026-02-01T00:00:00.000Z'),
            entitlement_id: 'gogopass',
            environment: 'production',
            product_id: 'gogopass_monthly_thb',
            start_date: new Date('2026-01-01T00:00:00.000Z'),
            tier_id: tierId,
          },
        ],
      });

      expect(
        membershipQualifiesAt(
          record,
          [tierId.toHexString()],
          new Date(cutoff.getTime() - 1),
        ),
      ).toBe(true);
      expect(
        membershipQualifiesAt(record, [tierId.toHexString()], cutoff),
      ).toBe(false);
      expect(
        membershipQualifiesAt(
          record,
          [tierId.toHexString()],
          new Date(cutoff.getTime() + 1),
        ),
      ).toBe(false);
    });
  });

  it('separates user and referral-pair achievement identities from event ids', () => {
    expect(questAwardIdentity('q1', 'task_spend', 'user1')).toBe(
      'quest:q1:task:task_spend:user:user1',
    );
    expect(questAwardIdentity('q1', 'task_ref', 'referrer', 'referee')).toBe(
      'quest:q1:task:task_ref:referrer:referrer:referee:referee',
    );
  });

  // #1060 Phase 8 — non-conversion delta helpers. These two functions replace
  // an inline `sourceType === 'account_registration' ? 1 : 0` ternary in
  // applyEffect. The regression they exist to prevent: adding a new
  // non-conversion source_type (partner_action) and silently getting 0 progress
  // because the ternary wasn't updated. The tests below pin the mapping so
  // any drift is a compile-time signal (via the exhaustiveness fence in the
  // service) followed by an actual assertion here.
  describe('non-conversion event delta and snapshot helpers', () => {
    it('advances quest progress by +1 for a partner_action event', () => {
      expect(deltaForNonConversionEvent('partner_action')).toBe(1);
      expect(
        contributionSnapshotForNonConversionEvent('partner_action'),
      ).toEqual({ partner_event_accepted: true });
    });

    it('advances quest progress by +1 for an account_registration event (parity guard)', () => {
      // Kept as a live assertion — if this ever drifts to 0, the referral
      // flow regresses invisibly, exactly the failure mode Phase 8 is
      // defending against for partner_action.
      expect(deltaForNonConversionEvent('account_registration')).toBe(1);
      expect(
        contributionSnapshotForNonConversionEvent('account_registration'),
      ).toEqual({ account_created: true });
    });

    it('returns 0 delta and an empty snapshot for an unknown source_type so an unrelated event never accidentally credits', () => {
      expect(deltaForNonConversionEvent('some_new_source' as never)).toBe(0);
      expect(
        contributionSnapshotForNonConversionEvent('some_new_source' as never),
      ).toEqual({});
    });
  });

  it('persists THB minor-unit normalization with immutable quote evidence', async () => {
    const quote = {
      rate: 35.25,
      as_of: new Date('2026-07-17T00:00:00.000Z'),
      source: 'test-fx',
    };
    const quoteToThb = jest.fn().mockResolvedValue(quote);
    const occurredAt = new Date('2026-07-16T23:59:00.000Z');
    await expect(
      contributionFromConversion(
        {
          event_type: 'approved',
          occurred_at: occurredAt,
          current: {
            conversion_status: 'approved',
            sale_amount: 12.34,
            payout: 1,
            currency: 'USD',
          },
        },
        { quoteToThb },
        0,
      ),
    ).resolves.toEqual({
      delta_thb_minor: 43_499,
      active_thb_minor: 43_499,
      snapshot: {
        original_amount_minor: 1234,
        original_currency: 'USD',
        fx_rate_to_thb: 35.25,
        fx_as_of: quote.as_of,
        fx_source: 'test-fx',
        normalized_thb_minor: 43_499,
      },
    });
    expect(quoteToThb).toHaveBeenCalledWith('USD', occurredAt);
  });

  it('memoizes one immutable FX snapshot per currency and reference date', async () => {
    const quote = {
      rate: 35,
      as_of: new Date('2026-07-16T00:00:00.000Z'),
      source: 'test-fx',
    };
    const provider = {
      quoteToThb: jest.fn().mockResolvedValue(quote),
    };
    const eventFx = memoizeQuestFxRateProviderForEvent(provider);
    const at = new Date('2026-07-17T06:00:00.000Z');

    const [first, second] = await Promise.all([
      eventFx.quoteToThb('usd', at),
      eventFx.quoteToThb('USD', at),
    ]);

    expect(provider.quoteToThb).toHaveBeenCalledTimes(1);
    expect(first).toBe(quote);
    expect(second).toBe(quote);
  });

  it('reversal reuses the prior immutable amount and never fetches current FX', async () => {
    const provider = { quoteToThb: jest.fn() };
    await expect(
      contributionFromConversion(
        {
          event_type: 'reversed',
          current: { conversion_status: 'rejected' },
        },
        provider,
        25_000,
      ),
    ).resolves.toMatchObject({
      delta_thb_minor: -25_000,
      active_thb_minor: 0,
    });
    expect(provider.quoteToThb).not.toHaveBeenCalled();
  });

  it('missing FX stays retryable and yields no contribution', async () => {
    await expect(
      contributionFromConversion(
        {
          event_type: 'approved',
          occurred_at: new Date('2026-07-17T00:00:00.000Z'),
          current: {
            conversion_status: 'approved',
            sale_amount: 100,
            payout: 5,
            currency: 'JPY',
          },
        },
        { quoteToThb: jest.fn().mockResolvedValue(null) },
        0,
      ),
    ).rejects.toBeInstanceOf(QuestFxUnavailableError);
  });

  it('correction emits only the immutable replacement delta', async () => {
    await expect(
      contributionFromConversion(
        {
          event_type: 'correction',
          occurred_at: new Date('2026-07-17T00:00:00.000Z'),
          current: {
            conversion_status: 'approved',
            sale_amount: 150,
            payout: 5,
            currency: 'THB',
          },
        },
        { quoteToThb: jest.fn() },
        10_000,
      ),
    ).resolves.toMatchObject({
      delta_thb_minor: 5_000,
      active_thb_minor: 15_000,
      snapshot: { normalized_thb_minor: 15_000 },
    });
  });

  it('compensates prior spend when a correction becomes non-earning', async () => {
    const provider = { quoteToThb: jest.fn() };
    await expect(
      contributionFromConversion(
        {
          event_type: 'correction',
          occurred_at: new Date('2026-07-17T00:00:00.000Z'),
          current: {
            conversion_status: 'approved',
            sale_amount: 150,
            payout: 0,
            currency: 'USD',
          },
        },
        provider,
        15_000,
      ),
    ).resolves.toEqual({
      delta_thb_minor: -15_000,
      active_thb_minor: 0,
      snapshot: {
        normalized_thb_minor: 0,
        disqualified_thb_minor: 15_000,
      },
    });
    expect(provider.quoteToThb).not.toHaveBeenCalled();
  });

  it('requires exact offer and merchant parity for brand purchases', () => {
    const task = {
      task_type: 'brand_purchase' as const,
      offer_id: 10,
      merchant_id: 20,
    };
    expect(
      matchesBrandPurchaseTask(task, { offer_id: 10, merchant_id: 20 }),
    ).toBe(true);
    expect(
      matchesBrandPurchaseTask(task, { offer_id: 11, merchant_id: 20 }),
    ).toBe(false);
    expect(
      matchesBrandPurchaseTask(task, { offer_id: 10, merchant_id: 21 }),
    ).toBe(false);
  });

  it('projects only bounded customer-safe brand offer fields', () => {
    const offer = customerOffer({
      task_type: 'brand_purchase',
      offer: {
        _id: 'offer-1',
        offer_name_display: 'Safe Shop',
        logo_desktop: 'https://cdn.example/logo.png',
        tracking_link: 'https://secret-network.example/click',
        commission_store: 'internal commission',
        raw: { secret: true },
      },
    } as never);
    expect(offer).toEqual({
      id: 'offer-1',
      name: 'Safe Shop',
      logo_url: 'https://cdn.example/logo.png',
      shop_path: '/shop/offer-1',
    });
    expect(offer).not.toHaveProperty('tracking_link');
    expect(offer).not.toHaveProperty('commission_store');
    expect(offer).not.toHaveProperty('raw');
  });

  it('selects conversion quests by immutable purchase time, not approval time', () => {
    const approvedAt = new Date('2026-08-01T00:00:00.000Z');
    const purchasedAt = new Date('2026-07-17T02:00:00.000Z');
    expect(
      questEventSelectionDate(
        'affiliate_conversion',
        { current: { datetime_conversion: purchasedAt } },
        approvedAt,
      ),
    ).toEqual(purchasedAt);
    expect(
      questEventSelectionDate('account_registration', {}, approvedAt),
    ).toEqual(approvedAt);
  });

  it('allows late approval/correction but blocks positive requalification after quest end', () => {
    const end = new Date('2026-07-31T16:59:59.999Z');
    const afterEnd = new Date('2026-08-01T00:00:00.000Z');
    expect(
      requalificationCanAward(
        { event_type: 'approved', occurred_at: afterEnd },
        end,
      ),
    ).toBe(true);
    expect(
      requalificationCanAward(
        { event_type: 'correction', occurred_at: afterEnd },
        end,
      ),
    ).toBe(true);
    expect(
      requalificationCanAward(
        { event_type: 'requalified', occurred_at: afterEnd },
        end,
      ),
    ).toBe(false);
  });

  it('gates only new positive conversion state on the current audience', () => {
    const questEnd = new Date('2026-07-31T16:59:59.999Z');
    const approved = {
      event_type: 'approved',
      occurred_at: new Date('2026-07-17T00:00:00.000Z'),
      current: {
        conversion_status: 'approved',
        sale_amount: 100,
        payout: 5,
      },
    };
    expect(
      conversionTransitionPolicy(approved, questEnd, false, 0, false),
    ).toMatchObject({
      currentlyEarning: true,
      shouldEvaluateContribution: false,
      audienceQualificationDenied: true,
    });
    expect(
      conversionTransitionPolicy(approved, questEnd, true, 0, false),
    ).toMatchObject({
      shouldEvaluateContribution: true,
      audienceQualificationDenied: false,
    });
  });

  it('keeps corrections and reversals evaluable for existing state after audience loss', () => {
    const questEnd = new Date('2026-07-31T16:59:59.999Z');
    const correction = {
      event_type: 'correction',
      occurred_at: new Date('2026-07-18T00:00:00.000Z'),
      current: {
        conversion_status: 'approved',
        sale_amount: 150,
        payout: 5,
      },
    };
    const reversed = {
      event_type: 'reversed',
      occurred_at: new Date('2026-07-19T00:00:00.000Z'),
      current: {
        conversion_status: 'rejected',
        sale_amount: 150,
        payout: 5,
      },
    };

    expect(
      conversionTransitionPolicy(correction, questEnd, false, 10_000, true),
    ).toMatchObject({
      currentlyEarning: true,
      shouldEvaluateContribution: true,
      audienceQualificationDenied: false,
    });
    expect(
      conversionTransitionPolicy(reversed, questEnd, false, 10_000, true),
    ).toMatchObject({
      currentlyEarning: false,
      shouldEvaluateContribution: true,
    });
    expect(
      conversionTransitionPolicy(
        { ...correction, event_type: 'requalified' },
        questEnd,
        false,
        0,
        false,
      ),
    ).toMatchObject({
      shouldEvaluateContribution: false,
      audienceQualificationDenied: true,
    });
    expect(
      conversionTransitionPolicy(
        { ...correction, event_type: 'requalified' },
        questEnd,
        false,
        0,
        true,
      ),
    ).toMatchObject({
      shouldEvaluateContribution: true,
      audienceQualificationDenied: false,
    });
  });

  it('returns all-audience and matching-tier quests but hides ineligible tiers', async () => {
    const userId = new Types.ObjectId();
    const eligibleTierId = new Types.ObjectId();
    const ineligibleTierId = new Types.ObjectId();
    const task = {
      task_key: 'referral-task',
      task_type: 'friend_referral',
      completion_rule: 'account_created',
      points: 100,
      sort_order: 0,
      enabled: true,
      wording: 'Refer a friend',
      wording_en: 'Refer a friend',
      wording_th: 'ชวนเพื่อน',
      notes: '',
    };
    const quest = (
      audience: Record<string, unknown>,
      id = new Types.ObjectId(),
    ) => ({
      _id: id,
      reward_model: 'task_v2',
      config_revision: 1,
      start_date: new Date('2026-07-01T00:00:00.000Z'),
      end_date: new Date('2026-07-31T16:59:59.999Z'),
      reward_caps: {
        max_awards_per_user: null,
        max_referrals_per_user: null,
      },
      audience,
      tasks: [task],
    });
    const allQuest = quest({ kind: 'all', tier_ids: [] });
    const eligibleQuest = quest({
      kind: 'membership_tiers',
      tier_ids: [eligibleTierId.toHexString()],
    });
    const ineligibleQuest = quest({
      kind: 'membership_tiers',
      tier_ids: [ineligibleTierId.toHexString()],
    });
    const questQuery = {
      sort: jest.fn(),
      populate: jest
        .fn()
        .mockResolvedValue([allQuest, eligibleQuest, ineligibleQuest]),
    };
    questQuery.sort.mockReturnValue(questQuery);
    const questModel = { find: jest.fn().mockReturnValue(questQuery) };
    const membershipModel = {
      findOne: jest.fn().mockResolvedValue({
        tier_id: eligibleTierId,
        status: 'active',
        start_date: new Date('2026-07-01T00:00:00.000Z'),
        tier_assignment_started_at: new Date('2026-07-01T00:00:00.000Z'),
        end_date: new Date('2026-07-31T16:59:59.999Z'),
        cancelled_at: null,
      }),
    };
    const progressModel = { find: jest.fn().mockResolvedValue([]) };
    const service = new QuestTaskProgressService(
      questModel as never,
      {} as never,
      membershipModel as never,
      {} as never,
      {} as never,
      progressModel as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        acceptedEnvironment: 'production',
        enabled: false,
        entitlementId: 'gogopass',
        productIds: [],
        tierId: '',
      } as never,
    );

    const response = await service.getCustomerProgress(
      userId.toHexString(),
      new Date('2026-07-17T00:00:00.000Z'),
    );

    expect(questModel.find).toHaveBeenCalledWith({
      reward_model: 'task_v2',
      publication_status: { $ne: 'draft' },
      status: { $ne: 'close' },
      start_date: { $lte: new Date('2026-07-17T00:00:00.000Z') },
      end_date: { $gte: new Date('2026-07-17T00:00:00.000Z') },
    });
    expect(response.map((entry) => entry.quest_id)).toEqual([
      allQuest._id.toHexString(),
      eligibleQuest._id.toHexString(),
    ]);
    expect(membershipModel.findOne).toHaveBeenCalledTimes(2);
    expect(progressModel.find).toHaveBeenCalledTimes(2);
  });
});

describe('friend_referral pays in two halves (#2352)', () => {
  const occurredAt = new Date('2026-07-17T12:00:00.000Z');

  const referralQuest = (
    questId: Types.ObjectId,
    completionRule: 'account_created' | 'first_earning_conversion',
    points = 100,
    rewardCaps: Record<string, number | null> = {
      max_awards_per_user: null,
      max_referrals_per_user: null,
    },
  ) => ({
    _id: questId,
    reward_model: 'task_v2',
    publication_status: 'published',
    config_revision: 1,
    start_date: new Date('2026-07-01T00:00:00.000Z'),
    end_date: new Date('2026-07-31T16:59:59.999Z'),
    reward_caps: rewardCaps,
    audience: { kind: 'all', tier_ids: [] },
    tasks: [
      {
        task_key: 'task_friend_referral_001',
        task_type: 'friend_referral',
        completion_rule: completionRule,
        points,
        sort_order: 0,
        enabled: true,
        wording: 'Refer a friend',
        wording_en: 'Refer a friend',
        wording_th: 'ชวนเพื่อน',
        notes: '',
      },
    ],
  });

  const harness = (
    completionRule: 'account_created' | 'first_earning_conversion',
    referee: Record<string, unknown> | null,
    points = 100,
    rewardCaps: Record<string, number | null> = {
      max_awards_per_user: null,
      max_referrals_per_user: null,
    },
    referralsAlreadyAwarded = 0,
  ) => {
    const questId = new Types.ObjectId();
    const questModel = {
      find: jest
        .fn()
        .mockResolvedValue([
          referralQuest(questId, completionRule, points, rewardCaps),
        ]),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    const userModel = {
      findById: jest.fn().mockResolvedValue(referee),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    const membershipModel = { findOne: jest.fn().mockResolvedValue(null) };
    const pointRows = new Map<string, Record<string, unknown>>();
    const pointModel = {
      updateOne: jest.fn(
        async (
          filter: Record<string, unknown>,
          update: Record<string, unknown>,
        ) => {
          const key = String(filter.idempotency_key);
          if (!pointRows.has(key)) {
            pointRows.set(key, {
              ...((update.$setOnInsert ?? {}) as Record<string, unknown>),
            });
          }
          return {};
        },
      ),
      findOne: jest.fn(async (filter: Record<string, unknown>) => {
        return pointRows.get(String(filter.idempotency_key)) ?? null;
      }),
    };
    const ingestionModel = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue([{}]),
      updateOne: jest.fn().mockResolvedValue({}),
    };
    const progressModel = {
      findOne: jest.fn().mockResolvedValue(null),
      countDocuments: jest.fn().mockResolvedValue(referralsAlreadyAwarded),
      updateOne: jest.fn().mockResolvedValue({}),
    };
    const contributionModel = {
      findOne: jest.fn().mockResolvedValue(null),
      updateOne: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue([{}]),
    };
    const failureHook = { afterStage: jest.fn().mockResolvedValue(undefined) };
    const service = new QuestTaskProgressService(
      questModel as never,
      userModel as never,
      membershipModel as never,
      pointModel as never,
      ingestionModel as never,
      progressModel as never,
      contributionModel as never,
      {} as never,
      {} as never,
      failureHook as never,
      {} as never,
    );
    return { service, questModel, userModel, pointModel, progressModel };
  };

  const outboxFor = (
    referrerId: Types.ObjectId,
    refereeId: Types.ObjectId,
  ) => ({
    source_type: 'account_registration',
    source_event_id: 'transition-2352',
    aggregate_id: refereeId.toHexString(),
    event_type: 'account_created',
    transition_version: 1,
    occurred_at: occurredAt,
    payload: {
      user_id: refereeId.toHexString(),
      referrer_id: referrerId.toHexString(),
      registration_source: 'line',
    },
  });

  const awardedPoints = (pointModel: { updateOne: jest.Mock }): number[] =>
    pointModel.updateOne.mock.calls
      .map(
        (call) =>
          (
            call[1] as {
              $setOnInsert?: { point?: number; action?: string };
            }
          ).$setOnInsert,
      )
      .filter((row) => row?.action === 'quest_task_v2')
      .map((row) => Number(row?.point));

  it('given account+purchase mode > when the friend joins > awards half the points', async () => {
    const referrerId = new Types.ObjectId();
    const refereeId = new Types.ObjectId();
    const { service, pointModel } = harness('first_earning_conversion', {
      _id: refereeId,
      verified_phone_e164: '+66812345678',
      createdAt: occurredAt,
    });

    await service.applyOutboxInSession(
      outboxFor(referrerId, refereeId),
      undefined as never,
    );

    expect(awardedPoints(pointModel)).toEqual([50]);
  });

  it('given account+purchase mode > when the friend joins > scopes the row to the joined half', async () => {
    const referrerId = new Types.ObjectId();
    const refereeId = new Types.ObjectId();
    const { service, progressModel } = harness('first_earning_conversion', {
      _id: refereeId,
      verified_phone_e164: '+66812345678',
      createdAt: occurredAt,
    });

    await service.applyOutboxInSession(
      outboxFor(referrerId, refereeId),
      undefined as never,
    );

    const scopeKeys = progressModel.findOne.mock.calls.map((call) =>
      String(
        (call[0] as { progress_scope_key?: unknown }).progress_scope_key ?? '',
      ),
    );
    expect(scopeKeys).toContain(
      `referrer:${referrerId.toHexString()}:referee:${refereeId.toHexString()}:stage:joined`,
    );
  });

  it('given account-only mode > when the friend joins > awards the whole task value', async () => {
    const referrerId = new Types.ObjectId();
    const refereeId = new Types.ObjectId();
    const { service, pointModel } = harness('account_created', {
      _id: refereeId,
      verified_phone_e164: '+66812345678',
      createdAt: occurredAt,
    });

    await service.applyOutboxInSession(
      outboxFor(referrerId, refereeId),
      undefined as never,
    );

    expect(awardedPoints(pointModel)).toEqual([100]);
  });

  it('given a friend with no verified phone > still awards the referrer', async () => {
    const referrerId = new Types.ObjectId();
    const refereeId = new Types.ObjectId();
    const { service, pointModel } = harness('account_created', {
      _id: refereeId,
      verified_phone_e164: null,
      createdAt: occurredAt,
    });

    await service.applyOutboxInSession(
      outboxFor(referrerId, refereeId),
      undefined as never,
    );

    expect(awardedPoints(pointModel)).toEqual([100]);
  });
});

describe('referral purchase window (#2352)', () => {
  const joinedAt = new Date('2026-07-01T00:00:00.000Z');
  const daysAfterJoining = (days: number) =>
    new Date(joinedAt.getTime() + days * 24 * 60 * 60 * 1000);

  it('given the friend buys the same day > counts', () => {
    expect(withinReferralPurchaseWindow(joinedAt, joinedAt)).toBe(true);
  });

  it('given the friend buys on day 89 > counts', () => {
    expect(withinReferralPurchaseWindow(joinedAt, daysAfterJoining(89))).toBe(
      true,
    );
  });

  it('given the friend buys exactly on the last day > counts', () => {
    expect(
      withinReferralPurchaseWindow(
        joinedAt,
        daysAfterJoining(REFERRAL_PURCHASE_WINDOW_DAYS),
      ),
    ).toBe(true);
  });

  it('given the friend buys a day past the window > does not count', () => {
    expect(
      withinReferralPurchaseWindow(
        joinedAt,
        daysAfterJoining(REFERRAL_PURCHASE_WINDOW_DAYS + 1),
      ),
    ).toBe(false);
  });

  it('given a purchase dated before the account existed > does not count', () => {
    expect(withinReferralPurchaseWindow(joinedAt, daysAfterJoining(-1))).toBe(
      false,
    );
  });

  /*
   * The operator-set window (#2598), stamped onto the friend at registration.
   *
   * Read from the FRIEND, never live from the programme setting, so changing
   * the setting cannot shorten a window somebody was already promised. The
   * number is on screen to customers, so moving it under an existing friend
   * would retract a stated promise.
   */
  it('given the friend was stamped with a shorter window > honours their own', () => {
    expect(
      withinReferralPurchaseWindow(joinedAt, daysAfterJoining(45), 30),
    ).toBe(false);
    expect(
      withinReferralPurchaseWindow(joinedAt, daysAfterJoining(29), 30),
    ).toBe(true);
  });

  it('given a friend referred before the setting existed > keeps the 90 they were promised', () => {
    expect(
      withinReferralPurchaseWindow(joinedAt, daysAfterJoining(89), undefined),
    ).toBe(true);
  });

  /*
   * A stamp that is junk must not silently become "forever" or "never". Falling
   * back to the shipped 90 is the only answer that matches what the friend was
   * actually told.
   */
  it.each([0, -5, Number.NaN, 2.5])(
    'given an unusable stamp of %p > falls back to the promised 90',
    (stamped) => {
      expect(
        withinReferralPurchaseWindow(joinedAt, daysAfterJoining(89), stamped),
      ).toBe(true);
      expect(
        withinReferralPurchaseWindow(joinedAt, daysAfterJoining(91), stamped),
      ).toBe(false);
    },
  );

  it('holds the window the product agreed on', () => {
    expect(REFERRAL_PURCHASE_WINDOW_DAYS).toBe(90);
  });
});

describe('referral stage award split (#2352)', () => {
  it('given account-only mode > the joined half is the whole task value', () => {
    expect(
      referralStageAwardPoints(
        { points: 100, completion_rule: 'account_created' },
        'joined',
      ),
    ).toBe(100);
  });

  it('given account+purchase mode > halves an even task value', () => {
    const task = {
      points: 100,
      completion_rule: 'first_earning_conversion' as const,
    };
    expect(referralStageAwardPoints(task, 'joined')).toBe(50);
    expect(referralStageAwardPoints(task, 'purchased')).toBe(50);
  });

  it('given an odd task value > the halves still sum to it', () => {
    const task = {
      points: 5,
      completion_rule: 'first_earning_conversion' as const,
    };
    const joined = referralStageAwardPoints(task, 'joined');
    const purchased = referralStageAwardPoints(task, 'purchased');
    expect(joined + purchased).toBe(5);
    expect(joined).toBe(2);
    expect(purchased).toBe(3);
  });

  it('keeps the two halves in separate progress rows', () => {
    const referrerId = new Types.ObjectId();
    const refereeId = new Types.ObjectId();
    expect(referralScopeKey(referrerId, refereeId, 'joined')).not.toBe(
      referralScopeKey(referrerId, refereeId, 'purchased'),
    );
    expect(referralScopeKey(referrerId, refereeId, 'purchased')).toBe(
      `referrer:${referrerId.toHexString()}:referee:${refereeId.toHexString()}:stage:purchased`,
    );
  });
});

describe('referral points are uncapped (#2352)', () => {
  const occurredAt = new Date('2026-07-17T12:00:00.000Z');

  const run = async (rewardCaps: Record<string, number | null>) => {
    const referrerId = new Types.ObjectId();
    const refereeId = new Types.ObjectId();
    const questId = new Types.ObjectId();
    const quest = {
      _id: questId,
      reward_model: 'task_v2',
      publication_status: 'published',
      config_revision: 1,
      start_date: new Date('2026-07-01T00:00:00.000Z'),
      end_date: new Date('2026-07-31T16:59:59.999Z'),
      reward_caps: rewardCaps,
      audience: { kind: 'all', tier_ids: [] },
      tasks: [
        {
          task_key: 'task_friend_referral_001',
          task_type: 'friend_referral',
          completion_rule: 'account_created',
          points: 100,
          sort_order: 0,
          enabled: true,
          wording: 'Refer a friend',
          wording_en: 'Refer a friend',
          wording_th: 'ชวนเพื่อน',
          notes: '',
        },
      ],
    };
    const pointRows = new Map<string, Record<string, unknown>>();
    const pointModel = {
      updateOne: jest.fn(
        async (
          filter: Record<string, unknown>,
          update: Record<string, unknown>,
        ) => {
          const key = String(filter.idempotency_key);
          if (!pointRows.has(key)) {
            pointRows.set(key, {
              ...((update.$setOnInsert ?? {}) as Record<string, unknown>),
            });
          }
          return {};
        },
      ),
      findOne: jest.fn(
        async (filter: Record<string, unknown>) =>
          pointRows.get(String(filter.idempotency_key)) ?? null,
      ),
    };
    const progressModel = {
      findOne: jest.fn().mockResolvedValue(null),
      // Whatever the ceiling is, the referrer is already past it.
      countDocuments: jest.fn().mockResolvedValue(999),
      updateOne: jest.fn().mockResolvedValue({}),
    };
    const service = new QuestTaskProgressService(
      {
        find: jest.fn().mockResolvedValue([quest]),
        updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
      } as never,
      {
        findById: jest.fn().mockResolvedValue({
          _id: refereeId,
          verified_phone_e164: '+66812345678',
          createdAt: occurredAt,
        }),
        updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
      } as never,
      { findOne: jest.fn().mockResolvedValue(null) } as never,
      pointModel as never,
      {
        findOne: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue([{}]),
        updateOne: jest.fn().mockResolvedValue({}),
      } as never,
      progressModel as never,
      {
        findOne: jest.fn().mockResolvedValue(null),
        updateOne: jest.fn().mockResolvedValue({}),
        create: jest.fn().mockResolvedValue([{}]),
      } as never,
      {} as never,
      {} as never,
      { afterStage: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
    );

    await service.applyOutboxInSession(
      {
        source_type: 'account_registration',
        source_event_id: 'transition-cap',
        aggregate_id: refereeId.toHexString(),
        event_type: 'account_created',
        transition_version: 1,
        occurred_at: occurredAt,
        payload: {
          user_id: refereeId.toHexString(),
          referrer_id: referrerId.toHexString(),
          registration_source: 'firebase_google',
        },
      },
      undefined as never,
    );

    return {
      awarded: pointModel.updateOne.mock.calls
        .map(
          (call) =>
            (call[1] as { $setOnInsert?: { action?: string } }).$setOnInsert,
        )
        .filter((row) => row?.action === 'quest_task_v2').length,
      progressWrite: progressModel.updateOne.mock.calls[0]?.[1] as
        | { $set?: { cap_reached?: boolean; cap_reason?: string | null } }
        | undefined,
    };
  };

  it('given a per-friend ceiling the referrer is already past > still awards', async () => {
    const { awarded, progressWrite } = await run({
      max_awards_per_user: null,
      max_referrals_per_user: 1,
    });
    expect(awarded).toBe(1);
    expect(progressWrite?.$set?.cap_reached).toBe(false);
    expect(progressWrite?.$set?.cap_reason).toBeNull();
  });

  it('given a per-quest award ceiling the referrer is already past > still awards', async () => {
    const { awarded, progressWrite } = await run({
      max_awards_per_user: 1,
      max_referrals_per_user: null,
    });
    expect(awarded).toBe(1);
    expect(progressWrite?.$set?.cap_reached).toBe(false);
  });
});

describe('which date picks a task its quest (#2352)', () => {
  const purchasedAt = new Date('2026-09-20T00:00:00.000Z');
  const joinedAt = new Date('2026-07-20T00:00:00.000Z');

  it('given a referral task > uses the day the friend joined', () => {
    expect(questTaskWindowDate('friend_referral', purchasedAt, joinedAt)).toBe(
      joinedAt,
    );
  });

  it('given a brand purchase task > uses the day of the purchase', () => {
    expect(questTaskWindowDate('brand_purchase', purchasedAt, joinedAt)).toBe(
      purchasedAt,
    );
  });

  it('given a spend target task > uses the day of the purchase', () => {
    expect(questTaskWindowDate('spend_target', purchasedAt, joinedAt)).toBe(
      purchasedAt,
    );
  });

  it('given a referral task with no join date on file > falls back to the event date', () => {
    expect(questTaskWindowDate('friend_referral', purchasedAt, null)).toBe(
      purchasedAt,
    );
  });
});

describe('the purchased half looks up quests by the friend join date (#2352)', () => {
  it('searches the window that contained the signup, not only the purchase', async () => {
    const refereeId = new Types.ObjectId();
    const referrerId = new Types.ObjectId();
    const joinedAt = new Date('2026-07-20T00:00:00.000Z');
    const purchasedAt = new Date('2026-09-20T00:00:00.000Z');

    const questModel = {
      find: jest.fn().mockResolvedValue([]),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    const service = new QuestTaskProgressService(
      questModel as never,
      {
        findById: jest.fn().mockResolvedValue({
          _id: refereeId,
          referred_by: referrerId.toHexString(),
          createdAt: joinedAt,
        }),
        updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
      } as never,
      {} as never,
      {} as never,
      {
        findOne: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue([{}]),
        updateOne: jest.fn().mockResolvedValue({}),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { afterStage: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
    );

    await service.applyOutboxInSession(
      {
        source_type: 'affiliate_conversion',
        source_event_id: 'conversion:involve:acct:9001:transition:v1',
        aggregate_id: 'involve:acct:9001',
        event_type: 'approved',
        transition_version: 1,
        occurred_at: purchasedAt,
        payload: {
          event_type: 'approved',
          occurred_at: purchasedAt,
          current: {
            user_id: refereeId.toHexString(),
            datetime_conversion: purchasedAt,
            conversion_status: 'approved',
          },
        },
      },
      undefined as never,
    );

    const filter = questModel.find.mock.calls[0][0] as {
      $or?: Array<Record<string, { $lte?: Date; $gte?: Date }>>;
    };
    const anchors = (filter.$or ?? []).map((clause) =>
      String(clause.start_date?.$lte?.toISOString?.() ?? ''),
    );
    expect(anchors).toContain(joinedAt.toISOString());
    expect(anchors).toContain(purchasedAt.toISOString());
  });
});

describe('customer referral progress counts friends, not rows (#2349)', () => {
  const questId = new Types.ObjectId();
  const beneficiaryId = new Types.ObjectId();
  const friendA = new Types.ObjectId();
  const friendB = new Types.ObjectId();

  const progressRow = (
    refereeId: Types.ObjectId,
    stage: 'joined' | 'purchased',
    awarded: boolean,
  ) => ({
    quest_id: questId,
    task_key: 'task_friend_referral_001',
    task_type: 'friend_referral',
    progress_scope_key: referralScopeKey(beneficiaryId, refereeId, stage),
    beneficiary_user_id: beneficiaryId,
    referee_user_id: refereeId,
    current_value: awarded ? 1 : 0,
    target_value: 1,
    completed: awarded,
    active_award: awarded,
    award_epoch: 0,
    active_awarded_points: awarded ? 5 : 0,
    active_gogopass_bonus_points: 0,
    cap_reached: false,
    cap_reason: null,
    config_revision: 1,
  });

  const readProgress = async (rows: Array<Record<string, unknown>>) => {
    const quest = {
      _id: questId,
      reward_model: 'task_v2',
      publication_status: 'published',
      status: 'open',
      config_revision: 1,
      start_date: new Date('2026-07-01T00:00:00.000Z'),
      end_date: new Date('2026-07-31T16:59:59.999Z'),
      reward_caps: { max_awards_per_user: null, max_referrals_per_user: null },
      audience: { kind: 'all', tier_ids: [] },
      tasks: [
        {
          task_key: 'task_friend_referral_001',
          task_type: 'friend_referral',
          completion_rule: 'first_earning_conversion',
          points: 10,
          sort_order: 0,
          enabled: true,
          wording_en: 'Invite a friend',
          wording_th: 'ชวนเพื่อน',
          notes: '',
        },
      ],
    };
    const chain = {
      sort: () => chain,
      populate: () => Promise.resolve([quest]),
    };
    const service = new QuestTaskProgressService(
      { find: jest.fn().mockReturnValue(chain) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { find: jest.fn().mockResolvedValue(rows) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const [questProgress] = await service.getCustomerProgress(
      beneficiaryId.toHexString(),
      new Date('2026-07-17T00:00:00.000Z'),
    );
    return questProgress.tasks[0].progress;
  };

  it('given two friends across three awarded halves > counts two friends', async () => {
    const progress = await readProgress([
      progressRow(friendA, 'joined', true),
      progressRow(friendA, 'purchased', true),
      progressRow(friendB, 'joined', true),
    ]);
    expect(progress.current).toBe(2);
  });

  it('given an uncapped referral task > never reads as finished', async () => {
    const progress = await readProgress([
      progressRow(friendA, 'joined', true),
      progressRow(friendA, 'purchased', true),
    ]);
    expect(progress.state).toBe('in_progress');
    expect(progress.target).toBeNull();
  });

  it('given no friends yet > reads as not started', async () => {
    const progress = await readProgress([]);
    expect(progress.current).toBe(0);
    expect(progress.state).toBe('not_started');
  });

  it('given a friend whose halves were all reversed > reads as compensated', async () => {
    const progress = await readProgress([
      {
        ...progressRow(friendA, 'joined', false),
        compensated_at: new Date('2026-07-18T00:00:00.000Z'),
        award_epoch: 1,
      },
    ]);
    expect(progress.current).toBe(0);
    expect(progress.state).toBe('compensated');
  });
});

describe('friend_referral getCustomerProgress aggregation (#2349)', () => {
  const at = new Date('2026-07-17T00:00:00.000Z');
  const referralTask = {
    task_key: 'referral-task',
    task_type: 'friend_referral',
    completion_rule: 'account_created',
    points: 100,
    sort_order: 0,
    enabled: true,
    wording: 'Refer a friend',
    wording_en: 'Refer a friend',
    wording_th: 'ชวนเพื่อน',
    notes: '',
  };

  const harness = (opts: {
    maxReferrals: number | null;
    rows: Array<Record<string, unknown>>;
  }) => {
    const userId = new Types.ObjectId();
    const questId = new Types.ObjectId();
    const quest = {
      _id: questId,
      reward_model: 'task_v2',
      publication_status: 'published',
      config_revision: 1,
      start_date: new Date('2026-07-01T00:00:00.000Z'),
      end_date: new Date('2026-07-31T16:59:59.999Z'),
      reward_caps: {
        max_awards_per_user: null,
        max_referrals_per_user: opts.maxReferrals,
      },
      audience: { kind: 'all', tier_ids: [] },
      tasks: [referralTask],
    };
    const questQuery = {
      sort: jest.fn(),
      populate: jest.fn().mockResolvedValue([quest]),
    };
    questQuery.sort.mockReturnValue(questQuery);
    const progressModel = {
      find: jest.fn().mockResolvedValue(
        opts.rows.map((row, index) => ({
          task_key: referralTask.task_key,
          task_type: 'friend_referral',
          // Real referral rows always name their referee; one friend per row
          // here, which is what these cases are describing.
          referee_user_id: new Types.ObjectId(),
          progress_scope_key: `referrer:x:referee:${index}:stage:joined`,
          current_value: 1,
          completed: false,
          active_award: false,
          award_epoch: 0,
          cap_reached: false,
          cap_reason: null,
          compensated_at: null,
          completed_at: null,
          active_awarded_points: 0,
          ...row,
        })),
      ),
    };
    const service = new QuestTaskProgressService(
      { find: jest.fn().mockReturnValue(questQuery) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      progressModel as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        acceptedEnvironment: 'production',
        enabled: false,
        entitlementId: 'gogopass',
        productIds: [],
        tierId: '',
      } as never,
    );
    return { service, userId, questId };
  };

  it('tells the app which completion rule the task runs', async () => {
    /*
     * The customer app decides what to promise from this field: an
     * `account_created` task pays its points whole, a `first_earning_conversion`
     * task pays half on sign-up and half when the friend's first cashback is
     * approved, and only the second has a 90-day window to state.
     *
     * Without it the app cannot tell the two apart and defaults to the wrong
     * sentence — it reads "paid in full when they create an account" over a task
     * that pays half of that, which is a promise we do not keep.
     */
    const { service, userId } = harness({ maxReferrals: null, rows: [] });

    const [quest] = await service.getCustomerProgress(userId.toHexString(), at);

    expect(quest.tasks[0]).toMatchObject({
      task_type: 'friend_referral',
      completion_rule: 'account_created',
    });
  });

  it('does not put a completion rule on tasks that have none', async () => {
    // Only friend_referral carries one; anything else would be inventing a rule.
    const { service, userId } = harness({ maxReferrals: null, rows: [] });
    const [quest] = await service.getCustomerProgress(userId.toHexString(), at);
    for (const task of quest.tasks) {
      if (task.task_type !== 'friend_referral') {
        expect(task).not.toHaveProperty('completion_rule');
      }
    }
  });

  it('stays in_progress after one awarded referral', async () => {
    const { service, userId } = harness({
      maxReferrals: 5,
      rows: [
        {
          active_award: true,
          completed: true,
          completed_at: at,
          active_awarded_points: 100,
        },
      ],
    });

    const [quest] = await service.getCustomerProgress(userId.toHexString(), at);
    expect(quest.tasks[0]?.progress).toMatchObject({
      state: 'in_progress',
      current: 1,
      // Referral points are uncapped, so there is no finish line to report.
      target: null,
    });
  });

  it('never marks completed, however many friends land', async () => {
    const { service, userId } = harness({
      maxReferrals: 2,
      rows: [
        {
          active_award: true,
          completed: true,
          completed_at: at,
          active_awarded_points: 100,
        },
        {
          active_award: true,
          completed: true,
          completed_at: at,
          active_awarded_points: 100,
        },
      ],
    });

    const [quest] = await service.getCustomerProgress(userId.toHexString(), at);
    expect(quest.tasks[0]?.progress).toMatchObject({
      // An uncapped task has no finish line: it must never grey itself out.
      state: 'in_progress',
      current: 2,
      target: null,
    });
  });

  it('excludes historically cap-refused rows, which never earned anything', async () => {
    const { service, userId } = harness({
      maxReferrals: 5,
      rows: [
        ...Array.from({ length: 5 }, () => ({
          active_award: true,
          completed: true,
          completed_at: at,
          active_awarded_points: 100,
        })),
        {
          current_value: 1,
          active_award: false,
          completed: false,
          cap_reached: true,
          cap_reason: 'max_referrals_per_user',
        },
        {
          current_value: 1,
          active_award: false,
          completed: false,
          cap_reached: true,
          cap_reason: 'max_referrals_per_user',
        },
      ],
    });

    const [quest] = await service.getCustomerProgress(userId.toHexString(), at);
    expect(quest.tasks[0]?.progress).toMatchObject({
      // Uncapped now, so it stays open however many friends have landed.
      state: 'in_progress',
      // The two cap-refused rows never earned anything and must not inflate
      // the count — that is what made the label read past the old ceiling.
      current: 5,
      target: null,
      // Historical rows keep their marks; nothing new is refused this way.
      cap_reached: true,
      cap_reason: 'max_referrals_per_user',
    });
  });

  it('does not count a reversed referral toward current or completed', async () => {
    const { service, userId } = harness({
      maxReferrals: 5,
      rows: [
        {
          current_value: 0,
          active_award: false,
          completed: false,
          award_epoch: 1,
          compensated_at: at,
        },
      ],
    });

    const [quest] = await service.getCustomerProgress(userId.toHexString(), at);
    expect(quest.tasks[0]?.progress).toMatchObject({
      state: 'compensated',
      current: 0,
      target: null,
    });
  });

  it('never reports completed for uncapped referral tasks after a single award', async () => {
    const { service, userId } = harness({
      maxReferrals: null,
      rows: [
        {
          active_award: true,
          completed: true,
          completed_at: at,
          active_awarded_points: 100,
        },
      ],
    });

    const [quest] = await service.getCustomerProgress(userId.toHexString(), at);
    expect(quest.tasks[0]?.progress).toMatchObject({
      state: 'in_progress',
      current: 1,
      target: null,
    });
  });
});

describe('referralJoinedAlreadyPaid', () => {
  const QUEST_A = '507f1f77bcf86cd799439011';
  const QUEST_B = '507f191e810c19729de860ea';

  it('given no earlier award > then the inviter is paid', () => {
    expect(referralJoinedAlreadyPaid(null, QUEST_A)).toBe(false);
    expect(referralJoinedAlreadyPaid(undefined, QUEST_A)).toBe(false);
  });

  it('given the award already exists under ANOTHER quest > then it is refused', () => {
    // The double-pay: friend joined during quest A, signed in by phone during
    // quest B, and the quest-scoped index let the second award through.
    expect(referralJoinedAlreadyPaid({ quest_id: QUEST_A }, QUEST_B)).toBe(
      true,
    );
  });

  it('given the award exists under THIS quest > then it is not blocked here', () => {
    // Left to the unique index and the normal progress path, which legitimately
    // updates the same row — refusing here would break the joined-then-purchased
    // progression inside one quest.
    expect(referralJoinedAlreadyPaid({ quest_id: QUEST_A }, QUEST_A)).toBe(
      false,
    );
  });

  it('given ids of different shapes for the same quest > then it is still the same quest', () => {
    // Mongo hands these back as ObjectIds, the payload carries strings.
    const asObjectId = { toString: () => QUEST_A };
    expect(referralJoinedAlreadyPaid({ quest_id: asObjectId }, QUEST_A)).toBe(
      false,
    );
  });

  it('given an unreadable id on either side > then it does not block the award', () => {
    // Fails OPEN on purpose. Blocking on a value we cannot read would silently
    // stop paying inviters, which is the failure this whole audit is about.
    expect(referralJoinedAlreadyPaid({ quest_id: null }, QUEST_A)).toBe(false);
    expect(referralJoinedAlreadyPaid({ quest_id: QUEST_A }, null)).toBe(false);
  });
});
