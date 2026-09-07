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

describe('friend_referral sybil gate on account_created (#2246)', () => {
  const occurredAt = new Date('2026-07-17T12:00:00.000Z');

  const referralQuest = (questId: Types.ObjectId) => ({
    _id: questId,
    reward_model: 'task_v2',
    publication_status: 'published',
    config_revision: 1,
    start_date: new Date('2026-07-01T00:00:00.000Z'),
    end_date: new Date('2026-07-31T16:59:59.999Z'),
    reward_caps: { max_awards_per_user: null, max_referrals_per_user: null },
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
  });

  const harness = (referee: Record<string, unknown> | null) => {
    const questId = new Types.ObjectId();
    const questModel = {
      find: jest.fn().mockResolvedValue([referralQuest(questId)]),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    const userModel = {
      findById: jest.fn().mockResolvedValue(referee),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    const ingestionModel = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue([{}]),
      updateOne: jest.fn().mockResolvedValue({}),
    };
    const progressModel = { findOne: jest.fn().mockResolvedValue(null) };
    const failureHook = { afterStage: jest.fn().mockResolvedValue(undefined) };
    const service = new QuestTaskProgressService(
      questModel as never,
      userModel as never,
      {} as never,
      {} as never,
      ingestionModel as never,
      progressModel as never,
      {} as never,
      {} as never,
      {} as never,
      failureHook as never,
      {} as never,
    );
    return { service, questModel, userModel, ingestionModel, progressModel };
  };

  const outboxFor = (
    referrerId: Types.ObjectId,
    refereeId: Types.ObjectId,
  ) => ({
    source_type: 'account_registration',
    source_event_id: 'transition-2246',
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

  it('refuses the quest award when the referee has no verified phone', async () => {
    const referrerId = new Types.ObjectId();
    const refereeId = new Types.ObjectId();
    const { service, userModel, progressModel } = harness({
      _id: refereeId,
      verified_phone_e164: null,
    });

    const outcome = await service.applyOutboxInSession(
      outboxFor(referrerId, refereeId),
      undefined as never,
    );

    expect(userModel.findById).toHaveBeenCalled();
    expect(outcome).toMatchObject({ effect_count: 0 });
    // Never reached the award path: no progress read, no award-cap lock.
    expect(progressModel.findOne).not.toHaveBeenCalled();
    expect(userModel.updateOne).not.toHaveBeenCalled();
  });

  it('reaches the award path when the referee has a verified phone', async () => {
    const referrerId = new Types.ObjectId();
    const refereeId = new Types.ObjectId();
    const { service, progressModel } = harness({
      _id: refereeId,
      verified_phone_e164: '+66812345678',
    });

    await service
      .applyOutboxInSession(
        outboxFor(referrerId, refereeId),
        undefined as never,
      )
      .catch(() => undefined);

    expect(progressModel.findOne).toHaveBeenCalled();
  });

  it('#2345 phone_verified recovery outbox reaches the award path after later verify', async () => {
    const referrerId = new Types.ObjectId();
    const refereeId = new Types.ObjectId();
    const { service, progressModel } = harness({
      _id: refereeId,
      verified_phone_e164: '+66812345678',
    });

    await service
      .applyOutboxInSession(
        {
          source_type: 'account_registration',
          source_event_id: `account:${refereeId.toHexString()}:phone_verified:v1`,
          aggregate_id: refereeId.toHexString(),
          event_type: 'phone_verified',
          transition_version: 2,
          occurred_at: occurredAt,
          payload: {
            user_id: refereeId.toHexString(),
            referrer_id: referrerId.toHexString(),
          },
        },
        undefined as never,
      )
      .catch(() => undefined);

    expect(progressModel.findOne).toHaveBeenCalled();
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
        opts.rows.map((row) => ({
          task_key: referralTask.task_key,
          task_type: 'friend_referral',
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

  it('stays in_progress after one awarded referral when the cap is higher', async () => {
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
      target: 5,
    });
  });

  it('marks completed only once awarded referrals reach the quest cap', async () => {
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
      state: 'completed',
      current: 2,
      target: 2,
    });
  });

  it('excludes cap-refused referee rows from current so the label cannot read past the ceiling', async () => {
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
      state: 'completed',
      current: 5,
      target: 5,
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
      target: 5,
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
